/**
 * 標籤輸入草稿（preserve-tag-draft-and-backup-rule）——
 * 兩個「＋ 新增」輸入框（任務展開區 #new-tag-input、目錄面板 #manage-tag-input）
 * 嘅未提交文字，喺輸入框消失（切行／收起行／關面板／失焦）後保留，
 * 重開同一輸入框時由 main.ts 以 value 屬性預填。
 *
 * 設計：module-level Map（main.ts 持有 instance），唔入 store——草稿屬 UI 局部狀態，
 * realtime merge 唔應該掂佢。純邏輯抽到呢度（src/lib/ 慣例），唔碰 DOM、唔碰 store，
 * 行為由 tests/tagDraft.test.ts 釘住。
 *
 * 規則：
 * - saveDraft：trim 後空（純空白）→ 刪 key，唔保留；否則存**原值**（頭尾空白照存，
 *   交由提交路徑嘅 validateTagName 處理）。
 * - 永不自動提交：只有按 Enter（addTagToTask／addCatalogTag）通過既有驗證先寫入，
 *   成功先 clearDraft。
 * - 兩個輸入框用唔同 key（task:<taskId> / manage），互不干擾。
 */

/** 目錄管理面板「＋ 新增」輸入框嘅草稿 key。 */
export const MANAGE_DRAFT_KEY = 'manage'

/** 任務展開區「＋ 新增」輸入框嘅草稿 key（每個任務一條）。 */
export function taskDraftKey(taskId: string): string {
  return `task:${taskId}`
}

/** 存草稿：純空白（trim 後空）→ 刪 key；否則存原值。 */
export function saveDraft(map: Map<string, string>, key: string, value: string): void {
  if (value.trim() === '') {
    map.delete(key)
    return
  }
  map.set(key, value)
}

/** 讀草稿；無 key 回 null（呼叫方可以 `?? ''` 直接入 markup）。 */
export function readDraft(map: Map<string, string>, key: string): string | null {
  return map.get(key) ?? null
}

/** 清走單一草稿（提交成功／任務被刪）。冇 key 都係冇副作用。 */
export function clearDraft(map: Map<string, string>, key: string): void {
  map.delete(key)
}

/** 清走全部草稿（登出）。 */
export function clearAllDrafts(map: Map<string, string>): void {
  map.clear()
}
