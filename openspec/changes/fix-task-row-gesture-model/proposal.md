## Why

Phase 2 交付的任務行與面板控制留下三類實際問題，其中兩類是 Dickson 2026-11-29 在手機實測發現、並由 Hermes 用真實觸控事件（CDP `Input.dispatchTouchEvent`）重現的：

1. **同一個根因，令幾乎所有觸控操作執行兩次** —— 動作在 `pointerdown` 執行 → 樂觀更新 → `render()` 即時重建 DOM；放開時瀏覽器照樣派 `click`，而現有防重機制（`suppressedClick`）比對的是「是否同一粒掣」，重建後 identity 必然不同 → 動作再執行一次。Dickson 2026-11-29 在手機上報出多個症狀，Hermes 用 CDP 真實觸控事件（`Input.dispatchTouchEvent`）逐個重現，證實全部同源：

   | 控制 | 一下 tap 的實際結果（`pointerdown` 模式實測） | 改為 `click` 後 |
   |---|---|---|
   | 📌 置頂 | `acts=2`：先切換 `t2`，`click` 落在滑入該位置的 `t1` → **切換兩個任務**，列表最終看似冇變 | `acts=1`，只切換 `t2` |
   | 勾選完成 | 同結構（同一行的兩個控制） → 切換兩項 | `acts=1` |
   | 任務行展開 | `acts=2`：展開後立即收起 → 手機上似「撳都冇反應」 | `acts=1`，正常展開 |
   | 管理標籤 | `acts=2`：`open=true` 然後 `false` → **面板閃一下消失** | `acts=1`，保持打開 |
   | tag chip | `acts=2`：`on=true` 然後 `false` → **亮完即熄** | `acts=1`，保持亮 |
   | 列表捲動 | 手指掃動 180px，列表捲動正常但同時 `EXPAND r4` | `acts=0`，不觸發任何動作 |

   **例外（未受影響，靠既有防重入）**：刪除任務與「移除使用中 tag」走 `<dialog>`，`dialogEl.open` 會擋第二次；新增任務靠 `addingTask` flag。桌面滑鼠路徑不會重現（DOM 已換，`click` 不派往新元素），所以這些症狀一直只在手機出現。

   因為五個症狀同一根因，本 change **只修事件模型，不逐個控制打補丁**。
3. **`opacity` 淡化連 focus ring 一齊乘** —— `.pin` 用 `opacity` 表達淡化，而 `opacity` 是 group opacity，會連 `outline` 一齊乘；`forced-colors` 模式只覆寫顏色、不覆寫 `opacity`，最需要 focus ring 的使用者受害最大。現時靠逐個狀態補 `.task-row.done .pin:focus-visible { opacity: 1 }` 打救，每新增一個淡化狀態就要補一條。另外 `.check` 完全沒有自己的 focus 指示，只靠瀏覽器預設。

D10／D11 原本的記載把第 1 項寫成「UI 最終收斂，但可能同最後一次意圖相反」——**與實測不符**：手機是切換兩個不同的任務，不是同一任務的兩次寫入。本 change 同時更正該記錄。

## What Changes

- **動作改在 `click` 執行（核心，一個修法覆蓋全部症狀）**：`pointerdown` 不再執行任何動作（`[data-action]`、`[data-tag]`、任務行展開全部包括在內），只保留「落實焦點欄位」與「清理 IME 組字狀態」。因此一次觸控手勢只會產生一次動作，按住期間 DOM 不變（列表不重排、面板不閃、chip 不熄），捲動手勢亦不觸發動作（瀏覽器不會為捲動產生 `click`）。同時移除 `suppressedClick` 整段防重邏輯（不再有需要抑制的 trailing click）。
- **移除 `pointerdown` 的 `preventDefault()`**：它原本是為了「避免 render 中途搶焦點」與「避免按鈕取得焦點」，改在 `click` 執行後再無作用；保留它只會令「`pointerdown` → `click`」多一層跨瀏覽器（特別是 iOS Safari）不確定性。副作用：按住任務行拖動可能選中行內文字，本 change 不處理。
- **同一控制連續切換收斂**：一次寫入未完成期間，同一任務同一控制不再產生第二次寫入；控制以 `aria-disabled="true"` 標示（**不用** `disabled`，因為 `disabled` 會令 focused 元素即時失焦）。
- **淡化結構搬到內層元素**：`.pin` 的 `opacity` 淡化搬到內層 `<span class="pin-glyph" aria-hidden="true">`，按鈕本身恆為 `opacity: 1`，`outline` 永不參與乘法；刪走 3 條逐狀態補救規則。
- **`.check` 加上與 `.pin` 一致的 focus 指示**：`outline: 2px solid var(--accent); outline-offset: 2px`。
- **清文件債**：總覽補 `is_owner()`（D3）與 Phase 2 完成標記（D4）；`PROJECT.md §7` 更新 D5、更正 D10 描述並標明剩餘兩項保留現狀、D11 標已修。

**非目標（明確不做）**

- **不做焦點保全**：Dickson 2026-11-29 明確表示只用滑鼠／觸控，切換後焦點在哪處對他無影響，本 change 不投資鍵盤焦點還原。
- 不改 `WRITE_TIMEOUT_MS = 20_000`（N2 既有行為；改數值是獨立權衡）。
- 不改 tag usage 重算（`src/lib/realtime.ts` 已有 500ms debounce）。
- 不改「切換後立即重排」：列表仍然即時重排，因此「切換完再 tap 同一位置會撳到滑入嘅行」屬已知限制，與 Trello 等工具同款。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `dashboard-ui`：新增三條 requirement ——
  - 一次手勢只影響一個任務，捲動手勢不觸發任何任務動作（按住期間列表不重排）
  - 同一控制連續切換的最終狀態確定（in-flight 期間不再寫入）
  - focus 指示不受淡化影響，且完成與置頂兩種控制使用同一指示

## Impact

- `src/main.ts`：`onPointerDown`（只保留 commit + IME 清理）、`onClick`（成為唯一動作入口）、刪 `suppressedClick`、`toggleDone`／`togglePin` 加 in-flight guard、新增 `setToggleBusy`
- `src/lib/toggleGuard.ts`（新檔，純邏輯，可單元測試）
- `index.html`：`.pin` markup 加內層 `<span aria-hidden>`、`.pin` CSS 規則組、`.check:focus-visible`、`[aria-disabled='true']` 外觀
- `tests/`：新增 `toggleGuard.test.ts`、`markup.test.ts`
- 不動 `supabase/migrations/**`、不動 `n8n/workflows/**`、不動資料層 grant
- 文件：`Documents/Agent/projects/Personal Command Center - Dashboard 開發總覽 v0.4.md`（repo 外，T5）、`PROJECT.md`（T3）
