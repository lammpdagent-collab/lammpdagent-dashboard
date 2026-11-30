# dashboard-ui Specification

## Purpose
定義 dashboard 前端的登入權限、任務列表排序與行內操作、事件分組顯示、時間格式、錯誤狀態與手勢行為。
## Requirements
### Requirement: 前端只容許 owner 以 Google 登入後讀取資料

系統 SHALL 要求使用者先以 Supabase Auth 的 Google provider 登入，且只接受預先設定的 owner email；未登入或非 owner 者不得見到任何任務或事件資料。

#### Scenario: 未登入時顯示登入畫面

- **WHEN** 使用者在無 session 的狀態下開啟頁面
- **THEN** 只顯示「使用 Google 登入」按鈕，不發出任何資料查詢

#### Scenario: 非 owner 帳號登入

- **WHEN** 使用者以非 owner 的 Google 帳號完成 OAuth
- **THEN** 前端呼叫 RPC `is_owner()` 得到 `false`，頁面顯示無法存取與「改用其他帳戶」，且不出現任何任務或事件內容

#### Scenario: 權限判斷不依賴前端硬編 email

- **WHEN** 檢查前端 production bundle
- **THEN** bundle 內不含任何 owner email 字面值；owner 判斷只透過 RPC `is_owner()` 完成

#### Scenario: session 過期時自動嘗試續期

- **WHEN** 已登入使用者的 JWT 過期而頁面仍在開啟狀態
- **THEN** 前端先透過 `onAuthStateChange` 自動 refresh，成功則使用者不察覺；失敗才顯示「請重新登入」

### Requirement: 任務列表按固定優先順序排列

系統 SHALL 在每次渲染任務列表時，依下列順序排序：`pinned` 為真者先、其次 `status='park'`、其次 `priority`（`critical` → `high` → `medium` → `low`）、同級內 `due_date` 近者先（NULL 排最後）、再按 `created_at` 由新到舊。

#### Scenario: pinned 任務永遠在最前

- **WHEN** 存在一個 `pinned=true, priority='low'` 的任務與一個 `pinned=false, priority='critical'` 的任務
- **THEN** `pinned=true` 的任務排在前面

#### Scenario: park 排在 critical 之前

- **WHEN** 存在 `status='park', priority='low'` 與 `status='todo', priority='critical'` 兩個任務
- **THEN** `park` 的任務排在 `critical` 之前

#### Scenario: 無 due_date 的任務排在同級最後

- **WHEN** 兩個同 `priority` 的任務，一個 `due_date='2026-12-01'`，一個 `due_date=NULL`
- **THEN** 有 `due_date` 的排前面

### Requirement: 完成狀態以再點擊切換，不設 Undo

系統 SHALL 讓使用者點擊任務行的勾選框把 `status` 由 `todo` 改為 `done`（同時由 trigger 寫入 `completed_at`），再次點擊同一勾選框則改回 `todo`（由 trigger 清除 `completed_at`）。不提供 Undo toast 或計時器。

#### Scenario: 點擊勾選框完成任務

- **WHEN** 使用者點擊一個 `status='todo'` 任務的勾選框
- **THEN** 該任務 `status` 變為 `done`，`completed_at` 被寫入，行外觀變灰並加刪除線，位置移至列表最後

#### Scenario: 再點一次取消完成

- **WHEN** 使用者點擊一個 `status='done'` 任務的勾選框
- **THEN** 該任務 `status` 變回 `todo`，`completed_at` 變為 NULL，行恢復正常外觀並按排序規則重新定位

#### Scenario: 取消完成後不保留原本的 park 狀態

- **WHEN** 一個原為 `status='park'` 的任務被完成後再取消完成
- **THEN** 該任務 `status` 為 `todo`（不還原為 `park`）；要改回 `park` 須經其他途徑

#### Scenario: 完成的任務只保留當日

- **WHEN** 頁面載入時查詢任務
- **THEN** 只取 `status <> 'done'` 或 `completed_at` 屬於今日的記錄；昨日或更早完成的任務不會出現在列表

### Requirement: 任務行可一鍵置頂與取消置頂

