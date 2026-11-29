// tests/backup.test.ts — backup tooling 純函數測試（零網絡、零 fs）
//
// 同 docs-check 同一哲學：tooling 唔開 openspec change，行為契約由測試管。
// 路徑字面值規則：測試檔准用假路徑（C:/fake/home、D:/tmp/bak）；
// 預期值一律用 path.join／path.resolve 起同一字串，避免寫死平台分隔符。

import { createHash } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BackupError,
  buildManifest,
  fetchTableRows,
  missingKeys,
  parseEnv,
  parseKeep,
  planPrune,
  resolveBackupRoot,
  shouldPageOn,
} from '../scripts/backup.ts'

// ---------------------------------------------------------------------------
// fixture
// ---------------------------------------------------------------------------

/** buildManifest 用的固定 meta（釘住 created_at / project_host 唔飄） */
const FIXED_META = { createdAt: '2026-11-29T00:00:00.000Z', projectHost: 'xxx.supabase.co' }

/** 第 i 份備份的目錄名（2026-01-01 起逐日 +1，零補位 ISO date，可直接字串比） */
function dateDir(i: number): string {
  return `2026-01-${String(i + 1).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// parseEnv
// ---------------------------------------------------------------------------

describe('parseEnv', () => {
  it('① 基本 A=1', () => {
    expect(parseEnv('A=1')).toEqual({ A: '1' })
  })

  it('② 註釋＋空行＋純空白行略過（含 \\r\\n）', () => {
    const text = ['# comment', '', 'A=1', '   ', 'B=2'].join('\r\n')
    expect(parseEnv(text)).toEqual({ A: '1', B: '2' })
  })

  it('③ 第一個 = 切：value 內的 = 完整保留', () => {
    expect(parseEnv('URL=https://x.co?a=b=c')).toEqual({ URL: 'https://x.co?a=b=c' })
  })

  it('④ 行冇 = → throw BackupError（註明行數）', () => {
    expect(() => parseEnv('A=1\nnotakey')).toThrow(BackupError)
    expect(() => parseEnv('A=1\nnotakey')).toThrow('第 2 行')
  })

  it('⑤ 值前後空白被 trim', () => {
    expect(parseEnv('K=   spaced value   ')).toEqual({ K: 'spaced value' })
  })
})

// ---------------------------------------------------------------------------
// missingKeys
// ---------------------------------------------------------------------------

describe('missingKeys', () => {
  it('① 兩個 key 都在 → []', () => {
    const env = { VITE_SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    expect(missingKeys(env, ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])).toEqual([])
  })

  it('② 缺 SUPABASE_SERVICE_ROLE_KEY → 回該 key', () => {
    const env = { VITE_SUPABASE_URL: 'https://x.supabase.co' }
    expect(missingKeys(env, ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])).toEqual([
      'SUPABASE_SERVICE_ROLE_KEY',
    ])
  })

  it('③ 值係空字串當缺', () => {
    expect(missingKeys({ K: '' }, ['K'])).toEqual(['K'])
  })
})

// ---------------------------------------------------------------------------
// buildManifest
// ---------------------------------------------------------------------------

describe('buildManifest', () => {
  it('① rows = JSON 陣列長度', () => {
    const json = JSON.stringify([{ a: 1 }, { a: 2 }, { a: 3 }])
    const m = buildManifest([{ name: 'tasks', json }], FIXED_META)
    expect(m.tables.tasks.rows).toBe(3)
  })

  it('② bytes = utf8 位元組數（含中文 → 位元組數 ≠ 字元數）', () => {
    const json = JSON.stringify([{ note: '中文測試' }])
    const m = buildManifest([{ name: 'tasks', json }], FIXED_META)
    expect(m.tables.tasks.bytes).toBe(Buffer.byteLength(json, 'utf8'))
    expect(m.tables.tasks.bytes).toBeGreaterThan(json.length)
  })

  it('③ sha256 = 手動 hash，全 64 hex 一致', () => {
    const json = JSON.stringify([{ id: 1 }])
    const m = buildManifest([{ name: 'tasks', json }], FIXED_META)
    const expected = createHash('sha256').update(json).digest('hex')
    expect(m.tables.tasks.sha256).toBe(expected)
    expect(m.tables.tasks.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('④ meta 注入固定 createdAt／projectHost 會出現喺輸出', () => {
    const m = buildManifest([{ name: 'tasks', json: '[]' }], FIXED_META)
    expect(m.created_at).toBe('2026-11-29T00:00:00.000Z')
    expect(m.project_host).toBe('xxx.supabase.co')
  })

  it('⑤ 冇 meta → project_host 空、created_at 係 ISO；多表 → tables 有對應 key', () => {
    const m = buildManifest([
      { name: 'tasks', json: '[]' },
      { name: 'tags', json: '[]' },
    ])
    expect(m.project_host).toBe('')
    expect(m.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(Object.keys(m.tables).sort()).toEqual(['tags', 'tasks'])
  })
})

// ---------------------------------------------------------------------------
// planPrune（keep=14 為主）
// ---------------------------------------------------------------------------

describe('planPrune', () => {
  it('① 13 份 → []', () => {
    const dirs = Array.from({ length: 13 }, (_, i) => dateDir(i))
    expect(planPrune(dirs, 14)).toEqual([])
  })

  it('② 14 份（邊界）→ []', () => {
    const dirs = Array.from({ length: 14 }, (_, i) => dateDir(i))
    expect(planPrune(dirs, 14)).toEqual([])
  })

  it('③ 15 份 → 恰好回最舊 1 份', () => {
    const dirs = Array.from({ length: 15 }, (_, i) => dateDir(i))
    expect(planPrune(dirs, 14)).toEqual(['2026-01-01'])
  })

  it('④ 18 份（輸入故意打亂）→ 回 4 份且新→舊排', () => {
    const dirs = Array.from({ length: 18 }, (_, i) => dateDir(i))
    const shuffled = [dirs[9]!, dirs[2]!, dirs[15]!, dirs[6]!, dirs[11]!, dirs[0]!, dirs[17]!, dirs[4]!, dirs[13]!, dirs[7]!, dirs[1]!, dirs[16]!, dirs[3]!, dirs[10]!, dirs[5]!, dirs[12]!, dirs[8]!, dirs[14]!]
    expect(planPrune(shuffled, 14)).toEqual(['2026-01-04', '2026-01-03', '2026-01-02', '2026-01-01'])
  })

  it('⑤ 混入 backup-old／.git／2026-1-1（格式唔合）→ 永遠唔喺結果內，即使已超 keep', () => {
    const dirs = [...Array.from({ length: 15 }, (_, i) => dateDir(i)), 'backup-old', '.git', '2026-1-1']
    const result = planPrune(dirs, 14)
    expect(result).toEqual(['2026-01-01'])
    expect(result).not.toContain('backup-old')
    expect(result).not.toContain('.git')
    expect(result).not.toContain('2026-1-1')
  })

  it('⑥ keep=0 → 全部 date 目錄回傳（新→舊）', () => {
    const dirs = [dateDir(2), dateDir(0), dateDir(1)]
    expect(planPrune(dirs, 0)).toEqual(['2026-01-03', '2026-01-02', '2026-01-01'])
  })
})

// ---------------------------------------------------------------------------
// shouldPageOn
// ---------------------------------------------------------------------------

describe('shouldPageOn', () => {
  it('① (1000, 1000) → true（滿頁，可能仲有下一頁）', () => {
    expect(shouldPageOn(1000, 1000)).toBe(true)
  })

  it('② (999, 1000) → false（唔滿一頁 = 最後一頁）', () => {
    expect(shouldPageOn(999, 1000)).toBe(false)
  })

  it('③ (0, 1000) → false（空頁停）', () => {
    expect(shouldPageOn(0, 1000)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// fetchTableRows（v3 M2 新增 —— fake fetch 注入：零網絡、零真 key）
// ---------------------------------------------------------------------------

/**
 * M2 helper：順序回頁嘅 fake fetch —— 第 i 次呼叫回 pages[i]；
 * 記錄每頁完整 URL（calls）同 headers（headersLog，case ⑤ 比對 Range 用）。
 */
function fakeFetch(pages: unknown[][]): {
  fetchImpl: typeof fetch
  calls: string[]
  headersLog: Array<Record<string, string>>
} {
  const calls: string[] = []
  const headersLog: Array<Record<string, string>> = []
  let next = 0
  const fetchImpl: typeof fetch = async (input, init) => {
    const page = pages[next] ?? []
    next++
    calls.push(String(input))
    const headers = (init?.headers ?? {}) as Record<string, string>
    headersLog.push({ ...headers })
    return { ok: true, json: async () => page } as unknown as Response
  }
  return { fetchImpl, calls, headersLog }
}

describe('fetchTableRows', () => {
  it('① 單頁 <1000 → 恰好 1 次 fetch、恰好 3 行', async () => {
    const pages = [[{ id: 1 }, { id: 2 }, { id: 3 }]]
    const { fetchImpl, calls } = fakeFetch(pages)
    const rows = await fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)
    expect(calls).toHaveLength(1)
    expect(rows).toHaveLength(3)
    expect(rows).toEqual(pages[0]!)
  })

  it('② 1000 + 576 → 共 1,576 行、恰好 2 次 fetch（= events 真實情況）', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => ({ id: i }))
    const second = Array.from({ length: 576 }, (_, i) => ({ id: 1000 + i }))
    const { fetchImpl, calls } = fakeFetch([first, second])
    const rows = await fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)
    expect(rows).toHaveLength(1576)
    expect((rows.at(-1) as { id: number }).id).toBe(1575) // 行序冇亂、冇漏
    expect(calls).toHaveLength(2)
  })

  it('③ 剛好 1000 → 共 1,000 行、恰好 2 次 fetch（多發一個空頁請求先停）', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => ({ id: i }))
    const { fetchImpl, calls } = fakeFetch([first, []])
    const rows = await fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)
    expect(rows).toHaveLength(1000)
    expect(calls).toHaveLength(2)
  })

  it('④ !res.ok（503）→ rejects BackupError：message 含 status、表名、頁起始 offset（唔經 fakeFetch，直接注入）', async () => {
    const boom = { ok: false, status: 503, text: async () => 'boom' } as unknown as Response
    const fetchImpl = async (): Promise<Response> => boom
    await expect(fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)).rejects.toThrow(
      BackupError,
    )
    await expect(fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)).rejects.toThrow(
      'HTTP 503 抓 events 第 0 頁失敗: boom',
    )
  })

  it('⑤ URL／header 契約：每頁 select=*＋order=id.asc；Range 依次 0-999／1000-1999；Range-Unit=items；key=test-key', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => ({ id: i }))
    const { fetchImpl, calls, headersLog } = fakeFetch([first, []])
    await fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)
    const expectedUrl = 'https://x.supabase.co/rest/v1/events?select=*&order=id.asc'
    expect(calls[0]!).toBe(expectedUrl)
    expect(calls[1]!).toBe(expectedUrl)
    expect(headersLog[0]!.Range).toBe('0-999')
    expect(headersLog[1]!.Range).toBe('1000-1999')
    for (const h of headersLog) {
      expect(h['Range-Unit']).toBe('items')
      expect(h.apikey).toBe('test-key')
      expect(h.Authorization).toBe('Bearer test-key')
    }
  })

  it('⑥ fetchImpl 直接拋錯（網絡斷）→ rejects BackupError：message 含表名同原始錯誤字串', async () => {
    const fetchImpl = async (): Promise<Response> => {
      throw new Error('socket hang up')
    }
    await expect(fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)).rejects.toThrow(
      BackupError,
    )
    await expect(fetchTableRows('https://x.supabase.co', 'test-key', 'events', 'id', fetchImpl)).rejects.toThrow(
      '抓 events 失敗: socket hang up',
    )
  })
})

// ---------------------------------------------------------------------------
// resolveBackupRoot（v2 新增）
// ---------------------------------------------------------------------------

describe('resolveBackupRoot', () => {
  const FAKE_HOME = 'C:/fake/home'
  const TODAY = '2026-11-29'

  it('① CLI 有值 → outDir=resolve(cliArg)、pruneRoot=null、skip reason 逐字釘住', () => {
    const r = resolveBackupRoot({ cliArg: 'D:/tmp/bak', envValue: undefined, homeDir: FAKE_HOME, today: TODAY })
    expect(r.outDir).toBe(path.resolve('D:/tmp/bak'))
    expect(r.pruneRoot).toBeNull()
    expect(r.pruneSkippedReason).toBe('用自訂輸出目錄，跳過保留清理（防誤掃）')
  })

  it('② CLI 無、env 有 → root 去尾 /、outDir=root/today、pruneRoot=root', () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: 'D:/db-backups/', homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe('D:/db-backups')
    expect(r.outDir).toBe(path.join(r.root, TODAY))
    expect(r.pruneRoot).toBe(r.root)
    expect(r.pruneSkippedReason).toBeNull()
  })

  it('③ CLI 無、env 無 → 預設家目錄 root', () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: undefined, homeDir: FAKE_HOME, today: TODAY })
    const expectedRoot = path.join(FAKE_HOME, 'Backups', 'lammpdagent-dashboard')
    expect(r.root).toBe(expectedRoot)
    expect(r.outDir).toBe(path.join(expectedRoot, TODAY))
    expect(r.pruneRoot).toBe(expectedRoot)
    expect(r.pruneSkippedReason).toBeNull()
  })

  it("④ env='D:/x///' → root='D:/x'（去尾斜槓，唔會出現雙 /）", () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: 'D:/x///', homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe('D:/x')
    expect(r.outDir).toBe(path.join('D:/x', TODAY))
    expect(r.pruneRoot).toBe(r.root)
  })

  it("⑤ env=''／純空白（trim 後空）→ 當無 env，回預設家目錄（同 ③）", () => {
    const expectedRoot = path.join(FAKE_HOME, 'Backups', 'lammpdagent-dashboard')
    for (const envValue of ['', '   ']) {
      const r = resolveBackupRoot({ cliArg: undefined, envValue, homeDir: FAKE_HOME, today: TODAY })
      expect(r.root).toBe(expectedRoot)
      expect(r.outDir).toBe(path.join(expectedRoot, TODAY))
      expect(r.pruneRoot).toBe(expectedRoot)
    }
  })

  it("⑥ env='C:\\'（剝尾後 'C:'，磁碟根）→ pruneRoot=null＋精確 reason；outDir 照 join（淨擋清理唔擋寫入）", () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: 'C:\\', homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe('C:')
    expect(r.pruneRoot).toBeNull()
    expect(r.pruneSkippedReason).toBe('備份根目錄不安全（磁碟根／家目錄本身／家目錄上一層），跳過保留清理')
    expect(r.outDir).toBe(path.join(r.root, TODAY))
  })

  it("⑦ env='C:/'（剝尾後 'C:'，磁碟根）→ 同 ⑥", () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: 'C:/', homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe('C:')
    expect(r.pruneRoot).toBeNull()
    expect(r.pruneSkippedReason).toBe('備份根目錄不安全（磁碟根／家目錄本身／家目錄上一層），跳過保留清理')
    expect(r.outDir).toBe(path.join(r.root, TODAY))
  })

  it('⑧ env=家目錄本身 → pruneRoot=null＋精確 reason', () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: FAKE_HOME, homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe(FAKE_HOME)
    expect(r.pruneRoot).toBeNull()
    expect(r.pruneSkippedReason).toBe('備份根目錄不安全（磁碟根／家目錄本身／家目錄上一層），跳過保留清理')
  })

  it('⑨ env=家目錄上一層（path.dirname(home)）→ pruneRoot=null＋精確 reason', () => {
    const r = resolveBackupRoot({
      cliArg: undefined,
      envValue: path.dirname(FAKE_HOME),
      homeDir: FAKE_HOME,
      today: TODAY,
    })
    expect(r.root).toBe(path.dirname(FAKE_HOME))
    expect(r.pruneRoot).toBeNull()
    expect(r.pruneSkippedReason).toBe('備份根目錄不安全（磁碟根／家目錄本身／家目錄上一層），跳過保留清理')
  })

  it("⑩ env='C:\\backups\\dash\\'（尾反斜線）→ root 純字串清理 'C:\\backups\\dash'、pruneRoot=root", () => {
    const r = resolveBackupRoot({ cliArg: undefined, envValue: 'C:\\backups\\dash\\', homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe('C:\\backups\\dash')
    expect(r.pruneRoot).toBe(r.root)
    expect(r.pruneSkippedReason).toBeNull()
  })

  it('⑪ 正常 <home>/Backups/lammpdagent-dashboard → pruneRoot=root 非 null（回歸保護）', () => {
    const envValue = path.join(FAKE_HOME, 'Backups', 'lammpdagent-dashboard')
    const r = resolveBackupRoot({ cliArg: undefined, envValue, homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe(envValue)
    expect(r.pruneRoot).toBe(r.root)
    expect(r.pruneRoot).not.toBeNull()
    expect(r.pruneSkippedReason).toBeNull()
  })

  it('⑫ env 含 ..（<fakeHome>/../<fakeHomeName>，normalize 後 = 家目錄本身）→ pruneRoot=null＋精確 reason', () => {
    // 注意唔可以用 path.join 砌 —— join 會即場 normalize 食掉 ..；用 path.sep 串先保留到字面 ..
    const envValue = `${FAKE_HOME}${path.sep}..${path.sep}${path.basename(FAKE_HOME)}`
    expect(envValue).toContain('..') // 確保字串真係含 ..
    const r = resolveBackupRoot({ cliArg: undefined, envValue, homeDir: FAKE_HOME, today: TODAY })
    expect(r.root).toBe(envValue) // 回傳值不動 —— root 係原字串，唔係 normalize 結果
    expect(r.pruneRoot).toBeNull()
    expect(r.pruneSkippedReason).toBe('備份根目錄不安全（磁碟根／家目錄本身／家目錄上一層），跳過保留清理')
  })
})

// ---------------------------------------------------------------------------
// parseKeep（v2 新增）
// ---------------------------------------------------------------------------

describe('parseKeep', () => {
  it.each([
    ['undefined', undefined],
    ['空字串', ''],
    ["'0'", '0'],
    ["'-3'", '-3'],
    ["'abc'", 'abc'],
    ["'2.5'", '2.5'],
  ])('%s → fallback 14', (_label, raw) => {
    expect(parseKeep(raw)).toBe(14)
  })

  it("'7' → 7（正常正整數照用）", () => {
    expect(parseKeep('7')).toBe(7)
  })
})
