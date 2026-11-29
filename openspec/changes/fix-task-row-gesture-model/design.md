## Context

任務行有兩個 `<button data-action>` 控制：`.check`（`toggle-done`）與 `.pin`（`toggle-pin`），另外整行 `.task-row` 本身可展開／收起。現時的事件模型是：

- `onPointerDown`（`pointerdown`）**即刻執行**動作：`commitFocusedField()` → `preventDefault()` → `runAction()`／`toggleTaskTag()`／`toggleExpand()`，並用 `suppressedClick` 記住該元素，令其後的 `click` 被忽略。
- `onClick` 只服務鍵盤啟用（Enter／Space）。
- 任何寫入樂觀更新 → `store` 變更 → `scheduleRender` → `render()` 用 `app.innerHTML = …` 整塊重建。

實測（CDP 真實觸控事件，2026-11-29）證明這個模型在觸控下有系統性缺陷：**一次手勢執行兩次動作**。原因是 `pointerdown` 已令 DOM 重建，放開時的 `click` 落在重建後的新節點，`suppressedClick` 的 identity 比對必然失敗。

| 控制 | `pointerdown` 模式實測 | 改 `click` 後 |
|---|---|---|
| 📌 置頂 | `acts=2`：切換 `t2`，`click` 落在滑入的 `t1` → 切換兩項，列表最終看似冇變 | `acts=1` |
| 勾選完成 | 同結構 → 切換兩項 | `acts=1` |
| 任務行展開 | `acts=2`：展開即收起 | `acts=1` |
| 管理標籤 | `acts=2`：面板開即關 | `acts=1` |
| tag chip | `acts=2`：亮即熄 | `acts=1` |
| 列表捲動 | 捲動正常，但同時 `EXPAND r4` | `acts=0` |

**未受影響者**：刪除任務與「移除使用中 tag」走 `<dialog>`，`dialogEl.open` 防重入；新增任務靠 `addingTask`。桌面滑鼠路徑亦不重現（DOM 已被換，`click` 不派往新元素）——所以症狀一直只在手機出現。

測試環境是 `vitest` + `environment: 'node'`，**冇 jsdom／happy-dom**，加 DOM 測試等於引入新依賴（違反零新依賴約束）。可測邏輯一律抽去 `src/lib/`；DOM 接線由 Dickson 在手機與桌面手動驗，另加 CSS 的文字層回歸守衛。

## Goals / Non-Goals

**Goals:**

- 一次手勢只影響一個任務；捲動手勢完全不觸發任務動作。
- 同一控制 in-flight 期間不產生第二次寫入，且標示不可操作不會令 focused 元素失焦。
- `opacity` 淡化只作用於圖示內容，`outline` 永不參與乘法；兩種控制的 focus 指示一致。

**Non-Goals:**

- 不做焦點保全（Dickson 2026-11-29 明確表示只用滑鼠／觸控）。
- 不改 `WRITE_TIMEOUT_MS`、不改 tag usage 重算、不改 `.task-title`／`.task-meta` 淡化（用 `color`）。
- 不改「切換後即時重排」——「切換完再 tap 同一位置會撳到滑入嘅行」屬已知限制。
- 不碰 `supabase/`、不碰 n8n。

## Decisions

### D1 — 動作入口由 `pointerdown` 改為 `click`（核心決定）

`onPointerDown` 只保留兩件事：`composing = false` + `flushCompositionRender()`（IME 清理）、`commitFocusedField()`（把焦點欄位的值落實）。動作一律搬到 `onClick`。`suppressedClick` 整個機制刪除。

