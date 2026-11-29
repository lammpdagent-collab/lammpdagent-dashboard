# Tasks: fix-task-row-gesture-model

## 1. 事件模型（`src/main.ts`，核心）

- [x] 1.1 `onPointerDown` 只保留目標鎖定＋gate 內 `preventDefault()`＋`composing = false`；刪走 `suppressedClick` 賦值、`flushCompositionRender()`、`commitFocusedField()` 同三個動作分派分支
- [x] 1.2 刪除 `suppressedClick` 變數與 `onClick` 內的 identity 比對分支；`onClick` 成為 `[data-action]`／`[data-tag]`／`.task-row`（排除 `.task-detail`）的唯一動作入口
- [x] 1.3 `onClick` 保留 `event.button` 守衛（只處理左鍵／主按鈕）與鍵盤路徑（Enter／Space 產生的 `click` 本來就 `button === 0`）
- [x] 1.4 確認 `.task-detail` 內點擊不會觸發行展開（維持原本 `closest('.task-detail') === null` 判斷）
- [x] 1.5 確認 `onClick` 的分派次序保留：`[data-action]` 優先、其次 `[data-tag]`、最後 `.task-row`（否則 tag chip 點擊會同時展開行）
- [x] 1.6 確認原本靠防重入而未受影響的兩個流程仍然正常：刪除任務／移除使用中 tag 走 `confirmDialog`（`dialogEl.open` 擋第二次）、新增任務靠 `addingTask`

## 2. 連撳守衛（`src/lib/toggleGuard.ts` + `src/main.ts`）

- [x] 2.1 新增 `src/lib/toggleGuard.ts`：`toggleKey(taskId, action)`、`createToggleGuard()` → `begin(key): boolean` / `end(key): void` / `isBusy(key): boolean`
- [x] 2.2 `toggleDone()`／`togglePin()` 以 `begin()` 守衛；回 `false` 即刻 return（唔發第二次 UPDATE）
- [x] 2.3 新增 `setToggleBusy(taskId, action, busy)`：設／除 `aria-disabled="true"`，**唔設** `disabled`；在 `finally` 內一定 `end()` + `setToggleBusy(..., false)`（`data-busy` 已刪：無消費者）
- [x] 2.4 `tests/toggleGuard.test.ts`：同 key 第二次 `begin` 回 `false`；`end` 後可再 `begin`；同一 taskId 的 `toggle-done` 與 `toggle-pin` 互不阻塞；未 `begin` 過的 key 呼叫 `end` 唔 throw

## 3. Markup / CSS（`index.html`）

- [x] 3.1 `.pin` markup 加內層 `<span class="pin-glyph" aria-hidden="true">📌</span>`；button 保留 `aria-label="置頂"`、`aria-pressed`、`title`
- [x] 3.2 `.pin` 基態 `opacity` 移去 `.pin-glyph`（0.55）；`.pin:hover`／`.pin.pinned`／`.pin.pinned:hover` 對應規則改為作用於 `.pin-glyph`（`filter: brightness(0.92)` 亦搬去 `.pin-glyph`）
- [x] 3.3 `.task-row.done .pin*` 四條淡化規則改為作用於 `.pin-glyph`（0.45／0.75／0.6／0.75）
- [x] 3.4 刪走 3 條 `opacity: 1` 補救：`.pin:focus-visible` 的 `opacity` 宣告（保留 outline 兩行）、`.task-row.done .pin.pinned:focus-visible`、`.task-row.done .pin:focus-visible`
- [x] 3.5 新增 `.check:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`
- [x] 3.6 新增 `button[aria-disabled='true']` 的視覺標示（`cursor: progress` + inset box-shadow，不用 opacity／不用 glyph 淡化）
- [x] 3.7 改寫描述「group opacity 會連 outline 一齊乘」的過時 CSS 註解為現行結構（淡化只喺 `.pin-glyph`）
- [x] 3.8 確認 `touch-action` 沒有被設成 `none` 於任務列表／任務行（會阻礙捲動）

## 4. CSS 形狀守衛（`tests/markup.test.ts`）

- [x] 4.1 讀 `index.html`，斷言 ① `.pin` 內含 `<span class="pin-glyph" aria-hidden="true">`；② 任何 `opacity` 宣告的 selector 不以 `.pin`／`.pin:hover`／`.pin.pinned` 等 button 級選擇器結尾；③ `.check:focus-visible` 與 `.pin:focus-visible` 的 `outline`／`outline-offset` 宣告字面相同
- [x] 4.2 檔案頂部註解明寫「形狀守衛，唔證明視覺正確」
- [x] 4.3 斷言用寬鬆 regex（容許空白與換行），避免輕微格式調整就紅

## 5. 文件債（同一個 change 收工清）

- [x] 5.1 總覽 §3.6 補 `is_owner()` RPC（D3）
- [x] 5.2 總覽 §7 Phase 2 加完成標記（D4）
- [x] 5.3 `PROJECT.md §7` D3／D4 打 ✅ 並註明依據；D5 更新為 README 已寫
- [x] 5.4 `PROJECT.md §7` D10 **更正描述**（不是「UI 最終收斂」，而是手機一下 tap 切換兩個任務 + scroll 誤展開；2026-11-29 實測重現），標明已修，並保留「20s timeout」「tag usage 重算」兩項為刻意保留＋理由
- [x] 5.5 `PROJECT.md §7` D11 打 ✅ 並寫明修法（淡化搬 `.pin-glyph`、`.check` 統一指示）
- [x] 5.6 `PROJECT.md` 頂部「最後核對」日期更新

## 6. 驗證（Hermes 自己跑，唔接受 agent 自報）

- [x] 6.1 `npm run typecheck` 過
- [x] 6.2 `npm test` 全綠，報實際數目（基線 284）
- [x] 6.3 `npm run build` 過
- [x] 6.4 `openspec validate "fix-task-row-gesture-model" --strict` 過
- [x] 6.5 Hermes 用 CDP 真實觸控事件在**本地 build**（`npm run preview` + 登入由 Dickson 提供 session 或跳過）驗證 scroll 不展開；若無法登入則明寫「未驗證，交 Dickson」（2026-11-29 改由 Dickson 於線上 build 實機驗收代替；Hermes 無法登入，未能自行 CDP 驗證）
  - 備註：按住期間外部 render（realtime echo／resync／時鐘 tick）令焦點欄位所在行消失 → click 時 `activeElement` 已係 body → `commitFocusedField()` 直接 return → dirty 值可能未 commit（已知殘餘，m3；唔加 code——R2 評「成本高於收益」；見 `PROJECT.md` D14）
- [x] 6.6 交 Dickson 手機實測六項：① 列表上掃動唔會展開任務；② tap 一個 📌 只會置頂該項；③ tap 勾選框只切換該項；④ tap「管理標籤」面板保持打開；⑤ tap tag chip 保持選取；⑥ 快速連撳同一粒掣只會切換一次（2026-11-29 六項全過）
- [x] 6.7 Hermes 用 CDP 觸控事件在**本地 build**對照驗證「一次 tap = 一次動作」（能登入就做完整驗證；不能則明寫「未驗證，交 Dickson」），並把實測數字貼入回覆（2026-11-29 由 Dickson 線上實機驗收代替；Hermes 未登入）
