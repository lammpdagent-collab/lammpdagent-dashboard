import { describe, expect, it } from 'vitest'
import { createToggleGuard, toggleKey } from '../src/lib/toggleGuard'

// Req2：toggle in-flight guard —— 同一任務同一控制寫入未完成前擋第二次操作；
// 唔同 action 互不阻塞；end 冪等；實例之間零共享（module 無隱藏 singleton）。
describe('toggleGuard', () => {
  it('toggleKey：唔同 action 出唔同 key', () => {
    expect(toggleKey('abc-123', 'toggle-pin')).not.toBe(toggleKey('abc-123', 'toggle-done'))
  })

  it('begin 新 key → true，isBusy 即刻 true', () => {
    const guard = createToggleGuard()
    const key = toggleKey('t1', 'toggle-done')
    expect(guard.begin(key)).toBe(true)
    expect(guard.isBusy(key)).toBe(true)
  })

  it('in-flight 重複 begin 同一 key → false；被拒嗰位唔擁有 end 權（一次 end 就解除）', () => {
    const guard = createToggleGuard()
    const key = toggleKey('t1', 'toggle-pin')
    expect(guard.begin(key)).toBe(true) // 第一位接受，擁有 end 權
    // 第二次操作被拒：唔覆寫狀態，isBusy 維持 true；解除點只有
    // 第一次 begin 嗰位呼叫者嘅 end（被拒嗰次冇入過數，唔使計返兩次）。
    expect(guard.begin(key)).toBe(false)
    expect(guard.isBusy(key)).toBe(true)
    guard.end(key) // 收尾清理（實際由第一位呼叫者嘅 finally 負責）
    expect(guard.isBusy(key)).toBe(false)
  })

  it('end 之後恢復：再 begin → true', () => {
    const guard = createToggleGuard()
    const key = toggleKey('t1', 'toggle-pin')
    guard.begin(key)
    guard.end(key) // 成功／失敗路徑嘅 finally 都會行到呢度
    expect(guard.isBusy(key)).toBe(false)
    expect(guard.begin(key)).toBe(true) // 恢復可操作
  })

  it('同一 taskId、唔同 action 互不阻塞', () => {
    const guard = createToggleGuard()
    const pinKey = toggleKey('t1', 'toggle-pin')
    const doneKey = toggleKey('t1', 'toggle-done')
    expect(guard.begin(pinKey)).toBe(true)
    // pin in-flight 期間，done 照樣接受 —— 兩個 slot 獨立。
    expect(guard.begin(doneKey)).toBe(true)
    guard.end(pinKey)
    expect(guard.isBusy(pinKey)).toBe(false)
    expect(guard.isBusy(doneKey)).toBe(true) // done 唔受 pin 嘅 end 影響
    guard.end(doneKey)
    expect(guard.isBusy(doneKey)).toBe(false)
  })

  it('未 begin 就 end → no-op 唔炸', () => {
    const guard = createToggleGuard()
    const key = toggleKey('t1', 'toggle-pin')
    expect(() => guard.end(key)).not.toThrow()
    expect(guard.isBusy(key)).toBe(false)
    expect(guard.begin(key)).toBe(true) // 之後 begin 照回 true
  })

  it('重複 end → 第二次 no-op', () => {
    const guard = createToggleGuard()
    const key = toggleKey('t1', 'toggle-done')
    expect(guard.begin(key)).toBe(true)
    guard.end(key)
    guard.end(key) // 冪等：第二次靜默 no-op
    expect(guard.isBusy(key)).toBe(false)
    expect(guard.begin(key)).toBe(true) // 冇副作用累積
  })

  it('兩個 guard instance 狀態唔共用', () => {
    const a = createToggleGuard()
    const b = createToggleGuard()
    const key = toggleKey('t1', 'toggle-pin')
    expect(a.begin(key)).toBe(true)
    // module 無隱藏 singleton：b 完全獨立。
    expect(b.isBusy(key)).toBe(false)
    expect(b.begin(key)).toBe(true)
    a.end(key)
    expect(a.isBusy(key)).toBe(false)
    expect(b.isBusy(key)).toBe(true)
    b.end(key)
  })
})
