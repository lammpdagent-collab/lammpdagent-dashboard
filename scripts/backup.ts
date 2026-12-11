// scripts/backup.ts — 雲端 DB 每日 data-only 備份（tooling）
//
// 跑法：npm run backup（輸出 <BACKUP_ROOT>/<today>；BACKUP_ROOT 冇設 → <家目錄>/Backups/lammpdagent-dashboard）
//       npm run backup -- <outDir>（第一個位置參數自訂輸出目錄 —— 跳過保留清理，防誤掃）
// 環境：BACKUP_ROOT（可選：備份根目錄）、BACKUP_KEEP（可選：保留份數，預設 14）
//       process.env 優先，其次 .env；兩個 key 都唔入缺 key 檢查
// 契約：tests/backup.test.ts（純函數測試，唔發真網絡請求）
// 依賴：零新 npm 依賴 —— 只用 node:fs / node:os / node:path / node:crypto + global fetch。
// 秘密：service_role key 只由 .env 讀入記憶體 —— 唔印 log、唔寫入任何輸出檔。
// schema 唔備：supabase/migrations/ 已在 git。
// 路徑：本檔案零硬編絕對路徑字面值（用戶目錄、真實用戶名）—— 全部由 os.homedir() / env / CLI 決定。

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// ---------------------------------------------------------------------------
// 錯誤類型：備份契約錯誤（跟 docs-check.ts 的 DocCheckError 同款）
// ---------------------------------------------------------------------------

export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

// ---------------------------------------------------------------------------
// 常數
// ---------------------------------------------------------------------------

/** PostgREST 預設 max rows */
const PAGE_SIZE = 1000

const TABLES: Array<{ name: string; pk: string }> = [
  { name: 'tasks', pk: 'id' },
  { name: 'events', pk: 'id' },
  { name: 'cycle_days', pk: 'date' },
  { name: 'tags', pk: 'name' },
  { name: 'system_meta', pk: 'key' },
  { name: 'event_relevance_rules', pk: 'id' },
]

// ---------------------------------------------------------------------------
// manifest 型別
// ---------------------------------------------------------------------------

export interface BackupManifest {
  created_at: string
  /** new URL(VITE_SUPABASE_URL).host，例如 xxx.supabase.co —— 冇任何 key */
  project_host: string
  tables: Record<string, { rows: number; bytes: number; sha256: string }>
}

// ---------------------------------------------------------------------------
// Exported 純函數（零網絡、零 fs —— 行為由 tests/backup.test.ts 釘住）
// ---------------------------------------------------------------------------

/**
 * 解析 .env 文本（平鋪 KEY=VALUE）：略過空行／`#` 註釋；每行用第一個 `=` 切
 * key/value（value 可含 `=`），兩邊 trim；不剝引號、不支援 `export ` 前綴。
 * 非註解非空行但冇 `=` → BackupError。
 */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const eq = lines[i]!.indexOf('=')
    if (eq === -1) {
      throw new BackupError(`.env 第 ${i + 1} 行格式錯（缺 =）: ${trimmed}`)
    }
    env[lines[i]!.slice(0, eq).trim()] = lines[i]!.slice(eq + 1).trim()
  }
  return env
}

/** 回傳 required 內唔存在／空字串嘅 key，順序照 required。 */
export function missingKeys(env: Record<string, string>, required: string[]): string[] {
  return required.filter((k) => env[k] === undefined || env[k] === '')
}

/**
 * 由各表 JSON 字串砌 manifest：rows = 陣列長度、bytes = utf8 位元組數、
 * sha256 = 全 64 hex（summary 先切 16）。meta 缺省 → created_at 用當下、project_host 空字串。
 */
export function buildManifest(
  entries: Array<{ name: string; json: string }>,
  meta?: { createdAt?: string; projectHost?: string },
): BackupManifest {
  const tables: BackupManifest['tables'] = {}
  for (const e of entries) {
    const rows = JSON.parse(e.json) as unknown[]
    tables[e.name] = {
      rows: rows.length,
      bytes: Buffer.byteLength(e.json, 'utf8'),
      sha256: createHash('sha256').update(e.json).digest('hex'),
    }
  }
  return {
    created_at: meta?.createdAt ?? new Date().toISOString(),
    project_host: meta?.projectHost ?? '',
    tables,
  }
}

