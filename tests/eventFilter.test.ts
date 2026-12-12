import { describe, expect, it } from 'vitest'
import {
  classifyEventTitle,
  countActiveAdvancedEventFilters,
  countUnclassifiedTitles,
  createDefaultEventFilter,
  dedupEventsForDisplay,
  extractSourceCalendars,
  filterEvents,
  groupEventsByDate,
  isDefaultEventFilter,
  normalizeEventTitle,
  summarizeDistinctTitles,
  type EventFilterState,
} from '../src/lib/eventFilter'
import type { EventRelevanceRuleRow, EventRow } from '../src/lib/types'

// 基準：HK 2026-12-12（六）12:00（UTC 04:00）
const NOW = Date.UTC(2026, 11, 12, 4, 0, 0)

let seq = 0
function ev(overrides: Partial<EventRow> = {}): EventRow {
  seq += 1
  return {
    id: `work_ev${seq}`,
    google_event_id: `ev${seq}`,
    account_key: 'work',
    source_calendar: '2. 學生相關',
    title: `活動 ${seq}`,
    description: '',
    location: '',
    start_time: '2026-12-12T01:00:00.000Z', // HK 2026-12-12 09:00（星期六）
    end_time: '2026-12-12T02:00:00.000Z', // HK 10:00
    is_all_day: false,
    relevance: 'context',
    day_cycle: 'A',
    series_id: null,
    recurrence_note: null,
    cancelled_at: null,
    calendar_status: 'confirmed',
    last_synced_at: '2026-12-12T00:00:00.000Z',
    ...overrides,
  }
}

function rule(
  match_type: 'exact' | 'keyword',
  pattern: string,
  relevance: 'linked' | 'context' | 'noise',
): EventRelevanceRuleRow {
  seq += 1
  return {
    id: `r-${seq}`,
    match_type,
    pattern,
    pattern_key: normalizeEventTitle(pattern),
    relevance,
    created_at: '2026-12-12T00:00:00.000Z',
    updated_at: '2026-12-12T00:00:00.000Z',
  }
}

function withFilter(patch: Partial<EventFilterState>): EventFilterState {
  return { ...createDefaultEventFilter(), ...patch }
}

describe('normalizeEventTitle 與 dedupEventsForDisplay', () => {
  it('去除空格與大小寫差異：「放學ICU」與「放學 ICU」正規化相同', () => {
    expect(normalizeEventTitle('放學ICU')).toBe('放學icu')
    expect(normalizeEventTitle(' 放學\u3000ICU ')).toBe('放學icu')
  })

  it('work + personal 同正規化標題且 5 分鐘內 → 只保留 work；personal 獨有事件保留', () => {
    const w = ev({
      id: 'work_1',
      account_key: 'work',
      title: '放學 ICU',
      start_time: '2026-12-12T07:00:00.000Z',
    })
    const pDup = ev({
      id: 'personal_1',
      account_key: 'personal',
      title: '放學ICU',
      start_time: '2026-12-12T07:02:00.000Z',
    })
    const pOwn = ev({
      id: 'personal_2',
      account_key: 'personal',
      title: '牙醫覆診',
      start_time: '2026-12-12T09:00:00.000Z',
    })
    expect(dedupEventsForDisplay([w, pDup, pOwn]).map((e) => e.id)).toEqual([
      'work_1',
      'personal_2',
    ])
  })
})

