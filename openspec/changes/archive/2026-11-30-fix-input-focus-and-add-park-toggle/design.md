## Context

### 現時機制（T1 事實，已核 code）

- `onPointerDown`（`src/main.ts:1103-1120`）對**任何非空白手勢**呼叫 `event.preventDefault()`，註解寫明目的是「擋 mousedown 轉焦點（保住 tag 輸入框草稿）」。副作用是兩個輸入框（`new-task-input`、`new-tag-input`）在任何指標點擊下都不會失焦。
- 草稿保護已由 `preserve-tag-draft-and-backup-rule` 改用 `tagDrafts` Map（`src/lib/tagDraft.ts`）＋ `captureDrafts`／`restoreDrafts`，**不再依賴輸入框保持焦點**。
- `onFocusOut`（`src/main.ts:1162-1190`）對 `new-tag-input` 會設 `tagInputTaskId = null` 並 `scheduleRender()`；對 `new-task-input` 冇任何處理（field 分支直接 return），只保留 value。
- `commitFocusedField()` 只在 `onClick` 內呼叫（`src/main.ts:1143,1156`），設計前提是「pointerdown 期間零 render」（D10 建立的 v4 手勢模型）。
- `status` 已列入 API patch 白名單（`src/lib/api.ts:241`），DB CHECK 允許 `todo`／`done`／`park`；`dashboard-ui` spec 已有排序規則與「暫緩」badge，但冇設定入口。

### 約束

- 目標環境：Chromium（桌面 + Android Chrome）。不需兼容 Safari／Firefox。
- 零新依賴；`.ai/` 為 gitignored。
- D10 的不變式必須保留：**由 pointerdown 到 click 派發期間，被點擊元素的 DOM 節點不得被重繪替換**，否則 click 會落空或被派到錯誤元素。

## Decisions

### D1 — 移除 `preventDefault`，改為「延後重繪至 click 之後」

不再靠 `preventDefault` 阻止焦點轉移。改為在 pointerdown 到 click 之間抑制重繪：

1. `onPointerDown` 移除 `event.preventDefault()`，其餘邏輯不變（仍鎖定 `pendingGesture`、仍清 `composing`）。
2. 當 `onPointerDown` 鎖定了非空白手勢（即將有 click），設 `suppressRenderUntilClick = true`。
3. `scheduleRender()` 檢查該 flag：為真時只記 `renderDeferred = true`，不執行重繪。
4. `onClick` 所有出口（包括 early return）之後、以及 `pointercancel` handler 內，清 flag 並在有需要時 flush 一次重繪。

理由：這樣 `onFocusOut` 引起的重繪（tag 輸入框收起）同 `commitField` 引起的 store 更新都不會喺 click 之前替換節點，D10 不變式保留；同時焦點可以正常轉移。

**為何不由 `onFocusOut` 單獨延後**：`commitField` 亦會在 blur 時觸發 store 更新 → `scheduleRender`；只延後 tag 輸入框那一條仍會由 field commit 引起重繪。統一喺 `scheduleRender` 層攔截才能覆蓋全部路徑。

**為何不再需要 `commitFocusedField()` 的雙重保護**：新流程下 blur 先於 click 發生，`onFocusOut` 的 `commitField` 已落實 dirty 值；`onClick` 的 `commitFocusedField()` 讀 `document.activeElement` 時已不是該欄位 → no-op。需保留該呼叫作鍵盤路徑（`event.detail === 0`）的入口。

### D2 — 暫緩切換沿用既有 toggle 模式

- 新增純函數 `parkPatch(task: Pick<TaskRow,'status'>): Pick<TaskRow,'status'>`（放 `src/lib/taskQuery.ts`，同 `pinPatch` 並排）：
  - `status === 'park'` → `{ status: 'todo' }`
  - 其餘（`todo`）→ `{ status: 'park' }`
  - `done` 不應傳入；函數層面回傳 `{ status: 'park' }` 會造成 done→park，所以 UI 層必須排除 done
- `main.ts` 新增 `togglePark(taskId)`，結構照 `togglePin`：讀 snapshot → `toggleGuard.begin(toggleKey(taskId,'toggle-park'))` → `setToggleBusy` → `runOptimistic(taskId, parkPatch(task))` → `finally` 收尾。
- `taskDetailMarkup`：`status !== 'done'` 時輸出一個 `data-action="toggle-park"` 按鈕，`aria-label` 恆定為「暫緩」，`aria-pressed` 反映 `status === 'park'`，可見文字為「暫緩」／「取消暫緩」。
- **位置（Dickson 已確認）**：放展開區最底的 `detail-actions` 一列，**左邊「暫緩」、右邊「刪除任務」**；`.detail-actions` **維持 `justify-content: flex-end`**，暫緩按鈕加 `.park-toggle { margin-right: auto; }`。這樣 `done` 任務冇暫緩按鈕時，「刪除任務」仍然靠右，不會跳位。
- `runAction` 加 `case 'toggle-park'`。

### D3 — 測試策略

- 純邏輯（`tests/taskQuery.test.ts`）：`parkPatch` 的 todo→park、park→todo；`Object.keys(result)` 必須只有 `['status']`（防日後多加欄位）。
- markup（`tests/markup.test.ts`）：`todo`／`park` 任務含 `data-action="toggle-park"`；`done` 任務不含。
- 焦點行為（失焦、click 不落空）屬 DOM 行為，unit test 測不到，列入 `tasks.md` 的實機驗收項。

### D4 — 任務行禁止拖動選字（Dickson 明確要求）

移除 `preventDefault` 後，按住任務行拖動會選中文字。Dickson 明確表示**唔想發生**，所以加：

```css
.task-main {
  user-select: none;
  -webkit-user-select: none;
}
```

- 只作用於 `.task-main`（標題、meta、完成／置頂按鈕）；`.task-detail` 內的 input／textarea／tag chip 不受影響，仍然可選
- **代價**：任務標題唔可以用拖動選取複製。展開區的「標題」輸入框仍可選取，係替代路徑
- 必須在批 2（移除 `preventDefault`）同一批或之後落地，否則會有一段時間可以選字

## Risks / Trade-offs

| 風險 | 影響 | 緩解 |
|---|---|---|
| 移除 `preventDefault` 後，按住任務行拖動可能選中文字（原本被擋） | 輕微視覺干擾 | **已由 D4 處理**：`.task-main { user-select: none }`，同批 2 一齊落地；代價係標題唔可拖動選取複製（展開區標題輸入框仍可選） |
| `suppressRenderUntilClick` 若漏清（既冇 click 亦冇 pointercancel） | 畫面停止更新直到下次 pointerdown | `onClick` 全部出口 + `pointercancel` 都清；再加一個 `pointerup` 之後的保險 flush（只清 flag，不重繪，重繪留待 click） |
| 延後重繪令 tag 輸入框收起延遲約 一帧 | 幾乎不可察覺 | 接受；收起的視覺結果不變 |
| `done` 任務若誤觸 `parkPatch` | 會出現 `done` + `park` 不一致狀態 | UI 層不輸出按鈕（`status !== 'done'`）；`parkPatch` 簽名用 `Pick<TaskRow,'status'>`，型別擋不到 `done`，另有 markup 測試守住 |
| 樂觀更新與 realtime echo 競爭（park 寫入後 echo 回來） | 短暫閃動 | 沿用既有 `runOptimistic` + `withPendingWrite` 機制，不另寫一套 |