系統 SHALL 在每個任務行右側提供一個置頂切換控制，未置頂與已置頂兩種狀態在視覺上可分辨（未置頂以低對比 📌、已置頂以實色 📌 顯示）。點擊未置頂的任務即寫入 `pinned=true`，該任務立即排到所有未置頂的未完成任務之前；點擊已置頂的任務即寫入 `pinned=false`，該任務按 `pinned → park → priority → due_date → created_at` 重新定位。置頂只改 `pinned`，不得改動 `status`、`priority`、`due_date`、`category`、`tags` 或 `notes`；已完成的任務即使置頂仍排在列表最後。切換採樂觀更新，寫入失敗時圖示還原、位置復原，並顯示「⚠️ 儲存失敗，已還原」toast。

#### Scenario: 點擊未置頂任務的置頂控制

- **WHEN** 使用者點擊一個 `pinned=false` 任務的置頂控制
- **THEN** 該任務 `pinned` 變為 `true`、立即排到所有 `pinned=false` 的未完成任務之前，圖示變為實色 📌

#### Scenario: 再點一次取消置頂

- **WHEN** 使用者點擊一個 `pinned=true` 任務的置頂控制
- **THEN** 該任務 `pinned` 變為 `false`，按排序規則重新定位，圖示還原為低對比 📌

#### Scenario: 置頂不影響其他欄位

- **WHEN** 使用者置頂一個 `priority='low'`、有 `due_date` 的任務
- **THEN** 除 `pinned` 外所有欄位不變，且該任務排在所有 `pinned=false` 的未完成任務之前

#### Scenario: 已完成任務置頂後仍在最後

- **WHEN** 使用者置頂一個 `status='done'` 的任務
- **THEN** 該任務仍排在所有未完成任務之後（done 群組維持 `completed_at` 新者先）

#### Scenario: 置頂寫入失敗時還原

- **WHEN** 置頂的寫入請求被資料庫拒絕
- **THEN** 圖示與位置還原到點擊前狀態，並顯示「⚠️ 儲存失敗，已還原」toast

### Requirement: 任務可新增並展開行內編輯

系統 SHALL 容許使用者新增任務（只需輸入標題），並透過點擊任務行展開該行的編輯區，修改 `title`、`notes`、`due_date`、`priority`、`category` 與 tags。編輯採即時儲存：離開欄位即寫入資料庫，無「儲存」按鈕。

#### Scenario: 只輸入標題即可新增

- **WHEN** 使用者輸入標題並確認
- **THEN** 任務以 `priority='medium'`、`status='todo'`、`category='work'`、`source='web'` 寫入，並即時出現在列表

#### Scenario: 展開任務行見到可編輯欄位

- **WHEN** 使用者點擊一個任務行
- **THEN** 該行展開，顯示 `notes`（自動高度 textarea）、`due_date`、`priority`、`category` 與 tag 清單；其他行同時收起

#### Scenario: 編輯後離開欄位即寫入

- **WHEN** 使用者修改 `priority` 由 `medium` 改為 `high` 並把焦點移離該控制項
- **THEN** 前端立即發出 UPDATE，DB 的 `priority` 變為 `high`，且無需任何額外確認

#### Scenario: 寫入被拒絕時還原並提示

- **WHEN** UPDATE 因權限或網絡問題失敗
- **THEN** 該欄位還原為修改前的值，並顯示「⚠️ 儲存失敗，已還原」toast（3 秒後消失）

### Requirement: Tag 以純點選方式操作，不設自由輸入框

系統 SHALL 在展開的任務行顯示 tag 清單：該任務已選取的 tag 置於最前並以高亮標示，其餘 tag 按使用次數由多到少排序、同次數按字母排序。點擊未選取的 tag 即加入該任務，點擊已選取的 tag 即移除；不得使用 `×` 圖示，亦不得提供自由輸入框（除 tag 目錄與任務展開區的「＋ 新增」操作）。

#### Scenario: 已選取的 tag 置前並高亮

- **WHEN** 一個任務的 `tags` 為 `{SEN}`，目錄另有 `PSMCD`、`學教組`
- **THEN** `SEN` 顯示在最前並高亮，其餘兩個按使用次數排序

#### Scenario: 點擊加入 tag

- **WHEN** 使用者點擊未選取的 `學教組`
- **THEN** 該任務的 `tags` 立即包含 `學教組`，該 tag 移到最前並變為高亮

#### Scenario: 再點擊移除 tag