- **為何這樣能同時修兩個 bug**：`pointerdown` 不再改動 DOM，所以按住期間列表穩定，tap 目標恆定；而瀏覽器對「構成捲動的手勢」不會派 `click`，所以 scroll 不會觸發動作。這兩件事都是瀏覽器原生語義，不是我們自己判斷「移動距離是否超過門檻」——後者需要自訂門檻、會誤判。
- **否決的方案：保留 `pointerdown` 執行，只補擋 trailing click** —— 需要把 `suppressedClick` 由 identity 比對改為「下一次 click 一律吞掉」+ 超時清理，仍要靠自訂 flag 追蹤；而且按住期間列表依然會換走（視覺怪感保留）。改為 `click` 是更少狀態、更少邊界情況。
- **否決的方案：`pointerdown` 記錄起始座標，`pointerup` 判斷移動距離** —— 等於自己重寫瀏覽器的 tap／scroll 判定，門檻值必然有爭議。
- **代價**：按住到放開之間（一般 50–150ms）不會有樂觀更新，切換在放開時才發生。

### D2 — 移除 `pointerdown` 的 `preventDefault()`

原意是「避免 render 中途搶焦點」，動作搬到 `click` 後再無作用。保留它只會令「`pointerdown` → `click`」多一層跨瀏覽器（特別是 iOS Safari）不確定性；移除後行為完全依賴標準 `click`。

- 副作用：按住任務行拖動時可能選中行內文字。本 change 不處理（可用 CSS `user-select` 再修，但要另開決定）。
- 副作用：滑鼠點擊會令按鈕取得焦點，之後 render 會失去焦點 —— 因為已決定不做焦點保全，可接受。

### D3 — 用 `aria-disabled="true"` 而非 `disabled` 表達 in-flight

一個 focused `<button>` 一旦被設 `disabled`，瀏覽器會即刻把焦點移去 `body`。所以：

- 新增 `src/lib/toggleGuard.ts`：`createToggleGuard()` → `{ begin(key), end(key), isBusy(key) }`，key = `toggleKey(taskId, action)` = `${taskId}:${action}`。同一 key in-flight 時 `begin` 回 `false`，呼叫方直接 `return`。
- 控制元素在 in-flight 時由 `setToggleBusy(taskId, action, busy)` 加／除 `aria-disabled="true"` 與 `data-busy`，**不動** `disabled`。
- 不用既有 `setActionBusy`（它設 `btn.disabled`）—— 該函式只服務 `add-task` 這種不需要保留焦點的按鈕。
- **否決的方案：per-task 寫入隊列** —— 需要定義「第一次失敗 rollback 之後第二次寫咩值」，屬新契約、改動面大；`aria-disabled` + guard 令第二次意圖根本不存在。

### D4 — 淡化搬到內層 `<span aria-hidden="true">`

`.pin` markup 改為 `<button class="pin …"><span class="pin-glyph" aria-hidden="true">📌</span></button>`。所有 `opacity` 規則改為作用於 `.pin-glyph`；`.pin` 本身 `opacity: 1`，只保留底色／邊框 cue。`outline` 留在 button。

- 為何 `aria-hidden`：emoji 的語義由 button 的 `aria-label="置頂"` 表達，避免 screen reader 讀「pushpin」。
- 可刪走的補救規則：`.pin:focus-visible` 內的 `opacity: 1`（保留 outline 兩行）、`.task-row.done .pin.pinned:focus-visible`、`.task-row.done .pin:focus-visible`。
- `filter: brightness(0.92)`（hover 加深）同樣搬到 `.pin-glyph`，語義一致：只改圖示。

### D5 — `.check` focus 指示與 `.pin` 完全一致

新增 `.check:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`。`.check` 現時沒有淡化（用背景色／勾號表達完成），只需加指示，不改結構。

### D6 — CSS 回歸守衛用「讀 index.html 文字」的 node 測試

因為冇 jsdom，`tests/markup.test.ts` 用 `fs.readFileSync` 讀 `index.html`，斷言：

1. `.pin` 的 HTML 內含 `<span class="pin-glyph" aria-hidden="true">`；
2. 所有 `opacity` 宣告的 selector 不以 `.pin` 級選擇器結尾（淡化只能落在 `.pin-glyph`）——防止有人日後把淡化搬返 button；
3. `.check:focus-visible` 與 `.pin:focus-visible` 的 `outline` 三項宣告字面相同。

