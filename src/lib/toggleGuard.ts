/**
 * Toggle in-flight guard —— 同一任務同一控制（完成／置頂／暫緩）喺寫入未完成前擋第二次
 * 操作（fix-task-row-gesture-model Req2：「in-flight 期間第二次操作不寫入」「寫入
 * 完成後恢復可操作」「兩個控制互不阻塞」）。純邏輯、零 DOM：呼叫路徑
 * （main.ts toggleDone／togglePin／togglePark）用 begin/end 包住寫入，markup 路徑
 * （taskRowMarkup）用 isBusy 查詢，兩邊 key 由 toggleKey 產生、字面一致。
 *
 * 儲存用 Set<string>。唔 export singleton —— 每個 createToggleGuard() 實例
 * 完全獨立，main.ts 自行持有 module 級 instance。
 */

/** Toggle 控制種類，對應按鈕嘅 data-action。 */
export type ToggleAction = 'toggle-done' | 'toggle-pin' | 'toggle-park'

/**
 * 同一任務同一控制嘅 in-flight key。task id 係 uuid，唔含 ':'，用 ':' 做
 * separator 安全。guard（begin/end）同 markup（isBusy）兩邊必須用同一對
 * (taskId, action) 計 key 先會對得上。
 */
export function toggleKey(taskId: string, action: ToggleAction): string {
  return `${taskId}:${action}`
}

/**
 * 建立一個獨立嘅 guard 實例。每個 app 實例一個（main.ts 持有 module 級
 * instance）；實例之間零共享。
 */
export function createToggleGuard(): {
  /** 未 busy → 標記並回 true（接受呢次切換）；已 busy → 回 false（唔覆寫、唔 nested）。 */
  begin(key: string): boolean
  /** 解除標記。語義係冪等清理：對未 begin／已 end 嘅 key 靜默 no-op，唔會 throw。 */
  end(key: string): void
  isBusy(key: string): boolean
} {
  const busy = new Set<string>()
  return {
    begin(key) {
      if (busy.has(key)) return false
      busy.add(key)
      return true
    },
    end(key) {
      busy.delete(key)
    },
    isBusy(key) {
      return busy.has(key)
    },
  }
}
