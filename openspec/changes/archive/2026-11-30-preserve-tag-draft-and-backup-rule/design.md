## Context

### D13：標籤草稿為何會消失

`#new-tag-input` 只在 `tagInputTaskId === task.id` 時渲染（`src/main.ts:894`）。`tagInputTaskId` 有三個清空點：

| 位置 | 觸發 | 後果 |
|---|---|---|
| `toggleExpand()`（`src/main.ts:1311`） | tap 另一行行身 | `tagInputTaskId = null` → render 只渲染新展開行 → 舊行的展開區（連輸入框）整段消失 |
| `onFocusOut()`（`src/main.ts:1136`） | 輸入框失焦（點空白處） | `tagInputTaskId = null` → `scheduleRender()` → 輸入框移除 |
| `addTagToTask()`（`src/main.ts:1478`） | 提交成功 | 正常收起，不算缺陷 |

`captureDrafts()`／`restoreDrafts()`（`src/main.ts:665-690`）只按**元素 id** 還原（`#new-tag-input`）。當 `tagInputTaskId` 已清空，新 DOM 內沒有這個元素，所以草稿雖然被捕捉，卻無處可放 → 靜默丟失。`DRAFT_IDS` 機制亦沒有「按任務分開保存」的概念。

### D13b：標籤目錄面板同一機制

`#manage-tag-input`（`src/main.ts:927`）在 `managePanelMarkup` 內，而面板由 `state.manageOpen` 控制（`src/main.ts:793`：`${state.manageOpen ? managePanelMarkup(state) : ''}`）。關閉面板 → 整段 markup 移除 → 同一條「元素消失，草稿無處可還原」路徑。`addCatalogTag()` 成功後有 `skipDraftRestore.add('manage-tag-input')` + `input.value = ''`（`src/main.ts:1510-1511`），證明現行設計只想處理「跨 render 保留」，未處理「收起後重開」。

### D12：備份主流程為何測不到

`scripts/backup.ts`（344 行）：

- 純函數已抽出並有測試：`parseEnv`、`missingKeys`、`buildManifest`、`planPrune`、`shouldPageOn`、`fetchTableRows`、`resolveBackupRoot`、`parseKeep`（`tests/backup.test.ts` 412 行）。
- `main()`（229–330 行）是唯一沒有測試的部分，而它正好承載鐵律的**次序**：清舊 manifest → 逐表 fetch（失敗即 early return）→ 寫 manifest → prune。它直接呼叫 `existsSync`／`readFileSync`／`mkdirSync`／`rmSync`／`writeFileSync`／`readdirSync`、`fetchTableRows`、`console.log`、`process.exitCode`，沒有注入點。

測試環境是 `vitest` + `environment: 'node'`，**沒有 jsdom／happy-dom**，加 DOM 測試等於引入新依賴（違反零新依賴約束）。

## Goals / Non-Goals

**Goals:**

- 未提交的標籤草稿在切行／收起／失焦後保留，回到同一任務時自動回填，且永不自動提交。
- 備份鐵律（失敗 ⇒ 非零結束碼、無 manifest、不 prune）由測試釘住，包括「開跑前清舊 manifest」這個容易被忽略的前置契約。
- 兩項改動都零新依賴。

**Non-Goals:**

- 不改 `tags` 資料模型、`validateTagName` 規則、tag 排序或 usage 統計。
- 不為 `#new-task-input`（頂部新增任務）加同類草稿：它不隨任務或面板收起而 unmount，現有 `DRAFT_IDS` 機制已覆蓋跨 render 保留。
- 不改 D14 的 commit 時序（已接受不作修）。
- 不改備份格式、保留日數、n8n 排程。

## Decisions

### D1 — 草稿用 module-level `Map<string, string>`，key 為輸入框識別

