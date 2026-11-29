## ADDED Requirements

### Requirement: 一次手勢只觸發一次動作，捲動手勢不觸發動作

系統 SHALL 只在 `click`（指標放開、且該手勢沒有構成捲動）時執行介面上的動作，包括任務行的展開／收起、標記完成、置頂切換、tag 切換、刪除，以及「管理標籤」面板開關。`pointerdown` SHALL NOT 執行任何介面動作。因此按住任何控制期間，畫面 SHALL NOT 改變（不重排、不展開、不開關面板、不切換 tag）；在任務列表上的捲動手勢 SHALL NOT 觸發任何動作。

#### Scenario: 觸控捲動不展開任務

- **WHEN** 使用者在任務列表上以手指向下或向上拖動以捲動頁面
- **THEN** 列表正常捲動，沒有任何任務被展開、收起或切換

#### Scenario: 一次點擊只影響按下的那一行

- **WHEN** 使用者 tap 某任務的置頂控制，令該任務移到列表較前位置
- **THEN** 只有該任務的 `pinned` 改變；滑入該位置的其他任務不受影響

#### Scenario: 按住期間畫面不變

- **WHEN** 使用者按住某任務的置頂控制、完成控制、或任務行本身但尚未放開
- **THEN** 任務位置、`pinned`、`status`、展開狀態全部不變

#### Scenario: 管理標籤面板一次點擊保持打開

- **WHEN** 使用者 tap「管理標籤」按鈕一次
- **THEN** 面板打開並保持打開，不會閃一下即消失

#### Scenario: tag chip 一次點擊保持選取

- **WHEN** 使用者 tap 一個未選取的 tag chip 一次
- **THEN** 該 tag 變為已選取並保持選取，不會亮一下即熄

#### Scenario: 鍵盤路徑維持正常

- **WHEN** 使用者以 Tab 聚焦控制後按 Enter 或 Space
- **THEN** 對應動作照常執行（鍵盤啟用同樣經 `click`）

#### Scenario: 原本有兩步確認的動作仍然安全

- **WHEN** 使用者 tap「刪除任務」或「移除使用中標籤」
- **THEN** 只會開啟一次確認對話框，必須在對話框確認後才寫入

### Requirement: 同一控制連續切換的最終狀態確定

系統 SHALL 保證同一任務的同一控制在一次寫入未完成期間（in-flight）不產生第二次寫入。該控制在此期間 SHALL 以 `aria-disabled="true"` 標示不可再操作，`aria-pressed` 仍反映畫面目前狀態；系統 SHALL NOT 以 `disabled` 屬性表達此狀態。寫入完成或失敗後控制恢復可操作；最終持久化值 SHALL 等於最後一次被接受的切換意圖。不同控制（置頂與完成）之間 SHALL NOT 互相阻塞。

#### Scenario: in-flight 期間第二次操作不寫入

- **WHEN** 使用者操作置頂控制後，在該次寫入完成前再操作同一控制
- **THEN** 只發出一次 UPDATE，`pinned` 的最終值等於第一次操作所產生的結果

#### Scenario: 控制於 in-flight 期間標示不可操作

- **WHEN** 置頂或完成控制的寫入仍在進行中
- **THEN** 該控制帶 `aria-disabled="true"`，而 `aria-pressed` 仍反映畫面狀態

#### Scenario: 寫入完成後恢復可操作

- **WHEN** 該次寫入成功、失敗或超時
- **THEN** 控制不再帶 `aria-disabled="true"`；失敗時沿用既有還原行為並顯示「⚠️ 儲存失敗，已還原」toast

#### Scenario: 兩個控制互不阻塞

- **WHEN** 使用者先操作某任務的置頂控制、再操作同一任務的完成控制，兩次寫入皆未完成
- **THEN** 兩個控制各自照常寫入，不因對方 in-flight 而標示不可操作

### Requirement: focus 指示不受淡化影響且兩種控制一致

系統 SHALL 令任務行的完成控制與置頂控制在取得鍵盤焦點（`:focus-visible`）時顯示同一個視覺指示：`2px solid var(--accent)` 外框、`outline-offset: 2px`。該指示 SHALL NOT 因控制本身或所在任務行的淡化狀態而降低不透明度。淡化 SHALL 只施加於控制的內容元素，不得以 `opacity` 施加於帶 `outline` 的元素。

#### Scenario: 完成控制取得鍵盤焦點

- **WHEN** 使用者以 Tab 把焦點移到某任務的完成控制
- **THEN** 該控制顯示 2px `--accent` 外框、`outline-offset: 2px`

#### Scenario: 已完成行的置頂控制取得鍵盤焦點

- **WHEN** 使用者以 Tab 把焦點移到一個 `status='done'` 任務的置頂控制
- **THEN** 外框完整顯示、不因該行已完成而淡化；置頂圖示本身仍以較低對比顯示

#### Scenario: forced-colors 模式仍見 focus 指示

- **WHEN** 使用者在 `forced-colors: active` 環境把焦點移到任一控制
- **THEN** 外框完整可見（因為淡化不以 `opacity` 施加於帶 `outline` 的元素）

#### Scenario: 兩個控制的指示相同

- **WHEN** 比較完成控制與置頂控制的 `outline` 計算值
- **THEN** `outline-width`、`outline-color`、`outline-offset` 三者相同