/**
 * 保留清理計畫：只挑合 YYYY-MM-DD 的名（其他名一律唔會出現喺結果）；
 * ISO date 零補位可直接字串比 —— 新→舊排；保留頭 keep 個，回傳其餘（亦新→舊排）。
 */
export function planPrune(dirs: string[], keep: number): string[] {
  const dated = dirs.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse()
  return dated.slice(keep)
}

/** 分頁判斷：滿一頁 → 可能仲有下一頁；唔滿（含 0 行空頁）→ 已到尾。 */
export function shouldPageOn(chunkLength: number, pageSize: number): boolean {
  return chunkLength >= pageSize
}

/**
 * 解析備份根目錄。次序：CLI 明確 outDir > BACKUP_ROOT（process.env 或 .env）> 家目錄預設。
 * pruneRoot 只會係安全位置（非磁碟根／非家目錄本身／非家目錄上一層），否則為 null 並帶 reason。
 * 回傳 { root, outDir, pruneRoot, pruneSkippedReason }。
 */
export function resolveBackupRoot(opts: {
  cliArg: string | undefined
  envValue: string | undefined
  homeDir: string
  today: string
}): { root: string; outDir: string; pruneRoot: string | null; pruneSkippedReason: string | null } {
  const cleanedEnv = opts.envValue !== undefined ? opts.envValue.trim().replace(/[\\/]+$/, '') : ''
  const root =
    cleanedEnv !== '' ? cleanedEnv : path.join(opts.homeDir, 'Backups', 'lammpdagent-dashboard')
  if (opts.cliArg !== undefined) {
    return {
      root,
      outDir: path.resolve(opts.cliArg),
      pruneRoot: null,
      pruneSkippedReason: '用自訂輸出目錄，跳過保留清理（防誤掃）',
    }
  }
  let pruneRoot: string | null = root
  let pruneSkippedReason: string | null = null
  // M4：pruneRoot 只可以係安全位置 —— 破壞性清理（rmSync）唔可以指去
  // 磁碟根／家目錄本身／家目錄上一層。命中任何一項 → 放棄清理（唔報錯）：備份照寫，只擋刪除。
  // 家目錄兩條比對先 path.resolve normalize（擋 `..` 這種寫法）—— 只影響判斷，回傳值不動。
  if (
    path.parse(root).root === root || // 本平台磁碟根（win32: C:\、C:；posix: /）
    path.win32.parse(root).root === root || // 'C:' 樣式 drive root —— CI 係 Linux（deploy.yml 喺 ubuntu 跑 npm test），
    // posix path.parse('C:').root 係 ''，一定 miss；
    // path.win32 係純字串邏輯，兩平台同一判定（probe 證實）
    path.resolve(root) === path.resolve(opts.homeDir) || // 家目錄本身（normalize 後比，env 打 `..` 都擋）
    path.resolve(root) === path.resolve(path.dirname(opts.homeDir)) // 家目錄上一層（例如 C:\Users）
  ) {
    pruneRoot = null
    pruneSkippedReason = '備份根目錄不安全（磁碟根／家目錄本身／家目錄上一層），跳過保留清理'
  }
  return { root, outDir: path.join(root, opts.today), pruneRoot, pruneSkippedReason }
}

/** 解析保留份數：非正整數／缺值 → fallback（預設 14）。 */
export function parseKeep(raw: string | undefined, fallback = 14): number {
  if (raw === undefined) return fallback
  const trimmed = raw.trim()
  if (trimmed === '') return fallback
  const n = Number(trimmed)
  if (Number.isNaN(n) || n <= 0 || !Number.isInteger(n)) return fallback
  return n
}

// ---------------------------------------------------------------------------
// 帶副作用函數（`fetchTableRows` 以注入式 fetch 可測；其餘靠 e2e 真跑）
// ---------------------------------------------------------------------------

