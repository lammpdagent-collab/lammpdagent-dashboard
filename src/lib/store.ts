/**
 * 狀態層 —— AppState + createStore（getState / setState / subscribe）+
 * 樂觀更新（snapshot → apply → rollback，§4.4）+ realtime merge 用嘅
 * upsertByKey / removeByKey 小函式。唔碰 DOM、唔碰 supabase。
 * 寫入失敗嘅 toast 由 main.ts 負責：optimisticUpdate 只回 boolean。
 */
import type { TaskPatch } from './api'
import {
  classifyEventTitle,
  createDefaultEventFilter,
  type EventFilterState,
} from './eventFilter'
import { createDefaultTaskFilter, type TaskFilterState } from './taskFilter'
import { isVisibleTask } from './taskQuery'
import type {
  AppTab,
  AppView,
  CycleDayRow,
  EventRelevanceRuleRow,
  EventRow,
  SystemMetaRow,
  TagRow,
  TaskRow,
} from './types'

/** 全域 app 狀態（§4.1）。tasks 係主頁可見任務（isVisibleTask）；allTasks 係任務專頁全量非軟刪任務。 */
export interface AppState {
  view: AppView
  tab: AppTab
  errorMsg: string | null
  tasks: TaskRow[]
  allTasks: TaskRow[]
  allTasksLoaded: boolean
  /** 全部非軟刪任務嘅 tag 使用次數（R1-5 口徑，key = tag 名）。 */
  tagUsage: Map<string, number>
  tags: TagRow[]
  /** 主頁事件窗口內原始行（clone 已濾；cancelled 由 render 層過濾，un-cancel 可還原）。 */
  events: EventRow[]
  /** 全部事件（事件專頁＋管理分類統計＋未分類 badge 用）。 */
  allEvents: EventRow[]
  allEventsLoaded: boolean
  /** 事件相關性兩層規則。 */
  relevanceRules: EventRelevanceRuleRow[]
  meta: SystemMetaRow[]
  cycleToday: CycleDayRow | null
  /** 全部循環日 date → day_label 對照表。 */
  cycleDays: Map<string, string>
  expandedTaskId: string | null
  expandedEventId: string | null
  manageOpen: boolean
  classifyOpen: boolean
  taskFilter: TaskFilterState
  taskFilterAdvancedOpen: boolean
  eventFilter: EventFilterState
  eventFilterAdvancedOpen: boolean
  /** realtime channel 連住冇（斷線變 false，重連 SUBSCRIBED 變 true）。 */
  connected: boolean
}

export function createInitialState(): AppState {
  return {
    view: 'loading',
    tab: 'home',
    errorMsg: null,
    tasks: [],
    allTasks: [],
    allTasksLoaded: false,
    tagUsage: new Map(),
    tags: [],
    events: [],
    allEvents: [],
    allEventsLoaded: false,
    relevanceRules: [],
    meta: [],
    cycleToday: null,
    cycleDays: new Map(),
    expandedTaskId: null,
    expandedEventId: null,
    manageOpen: false,
    classifyOpen: false,
    taskFilter: createDefaultTaskFilter(),
    taskFilterAdvancedOpen: false,
    eventFilter: createDefaultEventFilter(),
    eventFilterAdvancedOpen: false,
    connected: false,
  }
}

export type StateListener = (state: AppState) => void

export interface Store {
  getState(): AppState
  /** 淺合併 patch 並通知 listeners（通知期間 unsubscribe 都安全：迭代副本）。 */
  setState(patch: Partial<AppState>): void
  /** 回 unsubscribe 函式。 */
  subscribe(listener: StateListener): () => void
}