store 是伺服器狀態的鏡像（`src/lib/store.ts`），草稿純屬本機 UI 暫存，寫入 store 會令 realtime／resync 的比對邏輯多一個不存在的欄位。用一個 module-level `Map<string, string>`，key 有兩種：

| key | 對應輸入框 |
|---|---|
| `task:<taskId>` | 任務展開區的「＋ 新增」標籤輸入框（同一時間只有一行展開，實際最多一條） |
| `manage` | 標籤目錄管理面板的「＋ 新增」輸入框 |

**替代方案（否決）**：把草稿塞入 `expandedTaskId` 旁的單一欄位。可行但語義上綁死「只保留最後一行」，而且目錄面板的草稿無處可放；`Map` 成本一樣。

### D2 — 草稿在 `input` 事件即時保存，不在收起時讀 DOM

收起路徑有多條（`toggleExpand`、`onFocusOut`、`manageOpen` 轉 false、以及任何 render 換走節點），逐條去讀 `document.getElementById(...)` 會漏（節點可能已被換走）。改為在既有的 `onInput`（`src/main.ts:1168`，現時只做 textarea 自動高度）內加分支：

- `target.id === 'new-tag-input'` → `saveDraft(map, 'task:' + target.dataset.taskId, value)`
- `target.id === 'manage-tag-input'` → `saveDraft(map, 'manage', value)`

這樣草稿永遠是最新值，任何收起路徑都不用各自補一次捕捉。

### D3 — 純判斷抽入 `src/lib/tagDraft.ts`，DOM 只做接線

新增 `src/lib/tagDraft.ts`（不碰 DOM、不碰 store）：

| 函數 | 行為 |
|---|---|
| `saveDraft(map, key, value)` | `value.trim() === ''` → 刪除該 key；否則寫入原值（保留使用者打的前後空白，提交時 `validateTagName` 照舊 trim） |
| `readDraft(map, key)` | 有就回字串，否則回 `null` |
| `clearDraft(map, key)` | 刪除該 key |
| `clearAllDrafts(map)` | 清空（登出用） |
| `taskDraftKey(taskId)` / `MANAGE_DRAFT_KEY` | key 的唯一來源，避免字串在 `main.ts` 內散落 |

理由：`vitest` 無 jsdom，可測邏輯必須在 lib；`main.ts` 只負責「input 事件 → saveDraft」「render → readDraft 填 value」「提交成功／刪除／登出 → clear」。

### D4 — 回填用 render 時的 `value` 屬性，並把光標放到末端

兩個 render 點各自預填：

- 任務展開區輸入框（`src/main.ts:894`）：`value="${esc(readDraft(tagDrafts, taskDraftKey(task.id)) ?? '')}"`
- 目錄面板輸入框（`src/main.ts:927`）：`value="${esc(readDraft(tagDrafts, MANAGE_DRAFT_KEY) ?? '')}"`

`restoreDrafts()` 的條件是 `el.value === ''`，所以預填值不會被覆蓋（兩者一致，不衝突）。光標位置：

- 任務輸入框：`focusNewTagInputIfNeeded()`（`src/main.ts:692`）focus 之後補 `setSelectionRange(len, len)`
- 目錄面板：打開面板時唔會自動 focus（現行行為），所以只在 render 時預填；使用者自己點入輸入框時，瀏覽器預設光標位置在文字末端附近，不強行干預

**不採用** `restoreDrafts` 擴充成按 key 還原：那條路徑只認元素 id，擴充它會令「跨 render 保留」與「收起後重開保留」兩種語義混在同一個函數，之後更難判斷。

### D5 — `runBackup(deps)` 的依賴邊界