describe('classifyEventTitle 與 summarizeDistinctTitles', () => {
  const rules = [
    rule('keyword', '觀課', 'linked'),
    rule('keyword', '常識', 'linked'),
    rule('exact', '常識科 行政雜項', 'noise'),
  ]

  it('exact 規則優先於 keyword 與 Day 標記', () => {
    expect(classifyEventTitle('常識科行政雜項', rules).relevance).toBe('noise')
    expect(classifyEventTitle('常識科行政雜項', rules).source).toBe('exact')
    expect(classifyEventTitle('P3 觀課', rules).relevance).toBe('linked')
    expect(classifyEventTitle('P3 觀課', rules).source).toBe('keyword')
    expect(classifyEventTitle('Day B', rules)).toMatchObject({
      relevance: 'noise',
      source: 'day-marker',
    })
    expect(classifyEventTitle('全校早會', rules)).toMatchObject({
      relevance: 'context',
      source: 'default',
    })
  })

  it('summarizeDistinctTitles 合併空格變體、排除 Day 標記並準確計數未分類', () => {
    const rows = [
      ev({ id: 'w1', account_key: 'work', title: '放學 ICU' }),
      ev({ id: 'p1', account_key: 'personal', title: '放學ICU' }), // 去重
      ev({
        id: 'w2',
        account_key: 'work',
        title: '放學 ICU',
        start_time: '2026-12-13T07:00:00.000Z',
      }),
      ev({ id: 'w3', account_key: 'work', title: 'P4 觀課' }),
      ev({ id: 'w4', account_key: 'work', title: 'Day A' }), // 忽略
    ]
    const summaries = summarizeDistinctTitles(rows, rules)
    expect(summaries.map((s) => ({ title: s.displayTitle, count: s.count, un: s.unclassified }))).toEqual([
      { title: '放學 ICU', count: 2, un: true },
      { title: 'P4 觀課', count: 1, un: false },
    ])
    expect(countUnclassifiedTitles(summaries)).toBe(1)
  })

  it('summarizeDistinctTitles 配合 filterEvents 只列出目前篩選範圍內嘅標題（含 includeCancelled 選項）', () => {
    const rows = [
      ev({ id: 'a1', source_calendar: '2. 學生相關', title: '放學 ICU' }),
      ev({ id: 'b1', source_calendar: '1. 教師相關', title: '教師會議' }),
      ev({
        id: 'c1',
        source_calendar: '2. 學生相關',
        title: '已取消活動',
        cancelled_at: '2026-12-12T00:00:00.000Z',
      }),
    ]
    const filtered = filterEvents(
      rows,
      withFilter({ sourceCalendars: ['2. 學生相關'], hideCancelled: false }),
      NOW,
    )
    expect(
      summarizeDistinctTitles(filtered, rules, { includeCancelled: true }).map((s) => s.displayTitle),
    ).toEqual(['已取消活動', '放學 ICU'])
    expect(
      summarizeDistinctTitles(filtered, rules, { includeCancelled: false }).map((s) => s.displayTitle),
    ).toEqual(['放學 ICU'])
  })
})