export function createStore(initial: AppState = createInitialState()): Store {
  let state = initial
  const listeners = new Set<StateListener>()
  return {
    getState: () => state,
    setState(patch) {
      state = { ...state, ...patch }
      for (const listener of [...listeners]) listener(state)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

// ---------------------------------------------------------------------------
// 樂觀更新（§4.4）
// ---------------------------------------------------------------------------

export type OptimisticTaskPatch = TaskPatch & { completed_at?: TaskRow['completed_at'] }

function restoreKeys(current: TaskRow, before: TaskRow, keys: string[]): TaskRow {
  const restored: TaskRow = { ...current }
  const beforeRecord = before as unknown as Record<string, unknown>
  const restoredRecord = restored as unknown as Record<string, unknown>
  for (const key of keys) {
    restoredRecord[key] = beforeRecord[key]
  }
  return restored
}

/**
 * 樂觀更新一個任務：同時同步 state.tasks（主頁）與 state.allTasks（任務專頁），
 * 失敗時只還原 patch 涉及嘅 key（m7）。
 */
export async function optimisticUpdate(
  store: Store,
  id: string,
  patch: OptimisticTaskPatch,
  persist: (patch: TaskPatch) => Promise<unknown>,
  persistPatch: TaskPatch = patch,
): Promise<boolean> {
  const state = store.getState()
  const beforeInTasks = state.tasks.find((task) => task.id === id)
  const beforeInAll = state.allTasks.find((task) => task.id === id)
  const before = beforeInTasks ?? beforeInAll
  if (before === undefined) return false

  const snapshot: TaskRow = { ...before }
  const softDelete = patch.deleted_at !== undefined && patch.deleted_at !== null
  const updatedRow: TaskRow = { ...before, ...patch }

  const nextTasks = softDelete
    ? state.tasks.filter((task) => task.id !== id)
    : beforeInTasks !== undefined
      ? state.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task))
      : isVisibleTask(updatedRow, Date.now())
        ? [...state.tasks, updatedRow]
        : state.tasks

  const nextAllTasks = softDelete
    ? state.allTasks.filter((task) => task.id !== id)
    : beforeInAll !== undefined
      ? state.allTasks.map((task) => (task.id === id ? { ...task, ...patch } : task))
      : state.allTasks

  store.setState({ tasks: nextTasks, allTasks: nextAllTasks })

  try {
    await persist(persistPatch)
    return true
  } catch {
    const keys = Object.keys(patch)
    const curState = store.getState()

    let restoredTasks = curState.tasks
    if (beforeInTasks !== undefined) {
      const current = curState.tasks.find((task) => task.id === id)
      restoredTasks =
        current === undefined
          ? [...curState.tasks, snapshot]
          : curState.tasks.map((task) =>
              task.id === id ? restoreKeys(task, beforeInTasks, keys) : task,
            )
    } else if (curState.tasks.some((task) => task.id === id)) {
      restoredTasks = curState.tasks.filter((task) => task.id !== id)
    }

    let restoredAllTasks = curState.allTasks
    if (beforeInAll !== undefined) {
      const currentAll = curState.allTasks.find((task) => task.id === id)
      restoredAllTasks =
        currentAll === undefined
          ? [...curState.allTasks, snapshot]
          : curState.allTasks.map((task) =>
              task.id === id ? restoreKeys(task, beforeInAll, keys) : task,
            )
    }

    store.setState({ tasks: restoredTasks, allTasks: restoredAllTasks })
    return false
  }
}

// ---------------------------------------------------------------------------
// realtime merge helpers（§4.7）
// ---------------------------------------------------------------------------

/** 按 key upsert（回新陣列，唔 mutate 輸入）。 */
export function upsertByKey<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  incoming: T,
): T[] {
  const incomingKey = keyOf(incoming)
  const exists = rows.some((row) => keyOf(row) === incomingKey)
  return exists
    ? rows.map((row) => (keyOf(row) === incomingKey ? incoming : row))
    : [...rows, incoming]
}

/** 按 key 移除（回新陣列；key 唔存在就原樣回）。 */
export function removeByKey<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  key: string,
): T[] {
  return rows.filter((row) => keyOf(row) !== key)
}