- **WHEN** 使用者點擊已選取的 `學教組`
- **THEN** 該任務的 `tags` 不再包含 `學教組`，該 tag 回到未選取區並恢復按使用次數排序

#### Scenario: 新增 tag 後輸入框收起

- **WHEN** 使用者使用「＋ 新增」輸入新 tag 並按 Enter
- **THEN** 該 tag 寫入 `public.tags` 並立即選取於當前任務，輸入框收起

### Requirement: 刪除任務須兩步確認

系統 SHALL 在刪除任務時要求使用者確認一次才執行（第一步為展開區的「刪除任務」，第二步為確認對話）。刪除以設定 `deleted_at` 實作，不發出 DELETE 請求。

#### Scenario: 第一步不會即時刪除

- **WHEN** 使用者在展開區點擊「刪除任務」
- **THEN** 出現確認對話，任務仍然存在

#### Scenario: 確認後才寫入 deleted_at

- **WHEN** 使用者在確認對話中確認
- **THEN** 該任務的 `deleted_at` 被寫入，並從列表移除

#### Scenario: 取消確認

- **WHEN** 使用者在確認對話中取消
- **THEN** 任務保持不變

### Requirement: 事件按 Today / Tomorrow / Upcoming 分組並支援跨日重疊

系統 SHALL 把事件分為「今日」「聽日」「Upcoming」三組，Upcoming 顯示範圍為今日起**第 2 至第 6 日**（即後日開始，合共五個日曆日；連同今日與聽日總計七日）。查詢窗口為 `start_time < 今日 + 7 日`。Upcoming 內每個有事件的日期 SHALL 以 `DD/MM（星期）` 格式顯示小標題。

任何與今日有重疊的事件（`start_time < 今日 00:00 AND end_time > 今日 00:00`）必須出現在「今日」組。

#### Scenario: 全日事件排在該日最前

- **WHEN** 某日同時有一個 `is_all_day=true` 的事件與一個 `09:00` 的事件
- **THEN** 全日事件排前面並標示「全日」

#### Scenario: 已過時間的事件變灰

- **WHEN** 現在時間為 14:30，今日有一個 09:00 的事件
- **THEN** 該事件仍然顯示，但外觀變灰

#### Scenario: 跨日活動第二天仍顯示

- **WHEN** 存在一個 11/26 14:00 – 11/27 12:00 的事件，而今日為 11/27 10:00
- **THEN** 該事件出現在「今日」組並標示「進行中（至 12:00）」

#### Scenario: 跨日活動結束後變灰

- **WHEN** 同一事件，今日為 11/27 15:00（已結束）
- **THEN** 該事件仍然出現在「今日」組，但不標示「進行中」，外觀變灰

#### Scenario: 已取消事件完全不顯示

- **WHEN** 事件的 `cancelled_at` 非 NULL
- **THEN** 該事件不出現在任何分組

#### Scenario: 後日的事件不會被漏掉

- **WHEN** 一個事件位於今日 + 2 日
- **THEN** 該事件出現在 Upcoming 組，並歸於該日期的小標題之下

#### Scenario: Upcoming 逐日小標題

- **WHEN** Upcoming 內有 29/11 與 01/12 兩個日期各有事件
- **THEN** 分別顯示「29/11（日）」與「01/12（一）」作為小標題，事件列於其下

### Requirement: 事件顯示以一個列表呈現並以 💼 / 🏠 分組

系統 SHALL 以單一列表呈現事件，不並排兩個日曆。每行依 `account_key` 標示 `work` 為 💼、`personal` 為 🏠。`account_key='personal'` 且標題（trim 後）與某 `account_key='work'` 事件相同、且 `start_time` 差距不超過 5 分鐘者，視為 clone 副本，不予渲染。

#### Scenario: 學校與私人事件在同一列表

- **WHEN** 今日有一個 `account_key='work'` 的會議與一個 `account_key='personal'` 的私人約會
- **THEN** 兩者出現在同一「今日」組，分別標示 💼 與 🏠

#### Scenario: clone 副本不重複顯示

- **WHEN** 私人日曆存在一個與學校日曆同標題、`start_time` 相差 1 分鐘的事件
- **THEN** 只顯示學校那份，私人那份不渲染

#### Scenario: 標題差異過大時不視為副本

- **WHEN** 兩個事件的標題不同（例如一個含括號備註）
- **THEN** 兩者都顯示（寧可多一行，不可漏資料）