```ts
export interface BackupDeps {
  env: Record<string, string>          // 已解析的 .env（由 main 讀檔後傳入）
  argv: string[]                       // CLI 參數
  processEnv: Record<string, string | undefined>
  homeDir: string
  now: () => Date
  fetchRows: (tableName: string, pk: string) => Promise<unknown[]>   // baseUrl／apiKey 由 main 的 closure 綁定
  fs: {                                // 只列實際用到的 5 個（readFileSync 唔入 deps —— .env 讀檔留 main）
    existsSync, mkdirSync, rmSync, writeFileSync, readdirSync
  }
  log: (line: string) => void
}

export interface BackupResult { ok: boolean; exitCode: number; outDir: string | null }

export async function runBackup(deps: BackupDeps): Promise<BackupResult>
```

`main()` 保留：讀 `.env` 檔（`readFileSync`）→ 組 deps → `await runBackup(deps)` → `process.exitCode = result.exitCode`。**`.env` 檔案存在性與缺 key 的判斷搬入 `runBackup`**（以 `deps.env` 是否含必要 key 判斷），令「缺 key ⇒ 零 fetch、零寫入」可測；讀檔失敗仍留在 `main()`（I/O 錯誤屬 wiring 層）。

**替代方案（否決）**：用 `vi.mock('node:fs')` 取代注入。可行，但 `vi.mock` 對 ESM 的 hoisting 行為脆弱，且會令測試與模組內部 import 名稱耦合；顯式 deps 令「主流程用了哪些副作用」變成可讀的型別。

### D6 — 測試要釘的四條鐵律

`tests/backup.test.ts` 新增一組 `describe('runBackup', …)`，用記錄呼叫次序的 fake fs：

1. 第 3 張表 `fetchRows` reject ⇒ `ok === false`、`exitCode === 1`、`writeFileSync` 從未寫 `manifest.json`、`planPrune` 對應的 `rmSync` 零次。**測試前提**：fake fs 要 seed `ROOT` ＋ 15 個舊日期目錄，令 prune 路徑真的可達 —— 否則 `existsSync(pruneRoot)` 恆 false、prune 永遠跳過，「零 prune」變成空斷言（mutation 全綠）。
2. 五表全成功 ⇒ `manifest.json` 寫入一次、prune 的 `rmSync` 次數 = `planPrune` 應刪數目；**次序**：`manifest.json` 的寫入必須先於任何 prune 的 `rmSync`（mutation：把 prune 搬去 manifest 之前要令測試紅）。
3. `deps.env` 缺 `SUPABASE_SERVICE_ROLE_KEY` ⇒ `exitCode === 1`、`fetchRows` 零次、`writeFileSync` 零次。
4. 同日重跑中途失敗 ⇒ 開跑前對 `manifest.json` 的 `rmSync` 有發生（即失敗後目錄內沒有 manifest）。

驗證方式：斷言 fake 的呼叫陣列（次序 + 參數），不靠真實檔案系統。

## Risks / Trade-offs

| 風險 | 影響 | 緩解 |
|---|---|---|
| 草稿在任務被刪後仍留在 Map（記憶體微漏） | 極小；單一 session 內最多幾條 | `deleteTaskFlow` 成功後 `clearDraft`；登出 `clearAllDrafts` |
| 目錄面板草稿在面板關閉後仍存在，使用者可能已忘記 | 誤以為系統自動記住內容 | 打開面板即見到文字，屬可見狀態；提交或登出即清 |
| 使用者以為草稿已提交（因為重新打開仍見到文字） | 誤解 | 不自動提交，且提交仍要按 Enter；文字是使用者自己打的，不是系統生成 |
| `runBackup` 拆分期間改動行為 | 備份失效而不自知 | 拆完即跑 `npm run backup` 真實執行一次，對照 manifest 行數；`tests/backup.test.ts` 全綠 |
| DOM 接線（render 預填、光標位置）無自動測試 | 只能在實機驗 | 純邏輯入 lib 有單元測試；DOM 行為由 Dickson 在 dashboard 手動驗（清單見 `tasks.md §3`） |

## Migration Plan

無資料遷移。純前端與工具程式改動，部署即生效；回退 = revert commit（無 schema 改動）。