/** 本機時區 YYYY-MM-DD（唔用 toISOString() 免得 UTC 飄日）。 */
function todayISO(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 逐頁抓整張表（Range 分頁，0-based 含頭含尾；唔滿一頁即停）。 */
export async function fetchTableRows(
  baseUrl: string,
  apiKey: string,
  tableName: string,
  pk: string,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown[]> {
  const rows: unknown[] = []
  let from = 0
  for (;;) {
    let res: Response
    try {
      res = await fetchImpl(`${baseUrl}/rest/v1/${tableName}?select=*&order=${pk}.asc`, {
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`,
          Range: `${from}-${from + PAGE_SIZE - 1}`, // 0-based，含頭含尾
          'Range-Unit': 'items',
        },
      })
    } catch (err) {
      throw new BackupError(`抓 ${tableName} 失敗: ${msg(err)}`)
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200) // PostgREST 錯誤 JSON 冇 key，可安全截印
      throw new BackupError(`HTTP ${res.status} 抓 ${tableName} 第 ${from} 頁失敗: ${body}`)
    }
    const chunk = (await res.json()) as unknown[]
    rows.push(...chunk)
    if (!shouldPageOn(chunk.length, PAGE_SIZE)) break
    from += PAGE_SIZE
  }
  return rows
}

// ---------------------------------------------------------------------------
// runBackup —— 可注入依賴嘅主流程（契約由 tests/backup.test.ts describe('runBackup') 釘住）
// ---------------------------------------------------------------------------

/** runBackup 嘅依賴邊界：所有 I/O（fs／fetch／時間／環境）都由外部注入。 */
export interface BackupDeps {
  /** 已 parse 嘅 .env（main 讀檔後傳入）。缺 key 判斷喺 runBackup 內做。 */
  env: Record<string, string>
  /** process.argv —— 只用 argv[2] 做 CLI 自訂 outDir。 */
  argv: string[]
  /** process.env —— BACKUP_ROOT／BACKUP_KEEP 優先於 .env。 */
  processEnv: Record<string, string | undefined>
  homeDir: string
  now: () => Date
  /** 逐表抓行：main 用 env 值包 fetchTableRows；測試注入 fake（唔發真網絡請求）。 */
  fetchRows: (tableName: string, pk: string) => Promise<unknown[]>
  /** fs I/O 邊界。runBackup 唔讀檔（.env 讀檔留喺 main，readFileSync 唔入 deps）。 */
  fs: {
    existsSync: (path: string) => boolean
    mkdirSync: (path: string, options: { recursive: boolean }) => void
    rmSync: (path: string, options: { force?: boolean; recursive?: boolean }) => void
    // options 只收 BufferEncoding（runBackup 只傳 'utf8'）—— unknown 喺 strictFunctionTypes
    // 之下冇法直接賦值 node:fs 嘅 writeFileSync（param 反變會打槍）
    writeFileSync: (path: string, data: string, options?: BufferEncoding) => void
    readdirSync: (
      path: string,
      options: { withFileTypes: true },
    ) => Array<{ name: string; isDirectory(): boolean }>
  }
  log: (line: string) => void
}

export interface BackupResult {
  ok: boolean
  exitCode: number
  /** 缺 key 早退（未 resolve outDir）→ null；其後失敗 → 已 resolve 嘅 outDir。 */
  outDir: string | null
}

export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  // 缺 key 判斷（由 main 搬入）：fail 喺任何 I/O 之前 —— fetchRows 零次、
  // writeFileSync 零次，連開跑前嘅 manifest 清除都未去到（outDir 仍未 resolve）。
  const missing = missingKeys(deps.env, ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])
  if (missing.length > 0) {
    deps.log(`  FAIL .env 缺 key: ${missing.join('、')}`)
    deps.log('')
    deps.log('=== 結果：備份失敗 ===')
    return { ok: false, exitCode: 1, outDir: null }
  }
  deps.log('  OK  必需 key 齊（值唔印）')

  const cliArg = deps.argv[2]
  const envValue = deps.processEnv.BACKUP_ROOT || deps.env['BACKUP_ROOT'] // process env 優先，其次 .env
  const today = todayISO(deps.now())
  const { root, outDir, pruneRoot, pruneSkippedReason } = resolveBackupRoot({
    cliArg,
    envValue,
    homeDir: deps.homeDir,
    today,
  })
  const keep = parseKeep(deps.processEnv.BACKUP_KEEP || deps.env['BACKUP_KEEP'])
  // 已存在就照用，檔案直接 overwrite —— 同日重跑 idempotent，永不開 -2 後綴
  deps.fs.mkdirSync(outDir, { recursive: true })
  // 「冇 manifest = 不完整」呢個契約，要靠開跑前清走舊 manifest 先成立 ——
  // 無清除嘅話，同日重跑中途失敗會殘留上一輪嘅 manifest，令當日備份被誤判為完整。
  deps.fs.rmSync(path.join(outDir, 'manifest.json'), { force: true })

  // [2/4] 抓表
  deps.log('[2/4] 抓表（Range 分頁）')
  const entries: Array<{ name: string; json: string }> = []
  for (const t of TABLES) {
    let rows: unknown[]
    try {
      rows = await deps.fetchRows(t.name, t.pk)
    } catch (err) {
      deps.log(`  FAIL ${t.name}: ${msg(err)}`)
      deps.log('')
      deps.log('=== 結果：備份失敗，未寫 manifest、未做保留清理 ===')
      return { ok: false, exitCode: 1, outDir }
    }
    const json = JSON.stringify(rows, null, 1)
    deps.fs.writeFileSync(path.join(outDir, `${t.name}.json`), json, 'utf8')
    entries.push({ name: t.name, json })
  }

  // [3/4] manifest
  deps.log('[3/4] manifest')
  const manifest = buildManifest(entries, {
    createdAt: deps.now().toISOString(),
    projectHost: new URL(deps.env.VITE_SUPABASE_URL).host,
  })
  deps.fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1), 'utf8')

  // Summary
  for (const t of TABLES) {
    const m = manifest.tables[t.name]
    deps.log(
      `  OK  ${t.name.padEnd(13)}${`rows=${m.rows}`.padEnd(13)}bytes=${m.bytes}  sha256=${m.sha256.slice(0, 16)}`,
    )
  }
  const sourceLabel =
    cliArg !== undefined ? 'CLI' : envValue !== undefined && envValue.trim() !== '' ? 'env' : '預設家目錄'
  deps.log(`  --  備份根目錄：${cliArg !== undefined ? outDir : root}（來源：${sourceLabel}）`)
  if (pruneSkippedReason !== null) deps.log(`  --  ${pruneSkippedReason}`)
  deps.log(`OUT_DIR: ${outDir}`)

  // [4/4] 保留清理（鐵律：全部 5 表 + manifest 都成功先走到呢步）
  deps.log('[4/4] 保留清理')
  if (pruneRoot !== null) {
    if (!deps.fs.existsSync(pruneRoot)) {
      deps.log('  --  跳過清理（備份根目錄不存在）')
    } else {
      const names = deps.fs
        .readdirSync(pruneRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
      const toPrune = planPrune(names, keep)
      if (toPrune.length === 0) {
        deps.log('  --  冇嘢要刪')
      } else {
        for (const d of toPrune) deps.fs.rmSync(path.join(pruneRoot, d), { recursive: true })
        deps.log(`  --  清理：刪 ${toPrune.length} 個舊備份（保留 ${keep} 日）: ${toPrune.join('、')}`)
      }
    }
  }

  deps.log('')
  deps.log('=== 結果：備份完成 ===')
  return { ok: true, exitCode: 0, outDir }
}

// ---------------------------------------------------------------------------
// CLI 主流程
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

  console.log('=== backup ===')
  console.log('')

  // [1/4] 讀 .env —— 讀檔（existsSync／readFileSync）留喺 main；缺 key 判斷喺 runBackup
  console.log('[1/4] 讀 .env')
  const envPath = path.join(repoRoot, '.env')
  if (!existsSync(envPath)) {
    console.log(`  FAIL 搵唔到 ${envPath}`)
    console.log('')
    console.log('=== 結果：備份失敗 ===')
    process.exitCode = 1
    return
  }
  const env = parseEnv(readFileSync(envPath, 'utf8'))
  const result = await runBackup({
    env,
    argv: process.argv,
    processEnv: process.env,
    homeDir: homedir(),
    now: () => new Date(),
    // 缺 key 時 runBackup 喺任何 I/O 前早退，呢個 closure 保證唔會被呼叫（tests ③ 釘住）
    fetchRows: (tableName, pk) =>
      fetchTableRows(env.VITE_SUPABASE_URL.replace(/\/+$/, ''), env.SUPABASE_SERVICE_ROLE_KEY, tableName, pk),
    fs: { existsSync, mkdirSync, rmSync, writeFileSync, readdirSync },
    log: (line) => console.log(line),
  })
  process.exitCode = result.exitCode
}

// 只在直接執行時跑主流程（vitest import 呢個檔案唔會觸發）
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  main().catch((err: unknown) => {
    console.error('backup 未預期錯誤：', err)
    process.exitCode = 1
  })
}
