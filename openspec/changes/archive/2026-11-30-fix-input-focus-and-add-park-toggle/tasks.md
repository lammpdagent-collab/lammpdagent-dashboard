# Tasks: fix-input-focus-and-add-park-toggle

## 1. 暫緩純邏輯（`src/lib/taskQuery.ts` + 測試）

- [x] 1.1 新增 `parkPatch(task: Pick<TaskRow,'status'>): Pick<TaskRow,'status'>`：`status === 'park'` → `{ status: 'todo' }`，其餘 → `{ status: 'park' }`；只回傳一個 key
- [x] 1.2 `tests/taskQuery.test.ts`：todo→park、park→todo；`Object.keys(result)` 必須等於 `['status']`（防日後多加欄位）

## 2. 焦點修法（`src/main.ts`）

- [x] 2.1 `onPointerDown`：移除 `event.preventDefault()`；其餘（`pendingGesture` 鎖定、`composing = false`）不變
- [x] 2.2 新增 `suppressRenderUntilClick`／`renderDeferred` 兩個 module-level flag；`scheduleRender()` 喺 flag 為真時只記 `renderDeferred = true`、不重繪
- [x] 2.3 `onPointerDown` 鎖定非空白手勢時設 flag；`onClick` 全部出口（含 early return）＋ `pointercancel` 清 flag 並按 `renderDeferred` flush；另加 `pointerup` 保險清 flag（唔 flush）
- [x] 2.4 確認 `commitFocusedField()` 仍保留喺 `onClick`：鍵盤路徑（`event.detail === 0`）靠它落實 dirty 值；指標路徑下 `onFocusOut` 已 commit，該呼叫應為 no-op（不得雙重寫入）

## 3. 暫緩按鈕接線（`src/main.ts`）

- [x] 3.1 新增 `togglePark(taskId)`，結構照 `togglePin`：snapshot → `toggleGuard.begin(toggleKey(taskId,'toggle-park'))` → `setToggleBusy` → `runOptimistic(taskId, parkPatch(task))` → `finally`
- [x] 3.2 `taskDetailMarkup`：`status !== 'done'` 時喺 `detail-actions` 輸出 `data-action="toggle-park"` 按鈕（置左），「刪除任務」維持右；`aria-label` 恆定「暫緩」、`aria-pressed` 反映 `status === 'park'`、可見文字「暫緩」／「取消暫緩」；`.detail-actions` **維持 `flex-end`**，按鈕加 class `park-toggle` 並喺 CSS 設 `.park-toggle { margin-right: auto; }`
- [x] 3.3 `runAction` 加 `case 'toggle-park'`
- [x] 3.4 `tests/markup.test.ts`：`todo`／`park` 任務含 `data-action="toggle-park"`；`done` 任務不含

- [x] 3.6 CSS：`index.html` 加 `.task-main { user-select: none; -webkit-user-select: none; }`（禁止按住任務行拖動選字）；確認 `.task-detail` 內 input／textarea 仍可選

## 4. 實機驗收（Dickson 手動，保持未勾直到驗完）

- [x] 4.1 新增任務輸入框打「abc」→ 點另一任務行 → 焦點離開、該行照常展開、輸入框仍有「abc」
- [x] 4.2 新增任務輸入框有焦點時點「管理標籤」→ 面板照常打開、焦點已離開
- [x] 4.3 標籤輸入框打「abc」→ 點另一任務行 → 輸入框收起；返回原任務撳「＋ 新增」→ 見到「abc」
- [x] 4.4 點頁面空白處 → 兩個輸入框都正常失焦（與現狀一致）
- [x] 4.5 打開一個 todo 任務 → 撳「暫緩」→ 行上出現「暫緩」badge，任務排喺所有**非 pinned** 的 todo 之前（pinned 任務仍然在最前）
- [x] 4.6 再撳一次「暫緩」→ badge 消失、按 priority 重新定位
- [x] 4.7 打開一個已完成任務 → 展開區冇「暫緩」按鈕

## 5. 驗證與收工

- [x] 5.1 `npm run typecheck`、`npm test`、`npm run build`、`npm run docs:check` 全綠
- [x] 5.2 `openspec validate "fix-input-focus-and-add-park-toggle" --strict` 通過
- [x] 5.3 `PROJECT.md` 記錄（若新增文件債）
- [x] 5.4 `openspec archive "fix-input-focus-and-add-park-toggle" -y`；檢查 `openspec/specs/dashboard-ui/spec.md` 的 Purpose 冇被改成 TBD
