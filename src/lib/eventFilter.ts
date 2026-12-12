/**
 * 事件相關性規則、顯示層去重、標題統計與事件篩選純邏輯（事件專頁）。
 * 標題正規化同兩層相關性順序與 Postgres migration 20261212000000 保持 1:1 一致。
 * 全部日期與時段統一以 HKT（Asia/Hong_Kong）計算。唔碰 DOM、唔碰 supabase。
 */
import { sortWithinDay } from './eventQuery'
import { addDays, formatGroupTitle, hkDayStartEpoch, hkTodayDateString, toHkParts } from './time'
import type { EventRelevance, EventRelevanceRuleRow, EventRow } from './types'

const CLONE_TOLERANCE_MS = 5 * 60 * 1000
const DAY_MARKER_RE = /^Day\s*[A-FＡ-Ｆ]/

export const DEFAULT_EVENT_RELEVANCES: readonly EventRelevance[] = ['linked', 'context']
export const CYCLE_DAY_LABELS = ['A', 'B', 'C', 'D', 'E', 'F'] as const

export type EventDateMode = 'today' | '7d' | '30d' | 'past30d' | 'all' | 'range'
export type EventAllDayMode = 'all' | 'allday' | 'timed'
export type EventTimeOfDay = 'morning' | 'afternoon' | 'evening'
export type EventAccountFilter = 'all' | 'work' | 'personal'

export interface EventFilterState {
  // 基礎（預設顯示）
  relevances: EventRelevance[]
  keyword: string
  dateMode: EventDateMode
  dateFrom: string
  dateTo: string
  dayCycles: string[]
  weekdays: number[]
  // 進階（可收合）
  sourceCalendars: string[]
  allDayMode: EventAllDayMode
  timeOfDay: EventTimeOfDay[]
  account: EventAccountFilter
  hasLocation: boolean
  hasDescription: boolean
  hideCancelled: boolean
}

export interface TitleClassification {
  relevance: EventRelevance
  source: 'exact' | 'day-marker' | 'keyword' | 'default'
  matchedRule: EventRelevanceRuleRow | null
}

export interface DistinctTitleSummary {
  key: string
  displayTitle: string
  count: number
  calendars: string[]
  classification: TitleClassification
  unclassified: boolean
}

export interface EventDateGroup {
  dateStr: string
  label: string
  dayCycle: string | null
  events: EventRow[]
}

/**
 * 標題正規化：去除所有空白（含全形空格、NBSP、零寬空白）並轉小寫。
 * 「放學ICU」與「放學 ICU」→ 同一個 key '放學icu'。
 */
export function normalizeEventTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u2060\u3000\ufeff\u180e]+/g, '')
}

/** 校曆循環日標記事件（例如 'Day A'、'Day Ｆ'）。 */
export function isDayMarkerTitle(title: string): boolean {
  return DAY_MARKER_RE.test(title.trim())
}

/**
 * 顯示層去重：同一正規化標題＋|start_time 差| ≤ 5 分鐘喺 work + personal 各一份 →
 * 只保留 work，濾走 personal 副本；已取消嘅 work 唔壓住 personal。
 */
export function dedupEventsForDisplay(rows: readonly EventRow[]): EventRow[] {
  const workStarts = new Map<string, number[]>()
  for (const row of rows) {
    if (row.account_key !== 'work' || row.cancelled_at !== null) continue
    const key = normalizeEventTitle(row.title)
    if (key === '') continue
    const ms = Date.parse(row.start_time)
    const list = workStarts.get(key)
    if (list === undefined) workStarts.set(key, [ms])
    else list.push(ms)
  }
  return rows.filter((row) => {
    if (row.account_key !== 'personal') return true
    const key = normalizeEventTitle(row.title)
    if (key === '') return true
    const starts = workStarts.get(key)
    if (starts === undefined) return true
    const ms = Date.parse(row.start_time)
    return !starts.some((w) => Math.abs(ms - w) <= CLONE_TOLERANCE_MS)
  })
}

