# Tasks: preserve-tag-draft-and-backup-rule

## 1. 標籤草稿純邏輯（`src/lib/tagDraft.ts` + 測試）

- [x] 1.1 新增 `src/lib/tagDraft.ts`：`saveDraft(map, key, value)`（`value.trim() === ''` → 刪 key，否則存原值）、`readDraft(map, key)`（無 → `null`）、`clearDraft(map, key)`、`clearAllDrafts(map)`、`taskDraftKey(taskId)`、`MANAGE_DRAFT_KEY`；不碰 DOM、不碰 store
- [x] 1.2 `tests/tagDraft.test.ts`：純空白（空格／tab／全形空白）不存；打咗一半的值原樣保存（含前後空白）；覆寫同一 key 取最新值；`task:<id>` 與 `manage` 互不影響；`clearDraft` 後 `readDraft` 回 `null`；`clearAllDrafts` 清空全部；`taskDraftKey` 產生的 key 不會與 `MANAGE_DRAFT_KEY` 碰撞

## 2. 標籤草稿接線（`src/main.ts`）

- [x] 2.1 新增 module-level 草稿表（`Map<string, string>`）＋ 匯入 `src/lib/tagDraft.ts`
- [x] 2.2 `onInput()`（現時只做 textarea 自動高度）加分支：`target.id === 'new-tag-input'` → `saveDraft(..., taskDraftKey(target.dataset.taskId), value)`；`target.id === 'manage-tag-input'` → `saveDraft(..., MANAGE_DRAFT_KEY, value)`
- [x] 2.3 任務展開區輸入框 render（`src/main.ts:894` 一帶）加 `value="${esc(readDraft(...) ?? '')}"`
- [x] 2.4 目錄面板輸入框 render（`src/main.ts:927`）加 `value="${esc(readDraft(tagDrafts, MANAGE_DRAFT_KEY) ?? '')}"`
- [x] 2.5 `focusNewTagInputIfNeeded()`（`src/main.ts:692`）focus 之後 `setSelectionRange(len, len)`，光標置於末端
- [x] 2.6 `addTagToTask()` 提交成功路徑（`tagInputTaskId = null` 附近）加 `clearDraft(taskDraftKey(taskId))`
- [x] 2.7 `addCatalogTag()` 成功路徑（`src/main.ts:1510` 一帶，`skipDraftRestore.add` 旁）加 `clearDraft(MANAGE_DRAFT_KEY)`
- [x] 2.8 `deleteTaskFlow()`（`src/main.ts:1580`）刪除成功後 `clearDraft`；登出兩條路徑（`SIGNED_OUT` 分支、`signOutNow()`）加 `clearAllDrafts`
- [x] 2.9 更新 `src/main.ts:1052-1054` 的註解：刪走「未提交 tag 名會靜默丟棄，本 change 唔處理」這句，改寫為現行行為（草稿按輸入框保留）

## 3. 標籤草稿實機驗收（Dickson 手動，`tasks.md` 保持未勾直到驗完）

- [x] 3.1 打咗一半 tag 名 → tap 另一行行身 → 返回原任務撳「＋ 新增」→ 文字仍在、光標在末端
- [x] 3.2 打咗一半 tag 名 → 點擊空白處收起 → 再打開同一任務 → 文字仍在
- [x] 3.3 提交成功後再打開同一任務 → 輸入框空白
- [x] 3.4 只打空格然後收起 → 再打開 → 輸入框空白
- [x] 3.5 草稿存在時未按 Enter → DB `tasks.tags` 與 `public.tags` 都無新增
- [x] 3.6 目錄面板：打咗一半目錄標籤名 → 關閉面板 → 再打開 → 文字仍在（面板唔會自動 focus，光標由你點入時決定）
- [x] 3.7 任務 A 草稿「abc」＋ 面板草稿「xyz」→ 兩者互不干擾（各自重新打開都顯示自己的文字）

## 4. 備份鐵律可測化（`scripts/backup.ts`）

