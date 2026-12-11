import { describe, expect, it } from 'vitest'
import {
  countActiveAdvancedTaskFilters,
  createDefaultTaskFilter,
  filterTasks,
  isDefaultTaskFilter,
  type TaskFilterState,
} from '../src/lib/taskFilter'
import type { TaskRow } from '../src/lib/types'

// 基準：HK 2026-12-12 12:00（UTC 04:00）
const NOW = Date.UTC(2026, 11, 12, 4, 0, 0)

let seq = 0
function task(overrides: Partial<TaskRow> = {}): TaskRow {
  seq += 1
  return {
    id: `t-${seq}`,
    title: `任務 ${seq}`,
    notes: '',
    due_date: null,
    priority: 'medium',
    category: 'work',
    status: 'todo',
    pinned: false,
    tags: [],
    source: 'web',
    source_ref: null,
    created_at: '2026-12-10T02:00:00.000Z', // HK 2026-12-10
    updated_at: '2026-12-10T02:00:00.000Z',
    completed_at: null,
    deleted_at: null,
    ...overrides,
  }
}

function withFilter(patch: Partial<TaskFilterState>): TaskFilterState {
  return { ...createDefaultTaskFilter(), ...patch }
}

describe('taskFilter', () => {
  it('預設篩選顯示 todo + park，排除 done 同軟刪任務', () => {
    const tTodo = task({ status: 'todo' })
    const tPark = task({ status: 'park' })
    const tDone = task({ status: 'done', completed_at: '2026-12-12T01:00:00.000Z' })
    const tDel = task({ status: 'todo', deleted_at: '2026-12-12T01:00:00.000Z' })
    const res = filterTasks([tTodo, tPark, tDone, tDel], createDefaultTaskFilter(), NOW)
    expect(res.map((r) => r.id)).toEqual([tPark.id, tTodo.id])
  })

  it('keyword 同時搜尋 title 同 notes（大小寫不敏感）', () => {
    const a = task({ title: 'PSMCD 會議準備', notes: '' })
    const b = task({ title: '普通工作', notes: '要帶 psmcd 文件' })
    const c = task({ title: '無關事項', notes: '普通筆記' })
    const res = filterTasks([a, b, c], withFilter({ keyword: '  psmcd ' }), NOW)
    expect(res.map((r) => r.id).sort()).toEqual([a.id, b.id].sort())
  })

  it('多 tag 篩選採 AND 條件', () => {
    const both = task({ tags: ['SEN', '學教組'] })
    const onlyOne = task({ tags: ['SEN'] })
    const res = filterTasks([both, onlyOne], withFilter({ tags: ['SEN', '學教組'] }), NOW)
    expect(res.map((r) => r.id)).toEqual([both.id])
  })

  it('priority 同 category 進階篩選', () => {
    const match = task({ priority: 'critical', category: 'personal' })
    const wrongPrio = task({ priority: 'low', category: 'personal' })
    const wrongCat = task({ priority: 'critical', category: 'work' })
    const res = filterTasks(
      [match, wrongPrio, wrongCat],
      withFilter({ priorities: ['critical', 'high'], categories: ['personal'] }),
      NOW,
    )
    expect(res.map((r) => r.id)).toEqual([match.id])
  })

  it('due_date 篩選：today / overdue / week / none / range', () => {
    const overdue = task({ due_date: '2026-12-11' })
    const today = task({ due_date: '2026-12-12' })
    const inWeek = task({ due_date: '2026-12-18' })
    const later = task({ due_date: '2026-12-25' })
    const none = task({ due_date: null })
    const all = [overdue, today, inWeek, later, none]

    expect(filterTasks(all, withFilter({ dueMode: 'today' }), NOW).map((t) => t.id)).toEqual([
      today.id,
    ])
    expect(filterTasks(all, withFilter({ dueMode: 'overdue' }), NOW).map((t) => t.id)).toEqual([
      overdue.id,
    ])
    expect(filterTasks(all, withFilter({ dueMode: 'week' }), NOW).map((t) => t.id)).toEqual([
      today.id,
      inWeek.id,
    ])
    expect(filterTasks(all, withFilter({ dueMode: 'none' }), NOW).map((t) => t.id)).toEqual([
      none.id,
    ])
    expect(
      filterTasks(
        all,
        withFilter({ dueMode: 'range', dueFrom: '2026-12-12', dueTo: '2026-12-20' }),
        NOW,
      ).map((t) => t.id),
    ).toEqual([today.id, inWeek.id])
  })

  it('created_at 篩選：7d / 30d / range（按 HKT 日曆日）', () => {
    const recent = task({ created_at: '2026-12-06T00:00:00.000Z' }) // HK 12-06 (第 7 日)
    const older = task({ created_at: '2026-11-20T00:00:00.000Z' }) // HK 11-20 (30d 內)
    const ancient = task({ created_at: '2026-10-01T00:00:00.000Z' }) // 超出 30d
    const all = [recent, older, ancient]

    expect(filterTasks(all, withFilter({ createdMode: '7d' }), NOW).map((t) => t.id)).toEqual([
      recent.id,
    ])
    expect(filterTasks(all, withFilter({ createdMode: '30d' }), NOW).map((t) => t.id)).toEqual([
      recent.id,
      older.id,
    ])
    expect(
      filterTasks(
        all,
        withFilter({ createdMode: 'range', createdFrom: '2026-11-01', createdTo: '2026-11-30' }),
        NOW,
      ).map((t) => t.id),
    ).toEqual([older.id])
  })

  it('completed_at 篩選支援跨日歷史 done 任務（today / 7d / range）', () => {
    const doneToday = task({ status: 'done', completed_at: '2026-12-12T01:00:00.000Z' })
    const done5dAgo = task({ status: 'done', completed_at: '2026-12-07T10:00:00.000Z' })
    const doneOld = task({ status: 'done', completed_at: '2026-11-01T10:00:00.000Z' })
    const todo = task({ status: 'todo' })
    const all = [doneToday, done5dAgo, doneOld, todo]

    expect(
      filterTasks(all, withFilter({ statuses: ['done'], completedMode: 'today' }), NOW).map(
        (t) => t.id,
      ),
    ).toEqual([doneToday.id])
    expect(
      filterTasks(all, withFilter({ statuses: ['done'], completedMode: '7d' }), NOW).map(
        (t) => t.id,
      ),
    ).toEqual([doneToday.id, done5dAgo.id])
    expect(
      filterTasks(
        all,
        withFilter({
          statuses: ['done'],
          completedMode: 'range',
          completedFrom: '2026-11-01',
          completedTo: '2026-11-30',
        }),
        NOW,
      ).map((t) => t.id),
    ).toEqual([doneOld.id])
  })

  it('countActiveAdvancedTaskFilters 與 isDefaultTaskFilter 正確反映狀態', () => {
    const def = createDefaultTaskFilter()
    expect(countActiveAdvancedTaskFilters(def)).toBe(0)
    expect(isDefaultTaskFilter(def)).toBe(true)

    const withKw = withFilter({ keyword: 'abc' })
    expect(countActiveAdvancedTaskFilters(withKw)).toBe(0)
    expect(isDefaultTaskFilter(withKw)).toBe(false)

    const withAdv = withFilter({ priorities: ['high'], dueMode: 'overdue' })
    expect(countActiveAdvancedTaskFilters(withAdv)).toBe(2)
    expect(isDefaultTaskFilter(withAdv)).toBe(false)
  })
})
