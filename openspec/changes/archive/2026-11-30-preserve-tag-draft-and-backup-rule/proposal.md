## Why

兩項已記錄但未清的技術債（`PROJECT.md §7` D12、D13）。兩者性質不同，但都屬「已知缺口、觸發器已到」：

1. **D13 — 標籤草稿靜默丟失（使用者可見的行為缺陷）**
   展開區「＋ 新增」標籤輸入框（`#new-tag-input`）只在 `tagInputTaskId === task.id` 時渲染（`src/main.ts:894`）。使用者打咗一半 tag 名之後，以下三條路徑都會令輸入框消失，而文字**無提示地消失**：

   | 觸發 | 現時行為 |
   |---|---|
   | tap 另一行行身（`toggleExpand`，`src/main.ts:1311`） | `tagInputTaskId = null` → 原本那行的展開區整個不再渲染 → 文字消失 |
   | 點擊空白處令輸入框失焦（`onFocusOut`，`src/main.ts:1136`） | `tagInputTaskId = null` → `scheduleRender()` → 輸入框移除 |
   | 任何 render 令該節點被換走 | `captureDrafts()`／`restoreDrafts()`（`src/main.ts:665-690`）雖然有捕捉 `#new-tag-input` 的值，但新 DOM 內沒有這個元素，草稿無處可還原 |

   程式註解（`src/main.ts:1052-1054`）已明寫「未提交 tag 名會靜默丟棄，行為同 change 前一致，本 change 唔處理」——即係已知缺口，不是新發現。

   **同一機制亦命中標籤目錄面板的「＋ 新增」輸入框**（`#manage-tag-input`，`src/main.ts:927`）：面板由 `state.manageOpen` 控制，關閉時 `managePanelMarkup` 整段不渲染（`src/main.ts:793`），打咗一半的目錄標籤名同樣靜默消失。Dickson 2026-11-29 確認兩個輸入框一併處理。

2. **D12 — 備份工具的鐵律沒有測試守（工具可信度缺陷）**
   `scripts/backup.ts` 的 `main()`（344 行檔案的 229–330 行）把 fs、`fetchTableRows`、`console.log`、`process.exitCode` 全部直接綁死。鐵律是「任一表抓取失敗 ⇒ exit code 1、唔寫 `manifest.json`、唔做保留清理」，現時靠三段 early return 維持，**零測試覆蓋**：`tests/backup.test.ts`（412 行）已覆蓋 `parseEnv`／`missingKeys`／`buildManifest`／`planPrune`／`shouldPageOn`／`fetchTableRows`／`resolveBackupRoot`／`parseKeep` 八個純函數，但主流程的**步驟次序**（清舊 manifest → 抓 5 表 → 寫 manifest → prune）沒有守衛。日後任何人調換次序（例如先 prune 再抓表），測試仍然全綠，而備份會靜默地不可信。

**為什麼現在做**：D13 的觸發器是「下次改 tag 輸入框／展開邏輯時」——本輪要動 tag 草稿，正好是那個時刻。D12 的觸發器是「下次改 backup script 或加第二個排程」——同屬低風險但成本低的補強，一次過收。

## What Changes

- **D13：未提交的標籤草稿按輸入框保留並自動回填。** 適用於**兩個**會因收起而消失的輸入框：任務展開區的「＋ 新增」標籤輸入框（按任務區分）、標籤目錄管理面板的「＋ 新增」輸入框。收起（切行／關面板／失焦）時把輸入框現值存入按識別索引的草稿表；再次打開同一輸入框時以該文字預填。任務展開區輸入框打開時會自動取得焦點、光標置於文字末端；目錄面板輸入框**唔會**自動取得焦點，光標由使用者點入時決定。**不會**自動提交（不猜測使用者意圖）。提交成功、任務被刪、登出時清走對應草稿；純空白草稿視為沒有草稿。
- **D12：把 `main()` 拆成可注入依賴的 `runBackup(deps)`，`main()` 只做 wiring。** 新增測試釘住四條鐵律：① 任何一張表抓取失敗 ⇒ 非零結束碼、`manifest.json` 不存在、`planPrune` 未被呼叫；② 五表全成功 ⇒ manifest 寫入一次、prune 執行一次；③ `.env` 缺必要 key ⇒ 零次 fetch、零次寫入；④ 同日重跑中途失敗 ⇒ 開跑前已清走舊 manifest（不會被誤判為完整備份）。
- **文件債記帳**：`PROJECT.md §7` 的 D12、D13 由「待處理」改為 ✅ 並寫明依據。D14（極窄的 commit 時序窗）維持「已接受不作修」，本 change 不碰。

**非目標（明確不做）**

- 不改 tag 的資料模型、不改 `validateTagName` 規則、不改 `tags` 表。
- 不把未提交草稿自動提交（違反「寧願多撳一下，不要系統自動猜測」）。
- 不改 `WRITE_TIMEOUT_MS`、不改 tag usage 重算、不改 D14 的 commit 時序。
- 不改備份的落地格式、保留日數、排程時間（n8n `db-backup` 12:05 不變）。
- 不引入任何新依賴（測試沿用現有 `vitest`，注入 fake fs／fake fetch）。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `dashboard-ui`：新增一條 requirement —— 未提交的輸入草稿（任務標籤輸入框、標籤目錄面板輸入框）在收起後保留，且不會被自動提交。

> D12 不產生 spec delta：備份工具沒有使用者可見行為，屬工具契約，契約由 `tests/backup.test.ts` 釘住（`openspec/specs/` 只收產品能力）。因此本 change 的 spec delta 只有 `dashboard-ui` 一條。

## Impact

- `src/main.ts`：標籤草稿表（新增 module-level state）＋ `onInput`／`toggleExpand`／`onFocusOut`／`addTagToTask`／`addCatalogTag`／`managePanelMarkup`／任務輸入框 render 七處接線
- `src/lib/`：草稿保留／清除的純判斷（可單元測試，不碰 DOM）
- `scripts/backup.ts`：`main()` 拆出 `runBackup(deps)`，行為不變
- `tests/`：新增草稿邏輯測試；`tests/backup.test.ts` 新增主流程鐵律測試
- `PROJECT.md §7`：D12、D13 記帳更新
- 不動 `supabase/migrations/**`、不動 `n8n/workflows/**`、不動 L4 runtime（`SKILL.md`／`cron`／`SOUL.md` 皆不涉）
