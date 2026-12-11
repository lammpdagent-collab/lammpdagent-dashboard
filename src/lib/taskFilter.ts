/**
 * 任務篩選純邏輯（任務專頁）—— 基礎篩選（keyword / tag / status）＋
 * 進階篩選（priority / due_date / category / created_at / completed_at）。
 * 全部日期條件統一以 HKT（Asia/Hong_Kong）日曆日計算。唔碰 DOM、唔碰 supabase。
 */
import { sortTasks } from './taskQuery'
import { addDays, hkTodayDateString } from './time'
import type { TaskPriority, TaskRow, TaskStatus } from './types'

export type TaskDueMode = 'all' | 'today' | 'overdue' | 'week' | 'none' | 'range'
export type TaskCreatedMode = 'all' | '7d' | '30d' | 'range'
export type TaskCompletedMode = 'all' | 'today' | '7d' | '30d' | 'range'

export interface TaskFilterState {
  // 基礎（預設顯示）
  keyword: string
  tags: string[]
  statuses: TaskStatus[]
  // 進階（可收合）
  priorities: TaskPriority[]
  dueMode: TaskDueMode
  dueFrom: string
  dueTo: string
  categories: string[]
  createdMode: TaskCreatedMode
  createdFrom: string
  createdTo: string
  completedMode: TaskCompletedMode
  completedFrom: string
  completedTo: string
}

export const DEFAULT_TASK_STATUSES: readonly TaskStatus[] = ['todo', 'park']

export function createDefaultTaskFilter(): TaskFilterState {
  return {
    keyword: '',
    tags: [],
    statuses: [...DEFAULT_TASK_STATUSES],
    priorities: [],
    dueMode: 'all',
    dueFrom: '',
    dueTo: '',
    categories: [],
    createdMode: 'all',
    createdFrom: '',
    createdTo: '',
    completedMode: 'all',
    completedFrom: '',
    completedTo: '',
  }
}

/** ISO timestamp → HKT 日曆日字串（YYYY-MM-DD）；無效回 null。 */
function isoToHkDate(iso: string | null): string | null {
  if (iso === null || iso === '') return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  return hkTodayDateString(ms)
}

function inDateRange(dateStr: string | null, from: string, to: string): boolean {
  if (dateStr === null) return false
  if (from !== '' && dateStr < from) return false
  if (to !== '' && dateStr > to) return false
  return true
}

function matchesDue(dueDate: string | null, filter: TaskFilterState, todayStr: string): boolean {
  switch (filter.dueMode) {
    case 'all':
      return true
    case 'today':
      return dueDate === todayStr
    case 'overdue':
      return dueDate !== null && dueDate < todayStr
    case 'week':
      return dueDate !== null && dueDate >= todayStr && dueDate <= addDays(todayStr, 6)
    case 'none':
      return dueDate === null
    case 'range':
      return inDateRange(dueDate, filter.dueFrom, filter.dueTo)
  }
}

function matchesCreated(createdAt: string, filter: TaskFilterState, todayStr: string): boolean {
  if (filter.createdMode === 'all') return true
  const createdDate = isoToHkDate(createdAt)
  if (createdDate === null) return false
  switch (filter.createdMode) {
    case '7d':
      return createdDate >= addDays(todayStr, -6) && createdDate <= todayStr
    case '30d':
      return createdDate >= addDays(todayStr, -29) && createdDate <= todayStr
    case 'range':
      return inDateRange(createdDate, filter.createdFrom, filter.createdTo)
  }
}

function matchesCompleted(
  completedAt: string | null,
  filter: TaskFilterState,
  todayStr: string,
): boolean {
  if (filter.completedMode === 'all') return true
  const completedDate = isoToHkDate(completedAt)
  if (completedDate === null) return false
  switch (filter.completedMode) {
    case 'today':
      return completedDate === todayStr
    case '7d':
      return completedDate >= addDays(todayStr, -6) && completedDate <= todayStr
    case '30d':
      return completedDate >= addDays(todayStr, -29) && completedDate <= todayStr
    case 'range':
      return inDateRange(completedDate, filter.completedFrom, filter.completedTo)
  }
}

/** 篩選並排序任務列表（排除軟刪任務）。 */
export function filterTasks(
  rows: readonly TaskRow[],
  filter: TaskFilterState,
  now: number,
): TaskRow[] {
  const todayStr = hkTodayDateString(now)
  const kw = filter.keyword.trim().toLowerCase()
  const statusSet = filter.statuses.length > 0 ? new Set<string>(filter.statuses) : null
  const prioritySet = filter.priorities.length > 0 ? new Set<string>(filter.priorities) : null
  const categorySet = filter.categories.length > 0 ? new Set<string>(filter.categories) : null

  const matched = rows.filter((task) => {
    if (task.deleted_at !== null) return false
    if (statusSet !== null && !statusSet.has(task.status)) return false
    if (kw !== '') {
      const hay = `${task.title}\n${task.notes}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    if (filter.tags.length > 0) {
      for (const tag of filter.tags) {
        if (!task.tags.includes(tag)) return false
      }
    }
    if (prioritySet !== null && !prioritySet.has(task.priority)) return false
    if (!matchesDue(task.due_date, filter, todayStr)) return false
    if (categorySet !== null && !categorySet.has(task.category)) return false
    if (!matchesCreated(task.created_at, filter, todayStr)) return false
    if (!matchesCompleted(task.completed_at, filter, todayStr)) return false
    return true
  })

  return sortTasks(matched)
}

/** 計算目前啟用咗幾項進階篩選（用於「進階篩選 (N)」badge）。 */
export function countActiveAdvancedTaskFilters(filter: TaskFilterState): number {
  let count = 0
  if (filter.priorities.length > 0) count += 1
  if (filter.dueMode !== 'all') count += 1
  if (filter.categories.length > 0) count += 1
  if (filter.createdMode !== 'all') count += 1
  if (filter.completedMode !== 'all') count += 1
  return count
}

/** 篩選器係咪處於預設狀態（用於決定要唔要顯示「重設」按鈕）。 */
export function isDefaultTaskFilter(filter: TaskFilterState): boolean {
  if (filter.keyword.trim() !== '') return false
  if (filter.tags.length > 0) return false
  if (
    filter.statuses.length !== DEFAULT_TASK_STATUSES.length ||
    !DEFAULT_TASK_STATUSES.every((s) => filter.statuses.includes(s))
  ) {
    return false
  }
  return countActiveAdvancedTaskFilters(filter) === 0
}
