## Why

1. 任務列表頂部「新增任務」輸入框（`new-task-input`）與展開區「＋ 新增」標籤輸入框（`new-tag-input`）取得焦點後，點擊畫面上任何任務行或按鈕都**不會**令焦點離開 —— `onPointerDown`（`src/main.ts:1103-1120`）對所有非空白手勢 `event.preventDefault()`，原意是保護 tag 草稿；但草稿自 `preserve-tag-draft-and-backup-rule` 起已由 `tagDrafts` Map 保存，該理由已過時。結果是使用者點完其他位置再打字，文字仍然進入舊輸入框。
2. 資料層與排序規則都支援 `status='park'`（三態之一），但 UI 從來沒有入口；`dashboard-ui` spec 自己寫明「要改回 `park` 須經其他途徑」，等於承認缺口。使用者打開任務後無法把任務設為暫緩。

## What Changes

- 收窄 `onPointerDown` 的 `preventDefault()`：兩個輸入框在點擊其他任務行／按鈕／另一個輸入框時正常失焦
- 失焦引起的重繪不得令該次點擊落空（保留 D10 建立的「按住期間零 render」不變式）
- 標籤輸入框失焦時照樣收起該行；已輸入未提交的文字按既有草稿機制保留
- 任務展開區新增「暫緩」切換按鈕，於 `status` 的 `todo` ↔ `park` 之間切換；`done` 任務不提供此控制
- 無 DB migration、無新依賴、無 API 契約改變

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `dashboard-ui`: 新增兩條 requirement —— ①輸入框的失焦行為（現時只有「打開時自動取得焦點」，沒有「何時失去焦點」）；②任務展開區的暫緩切換控制（現時只有排序規則與 badge 顯示，沒有設定入口）

## Impact

- `src/main.ts`：`onPointerDown`、`onFocusOut`、`taskDetailMarkup`、新增 `togglePark`
- `openspec/specs/dashboard-ui/spec.md`：經本 change 的 delta 更新（不手改）
- 測試：`tests/`（預期新增純邏輯或 markup 守衛測試）
- 不受影響：`events`／`cycle_days` 資料層、n8n workflow、migrations、部署設定
