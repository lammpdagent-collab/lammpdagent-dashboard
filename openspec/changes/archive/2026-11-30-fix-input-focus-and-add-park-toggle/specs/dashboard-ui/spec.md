## ADDED Requirements

### Requirement: 輸入框在指標點擊其他互動物件時失去焦點

任務列表頂部的「新增任務」輸入框與任務展開區的「＋ 新增」標籤輸入框取得焦點後，使用者以指標點擊任何其他互動物件（另一任務行、任何按鈕、另一個輸入框）時，該輸入框 SHALL 失去焦點。

失焦不得令該次點擊失效：由焦點轉移引起的重繪 MUST NOT 令被點擊元素的動作落空或被派發到錯誤元素。

標籤輸入框失焦時 SHALL 收起該行輸入框；已輸入但未提交的文字 SHALL 按既有草稿機制保留，再次打開同一輸入框時回填。

以鍵盤（Tab／Shift+Tab）轉移焦點的行為不變。

#### Scenario: 點擊另一任務行後焦點離開新增任務輸入框

- **WHEN** 使用者在「新增任務」輸入框輸入了文字但未提交，然後以指標點擊另一個任務行
- **THEN** 該輸入框失去焦點（`document.activeElement` 不再是它）
- **AND** 被點擊的任務行照常展開或收起
- **AND** 已輸入的文字仍然保留在輸入框內

#### Scenario: 點擊按鈕後焦點離開輸入框且按鈕動作生效

- **WHEN** 「新增任務」輸入框取得焦點時，使用者以指標點擊「管理標籤」按鈕
- **THEN** 輸入框失去焦點
- **AND** 標籤管理面板照常打開（該次點擊沒有被吞掉）

#### Scenario: 標籤輸入框失焦後收起並保留草稿

- **WHEN** 使用者在任務展開區的標籤輸入框輸入了「abc」但未按 Enter，然後以指標點擊另一任務行
- **THEN** 標籤輸入框收起，焦點離開
- **AND** 再次打開原任務的「＋ 新增」時，輸入框顯示「abc」

#### Scenario: 點擊空白處行為不變

- **WHEN** 輸入框取得焦點時，使用者點擊頁面空白處
- **THEN** 輸入框失去焦點（與現行行為一致）

### Requirement: 任務展開區提供暫緩切換控制

任務展開區 SHALL 提供一個「暫緩」切換控制，讓使用者於 `status='todo'` 與 `status='park'` 之間切換。

- 任務為 `todo` 時，撳一下 SHALL 把 `status` 設為 `park`
- 任務為 `park` 時，撳一下 SHALL 把 `status` 設為 `todo`
- `status='done'` 的任務 SHALL NOT 提供此控制（完成／取消完成仍由既有的完成控制處理）
- 該控制 SHALL 只改 `status`，不得改動 `pinned`、`priority`、`due_date`、`category`、`tags`、`notes`
- 控制的 `aria-label` SHALL 恆定為「暫緩」，當前是否暫緩由 `aria-pressed` 反映
- 切換採樂觀更新；寫入失敗時狀態還原並顯示「⚠️ 儲存失敗，已還原」toast（沿用既有機制）

#### Scenario: 把待辦任務設為暫緩

- **WHEN** 使用者打開一個 `status='todo'` 的任務，撳一下「暫緩」
- **THEN** 該任務 `status` 寫入 `park`
- **AND** 任務行顯示「暫緩」badge，並按 `pinned → park → priority → due_date → created_at` 重新定位（`park` 排喺所有**非 pinned** 的 `todo` 之前）
- **AND** 按鈕的 `aria-pressed` 變為 `true`

#### Scenario: 取消暫緩

- **WHEN** 使用者打開一個 `status='park'` 的任務，撳一下「暫緩」
- **THEN** 該任務 `status` 寫入 `todo`
- **AND** 「暫緩」badge 消失，任務按 `pinned → priority → due_date → created_at` 重新定位
- **AND** 按鈕的 `aria-pressed` 變為 `false`

#### Scenario: 已完成任務沒有暫緩控制

- **WHEN** 使用者打開一個 `status='done'` 的任務
- **THEN** 展開區不出現「暫緩」控制（或該控制不可操作）

#### Scenario: 寫入失敗時還原

- **WHEN** 使用者撳「暫緩」而寫入失敗
- **THEN** 任務 `status` 還原為切換前的值
- **AND** 顯示「⚠️ 儲存失敗，已還原」toast

### Requirement: 任務行拖動不選取文字

任務行的標題、meta 與控制項（即 `.task-main` 範圍）SHALL NOT 可被指標拖動選取。任務展開區內的輸入框、筆記文字區與 tag chip 不受此限制，仍可正常選取。

此限制不得改變既有手勢行為：按住期間畫面仍然不變，動作仍只在 `click` 時執行。

#### Scenario: 按住任務行拖動不會選中標題

- **WHEN** 使用者按住某任務行的標題並拖動數十像素
- **THEN** 任務標題文字不會被選取
- **AND** 該手勢不觸發任何介面動作（沿用「一次手勢只觸發一次動作」）

#### Scenario: 展開區的文字仍可選取

- **WHEN** 使用者在任務展開區的「標題」輸入框或「筆記」文字區內拖動選取文字
- **THEN** 文字正常被選取（不受本 requirement 限制）