- [x] 4.1 抽出 `runBackup(deps: BackupDeps): Promise<BackupResult>`，deps 邊界照 `design.md` D5（env／argv／processEnv／homeDir／now／fetchRows／fs 六個方法／log）
- [x] 4.2 `.env` 缺必要 key 的判斷搬入 `runBackup`（回 `{ ok: false, exitCode: 1 }`，零 fetch、零寫入）
- [x] 4.3 `main()` 只保留 wiring：讀 `.env` 檔 → 組 deps → `await runBackup` → 設 `process.exitCode`；行為、輸出文字與現時一致
- [x] 4.4 確認鐵律次序不變：清舊 `manifest.json` → 逐表 fetch（失敗即 return）→ 寫 manifest → prune；`resolveBackupRoot`／`parseKeep` 呼叫位置不變

## 5. 備份鐵律測試（`tests/backup.test.ts`）

- [x] 5.1 fake fs 記錄 `writeFileSync`／`rmSync`／`mkdirSync` 的呼叫次序與參數；fake `fetchRows` 可按表名成功或 reject
- [x] 5.2 測試①：第 3 張表 reject → `ok === false`、`exitCode === 1`、無任何 `manifest.json` 寫入、無 prune `rmSync`
- [x] 5.3 測試②：五表全成功 → `manifest.json` 寫入一次、prune 的 `rmSync` 次數 = `planPrune` 結果數
- [x] 5.4 測試③：`deps.env` 缺 `SUPABASE_SERVICE_ROLE_KEY` → `exitCode === 1`、`fetchRows` 零次、`writeFileSync` 零次
- [x] 5.5 測試④：同日重跑中途失敗 → 開跑前已對舊 `manifest.json` 執行 `rmSync`（失敗後目錄內無 manifest）
- [x] 5.6 保留既有 8 個純函數測試全部通過（不得改動其斷言）

## 6. 驗證與收工

- [x] 6.1 `npm run typecheck`、`npm test`、`npm run build`、`npm run docs:check` 全綠
- [x] 6.2 `npm run backup` 真實執行一次，manifest 五表行數與執行前一致（證明拆分沒有改變行為）
- [x] 6.3 `openspec validate "preserve-tag-draft-and-backup-rule" --strict` 通過
- [x] 6.4 `PROJECT.md §7`：D12、D13 標 ✅ 並寫明依據（測試名稱／檔案行號）；D14 維持「已接受不作修」
- [x] 6.5 確認 `PROJECT.md §2.2` 檔案登記：`src/**` 與 `tests/**` 已是 glob 行，新檔自動覆蓋，無需新增行（2026-11-30 核對）
- [x] 6.6 `openspec archive "preserve-tag-draft-and-backup-rule" -y`，並把 `openspec/specs/dashboard-ui/spec.md` 的 Purpose 保持為現有句子（archive 若重寫成 TBD 就補回）

## 7. Review 第一輪修正（2026-11-30）

- [x] 7.1 **MAJOR-1**：`tests/backup.test.ts` 測試① 的 fake fs seed `ROOT` ＋ 15 個舊日期目錄，令 prune 真係行得過；斷言失敗 run 的 `recursive` rm 為零（mutation：把 prune 搬到抓表之前要令此測試紅）
- [x] 7.2 **MAJOR-1**：測試② 加次序斷言 —— `write …manifest.json` 先於任何 `rm <舊目錄>`（mutation：把 prune 搬到 manifest 之前要令此測試紅）
- [x] 7.3 **MAJOR-2**：spec 已改（面板唔自動 focus；光標要求只保留在任務展開區）—— 確認 code 冇需要改，`#manage-tag-input` 維持只預填 value
- [x] 7.4 **MINOR-1**：`enterReady` 非 ready 出口（blocked／error）同 `loadAll` initial auth error → login 兩條路徑加 `clearAllDrafts(tagDrafts)`（順手清 `tagInputTaskId`／`focusTagInputOnce`）
- [x] 7.5 **NIT-1**：`captureDrafts`／`restoreDrafts` 上方補一句註釋，釘住「同時只有一個 `#new-tag-input`」這個前提（未來多行展開時要改用 `tagDrafts` 機制）
- [x] 7.6 修正後跑 `npm run typecheck`／`npm test`／`npm run build`／`npm run docs:check`，全綠（測試數 ≥ 308）