describe('filterEvents 與 groupEventsByDate', () => {
  it('預設篩選：今日 + linked/context（隱藏 noise 同 cancelled）', () => {
    const okToday = ev({ id: 'ok', relevance: 'linked' })
    const noiseToday = ev({ id: 'noise', relevance: 'noise', title: 'Day A' })
    const cancelled = ev({ id: 'can', cancelled_at: '2026-12-12T00:00:00.000Z' })
    const tomorrow = ev({
      id: 'tmr',
      start_time: '2026-12-13T01:00:00.000Z',
      end_time: '2026-12-13T02:00:00.000Z',
    })
    const res = filterEvents([okToday, noiseToday, cancelled, tomorrow], createDefaultEventFilter(), NOW)
    expect(res.map((e) => e.id)).toEqual(['ok'])
  })

  it('基礎篩選：keyword（title/description/location＋忽略空格）、Day A-F、星期幾', () => {
    const a = ev({
      id: 'a',
      title: '放學 ICU',
      location: '禮堂',
      day_cycle: 'C',
      start_time: '2026-12-14T01:00:00.000Z', // HK 2026-12-14（星期一）09:00
      end_time: '2026-12-14T02:00:00.000Z',
    })
    const b = ev({
      id: 'b',
      title: '其他會議',
      description: '討論 禮堂 安排',
      day_cycle: 'D',
      start_time: '2026-12-15T01:00:00.000Z', // 星期二
      end_time: '2026-12-15T02:00:00.000Z',
    })
    expect(
      filterEvents([a, b], withFilter({ dateMode: 'all', keyword: '放學ICU' }), NOW).map(
        (e) => e.id,
      ),
    ).toEqual(['a'])
    expect(
      filterEvents([a, b], withFilter({ dateMode: 'all', keyword: '禮堂' }), NOW).map((e) => e.id),
    ).toEqual(['a', 'b'])
    expect(
      filterEvents([a, b], withFilter({ dateMode: 'all', dayCycles: ['C'] }), NOW).map((e) => e.id),
    ).toEqual(['a'])
    expect(
      filterEvents([a, b], withFilter({ dateMode: 'all', weekdays: [2] }), NOW).map((e) => e.id),
    ).toEqual(['b'])
  })

  it('進階篩選：來源日曆、全日/有時間、時段、帳號、有地點/備註、顯示已取消', () => {
    const morning = ev({
      id: 'm',
      account_key: 'work',
      source_calendar: '1. 教師相關',
      location: 'Room 101',
      start_time: '2026-12-12T01:00:00.000Z', // HK 09:00 上午
      end_time: '2026-12-12T02:00:00.000Z',
    })
    const afternoon = ev({
      id: 'a',
      account_key: 'personal',
      source_calendar: 'primary',
      description: '帶文件',
      start_time: '2026-12-12T06:00:00.000Z', // HK 14:00 下午
      end_time: '2026-12-12T07:00:00.000Z',
    })
    const allday = ev({
      id: 'ad',
      is_all_day: true,
      source_calendar: '香港節慶假日',
      start_time: '2026-12-11T16:00:00.000Z', // HK 12-12 00:00
      end_time: '2026-12-12T16:00:00.000Z',
    })
    const cancelled = ev({ id: 'c', cancelled_at: '2026-12-12T00:00:00.000Z' })
    const all = [morning, afternoon, allday, cancelled]

    expect(extractSourceCalendars(all).sort()).toEqual(
      ['1. 教師相關', '2. 學生相關', 'primary', '香港節慶假日'].sort(),
    )
    expect(filterEvents(all, withFilter({ sourceCalendars: ['1. 教師相關'] }), NOW).map((e) => e.id)).toEqual(['m'])
    expect(filterEvents(all, withFilter({ allDayMode: 'allday' }), NOW).map((e) => e.id)).toEqual(['ad'])
    expect(filterEvents(all, withFilter({ timeOfDay: ['afternoon'] }), NOW).map((e) => e.id)).toEqual(['a'])
    expect(filterEvents(all, withFilter({ account: 'personal' }), NOW).map((e) => e.id)).toEqual(['a'])
    expect(filterEvents(all, withFilter({ hasLocation: true }), NOW).map((e) => e.id)).toEqual(['m'])
    expect(filterEvents(all, withFilter({ hasDescription: true }), NOW).map((e) => e.id)).toEqual(['a'])
    expect(filterEvents(all, withFilter({ hideCancelled: false }), NOW).map((e) => e.id)).toContain('c')
  })

  it('groupEventsByDate 按日期升序分組並附帶 Day 標籤', () => {
    const d2 = ev({
      id: 'd2',
      day_cycle: 'B',
      start_time: '2026-12-13T01:00:00.000Z',
      end_time: '2026-12-13T02:00:00.000Z',
    })
    const d1 = ev({
      id: 'd1',
      day_cycle: null,
      start_time: '2026-12-12T01:00:00.000Z',
      end_time: '2026-12-12T02:00:00.000Z',
    })
    const groups = groupEventsByDate([d2, d1], new Map([['2026-12-12', 'A']]))
    expect(groups.map((g) => ({ date: g.dateStr, day: g.dayCycle }))).toEqual([
      { date: '2026-12-12', day: 'A' },
      { date: '2026-12-13', day: 'B' },
    ])
  })

  it('countActiveAdvancedEventFilters 與 isDefaultEventFilter 正確反映狀態', () => {
    const def = createDefaultEventFilter()
    expect(countActiveAdvancedEventFilters(def)).toBe(0)
    expect(isDefaultEventFilter(def)).toBe(true)

    const adv = withFilter({ account: 'work', hasLocation: true, hideCancelled: false })
    expect(countActiveAdvancedEventFilters(adv)).toBe(3)
    expect(isDefaultEventFilter(adv)).toBe(false)
  })
})