### Requirement: relevance 過濾在 Upcoming 生效

系統 SHALL 在 Upcoming 組只顯示 `relevance='linked'` 的事件；今日與聽日兩組不受此限制。

#### Scenario: 全部為 context 時 Upcoming 沒有可顯示事件

- **WHEN** 所有事件的 `relevance` 皆為預設 `context`
- **THEN** 「今日」與「聽日」正常顯示；Upcoming 區塊**仍然顯示標題**並標示「無事件」（不隱藏區塊）

#### Scenario: 有 linked 事件時 Upcoming 出現

- **WHEN** 一個 4 日後的事件 `relevance='linked'`
- **THEN** 該事件出現在 Upcoming 組

### Requirement: 同步異常才顯示提示

系統 SHALL 在同步狀態正常時完全不顯示同步資訊。當任一來源符合下列條件時，才在頁面頂部以黃色細字加 ⚠️ 顯示該來源：`status='error'`、`status='stale'`、或 `last_run_at` 距今超過 24 小時（由前端計算）。`status='init'` 於 24 小時內不顯示。

#### Scenario: 一切正常時不顯示任何同步資訊

- **WHEN** 兩個來源的 `status='ok'` 且 `last_run_at` 都在 1 小時內
- **THEN** 頁面不出現任何同步相關文字

#### Scenario: 單一來源逾 24 小時

- **WHEN** `calendar_sync:work` 的 `last_run_at` 為 26 小時前
- **THEN** 頂部顯示「⚠️ 學校日曆 26 小時未更新」，私人來源不提及

#### Scenario: 來源回報錯誤

- **WHEN** `calendar_sync:personal` 的 `status='error'`
- **THEN** 頂部顯示「⚠️ 私人日曆更新失敗」

#### Scenario: 來源主動標記 stale

- **WHEN** `calendar_sync:work` 的 `status='stale'` 而 `last_run_at` 只過了 2 小時
- **THEN** 頂部仍然顯示該來源的警告（不因未滿 24 小時而靜默）

#### Scenario: 首次部署的 init 狀態不告警

- **WHEN** `calendar_sync:work` 的 `status='init'` 且 `last_run_at` 在 1 小時內
- **THEN** 不顯示任何同步提示

### Requirement: 時間一律以 Asia/Hong_Kong 及固定格式顯示

系統 SHALL 以硬編時區 `Asia/Hong_Kong` 格式化所有時間，不依賴裝置時區。時間採 24 小時制、格式 `HH:MM`；事件顯示 `10:10 – 11:55`；分組標題顯示 `今日 26/11（三）`（DD/MM）；全日事件顯示「全日」，不得出現 `00:00`。

#### Scenario: 裝置時區非香港時仍顯示香港時間

- **WHEN** 裝置時區設為 UTC 而事件 UTC 時間為 `02:10Z`
- **THEN** 畫面顯示 `10:10`

#### Scenario: 全日事件不出現 00:00

- **WHEN** 事件的 `is_all_day=true`
- **THEN** 顯示「全日」，不顯示任何 `00:00` 字樣

#### Scenario: 頂部顯示今日循環日

- **WHEN** `cycle_days` 存在今日的記錄且 `day_label='A'`
- **THEN** 頁面頂部顯示「今日 Day A」

#### Scenario: 假期無循環日記錄

- **WHEN** `cycle_days` 無今日的記錄
- **THEN** 頁面頂部不顯示循環日，亦不報錯

### Requirement: 錯誤、載入與空狀態皆有明確反饋

系統 SHALL 在初次載入失敗時顯示全頁錯誤與重試按鈕；載入期間顯示骨架屏；各區塊無資料時顯示細字空狀態。

#### Scenario: 初次載入失敗

- **WHEN** 初次查詢因網絡中斷失敗
- **THEN** 全頁顯示「載入失敗 / 請檢查網絡連線」與「重試」按鈕

#### Scenario: 載入中顯示骨架屏

- **WHEN** 頁面已開始查詢但資料未返回
- **THEN** 顯示灰色佔位塊，不顯示空白頁

#### Scenario: 今日無任務

- **WHEN** 沒有任何任務符合載入條件
- **THEN** 任務區顯示「暫無任務」，事件區仍正常顯示

### Requirement: 兩部裝置的變更即時同步