const RELEVANCE_PRIORITY: Record<string, number> = { linked: 0, noise: 1, context: 2 }

/**
 * 兩層相關性計算（與 DB compute_event_relevance 一致）：
 * 1. exact 標題規則優先
 * 2. Day A–F 標記 → noise
 * 3. keyword 包含規則（多條命中時 linked > noise > context，同級長字優先）
 * 4. 預設 context
 */
export function classifyEventTitle(
  title: string,
  rules: readonly EventRelevanceRuleRow[],
): TitleClassification {
  const norm = normalizeEventTitle(title)
  if (norm === '') return { relevance: 'context', source: 'default', matchedRule: null }

  for (const rule of rules) {
    if (rule.match_type !== 'exact') continue
    const ruleKey = rule.pattern_key ?? normalizeEventTitle(rule.pattern)
    if (ruleKey === norm) {
      return {
        relevance: rule.relevance as EventRelevance,
        source: 'exact',
        matchedRule: rule,
      }
    }
  }

  if (isDayMarkerTitle(title)) {
    return { relevance: 'noise', source: 'day-marker', matchedRule: null }
  }

  let bestRule: EventRelevanceRuleRow | null = null
  let bestKeyLen = -1
  let bestRank = 99
  for (const rule of rules) {
    if (rule.match_type !== 'keyword') continue
    const ruleKey = rule.pattern_key ?? normalizeEventTitle(rule.pattern)
    if (ruleKey === '' || !norm.includes(ruleKey)) continue
    const rank = RELEVANCE_PRIORITY[rule.relevance] ?? 9
    if (rank < bestRank || (rank === bestRank && ruleKey.length > bestKeyLen)) {
      bestRule = rule
      bestRank = rank
      bestKeyLen = ruleKey.length
    }
  }

  if (bestRule !== null) {
    return {
      relevance: bestRule.relevance as EventRelevance,
      source: 'keyword',
      matchedRule: bestRule,
    }
  }

  return { relevance: 'context', source: 'default', matchedRule: null }
}

/**
 * 彙整不重複標題清單（「管理分類」面板＋底部「事件」tab 未分類 badge 用）。
 * 基於去重後嘅非取消事件；自動跳過 Day A–F 循環日標記（除非已有 exact 規則）。
 */
export function summarizeDistinctTitles(
  events: readonly EventRow[],
  rules: readonly EventRelevanceRuleRow[],
  options?: { includeCancelled?: boolean },
): DistinctTitleSummary[] {
  const deduped = dedupEventsForDisplay(events).filter(
    (e) => options?.includeCancelled === true || e.cancelled_at === null,
  )
  const exactKeys = new Set<string>(
    rules
      .filter((r) => r.match_type === 'exact')
      .map((r) => r.pattern_key ?? normalizeEventTitle(r.pattern)),
  )

  const groups = new Map<
    string,
    { titleFreq: Map<string, number>; count: number; calendars: Set<string> }
  >()

  for (const ev of deduped) {
    const trimmed = ev.title.trim()
    const key = normalizeEventTitle(trimmed)
    if (key === '') continue
    if (isDayMarkerTitle(trimmed) && !exactKeys.has(key)) continue

    let entry = groups.get(key)
    if (entry === undefined) {
      entry = { titleFreq: new Map(), count: 0, calendars: new Set() }
      groups.set(key, entry)
    }
    entry.count += 1
    entry.titleFreq.set(trimmed, (entry.titleFreq.get(trimmed) ?? 0) + 1)
    if (ev.source_calendar !== null && ev.source_calendar !== '') {
      entry.calendars.add(ev.source_calendar)
    }
  }

  const summaries: DistinctTitleSummary[] = []
  for (const [key, entry] of groups) {
    let displayTitle = ''
    let topFreq = -1
    for (const [t, freq] of entry.titleFreq) {
      if (freq > topFreq || (freq === topFreq && t.length < displayTitle.length)) {
        displayTitle = t
        topFreq = freq
      }
    }
    const classification = classifyEventTitle(displayTitle, rules)
    summaries.push({
      key,
      displayTitle,
      count: entry.count,
      calendars: [...entry.calendars].sort((a, b) => a.localeCompare(b, 'zh-Hant')),
      classification,
      unclassified: classification.source === 'default',
    })
  }

  // 未分類同高頻優先顯示，方便逐項清場；再按字母序穩定排列
  return summaries.sort(
    (a, b) => b.count - a.count || a.displayTitle.localeCompare(b.displayTitle, 'zh-Hant'),
  )
}