/**
 * realtime merge 嘅任務收發點：
 * - tasks（主頁）：過 isVisibleTask → upsert 或移除
 * - allTasks（任務專頁，已載入時）：deleted_at === null → upsert，否則移除
 */
export function mergeTask(store: Store, row: TaskRow): void {
  const state = store.getState()
  const nextTasks = isVisibleTask(row, Date.now())
    ? upsertByKey(state.tasks, (t) => t.id, row)
    : removeByKey(state.tasks, (t) => t.id, row.id)
  const patch: Partial<AppState> = { tasks: nextTasks }
  if (state.allTasksLoaded) {
    patch.allTasks =
      row.deleted_at === null
        ? upsertByKey(state.allTasks, (t) => t.id, row)
        : removeByKey(state.allTasks, (t) => t.id, row.id)
  }
  store.setState(patch)
}

/** 事件 merge（upsert by id）——窗口內外判斷喺 realtime.ts。 */
export function mergeEvent(store: Store, row: EventRow): void {
  store.setState({ events: upsertByKey(store.getState().events, (e) => e.id, row) })
}

/** allEvents merge（已載入時同步更新全量事件清單）。 */
export function mergeAllEvent(store: Store, row: EventRow): void {
  const state = store.getState()
  if (!state.allEventsLoaded) return
  store.setState({ allEvents: upsertByKey(state.allEvents, (e) => e.id, row) })
}

/** system_meta merge（upsert by key）。 */
export function mergeMeta(store: Store, row: SystemMetaRow): void {
  store.setState({ meta: upsertByKey(store.getState().meta, (m) => m.key, row) })
}

/** tag 目錄 merge（upsert by name）。 */
export function mergeTag(store: Store, row: TagRow): void {
  store.setState({ tags: upsertByKey(store.getState().tags, (t) => t.name, row) })
}

/** cycle_days merge：更新 cycleToday（今日）及 cycleDays 對照表。 */
export function mergeCycleDay(store: Store, row: CycleDayRow, todayStr: string): void {
  const state = store.getState()
  const nextMap = new Map(state.cycleDays)
  nextMap.set(row.date, row.day_label)
  const patch: Partial<AppState> = { cycleDays: nextMap }
  if (row.date === todayStr) patch.cycleToday = row
  store.setState(patch)
}

/** 依目前 relevanceRules 即時重算本地事件列表嘅 relevance，令 UI 零延遲更新。 */
function applyRulesToEvents(
  rows: readonly EventRow[],
  rules: readonly EventRelevanceRuleRow[],
): EventRow[] {
  let changed = false
  const next = rows.map((row) => {
    const rel = classifyEventTitle(row.title, rules).relevance
    if (rel === row.relevance) return row
    changed = true
    return { ...row, relevance: rel }
  })
  return changed ? next : (rows as EventRow[])
}

/** relevanceRules merge（upsert by id）並即時反映喺本地事件列表。 */
export function mergeRelevanceRule(store: Store, row: EventRelevanceRuleRow): void {
  const state = store.getState()
  const nextRules = upsertByKey(state.relevanceRules, (r) => r.id, row)
  store.setState({
    relevanceRules: nextRules,
    events: applyRulesToEvents(state.events, nextRules),
    allEvents: state.allEventsLoaded ? applyRulesToEvents(state.allEvents, nextRules) : state.allEvents,
  })
}

/** relevanceRules 移除並即時反映喺本地事件列表。 */
export function removeRelevanceRule(store: Store, id: string): void {
  const state = store.getState()
  const nextRules = removeByKey(state.relevanceRules, (r) => r.id, id)
  store.setState({
    relevanceRules: nextRules,
    events: applyRulesToEvents(state.events, nextRules),
    allEvents: state.allEventsLoaded ? applyRulesToEvents(state.allEvents, nextRules) : state.allEvents,
  })
}