這是**形狀守衛**而非行為測試，明確寫在測試檔頂部註解，避免日後有人誤以為它證明視覺正確。

### D7 — 按下時鎖定目標（press-time target locking）

`pointerdown` 除了 `commitFocusedField()`，還會把當次手勢解析出的目標存入 `pendingGesture = { actionEl, tagEl, rowEl }`（按下位置無目標時存 `{null,null,null}`，令「按住空白再放開喺按鈕上」不會觸發動作）。`onClick` 依 `event.detail` 分辨來源：

- `detail === 0`（鍵盤 Enter／Space 產生的 click）→ 由 event target 現場解析，與 D1 相同。
- `detail > 0`（指標產生）→ 使用 `pendingGesture` 派發，不理 click 自身的 target；派發後清空，`pointercancel` 亦清空。

**為何需要**：D1 之後，`pointerdown` 仍會 `commitFocusedField()`。若使用者正在編輯某任務的 `due_date`（dirty、未 blur）就 tap 📌，commit 會觸發 `scheduleRender`（`queueMicrotask`，毫秒內）令列表重排；放開時的 `click` 就會落在新位置的那一行。鎖定目標令「動作永遠施加於你按下的那一行」成為結構保證，而非依賴時序巧合。

**為何成本低**：`runAction`／`toggleTaskTag`／`toggleExpand` 三個函式只讀 `el.dataset`，而 `dataset` 在節點被 `innerHTML` 換走後仍然可讀 —— 所以可以保存 element reference，不必把 `runAction` 重構成 descriptor 物件。`setToggleBusy` 與 markup 路徑用的是 `querySelector` 取當前節點，不受影響。

**否決的方案：以 taskId + action 字串重新查詢** —— 要在 click 時重建 selector，且當行已被重排／移除時仍需 fallback；保存 reference 更直接。

## Risks / Trade-offs

- **[跨瀏覽器差異]** → Dickson 明確表示不使用 Apple 裝置（2026-11-29），iOS Safari 不在支援範圍。已驗證的環境是 Chrome（桌面 + 觸控模擬）；其他 Chromium 系（Edge）假定一致。若日後加入 Safari／Firefox，需要重跑「一次 tap = 一次動作」驗證。
- **[按住期間沒有即時回饋]** → 50–150ms；與一般 App 一致，風險接受。
- **[移除 `preventDefault` 後按住拖動可能選中文字]** → 視覺小瑕疵，不影響功能；如需處理另開 change。
- **[`aria-disabled` 不會阻止 click]** → 靠 `toggleGuard.begin()` 回 `false` 提早 return；若日後有人只加 `aria-disabled` 而漏 guard，連撳問題會復發但畫面看似正常。緩解：guard 有單元測試，spec 亦寫明兩者並用。
- **[`aria-disabled` 期間的視覺淡化可能被誤認為功能停用]** → 只在 in-flight（正常 <300ms）出現；失敗／成功都一定 `end()`。風險接受。
- **[內層 span 令 selector specificity 全部降一級]** → 需逐條核對 `done × pinned × hover × focus` 四維組合；規則數淨減少（刪 3 加 1）。
- **[`tests/markup.test.ts` 對 index.html 措辭敏感]** → 任何人重整 CSS 格式都可能令字面比對失敗。緩解：斷言用寬鬆 regex（容許空白與換行），並在註解列出它守的是「淡化唔可以落喺 button」。

## Migration Plan

無資料遷移。純前端改動，`npm run build` → push `main` → GitHub Pages 自動部署。回退方式：`git revert` 單一 commit（無 schema、無資料副作用）。

## Open Questions

（無 —— 行為決策已於 Gate 1 前由 Dickson 定案：動作改 `click` 執行、保留連撳保護、`.check` 統一指示、不做焦點保全。）