系統 SHALL 訂閱 `supabase_realtime` 上 `tasks`、`events`、`system_meta`、`tags`、`cycle_days` 的變更，並在收到變更時更新畫面，使另一部裝置的改動在 500ms 內反映。

#### Scenario: 電話完成的任務在電腦消失於未完成區

- **WHEN** 使用者在手機把一個任務標為完成
- **THEN** 已開啟的電腦頁面在 500ms 內把該任務移到已完成位置並變灰

#### Scenario: 新增 tag 同步到另一部裝置

- **WHEN** 使用者在電腦新增一個 tag
- **THEN** 手機的 tag 清單在 500ms 內出現該 tag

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

### Requirement: 未提交的輸入草稿在收起後保留

本 requirement 適用於兩個會因收起而消失的輸入框：

1. 任務展開區的「＋ 新增」標籤輸入框（每個任務一個）
2. 標籤目錄管理面板的「＋ 新增」輸入框

使用者於上述任一輸入框輸入文字後，若該輸入框因切換到另一任務、收起該行、收起面板、或失焦而消失，系統 SHALL 保留該段文字，並在該文字非純空白時視為該輸入框的草稿。當使用者再次打開**同一個**輸入框（同一任務的標籤輸入框、或重新打開的目錄面板輸入框），輸入框 SHALL 以該草稿預先填入。

任務展開區的標籤輸入框在打開時 SHALL 自動取得焦點，且輸入光標置於文字末端；標籤目錄面板的輸入框 SHALL NOT 自動取得焦點，光標位置由使用者點入時決定。

系統 SHALL NOT 自動把草稿當作標籤提交；草稿只有在使用者按 Enter（或按面板的「新增」按鈕）提交並通過既有驗證後才寫入。

草稿 SHALL 在以下情況被清除：該輸入框的標籤提交成功、該任務被刪除、使用者登出。純空白（trim 後為空）的草稿 SHALL NOT 保留。

#### Scenario: 切換到另一行再返回，文字仍在

- **WHEN** 使用者在任務 A 的「＋ 新增」輸入框打咗一半標籤名，然後 tap 任務 B 的行身（任務 B 展開、A 收起），之後再為任務 A 打開「＋ 新增」輸入框
- **THEN** 輸入框顯示之前打咗的那段文字，光標在文字末端

#### Scenario: 點擊空白處收起後再打開，文字仍在

- **WHEN** 使用者在任務展開區的「＋ 新增」輸入框打咗一半標籤名，然後點擊頁面空白處令輸入框收起，之後再為同一任務打開「＋ 新增」輸入框
- **THEN** 輸入框顯示之前打咗的那段文字

#### Scenario: 標籤目錄面板收起後再打開，文字仍在

- **WHEN** 使用者在標籤目錄面板的「＋ 新增」輸入框打咗一半標籤名，然後關閉面板，之後再打開面板
- **THEN** 面板的輸入框顯示之前打咗的那段文字（面板唔自動取得焦點，光標由使用者點入時決定）

#### Scenario: 兩個輸入框的草稿互不干擾

- **WHEN** 任務 A 的標籤輸入框有草稿「abc」，使用者在目錄面板輸入框打「xyz」然後關閉面板
- **THEN** 任務 A 的草稿仍是「abc」；重新打開面板時顯示「xyz」

#### Scenario: 提交成功後草稿清空

- **WHEN** 使用者成功提交該標籤（任務標籤輸入框按 Enter，或面板按「新增」），之後再打開同一輸入框
- **THEN** 輸入框是空白，不會重複顯示已提交的文字

#### Scenario: 草稿不會被自動提交

- **WHEN** 使用者打咗一半標籤名之後切換任務或關閉面板，沒有提交
- **THEN** 該任務的 `tags` 沒有新增任何標籤，`public.tags` 目錄也沒有新增任何一筆

#### Scenario: 純空白草稿不保留

- **WHEN** 使用者在任一輸入框只打了空格（trim 後為空）然後收起，之後再打開同一輸入框
- **THEN** 輸入框是空白

#### Scenario: 刪除任務或登出後草稿清空

- **WHEN** 使用者為某任務留下草稿，然後刪除該任務（或登出）
- **THEN** 該任務的草稿被清除，不會在日後重新出現；登出同時清除目錄面板的草稿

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

