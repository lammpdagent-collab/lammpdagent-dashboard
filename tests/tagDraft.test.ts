// tests/tagDraft.test.ts — 標籤輸入草稿純函數測試（零 DOM、零 store）
//
// preserve-tag-draft-and-backup-rule：草稿存 module-level Map（唔入 store），
// saveDraft 純空白（trim 後空）唔保留；task 與 manage 兩個 key 互不干擾。

import { describe, expect, it } from 'vitest'

import {
  MANAGE_DRAFT_KEY,
  clearAllDrafts,
  clearDraft,
  readDraft,
  saveDraft,
  taskDraftKey,
} from '../src/lib/tagDraft.ts'

describe('taskDraftKey', () => {
  it('① 回傳 task:<taskId> 格式', () => {
    expect(taskDraftKey('abc-123')).toBe('task:abc-123')
  })
})

describe('saveDraft / readDraft', () => {
  it('① 非空白存原值（頭尾空白保留）', () => {
    const m = new Map<string, string>()
    saveDraft(m, 'k', '  abc  ')
    expect(m.get('k')).toBe('  abc  ')
    expect(readDraft(m, 'k')).toBe('  abc  ')
  })

  it('② 純空白（trim 後空）→ 刪 key，唔保留', () => {
    const m = new Map<string, string>()
    saveDraft(m, 'k', 'abc')
    saveDraft(m, 'k', '   ') // 用戶清空輸入框 → 草稿一併消失
    expect(readDraft(m, 'k')).toBeNull()
    saveDraft(m, 'k2', '   ') // 本來就冇 key → 都係冇
    expect(m.has('k2')).toBe(false)
  })

  it('③ readDraft 無 key → null', () => {
    expect(readDraft(new Map<string, string>(), 'nope')).toBeNull()
  })
})

describe('clearDraft / clearAllDrafts', () => {
  it('① clearDraft 只刪指定 key', () => {
    const m = new Map<string, string>([
      ['a', '1'],
      ['b', '2'],
    ])
    clearDraft(m, 'a')
    expect(m.has('a')).toBe(false)
    expect(m.get('b')).toBe('2')
  })

  it('② clearAllDrafts 清空全部', () => {
    const m = new Map<string, string>([
      ['a', '1'],
      ['b', '2'],
    ])
    clearAllDrafts(m)
    expect(m.size).toBe(0)
  })
})

describe('兩個輸入框互不干擾', () => {
  it('① task key 與 MANAGE_DRAFT_KEY 互不相影響', () => {
    const m = new Map<string, string>()
    const taskKey = taskDraftKey('t1')
    saveDraft(m, taskKey, '工作')
    saveDraft(m, MANAGE_DRAFT_KEY, ' urgent ')
    expect(readDraft(m, taskKey)).toBe('工作')
    expect(readDraft(m, MANAGE_DRAFT_KEY)).toBe(' urgent ')
    clearDraft(m, MANAGE_DRAFT_KEY) // 模擬面板提交成功
    expect(readDraft(m, taskKey)).toBe('工作') // 任務草稿不受影響
  })

  it("② MANAGE_DRAFT_KEY === 'manage'", () => {
    expect(MANAGE_DRAFT_KEY).toBe('manage')
  })
})