/** 未分類嘅 distinct 標題數（底部「事件」tab badge 用）。 */
export function countUnclassifiedTitles(summaries: readonly DistinctTitleSummary[]): number {
  let n = 0
  for (const s of summaries) {
    if (s.unclassified) n += 1
  }
  return n
}

export function createDefaultEventFilter(): EventFilterState {
  return {
    relevances: [...DEFAULT_EVENT_RELEVANCES],
    keyword: '',
    dateMode: 'today',
    dateFrom: '',
    dateTo: '',
    dayCycles: [],
    weekdays: [],
    sourceCalendars: [],
    allDayMode: 'all',
    timeOfDay: [],
    account: 'all',
    hasLocation: false,
    hasDescription: false,
    hideCancelled: true,
  }
}

/** 取得事件所屬嘅 HKT 開始日曆日（YYYY-MM-DD）。 */
export function eventHkDate(row: Pick<EventRow, 'start_time'>): string {
  return hkTodayDateString(Date.parse(row.start_time))
}

function getTimeOfDay(startMs: number): EventTimeOfDay {
  const hour = toHkParts(startMs).hour
  if (hour < 12) return 'morning'
  if (hour < 18) return 'afternoon'
  return 'evening'
}

function matchesDateRange(row: EventRow, filter: EventFilterState, todayStr: string): boolean {
  if (filter.dateMode === 'all') return true
  const startMs = Date.parse(row.start_time)
  const endMs = Date.parse(row.end_time)

  let rangeStartStr = ''
  let rangeEndStr = ''
  switch (filter.dateMode) {
    case 'today':
      rangeStartStr = todayStr
      rangeEndStr = todayStr
      break
    case '7d':
      rangeStartStr = todayStr
      rangeEndStr = addDays(todayStr, 6)
      break
    case '30d':
      rangeStartStr = todayStr
      rangeEndStr = addDays(todayStr, 29)
      break
    case 'past30d':
      rangeStartStr = addDays(todayStr, -29)
      rangeEndStr = todayStr
      break
    case 'range':
      rangeStartStr = filter.dateFrom
      rangeEndStr = filter.dateTo
      break
  }

  if (rangeStartStr !== '') {
    const startBound = hkDayStartEpoch(rangeStartStr)
    if (endMs <= startBound && startMs < startBound) return false
  }
  if (rangeEndStr !== '') {
    const endExclusive = hkDayStartEpoch(addDays(rangeEndStr, 1))
    if (startMs >= endExclusive) return false
  }
  return true
}

/** 篩選事件（自動執行顯示層去重）。 */
export function filterEvents(
  rows: readonly EventRow[],
  filter: EventFilterState,
  now: number,
  cycleMap?: ReadonlyMap<string, string>,
): EventRow[] {
  const todayStr = hkTodayDateString(now)
  const deduped = dedupEventsForDisplay(rows)
  const kwRaw = filter.keyword.trim().toLowerCase()
  const kwNorm = normalizeEventTitle(filter.keyword)
  const relSet = filter.relevances.length > 0 ? new Set<string>(filter.relevances) : null
  const daySet = filter.dayCycles.length > 0 ? new Set<string>(filter.dayCycles) : null
  const weekdaySet = filter.weekdays.length > 0 ? new Set<number>(filter.weekdays) : null
  const calSet = filter.sourceCalendars.length > 0 ? new Set<string>(filter.sourceCalendars) : null
  const todSet = filter.timeOfDay.length > 0 ? new Set<EventTimeOfDay>(filter.timeOfDay) : null

  return deduped.filter((row) => {
    if (filter.hideCancelled && row.cancelled_at !== null) return false
    if (relSet !== null && !relSet.has(row.relevance)) return false
    if (filter.account !== 'all' && row.account_key !== filter.account) return false
    if (filter.allDayMode === 'allday' && !row.is_all_day) return false
    if (filter.allDayMode === 'timed' && row.is_all_day) return false
    if (filter.hasLocation && row.location.trim() === '') return false
    if (filter.hasDescription && row.description.trim() === '') return false

    if (calSet !== null) {
      const cal = row.source_calendar ?? ''
      if (!calSet.has(cal)) return false
    }

    if (kwRaw !== '') {
      const hay = `${row.title}\n${row.description}\n${row.location}`.toLowerCase()
      const hitRaw = hay.includes(kwRaw)
      const hitNorm = kwNorm !== '' && normalizeEventTitle(row.title).includes(kwNorm)
      if (!hitRaw && !hitNorm) return false
    }

    if (!matchesDateRange(row, filter, todayStr)) return false

    const startMs = Date.parse(row.start_time)
    const hkDate = hkTodayDateString(startMs)

    if (daySet !== null) {
      const cycle = row.day_cycle ?? cycleMap?.get(hkDate) ?? null
      if (cycle === null || !daySet.has(cycle)) return false
    }

    if (weekdaySet !== null) {
      const wd = toHkParts(startMs).weekday
      if (!weekdaySet.has(wd)) return false
    }

    if (todSet !== null) {
      if (row.is_all_day) return false
      if (!todSet.has(getTimeOfDay(startMs))) return false
    }

    return true
  })
}

/** 把篩選後嘅事件按 HKT 開始日期分組，日期升序、日內由 sortWithinDay 排序。 */
export function groupEventsByDate(
  rows: readonly EventRow[],
  cycleMap?: ReadonlyMap<string, string>,
): EventDateGroup[] {
  const map = new Map<string, EventRow[]>()
  for (const row of rows) {
    const dateStr = eventHkDate(row)
    const bucket = map.get(dateStr)
    if (bucket === undefined) map.set(dateStr, [row])
    else bucket.push(row)
  }

  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dateStr, items]) => {
      const dayCycle =
        items.find((e) => e.day_cycle !== null)?.day_cycle ?? cycleMap?.get(dateStr) ?? null
      return {
        dateStr,
        label: formatGroupTitle('', dateStr),
        dayCycle,
        events: sortWithinDay(items),
      }
    })
}

/** 抽出所有唔重複嘅來源日曆名（排序後俾進階篩選用）。 */
export function extractSourceCalendars(rows: readonly EventRow[]): string[] {
  const set = new Set<string>()
  for (const row of rows) {
    if (row.source_calendar !== null && row.source_calendar !== '') {
      set.add(row.source_calendar)
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hant'))
}

export function countActiveAdvancedEventFilters(filter: EventFilterState): number {
  let count = 0
  if (filter.sourceCalendars.length > 0) count += 1
  if (filter.allDayMode !== 'all') count += 1
  if (filter.timeOfDay.length > 0) count += 1
  if (filter.account !== 'all') count += 1
  if (filter.hasLocation) count += 1
  if (filter.hasDescription) count += 1
  if (!filter.hideCancelled) count += 1
  return count
}

export function isDefaultEventFilter(filter: EventFilterState): boolean {
  if (filter.keyword.trim() !== '') return false
  if (filter.dateMode !== 'today') return false
  if (filter.dayCycles.length > 0) return false
  if (filter.weekdays.length > 0) return false
  if (
    filter.relevances.length !== DEFAULT_EVENT_RELEVANCES.length ||
    !DEFAULT_EVENT_RELEVANCES.every((r) => filter.relevances.includes(r))
  ) {
    return false
  }
  return countActiveAdvancedEventFilters(filter) === 0
}
