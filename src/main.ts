/**
 * DOM 綁定層 —— Phase 2 Step 12 全量接線。純邏輯一律喺 src/lib/；
 * 本檔只做 state → DOM render、事件委派、IO 呼叫嘅 orchestration。
 *
 * Boot 流程（plan §4.9）：
 *   getSupabase()（env 缺 → 全頁錯誤）→ 事件委派 → onAuthStateChange →
 *   INITIAL_SESSION / SIGNED_IN / 「重試」→ enterReady()（M1：共用同一條路）：
 *   resolveCurrentView()（登入閘）→ login / blocked / error 就停
 *   （零資料查詢、零訂閱）；ready → 先訂閱 realtime（m5，唔等 initial load）→
 *   loadAll() → startClock()（M3：60s tick + 跨日 resync）。
 *
 * Render 模型：store.subscribe → scheduleRender（microtask 合併同 tick 多次 setState；
 * IME 組字期間 defer，compositionend／blur 才 flush，m8）→ 全量重繪 #app。
 * 焦點保全：render 前 captureFocus（activeElement 嘅 data-field/data-task-id +
 * caret + 未 commit 草稿），render 後 restoreFocus——realtime 更新唔會食走
 * 打字中嘅焦點。草稿只保留「真係 dirty」值（M2）：capture 時對照 store state
 * 欄位值，state 變過（rollback／遠端更新）就唔再覆蓋，唔會將失敗值寫返上 DOM。
 *
 * 互動模型：pointerdown 解析手勢目標即刻鎖定入 pendingGesture（三個全 null 嘅真空白照存
 * 但唔 commit）；動作同 commit 一律留待 click。動作一律喺 click 派發——detail===0（鍵盤
 * Enter/Space）由 event target 現場解析；detail>0（指標 tap）用按下時鎖定嘅目標，
 * mid-press render 換走節點都唔會漂移（動作 handler 只讀 dataset，detach 後仍讀得到）；
 * pointercancel 清空鎖定。
 */
import type { AuthChangeEvent, Session, SupabaseClient } from '@supabase/supabase-js'
import {
  deleteRelevanceRule,
  deleteTag,
  fetchAllCycleDays,
  fetchAllEvents,
  fetchAllTasks,
  fetchEvents,
  fetchRelevanceRules,
  fetchSystemMeta,
  fetchTags,
  fetchTaskRowsWithTag,
  fetchTaskTagRows,
  fetchTasks,
  fetchTodayCycleDay,
  insertRelevanceRule,
  insertTag,
  insertTask,
  updateRelevanceRule,
  updateTask,
  updateTaskTags,
  type TaskPatch,
} from './lib/api'
import { resolveCurrentView, signIn } from './lib/auth'
import { isDraftDirty } from './lib/draft'
import {
  CYCLE_DAY_LABELS,
  classifyEventTitle,
  countActiveAdvancedEventFilters,
  countUnclassifiedTitles,
  createDefaultEventFilter,
  extractSourceCalendars,
  filterEvents,
  groupEventsByDate,
  isDefaultEventFilter,
  normalizeEventTitle,
  summarizeDistinctTitles,
  type DistinctTitleSummary,
  type EventAccountFilter,
  type EventAllDayMode,
  type EventDateMode,
  type EventTimeOfDay,
} from './lib/eventFilter'
import { buildEventWindow, eventState, filterClones, groupEvents } from './lib/eventQuery'
import { subscribeRealtime, type RealtimeHandle } from './lib/realtime'
import { shouldResyncNow } from './lib/resync'
import {
  createInitialState,
  createStore,
  mergeRelevanceRule,
  mergeTag,
  mergeTask,
  optimisticUpdate,
  removeRelevanceRule,
  type AppState,
  type OptimisticTaskPatch,
} from './lib/store'
import { syncWarnings } from './lib/syncStatus'
import { orderTagsForTask, stripTag, toggleTagOnTask, validateTagName } from './lib/tagCatalog'
import {
  clearAllDrafts,
  clearDraft,
  MANAGE_DRAFT_KEY,
  readDraft,
  saveDraft,
  taskDraftKey,
} from './lib/tagDraft'
import {
  countActiveAdvancedTaskFilters,
  createDefaultTaskFilter,
  filterTasks,
  isDefaultTaskFilter,
  type TaskCompletedMode,
  type TaskCreatedMode,
  type TaskDueMode,
} from './lib/taskFilter'
import { isVisibleTask, parkPatch, pinPatch, sortTasks, tagUsageCounts, toggleStatus } from './lib/taskQuery'
import {
  addDays,
  formatDdMm,
  formatGroupTitle,
  formatHm,
  formatRange,
  hkTodayDateString,
  toHkParts,
} from './lib/time'
import { createToggleGuard, toggleKey, type ToggleAction } from './lib/toggleGuard'
import type {
  AppTab,
  CycleDayRow,
  EventRelevance,
  EventRelevanceRuleRow,
  EventRow,
  SystemMetaRow,
  TagRow,
  TaskPriority,
  TaskRow,
  TaskStatus,
} from './lib/types'
import { getSupabase } from './lib/supabase'

// ---------------------------------------------------------------------------
// 常數與 DOM refs
// ---------------------------------------------------------------------------

/** 寫入失敗統一 toast（§4.11）。 */
const ROLLBACK_TOAST = '⚠️ 儲存失敗，已還原'
const DELETE_CONFIRM_TEXT = '確認刪除任務？任務會從列表移除。'
// m2：唔好一律講「已還原」——按實際發生咗乜講
/** INSERT 本身失敗（新增任務／tag）：乜都冇寫入過，唔存在「還原」。 */
const INSERT_FAILED_TOAST = '⚠️ 新增失敗'
/** 批量移除 tag 中途失敗：前面行已寫入 DB，唔可以話「已還原」。 */
const TAG_PARTIAL_REMOVE_TOAST = '⚠️ 部分任務已更新，目錄未刪除'
/** 批量移除 tag 第一步（撈行）失敗：未寫任何嘢，純粹操作失敗。 */
const ACTION_FAILED_TOAST = '⚠️ 操作失敗，請重試'
// N7：批量移除 tag **第一行**就失敗——一行都未更新過，唔係「部分已更新」。
const TAG_REMOVE_FAILED_TOAST = '⚠️ 移除失敗，請重試'
// N7：insertTag 已成功（tag 已寫入 public.tags，design D2 接受嘅中間態），
// 之後套用到任務失敗——唔係「已還原」，如實講「已入目錄但未套用」。
const TAG_CATALOG_ONLY_TOAST = '⚠️ 標籤已加入目錄，但未能套用到任務'

const PRIORITY_ZH: Record<string, string> = { critical: '緊急', high: '高', medium: '中', low: '低' }
const PRIORITY_OPTIONS: Array<[string, string]> = [
  ['critical', '緊急'],
  ['high', '高'],
  ['medium', '中'],
  ['low', '低'],
]
const CATEGORY_OPTIONS: Array<[string, string]> = [
  ['work', '工作'],
  ['personal', '個人'],
  ['other', '其他'],
]

/** 與 index.html 靜態骨架屏相同嘅標記——loading view 重用（重試時都唔會白屏）。 */
const SKELETON_HTML = `
  <div class="skeleton-screen" aria-hidden="true">
    <div class="skeleton skeleton-bar"></div>
    <div class="skeleton-cols">
      <div class="skeleton skeleton-panel"></div>
      <div class="skeleton skeleton-panel"></div>
    </div>
  </div>`

const app = document.getElementById('app') as HTMLElement
const toastEl = document.getElementById('toast') as HTMLElement
const dialogEl = document.getElementById('confirm-dialog') as HTMLDialogElement
const dialogTextEl = document.getElementById('confirm-text') as HTMLElement

const store = createStore()
store.subscribe(() => scheduleRender())

let client: SupabaseClient | null = null
let realtime: RealtimeHandle | null = null
/** 展開區「＋ 新增」tag 輸入框開緊邊個任務（null = 收起）。屬 UI 局部狀態，唔入 store。 */
let tagInputTaskId: string | null = null
/** render 後要把焦點交俾新開嘅 tag 輸入框（一次性）。 */
let focusTagInputOnce = false
/** 標籤輸入草稿（preserve-tag-draft）：key = `task:<taskId>` 或 `manage`。
 *  onInput 即時同步（收起路徑多條、節點可能已被換走，唔喺收起時先讀 DOM）；
 *  輸入框消失後保留，重開以 value 屬性預填。提交成功／任務被刪／登出先清。
 *  唔入 store——UI 局部狀態。 */
const tagDrafts = new Map<string, string>()
/** 離開 ready view（login／blocked／error）統一出口：清草稿＋tag 輸入框狀態。 */
function resetDraftUi(): void {
  tagInputTaskId = null
  focusTagInputOnce = false
  clearAllDrafts(tagDrafts)
}
let toastTimer: ReturnType<typeof setTimeout> | undefined
/** 當次 pointer 手勢嘅目標（按下時鎖定）；click 時優先用佢，避免 mid-press render 令目標漂移。 */
let pendingGesture: {
  actionEl: HTMLElement | null
  tagEl: HTMLElement | null
  rowEl: HTMLElement | null
  eventRowEl: HTMLElement | null
} | null = null
/** D17：window pointerup 保險 timer epoch，快速連續手勢時跳過過期 timer。 */
let pointerUpEpoch = 0
/** 管理分類面板 UI 局部狀態（唔入 store）。 */
let classifySubTab: 'titles' | 'keywords' = 'titles'
let classifyTitleFilter: 'unclassified' | 'classified' | 'all' = 'unclassified'
let classifyUseFilter = true
let classifySearch = ''
let classifyTitleLimit = 50
let resetClassifyScroll = false
let eventsDisplayLimit = 200
let loadingSecondary = false
let addingKeywordRule = false
/** 啱啱成功清空嘅輸入框 id——下一個 render 唔好還原草稿。 */
const skipDraftRestore = new Set<string>()

// m1：主動登出 flag——SIGNED_OUT 分支據此區分「用戶登出」同「refresh 失敗」。
let signingOut = false
// M4：新增任務／目錄 tag in-flight guard（防按住 Enter／double-click 重複提交）。
let addingTask = false
let addingCatalogTag = false
// Req2：toggle in-flight guard —— 同一任務同一控制（完成／置頂）寫入未完成前
// 擋第二次操作。module 持有一個 instance；taskRowMarkup（markup 路徑，經
// toggleBusyAttrs 查詢）同 toggleDone／togglePin（呼叫路徑，用 begin/end 包寫入）
// 共用，key 由 toggleKey 產生、兩邊字面一致。
const toggleGuard = createToggleGuard()
// m6：in-flight 寫入計數；>0 時 resync 延後，歸零先做。
let pendingWrites = 0
let resyncDeferred = false
// N2：最舊一筆 in-flight 寫入嘅開始時間（null = 冇 in-flight 寫入）——
// 偵測卡死（例如 TCP half-open 永遠唔 resolve）嘅寫入，唔好永久鎖死 resync。
let oldestPendingWriteAt: number | null = null
/** N2：pending 寫入超過咁耐就當疑似卡死，resync 唔再等。 */
const RESYNC_STALE_PENDING_MS = 15_000
// m8：IME 組字中——render defer，compositionend／blur 先 flush。
let composing = false
let compositionRenderPending = false
// M3：時鐘 tick（60s）＋跨日偵測；logout / blocked 清走。
let clockTimer: ReturnType<typeof setInterval> | undefined
let lastTodayStr: string | null = null
// M3：focus resync single-flight。
let resyncing = false
// M2：任務欄位 baseline（上次 capture 見到嘅 state 欄位值）——只保留真係 dirty 嘅草稿。
const fieldBaseline = new Map<string, string>()

// ---------------------------------------------------------------------------
// Boot 與認證閘
// ---------------------------------------------------------------------------

function readHashTab(): AppTab {
  const hash = location.hash.replace(/^#/, '')
  if (hash === 'tasks' || hash === 'events') return hash
  return 'home'
}

function boot(): void {
  store.setState({ tab: readHashTab() })
  wireDelegation()
  wireClockResync()
  try {
    client = getSupabase()
  } catch (error) {
    renderFatal(error instanceof Error ? error.message : '環境設定錯誤')
    return
  }
  client.auth.onAuthStateChange((event, session) => onAuthEvent(event, session))
}

let hadSession = false

function onAuthEvent(event: AuthChangeEvent, session: Session | null): void {
  const has = session !== null
  switch (event) {
    case 'INITIAL_SESSION':
      hadSession = has
      if (has) void enterApp()
      else store.setState({ view: 'login' }) // 無 session → login（零資料查詢、零訂閱）
      break
    case 'SIGNED_IN':
      // entered guard 防 double load：OAuth 回跳時 INITIAL_SESSION + SIGNED_IN 都會 fire
      if (!hadSession) {
        hadSession = true
        void enterApp()
      }
      break
    case 'SIGNED_OUT': {
      // m1：refresh token 失效時 supabase-js 會 _removeSession() → emit SIGNED_OUT，
      // 同用戶主動登出（signOutNow）要區分——後者唔好誤報「請重新登入」。
      const refreshLost = !signingOut && hadSession
      hadSession = false
      signingOut = false
      tagInputTaskId = null
      clearAllDrafts(tagDrafts) // 登出 → 兩個輸入框草稿一併清走
      stopClock() // M3：登出清走時鐘
      void teardownRealtime() // 登出 → 零訂閱
      store.setState({
        ...createInitialState(),
        view: 'login',
        errorMsg: refreshLost ? '請重新登入' : null, // 順便清走所有資料
      })
      break
    }
    default:
      break // TOKEN_REFRESHED → 靜默；refresh 失敗最終會 SIGNED_OUT 或查詢 401
  }
}

let entering = false

/**
 * ready 路徑共用（M1）：登入閘 → 訂閱 realtime → loadAll → 開時鐘。
 * `enterApp`（auth 事件）同「重試」按鈕都行呢條——重試成功一樣會真正 ready
 * 並訂閱 realtime，順便重跑 owner 閘。single-flight 防 double load。
 */
async function enterReady(): Promise<void> {
  if (client === null || entering) return
  entering = true
  try {
    const view = await resolveCurrentView(client)
    if (view !== 'ready') {
      // 閘口唔過（login / blocked / error）→ 零資料查詢、零訂閱、零時鐘
      stopClock()
      void teardownRealtime()
      resetDraftUi()
      store.setState({ view, errorMsg: null })
      return
    }
    await ensureRealtime() // m5：先訂閱——initial load 期間其他裝置嘅變更唔會漏
    await loadAll('initial')
    if (store.getState().view === 'ready') {
      startClock() // M3：ready 先開時鐘
      void loadSecondaryData() // 背景非阻塞載入全部事件／任務／規則，令底部未分類 badge 同專頁即時就緒
    }
  } catch (error) {
    console.warn('[enterReady] 失敗', error)
    stopClock() // N6：catch 係唯一冇清時鐘嘅出口——補返（見上：任何非 ready 出口都唔留時鐘）
    resetDraftUi() // 離開 ready view → 草稿唔留到下一個 session
    store.setState({ view: 'error', errorMsg: messageOf(error) })
  } finally {
    entering = false
  }
}

async function enterApp(): Promise<void> {
  await enterReady()
}

async function signOutNow(): Promise<void> {
  if (client === null) return
  signingOut = true // m1：主動登出——SIGNED_OUT 分支唔好誤報「請重新登入」
  stopClock() // M3
  await teardownRealtime()
  try {
    await client.auth.signOut()
  } catch (error) {
    console.warn('[auth] signOut 失敗', error)
  }
  tagInputTaskId = null
  clearAllDrafts(tagDrafts) // 同 SIGNED_OUT 分支同一待遇：草稿唔留過 session
  store.setState({ ...createInitialState(), view: 'login' }) // SIGNED_OUT event 冇 fire 時都保證返 login
}

// ---------------------------------------------------------------------------
// 資料載入與 realtime
// ---------------------------------------------------------------------------

/**
 * 六個 fetch 全部 Promise.allSettled；任一 reject →
 * initial：auth 錯誤 → 「請重新登入」；其他 → 全頁錯誤（重試）。
 * resync（realtime 重連後）：只 console.warn + 保持舊畫面。
 * 回傳 true = 新資料已套用；false = 失敗或已跳過——N4 跨日 resync 判成敗用。
 */
async function loadAll(mode: 'initial' | 'resync'): Promise<boolean> {
  if (client === null) return false
  // N1：load 前記低 realtime 回呼計數——load 期間有 postgres_changes 闖入嘅話，
  // 該寫入可能喺 fetch 快照之後先 commit，最後整批 setState 會用較舊嘅讀取結果
  // 覆蓋佢（刪除類更明顯：讀取含該行 → DELETE 先移除 → load 又加返）。
  const changesBeforeLoad = realtime?.changeCount() ?? 0
  const now = Date.now()
  const settled = await Promise.allSettled([
    fetchTasks(client, now),
    fetchTaskTagRows(client),
    fetchEvents(client, buildEventWindow(now)),
    fetchTags(client),
    fetchSystemMeta(client),
    fetchTodayCycleDay(client, hkTodayDateString(now)),
  ])
  // N6：fetch 在飛期間若已 SIGNED_OUT（state 已重置成 login、realtime 已 teardown），
  // initial load resolve 後唔可以再寫 state——否則下面 patch.view='ready' 會蓋返
  // login view，變成「login 後又彈返 dashboard，但 realtime 已 teardown」。
  // 失敗／成功兩條路都喺度一早擋住。
  if (mode === 'initial' && store.getState().view === 'login') return false
  const failed = settled.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  )
  if (failed !== undefined) {
    if (mode === 'initial') {
      if (isAuthError(failed.reason)) {
        stopClock() // M3：session 失效 → login view，時鐘一併清走
        await teardownRealtime()
        resetDraftUi()
        store.setState({ view: 'login', errorMsg: '請重新登入' })
      } else {
        resetDraftUi() // 離開 ready view → 草稿唔留到下一個 session
        store.setState({ view: 'error', errorMsg: messageOf(failed.reason) })
      }
    } else {
      console.warn('[loadAll] 重同步失敗，保留舊畫面', failed.reason)
    }
    return false
  }
  const [tasksR, tagRowsR, eventsR, tagsR, metaR, cycleR] = settled
  const tasks = (tasksR as PromiseFulfilledResult<TaskRow[]>).value
  const tagRows = (tagRowsR as PromiseFulfilledResult<Array<Pick<TaskRow, 'tags' | 'deleted_at'>>>)
    .value
  const events = (eventsR as PromiseFulfilledResult<EventRow[]>).value
  const tags = (tagsR as PromiseFulfilledResult<TagRow[]>).value
  const meta = (metaR as PromiseFulfilledResult<SystemMetaRow[]>).value
  const cycle = (cycleR as PromiseFulfilledResult<CycleDayRow | null>).value
  const patch: Partial<AppState> = {
    tasks: tasks.filter((task) => isVisibleTask(task, Date.now())), // initial 同 merge 共用可見性判斷
    tagUsage: tagUsageCounts(tagRows),
    events: filterClones(events),
    tags,
    meta,
    cycleToday: cycle,
  }
  if (mode === 'initial') patch.view = 'ready' // resync 背景刷新唔改 view、唔閃骨架屏
  store.setState(patch)
  // N1：load 期間有 event 闖入 → 可能已被較舊讀取結果覆蓋 → 再排一次 resync 補返。
  // 行 resyncWhenIdle 唔直接 loadAll：尊重 pendingWrites（m6），寫入 in-flight 時延後。
  // 之後嗰次 load 若再見到新 event 會再排——鏈喺「load 窗口內冇新 event」時自然終止。
  if ((realtime?.changeCount() ?? 0) !== changesBeforeLoad) {
    void resyncWhenIdle().catch((error) =>
      console.warn('[loadAll] 事件闖入後 resync 失敗，保留舊畫面', error),
    )
  }
  if (mode === 'resync' && (store.getState().allTasksLoaded || store.getState().allEventsLoaded)) {
    void loadSecondaryData()
  }
  return true
}

/** 背景載入專頁與未分類 badge 所需全量資料（全部任務／全部事件／規則／循環日）；失敗只 warn 唔影響主頁。 */
async function loadSecondaryData(): Promise<void> {
  if (client === null || loadingSecondary) return
  loadingSecondary = true
  try {
    const settled = await Promise.allSettled([
      fetchAllTasks(client),
      fetchAllEvents(client),
      fetchRelevanceRules(client),
      fetchAllCycleDays(client),
    ])
    if (store.getState().view !== 'ready') return
    const patch: Partial<AppState> = {}
    const [allTasksR, allEventsR, rulesR, cycleDaysR] = settled
    if (allTasksR.status === 'fulfilled') {
      patch.allTasks = allTasksR.value
      patch.allTasksLoaded = true
    } else {
      console.warn('[secondary] 載入全部任務失敗', allTasksR.reason)
    }
    if (allEventsR.status === 'fulfilled') {
      patch.allEvents = allEventsR.value
      patch.allEventsLoaded = true
    } else {
      console.warn('[secondary] 載入全部事件失敗', allEventsR.reason)
    }
    if (rulesR.status === 'fulfilled') {
      patch.relevanceRules = rulesR.value
    } else {
      console.warn('[secondary] 載入分類規則失敗', rulesR.reason)
    }
    if (cycleDaysR.status === 'fulfilled') {
      const map = new Map<string, string>()
      for (const row of cycleDaysR.value) map.set(row.date, row.day_label)
      patch.cycleDays = map
    } else {
      console.warn('[secondary] 載入循環日對照表失敗', cycleDaysR.reason)
    }
    if (Object.keys(patch).length > 0) store.setState(patch)
  } finally {
    loadingSecondary = false
  }
}

async function refreshTagUsage(): Promise<void> {
  if (client === null) return
  try {
    const rows = await fetchTaskTagRows(client)
    store.setState({ tagUsage: tagUsageCounts(rows) })
  } catch (error) {
    console.warn('[tagUsage] 重算失敗', error)
  }
}

async function ensureRealtime(): Promise<void> {
  if (realtime !== null || client === null) return
  realtime = subscribeRealtime(client, store, {
    // N4：resyncWhenIdle 而家回傳 boolean（成敗）；realtime reload 唔需要理，
    // 包一層保持 () => void 簽名。m6：pending 寫入歸零先做（resyncWhenIdle 內部判斷）。
    reload: () => {
      void resyncWhenIdle()
    },
    refreshTagUsage: () => refreshTagUsage(),
  })
}

async function teardownRealtime(): Promise<void> {
  if (realtime === null) return
  const handle = realtime
  realtime = null
  await handle.unsubscribe()
}

/** PostgREST 401 / JWT 失效——行「請重新登入」路徑（§4.9）。 */
function isAuthError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'PGRST301' || code === '401') return true
  return error instanceof Error && /(jwt|401|pgrst301|invalid api key)/i.test(error.message)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------------------
// 時鐘 tick（M3）——「現在時間」語意要按鐘更新
// ---------------------------------------------------------------------------

const CLOCK_TICK_MS = 60_000

/**
 * ready 之後每 60 秒強制 render 一次（空 patch 就係為咗觸發 listeners）：
 * 事件「已過變灰」「進行中」「24h 警告」按鐘更新；同時偵測跨日——
 * hkTodayDateString() 一變（HK 午夜）就 loadAll('resync') 靜默重新取
 * 任務／事件／循環日。logout / blocked 時 stopClock() 清走（M3）。
 */
function startClock(): void {
  if (clockTimer !== undefined) return
  lastTodayStr = hkTodayDateString()
  clockTimer = setInterval(() => {
    const today = hkTodayDateString()
    if (today !== lastTodayStr) {
      // N4：唔喺度先改 lastTodayStr——resync 成功後（resyncWhenIdle）先更新。
      // 失敗（離線等）保留舊值，下一個 60s tick 見到日期仍然唔夾會自動再試，
      // 唔會出現「標題翻咗頁但資料停留舊窗口直到 focus／visible／online」。
      void resyncNow() // 跨日 → 靜默重新載入（唔閃骨架屏）
      return
    }
    // N5 / D17：開住 native picker 時跳過純時間性重繪，免閂彈窗。
    if (isNativePickerFocused()) return
    store.setState({}) // 強制 render：灰／進行中／警告按時間更新
  }, CLOCK_TICK_MS)
}

function stopClock(): void {
  if (clockTimer === undefined) return
  clearInterval(clockTimer)
  clockTimer = undefined
}

/**
 * M3：visibilitychange(visible)／window focus／跨日 tick 共用——single-flight。
 * N4：lastTodayStr 唔喺度改——resyncWhenIdle 內 loadAll 成功後先更新，
 * 失敗保留舊值俾下一個 tick／下次 focus 再試。
 */
async function resyncNow(): Promise<void> {
  if (client === null || resyncing) return
  if (store.getState().view !== 'ready') return
  resyncing = true
  try {
    await resyncWhenIdle()
  } catch (error) {
    console.warn('[resync] 失敗，保留舊畫面', error)
  } finally {
    resyncing = false
  }
}

/** M3：頁面重新可見／窗口重新聚焦時 resync（ready 狀態先會做嘢）。 */
function wireClockResync(): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void resyncNow()
  })
  window.addEventListener('focus', () => void resyncNow())
}

// ---------------------------------------------------------------------------
// m6 —— in-flight 樂觀寫入期間延後 resync
// ---------------------------------------------------------------------------

/**
 * resync（全量 reload）唔可以同 in-flight 樂觀寫入賽跑：若 reload 嘅 read 早過
 * 某個 write commit，而 realtime echo 又早過 reload response 到，reload 會用舊
 * 資料覆蓋已合併嘅新值。pendingWrites > 0 時改為記低請求，等計數歸零
 * （withPendingWrite finally）先真正 resync。
 *
 * N2：若最舊嘅寫入已 pending 超過 15 秒（疑似請求卡死，永遠唔會 resolve），
 * 唔可以永久鎖死 resync——照樣執行，並 console.warn 提示。賽跑風險由
 * realtime echo merge 同 loadAll 嘅 N1 計數檢查補返。
 * N9：判斷邏輯抽到 lib/resync.shouldResyncNow（純函式，有單元測試）。
 *
 * N4：回傳 true = 新資料已套用（並喺度前進 lastTodayStr）；false = 失敗或
 * 延後——lastTodayStr 保留舊值，跨日 resync 下一個 tick 會再試。
 */
async function resyncWhenIdle(): Promise<boolean> {
  if (!shouldResyncNow(pendingWrites, oldestPendingWriteAt, Date.now(), RESYNC_STALE_PENDING_MS)) {
    resyncDeferred = true
    return false
  }
  if (pendingWrites > 0) {
    console.warn(
      `[resync] 有寫入 pending 超過 ${RESYNC_STALE_PENDING_MS / 1000} 秒（疑似卡死），照樣 resync`,
    )
  }
  const ok = await loadAll('resync')
  // N4：跨日／重連 resync **成功**先至前進 lastTodayStr——失敗保留舊值，
  // 下一個 60s tick 見到日期仍然唔夾會自動再試（原本 tick 先改，失敗後成日
  // 都唔會重試，新一日嘅事件／循環日長期缺失）。
  if (ok) lastTodayStr = hkTodayDateString()
  return ok
}

/** m6：包住每一個 in-flight 寫入（樂觀 patch／INSERT／批量 strip UPDATE）。 */
async function withPendingWrite<T>(write: () => Promise<T>): Promise<T> {
  pendingWrites += 1
  if (oldestPendingWriteAt === null) oldestPendingWriteAt = Date.now() // N2
  try {
    return await write()
  } finally {
    pendingWrites -= 1
    if (pendingWrites === 0) oldestPendingWriteAt = null // N2
    if (pendingWrites === 0 && resyncDeferred) {
      resyncDeferred = false
      // N2：唔直接 loadAll——經 resyncWhenIdle 再檢查一次 pendingWrites
      // （call 嗰刻若有新寫入開始就延後），唔重演 m6 競爭。
      void resyncWhenIdle().catch((error) =>
        console.warn('[resync] 歸零後 resync 失敗，保留舊畫面', error),
      )
    }
  }
}

// ---------------------------------------------------------------------------
// Render pipeline（含焦點保全）
// ---------------------------------------------------------------------------

let renderQueued = false

// 手勢期間暫停重繪：pointerdown 起設 suppressRenderUntilClick，任何 setState 引發嘅
// render 只記帳入 renderDeferred，click finally／pointercancel 先清 flag 並補一次。
let suppressRenderUntilClick = false
let renderDeferred = false

/** 同 tick 多次 setState 合併做一次 render；IME 組字期間 defer（m8）。 */
function scheduleRender(): void {
  if (composing) {
    // m8：組字中重繪會斷字／走候選窗——pending flag，compositionend／blur 先 flush
    compositionRenderPending = true
    return
  }
  if (suppressRenderUntilClick) {
    // 手勢期間唔重繪（mid-press render 會換走節點）——記帳，click／pointercancel 後補一次
    renderDeferred = true
    return
  }
  if (renderQueued) return
  renderQueued = true
  queueMicrotask(() => {
    renderQueued = false
    render()
  })
}

const PICKER_INPUT_TYPES = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'color'])

/** D17：統一判斷焦點係咪喺 native picker 控制項（select / date / time / color 等）。 */
function isNativePickerFocused(): boolean {
  const active = document.activeElement
  if (active instanceof HTMLSelectElement) return true
  return active instanceof HTMLInputElement && PICKER_INPUT_TYPES.has(active.type)
}

/** 清 suppress 並按需補一次 render（click finally／pointercancel／保險共用）。
 *  N5 同理：開住 native picker 時唔好全量重繪（會閂 popup）——留住 renderDeferred，
 *  等 onFocusOut／change 收尾後的下一次 scheduleRender 自然沖走。 */
function releaseGestureRender(): void {
  suppressRenderUntilClick = false
  if (!renderDeferred) return
  if (isNativePickerFocused()) return
  renderDeferred = false
  scheduleRender()
}

const SCROLL_PRESERVE_SELECTORS = ['.classify-list', '.filter-advanced'] as const

function captureScrollPositions(): Map<string, number> {
  const positions = new Map<string, number>()
  for (const sel of SCROLL_PRESERVE_SELECTORS) {
    if (sel === '.classify-list' && resetClassifyScroll) continue
    const el = app.querySelector<HTMLElement>(sel)
    if (el !== null && el.scrollTop > 0) positions.set(sel, el.scrollTop)
  }
  resetClassifyScroll = false
  return positions
}

function restoreScrollPositions(positions: Map<string, number>): void {
  for (const [sel, top] of positions) {
    const el = app.querySelector<HTMLElement>(sel)
    if (el !== null) el.scrollTop = top
  }
}

function render(): void {
  const state = store.getState()
  const focus = captureFocus()
  const drafts = captureDrafts()
  const scrolls = captureScrollPositions()
  switch (state.view) {
    case 'loading':
      app.innerHTML = SKELETON_HTML
      break
    case 'login':
      app.innerHTML = loginMarkup(state.errorMsg)
      break
    case 'blocked':
      app.innerHTML = blockedMarkup()
      break
    case 'error':
      app.innerHTML = errorMarkup(state.errorMsg)
      break
    case 'ready':
      app.innerHTML = readyMarkup(state)
      break
  }
  restoreDrafts(drafts)
  restoreFocus(focus)
  focusNewTagInputIfNeeded()
  autosizeAllNotes()
  restoreScrollPositions(scrolls)
  renderDeferred = false
}

// --- 焦點保全 ---------------------------------------------------------------

interface FocusSnapshot {
  selector: string
  start: number | null
  end: number | null
  /** 只喺「真係 dirty」（用戶手打、state 冇變過）時先有值；restore 時唔覆蓋 state 值。 */
  draft: string | null
}

/** 按 id 由主頁 tasks 或專頁 allTasks 搵任務（令任務專頁歷史完成任務同樣可編輯／切換）。 */
function findTaskById(taskId: string): TaskRow | undefined {
  const state = store.getState()
  return state.tasks.find((t) => t.id === taskId) ?? state.allTasks.find((t) => t.id === taskId)
}

/** M2：任務欄位對應嘅 store state 值（未知 field／行唔喺度 → null）。 */
function taskFieldStateValue(taskId: string, field: string): string | null {
  const task = findTaskById(taskId)
  if (task === undefined) return null
  switch (field) {
    case 'title':
      return task.title
    case 'notes':
      return task.notes
    case 'due_date':
      return task.due_date ?? ''
    case 'priority':
      return task.priority
    case 'category':
      return task.category
    default:
      return null
  }
}

/**
 * render 前捕捉焦點中嘅可編輯元素：
 * - 新增任務 / tag / 目錄輸入框 → 用 id 做 selector
 * - 任務欄位 → `[data-task-id][data-field]` 做 selector
 * 連 caret 同未 commit 草稿一齊影低，render 後原樣還原。
 *
 * M2：草稿只保留「真係 dirty」值。baseline（fieldBaseline）記上次 capture 見到
 * 嘅 state 欄位值：`el.value ≠ state`（用戶手打過）**且** `state == baseline`
 * （state 由上次 capture 以嚟冇變——rollback／遠端更新都會令 state 偏離
 * baseline）先至算 dirty。否則 draft 出 null——restore 唔覆蓋：
 * rollback 後唔會將失敗值寫返上 DOM，另一部裝置嘅新值亦唔會被本地舊值蓋走。
 */
function captureFocus(): FocusSnapshot | null {
  const el = document.activeElement
  if (
    !(el instanceof HTMLInputElement) &&
    !(el instanceof HTMLTextAreaElement) &&
    !(el instanceof HTMLSelectElement)
  ) {
    return null
  }
  if (!app.contains(el)) return null
  const isText = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
  const start = isText ? el.selectionStart : null
  const end = isText ? el.selectionEnd : null
  const FOCUS_PRESERVE_IDS = new Set([
    'new-task-input',
    'new-tag-input',
    'manage-tag-input',
    'task-filter-keyword',
    'event-filter-keyword',
    'classify-search-input',
    'classify-keyword-input',
    'classify-keyword-rel',
    'task-due-from',
    'task-due-to',
    'task-created-from',
    'task-created-to',
    'task-completed-from',
    'task-completed-to',
    'event-date-from',
    'event-date-to',
  ])
  if (FOCUS_PRESERVE_IDS.has(el.id)) {
    const isFilterLiveInput =
      el.id === 'task-filter-keyword' ||
      el.id === 'event-filter-keyword' ||
      el.id === 'classify-search-input'
    return {
      selector: `#${el.id}`,
      start,
      end,
      draft: isText && !isFilterLiveInput ? el.value : null,
    }
  }
  const field = el.dataset.field
  const taskId = el.dataset.taskId
  if (field !== undefined && taskId !== undefined) {
    // NIT1：CSS.escape 做 selector escape，唔係 esc()（HTML entity）——語意正確
    const selector = `[data-task-id="${CSS.escape(taskId)}"][data-field="${field}"]`
    let draft: string | null = null
    if (isText) {
      const stateValue = taskFieldStateValue(taskId, field)
      if (stateValue !== null) {
        const key = `${taskId}/${field}`
        const baseline = fieldBaseline.get(key) ?? stateValue
        fieldBaseline.set(key, stateValue) // baseline ← 上次見到嘅 state 值
        // N9：dirty 判斷抽到 lib/draft.isDraftDirty（純函式，有單元測試）
        draft = isDraftDirty(el.value, stateValue, baseline) ? el.value : null
      }
    }
    return { selector, start, end, draft }
  }
  return null
}

function restoreFocus(snapshot: FocusSnapshot | null): void {
  if (snapshot === null) return
  const el = app.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    snapshot.selector,
  )
  if (el === null) return // 行已收起／元素已移除——唔勉強
  if (snapshot.draft !== null && el.value !== snapshot.draft) {
    el.value = snapshot.draft // 打字中草稿優先；blur 時 dirty commit 先至寫入 DB
  }
  el.focus({ preventScroll: true })
  if (
    snapshot.start !== null &&
    snapshot.end !== null &&
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
  ) {
    try {
      el.setSelectionRange(snapshot.start, snapshot.end)
    } catch {
      // date 等特殊 input 不支援 selection——忽略
    }
  }
}

// 呢套 id-keyed 機制假設「同時只有一個 #new-tag-input」（expandedTaskId 只容一行展開）。
// captureDrafts／restoreDrafts 只認元素 id，分唔到任務——現時安全只因為同時只有一行展開。
// 若日後支援多行同時展開，標籤輸入框要改用 tagDrafts（按 taskId 分開），唔可以靠呢條路徑。
const DRAFT_IDS = [
  'new-task-input',
  'new-tag-input',
  'manage-tag-input',
  'classify-keyword-input',
] as const

/** 非焦點中但已有文字嘅輸入框草稿（例如打咗「新增任務」標題未提交時 realtime 更新）。 */
function captureDrafts(): Map<string, string> {
  const drafts = new Map<string, string>()
  for (const id of DRAFT_IDS) {
    const el = document.getElementById(id)
    if (el instanceof HTMLInputElement && el.value !== '') drafts.set(id, el.value)
  }
  return drafts
}

function restoreDrafts(drafts: Map<string, string>): void {
  for (const id of DRAFT_IDS) {
    if (skipDraftRestore.has(id)) {
      skipDraftRestore.delete(id) // 啱啱成功清空——唔還原
      continue
    }
    const draft = drafts.get(id)
    if (draft === undefined) continue
    const el = document.getElementById(id)
    if (!(el instanceof HTMLInputElement)) continue
    if (el.value === '' && draft !== '' && document.activeElement !== el) el.value = draft
  }
}

function focusNewTagInputIfNeeded(): void {
  if (!focusTagInputOnce) return
  focusTagInputOnce = false
  const el = document.getElementById('new-tag-input')
  if (el instanceof HTMLInputElement) {
    el.focus({ preventScroll: true })
    // 草稿預填後光標放文字末端；markup 固定 type="text"，setSelectionRange 一定支援
    const end = el.value.length
    el.setSelectionRange(end, end)
  }
}

// --- 標記組裝 ---------------------------------------------------------------

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** 所有插值（用戶資料：title/notes/tag 名）都經呢度——防 XSS。 */
function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch)
}

function loginMarkup(errorMsg: string | null): string {
  return `
    <main class="center">
      <section class="panel">
        <h1>任務儀表板</h1>
        <p class="muted">以 Google 帳戶登入以繼續</p>
        ${errorMsg === null ? '' : `<p class="notice">⚠️ ${esc(errorMsg)}</p>`}
        <button type="button" class="btn" data-action="login">使用 Google 登入</button>
      </section>
    </main>`
}

function blockedMarkup(): string {
  return `
    <main class="center">
      <section class="panel">
        <h1>無法存取</h1>
        <p class="muted">此儀表板只供指定帳戶使用。</p>
        <button type="button" class="btn" data-action="other-account">改用其他帳戶</button>
      </section>
    </main>`
}

function errorMarkup(errorMsg: string | null): string {
  return `
    <main class="center">
      <section class="panel">
        <h1>載入失敗</h1>
        <p class="muted">請檢查網絡連線</p>
        ${errorMsg === null ? '' : `<p class="error-detail">${esc(errorMsg)}</p>`}
        <button type="button" class="btn" data-action="retry">重試</button>
      </section>
    </main>`
}

/** env 缺失等 boot 期錯誤——唔經 store（嗰陣連 client 都未有）。 */
function renderFatal(message: string): void {
  app.innerHTML = `
    <main class="center">
      <section class="panel">
        <h1>無法啟動</h1>
        <p class="muted">${esc(message)}</p>
        <button type="button" class="btn" data-action="reload">重新載入</button>
      </section>
    </main>`
}

const RELEVANCE_ZH: Record<EventRelevance, string> = {
  linked: '相關',
  context: '參考',
  noise: '忽略',
}
const WEEKDAY_CHIPS: Array<[number, string]> = [
  [1, '一'],
  [2, '二'],
  [3, '三'],
  [4, '四'],
  [5, '五'],
  [6, '六'],
  [0, '日'],
]

function readyMarkup(state: AppState): string {
  const now = Date.now()
  const todayStr = hkTodayDateString(now)
  const warnings = syncWarnings(state.meta, now)
  const titleSummaries = state.allEventsLoaded
    ? summarizeDistinctTitles(state.allEvents, state.relevanceRules)
    : []
  const unclassifiedCount = countUnclassifiedTitles(titleSummaries)

  let bodyHtml = ''
  if (state.tab === 'tasks') {
    bodyHtml = tasksViewMarkup(state, now)
  } else if (state.tab === 'events') {
    bodyHtml = eventsViewMarkup(state, now, todayStr, titleSummaries)
  } else {
    bodyHtml = homeViewMarkup(state, now, todayStr)
  }

  return `
    <main class="layout">
      ${
        warnings.length === 0
          ? ''
          : `<div class="warning-bar" role="alert">${warnings
              .map((warning) => `<p>${esc(warning.text)}</p>`)
              .join('')}</div>`
      }
      <header class="topbar">
        <h1>任務儀表板</h1>
        <span class="today">${esc(formatGroupTitle('今日', todayStr))}</span>
        ${
          state.cycleToday === null
            ? '' // 假期無循環日記錄 → 唔顯示，唔報錯
            : `<span class="cycle">今日 Day ${esc(state.cycleToday.day_label)}</span>`
        }
      </header>
      ${bodyHtml}
    </main>
    ${bottomNavMarkup(state.tab, unclassifiedCount)}`
}

function bottomNavMarkup(activeTab: AppTab, unclassifiedCount: number): string {
  const badge =
    unclassifiedCount > 0
      ? `<span class="nav-badge" aria-label="${unclassifiedCount} 個未分類事件標題">${unclassifiedCount > 99 ? '99+' : unclassifiedCount}</span>`
      : ''
  return `
    <nav class="bottom-nav" aria-label="主導航">
      <div class="bottom-nav-inner">
        <button type="button" class="nav-tab${activeTab === 'home' ? ' active' : ''}" data-action="switch-tab" data-tab="home" aria-current="${activeTab === 'home' ? 'page' : 'false'}">
          <span class="nav-icon" aria-hidden="true">🏠</span>
          <span>主頁</span>
        </button>
        <button type="button" class="nav-tab${activeTab === 'tasks' ? ' active' : ''}" data-action="switch-tab" data-tab="tasks" aria-current="${activeTab === 'tasks' ? 'page' : 'false'}">
          <span class="nav-icon" aria-hidden="true">✓</span>
          <span>任務</span>
        </button>
        <button type="button" class="nav-tab${activeTab === 'events' ? ' active' : ''}" data-action="switch-tab" data-tab="events" aria-current="${activeTab === 'events' ? 'page' : 'false'}">
          <span class="nav-icon" aria-hidden="true">📅</span>
          <span>事件</span>
          ${badge}
        </button>
      </div>
    </nav>`
}

function homeViewMarkup(state: AppState, now: number, todayStr: string): string {
  // realtime merge 冇做 clone 過濾——render 層再過一次（冪等，O(n)）
  const groups = groupEvents(filterClones(state.events), now)
  const expandedId = state.tasks.some((task) => task.id === state.expandedTaskId)
    ? state.expandedTaskId
    : null
  return `
    <div class="columns">
      <section class="panel">
        <div class="panel-head">
          <h2>任務</h2>
          <button type="button" class="btn ghost small" data-action="manage-tags">管理標籤</button>
        </div>
        ${state.manageOpen ? managePanelMarkup(state) : ''}
        <div class="add-row">
          <input id="new-task-input" type="text" placeholder="新增任務——只填標題" autocomplete="off" />
          <button type="button" class="btn" data-action="add-task">新增</button>
        </div>
        <ul class="task-list">
          ${
            sortTasks(state.tasks)
              .map((task) => taskRowMarkup(task, state, expandedId))
              .join('') || '<li class="empty">暫無任務</li>'
          }
        </ul>
      </section>
      <section class="panel">
        <h2>事件</h2>
        <div class="event-group">
          <h3 class="group-title">${esc(formatGroupTitle('今日', todayStr))}</h3>
          ${eventListMarkup(groups.today, now)}
        </div>
        <div class="event-group">
          <h3 class="group-title">${esc(formatGroupTitle('聽日', addDays(todayStr, 1)))}</h3>
          ${eventListMarkup(groups.tomorrow, now)}
        </div>
        <div class="event-group">
          <h3 class="group-title">Upcoming</h3>
          ${
            groups.upcoming.length === 0
              ? '<p class="empty">無事件</p>' // R3-2：照出標題＋「無事件」，唔隱藏區塊
              : groups.upcoming
                  .map(
                    (day) =>
                      `<h4 class="group-sub">${esc(day.label)}</h4>${eventListMarkup(day.events, now)}`,
                  )
                  .join('')
          }
        </div>
      </section>
    </div>`
}

function tasksViewMarkup(state: AppState, now: number): string {
  const sourceTasks = state.allTasksLoaded ? state.allTasks : state.tasks
  const f = state.taskFilter
  const filtered = filterTasks(sourceTasks, f, now)
  const expandedId = filtered.some((t) => t.id === state.expandedTaskId)
    ? state.expandedTaskId
    : null
  const advCount = countActiveAdvancedTaskFilters(f)
  const isDefault = isDefaultTaskFilter(f)
  const orderedTags = [...state.tags].sort(
    (a, b) =>
      (state.tagUsage.get(b.name) ?? 0) - (state.tagUsage.get(a.name) ?? 0) ||
      a.name.localeCompare(b.name, 'zh-Hant'),
  )

  const statusChips: Array<[TaskStatus, string]> = [
    ['todo', '待辦'],
    ['park', '暫緩'],
    ['done', '已完成'],
  ]
  const dueModes: Array<[TaskDueMode, string]> = [
    ['all', '全部'],
    ['today', '今日'],
    ['overdue', '逾期'],
    ['week', '未來 7 日'],
    ['none', '無到期日'],
    ['range', '指定範圍'],
  ]
  const createdModes: Array<[TaskCreatedMode, string]> = [
    ['all', '不限'],
    ['7d', '最近 7 日'],
    ['30d', '最近 30 日'],
    ['range', '指定範圍'],
  ]
  const completedModes: Array<[TaskCompletedMode, string]> = [
    ['all', '不限'],
    ['today', '今日'],
    ['7d', '最近 7 日'],
    ['30d', '最近 30 日'],
    ['range', '指定範圍'],
  ]

  return `
    <div class="sticky-filter">
      <div class="filter-top">
        <input id="task-filter-keyword" class="filter-search" type="search" placeholder="搜尋任務標題或筆記…" autocomplete="off" value="${esc(f.keyword)}" />
        <button type="button" class="btn ghost small" data-action="toggle-task-adv" aria-expanded="${state.taskFilterAdvancedOpen}">進階篩選${advCount > 0 ? ` (${advCount})` : ''} ${state.taskFilterAdvancedOpen ? '▴' : '▾'}</button>
        ${isDefault ? '' : '<button type="button" class="btn ghost small" data-action="reset-task-filter">重設</button>'}
      </div>
      <div class="filter-row">
        <span class="filter-label">狀態</span>
        ${statusChips
          .map(
            ([v, label]) =>
              `<button type="button" class="chip${f.statuses.includes(v) ? ' active' : ''}" data-action="tf-status" data-value="${v}" aria-pressed="${f.statuses.includes(v)}">${label}</button>`,
          )
          .join('')}
      </div>
      ${
        orderedTags.length === 0
          ? ''
          : `<div class="filter-row">
              <span class="filter-label">標籤</span>
              ${orderedTags
                .map(
                  (t) =>
                    `<button type="button" class="chip${f.tags.includes(t.name) ? ' active' : ''}" data-action="tf-tag" data-value="${esc(t.name)}" aria-pressed="${f.tags.includes(t.name)}">${esc(t.name)}</button>`,
                )
                .join('')}
            </div>`
      }
      ${
        state.taskFilterAdvancedOpen
          ? `<div class="filter-advanced">
              <div class="filter-row">
                <span class="filter-label">優先度</span>
                ${PRIORITY_OPTIONS.map(
                  ([v, label]) =>
                    `<button type="button" class="chip${f.priorities.includes(v as TaskPriority) ? ' active' : ''}" data-action="tf-priority" data-value="${v}" aria-pressed="${f.priorities.includes(v as TaskPriority)}">${label}</button>`,
                ).join('')}
              </div>
              <div class="filter-row">
                <span class="filter-label">到期日</span>
                ${dueModes
                  .map(
                    ([v, label]) =>
                      `<button type="button" class="chip${f.dueMode === v ? ' active' : ''}" data-action="tf-due-mode" data-value="${v}">${label}</button>`,
                  )
                  .join('')}
                ${
                  f.dueMode === 'range'
                    ? `<span class="date-range-inputs"><input id="task-due-from" type="date" value="${esc(f.dueFrom)}" /><span>至</span><input id="task-due-to" type="date" value="${esc(f.dueTo)}" /></span>`
                    : ''
                }
              </div>
              <div class="filter-row">
                <span class="filter-label">分類</span>
                ${CATEGORY_OPTIONS.map(
                  ([v, label]) =>
                    `<button type="button" class="chip${f.categories.includes(v) ? ' active' : ''}" data-action="tf-category" data-value="${v}" aria-pressed="${f.categories.includes(v)}">${label}</button>`,
                ).join('')}
              </div>
              <div class="filter-row">
                <span class="filter-label">建立日</span>
                ${createdModes
                  .map(
                    ([v, label]) =>
                      `<button type="button" class="chip${f.createdMode === v ? ' active' : ''}" data-action="tf-created-mode" data-value="${v}">${label}</button>`,
                  )
                  .join('')}
                ${
                  f.createdMode === 'range'
                    ? `<span class="date-range-inputs"><input id="task-created-from" type="date" value="${esc(f.createdFrom)}" /><span>至</span><input id="task-created-to" type="date" value="${esc(f.createdTo)}" /></span>`
                    : ''
                }
              </div>
              <div class="filter-row">
                <span class="filter-label">完成日</span>
                ${completedModes
                  .map(
                    ([v, label]) =>
                      `<button type="button" class="chip${f.completedMode === v ? ' active' : ''}" data-action="tf-completed-mode" data-value="${v}">${label}</button>`,
                  )
                  .join('')}
                ${
                  f.completedMode === 'range'
                    ? `<span class="date-range-inputs"><input id="task-completed-from" type="date" value="${esc(f.completedFrom)}" /><span>至</span><input id="task-completed-to" type="date" value="${esc(f.completedTo)}" /></span>`
                    : ''
                }
              </div>
            </div>`
          : ''
      }
    </div>
    <section class="panel">
      <div class="panel-head">
        <h2>任務 <span class="result-count">（顯示 ${filtered.length} / ${sourceTasks.length} 項）</span></h2>
        <button type="button" class="btn ghost small" data-action="manage-tags">管理標籤</button>
      </div>
      ${state.manageOpen ? managePanelMarkup(state) : ''}
      <div class="add-row">
        <input id="new-task-input" type="text" placeholder="新增任務——只填標題" autocomplete="off" />
        <button type="button" class="btn" data-action="add-task">新增</button>
      </div>
      ${!state.allTasksLoaded ? '<p class="loading-note">正在載入完整任務歷史…</p>' : ''}
      <ul class="task-list">
        ${
          filtered.map((task) => taskRowMarkup(task, state, expandedId)).join('') ||
          '<li class="empty">沒有符合篩選條件的任務</li>'
        }
      </ul>
    </section>`
}

function eventsViewMarkup(
  state: AppState,
  now: number,
  todayStr: string,
  titleSummaries: DistinctTitleSummary[],
): string {
  const f = state.eventFilter
  const sourceEvents = state.allEventsLoaded ? state.allEvents : state.events
  const filtered = filterEvents(sourceEvents, f, now, state.cycleDays)
  const filteredTitleSummaries = summarizeDistinctTitles(filtered, state.relevanceRules, {
    includeCancelled: !f.hideCancelled,
  })
  const visibleEvents = filtered.slice(0, eventsDisplayLimit)
  const dateGroups = groupEventsByDate(visibleEvents, state.cycleDays)
  const calendars = extractSourceCalendars(sourceEvents)
  const advCount = countActiveAdvancedEventFilters(f)
  const isDefault = isDefaultEventFilter(f)
  const todayDayLabel = state.cycleToday?.day_label ?? state.cycleDays.get(todayStr) ?? null
  const todayWeekday = toHkParts(now).weekday

  const relChips: Array<[EventRelevance, string]> = [
    ['linked', '相關'],
    ['context', '參考'],
    ['noise', '忽略'],
  ]
  const dateModes: Array<[EventDateMode, string]> = [
    ['today', '今日'],
    ['7d', '未來 7 日'],
    ['30d', '未來 30 日'],
    ['past30d', '過去 30 日'],
    ['all', '全部'],
    ['range', '指定範圍'],
  ]
  const allDayModes: Array<[EventAllDayMode, string]> = [
    ['all', '全部'],
    ['allday', '全日'],
    ['timed', '有時間'],
  ]
  const todChips: Array<[EventTimeOfDay, string]> = [
    ['morning', '上午'],
    ['afternoon', '下午'],
    ['evening', '晚上'],
  ]
  const accountModes: Array<[EventAccountFilter, string]> = [
    ['all', '全部'],
    ['work', '💼 學校'],
    ['personal', '🏠 私人'],
  ]

  return `
    <div class="sticky-filter">
      <div class="filter-top">
        <input id="event-filter-keyword" class="filter-search" type="search" placeholder="搜尋標題、地點或備註…" autocomplete="off" value="${esc(f.keyword)}" />
        <button type="button" class="btn ghost small" data-action="toggle-event-adv" aria-expanded="${state.eventFilterAdvancedOpen}">進階篩選${advCount > 0 ? ` (${advCount})` : ''} ${state.eventFilterAdvancedOpen ? '▴' : '▾'}</button>
        ${isDefault ? '' : '<button type="button" class="btn ghost small" data-action="reset-event-filter">重設</button>'}
      </div>
      <div class="filter-row">
        <span class="filter-label">相關性</span>
        ${relChips
          .map(
            ([v, label]) =>
              `<button type="button" class="chip${f.relevances.includes(v) ? ' active' : ''}" data-action="ef-rel" data-value="${v}" aria-pressed="${f.relevances.includes(v)}">${label}</button>`,
          )
          .join('')}
      </div>
      <div class="filter-row">
        <span class="filter-label">日期</span>
        ${dateModes
          .map(
            ([v, label]) =>
              `<button type="button" class="chip${f.dateMode === v ? ' active' : ''}" data-action="ef-date-mode" data-value="${v}">${label}</button>`,
          )
          .join('')}
        ${
          f.dateMode === 'range'
            ? `<span class="date-range-inputs"><input id="event-date-from" type="date" value="${esc(f.dateFrom)}" /><span>至</span><input id="event-date-to" type="date" value="${esc(f.dateTo)}" /></span>`
            : ''
        }
      </div>
      <div class="filter-row">
        <span class="filter-label">循環日</span>
        ${CYCLE_DAY_LABELS.map((d) => {
          const isToday = todayDayLabel === d
          const active = f.dayCycles.includes(d)
          return `<button type="button" class="chip${active ? ' active' : ''}${isToday ? ' today-hint' : ''}" data-action="ef-day" data-value="${d}" aria-pressed="${active}" title="${isToday ? '今日循環日' : `Day ${d}`}">Day ${d}${isToday ? ' · 今日' : ''}</button>`
        }).join('')}
      </div>
      <div class="filter-row">
        <span class="filter-label">星期</span>
        ${WEEKDAY_CHIPS.map(([wd, label]) => {
          const isToday = todayWeekday === wd
          const active = f.weekdays.includes(wd)
          return `<button type="button" class="chip${active ? ' active' : ''}${isToday ? ' today-hint' : ''}" data-action="ef-weekday" data-value="${wd}" aria-pressed="${active}" title="${isToday ? '今日星期' : `星期${label}`}">${label}</button>`
        }).join('')}
      </div>
      ${
        state.eventFilterAdvancedOpen
          ? `<div class="filter-advanced">
              ${
                calendars.length === 0
                  ? ''
                  : `<div class="filter-row">
                      <span class="filter-label">日曆</span>
                      ${calendars
                        .map(
                          (cal) =>
                            `<button type="button" class="chip${f.sourceCalendars.includes(cal) ? ' active' : ''}" data-action="ef-cal" data-value="${esc(cal)}" aria-pressed="${f.sourceCalendars.includes(cal)}">${esc(cal)}</button>`,
                        )
                        .join('')}
                    </div>`
              }
              <div class="filter-row">
                <span class="filter-label">類型</span>
                ${allDayModes
                  .map(
                    ([v, label]) =>
                      `<button type="button" class="chip${f.allDayMode === v ? ' active' : ''}" data-action="ef-allday" data-value="${v}">${label}</button>`,
                  )
                  .join('')}
              </div>
              <div class="filter-row">
                <span class="filter-label">時段</span>
                ${todChips
                  .map(
                    ([v, label]) =>
                      `<button type="button" class="chip${f.timeOfDay.includes(v) ? ' active' : ''}" data-action="ef-tod" data-value="${v}" aria-pressed="${f.timeOfDay.includes(v)}">${label}</button>`,
                  )
                  .join('')}
              </div>
              <div class="filter-row">
                <span class="filter-label">帳號</span>
                ${accountModes
                  .map(
                    ([v, label]) =>
                      `<button type="button" class="chip${f.account === v ? ' active' : ''}" data-action="ef-account" data-value="${v}">${label}</button>`,
                  )
                  .join('')}
              </div>
              <div class="filter-row">
                <span class="filter-label">其他</span>
                <button type="button" class="chip${f.hasLocation ? ' active' : ''}" data-action="ef-has-location" aria-pressed="${f.hasLocation}">有地點</button>
                <button type="button" class="chip${f.hasDescription ? ' active' : ''}" data-action="ef-has-desc" aria-pressed="${f.hasDescription}">有備註</button>
                <button type="button" class="chip${f.hideCancelled ? ' active' : ''}" data-action="ef-hide-cancelled" aria-pressed="${f.hideCancelled}">隱藏已取消</button>
              </div>
            </div>`
          : ''
      }
    </div>
    <section class="panel">
      <div class="panel-head">
        <h2>事件 <span class="result-count">（顯示 ${filtered.length} 筆）</span></h2>
        <button type="button" class="btn ghost small" data-action="toggle-classify">管理分類</button>
      </div>
      ${state.classifyOpen ? classifyPanelMarkup(state, titleSummaries, filteredTitleSummaries) : ''}
      ${!state.allEventsLoaded ? '<p class="loading-note">正在載入完整事件清單…</p>' : ''}
      ${
        dateGroups.length === 0
          ? '<p class="empty">沒有符合篩選條件的事件</p>'
          : dateGroups
              .map(
                (group) => `
                <div class="group-head-row">
                  <h3 class="group-title">${esc(group.label)}</h3>
                  ${group.dayCycle !== null ? `<span class="day-pill">Day ${esc(group.dayCycle)}</span>` : ''}
                </div>
                <ul class="event-list">
                  ${group.events
                    .map((row) => eventPageRowMarkup(row, now, state.expandedEventId === row.id, state.relevanceRules))
                    .join('')}
                </ul>`,
              )
              .join('')
      }
      ${
        filtered.length > visibleEvents.length
          ? `<div style="margin-top:0.75rem;text-align:center"><button type="button" class="btn ghost small" data-action="events-show-more">顯示更多（尚餘 ${filtered.length - visibleEvents.length} 筆）</button></div>`
          : ''
      }
    </section>`
}

function eventPageRowMarkup(
  row: EventRow,
  now: number,
  expanded: boolean,
  rules: readonly EventRelevanceRuleRow[],
): string {
  const display = eventState(row, now)
  const icon = row.account_key === 'work' ? '💼' : '🏠'
  const time = display.allDay
    ? '全日'
    : display.ongoing
      ? `進行中（至 ${formatHm(Date.parse(row.end_time))}）`
      : formatRange(Date.parse(row.start_time), Date.parse(row.end_time))
  const rel = (row.relevance as EventRelevance) ?? 'context'
  const cancelledBadge = row.cancelled_at !== null ? '<span class="rel-pill cancelled">已取消</span>' : ''
  const relBadge = `<span class="rel-pill ${esc(rel)}">${esc(RELEVANCE_ZH[rel] ?? rel)}</span>`
  const detail = expanded ? eventDetailMarkup(row, rules) : ''

  return `
    <li class="event-row clickable${row.relevance === 'linked' ? ' linked' : ''}${display.past ? ' past' : ''}${display.allDay ? ' allday' : ''}${expanded ? ' expanded' : ''}" data-event-id="${esc(row.id)}">
      <div class="event-main">
        <span class="ev-icon" aria-hidden="true">${icon}</span>
        <span class="ev-time">${esc(time)}</span>
        <span class="ev-title">${esc(row.title)}</span>
        ${cancelledBadge}
        ${relBadge}
      </div>
      ${detail}
    </li>`
}

function eventDetailMarkup(row: EventRow, rules: readonly EventRelevanceRuleRow[]): string {
  const cls = classifyEventTitle(row.title, rules)
  const matchNote =
    cls.source === 'exact'
      ? '精準標題規則'
      : cls.source === 'keyword' && cls.matchedRule !== null
        ? `關鍵字「${cls.matchedRule.pattern}」`
        : cls.source === 'day-marker'
          ? '循環日標記'
          : '未分類（預設參考）'
  const relOptions: Array<[EventRelevance, string]> = [
    ['linked', '相關'],
    ['context', '參考'],
    ['noise', '忽略'],
  ]
  return `
    <div class="event-detail">
      <div class="event-detail-meta">
        <span>日曆：${esc(row.source_calendar ?? '未標示')}</span>
        <span>帳號：${row.account_key === 'work' ? '學校 (work)' : '私人 (personal)'}</span>
        ${row.day_cycle !== null ? `<span>循環日：Day ${esc(row.day_cycle)}</span>` : ''}
        <span>分類來源：${esc(matchNote)}</span>
      </div>
      ${row.location.trim() !== '' ? `<div class="event-detail-meta"><span>📍 ${esc(row.location.trim())}</span></div>` : ''}
      ${row.description.trim() !== '' ? `<p class="event-desc">${esc(row.description.trim())}</p>` : ''}
      <div class="filter-row">
        <span class="filter-label">分類</span>
        <div class="seg-group">
          ${relOptions
            .map(([rel, label]) => {
              const isExact = cls.source === 'exact' && cls.relevance === rel
              const isInherited = cls.source !== 'exact' && cls.relevance === rel
              const clsName = isExact
                ? `active-exact seg-${rel}`
                : isInherited
                  ? 'active-inherited'
                  : ''
              return `<button type="button" class="seg-btn ${clsName}" data-action="set-title-relevance" data-title="${esc(row.title.trim())}" data-rel="${rel}" aria-pressed="${cls.relevance === rel}">${label}</button>`
            })
            .join('')}
        </div>
      </div>
    </div>`
}

function classifyPanelMarkup(
  state: AppState,
  allSummaries: DistinctTitleSummary[],
  filteredSummaries: DistinctTitleSummary[],
): string {
  const activeSummaries = classifyUseFilter ? filteredSummaries : allSummaries
  const unclassifiedTotal = countUnclassifiedTitles(activeSummaries)
  const classifiedTotal = activeSummaries.length - unclassifiedTotal
  const keywordRules = state.relevanceRules
    .filter((r) => r.match_type === 'keyword')
    .sort((a, b) => a.pattern.localeCompare(b.pattern, 'zh-Hant'))

  let body = ''
  if (classifySubTab === 'titles') {
    const q = classifySearch.trim().toLowerCase()
    const qNorm = normalizeEventTitle(classifySearch)
    const filtered = activeSummaries.filter((s) => {
      if (classifyTitleFilter === 'unclassified' && !s.unclassified) return false
      if (classifyTitleFilter === 'classified' && s.unclassified) return false
      if (q !== '' && !s.displayTitle.toLowerCase().includes(q) && !s.key.includes(qNorm)) {
        return false
      }
      return true
    })
    const visible = filtered.slice(0, classifyTitleLimit)
    const relOptions: Array<[EventRelevance, string]> = [
      ['linked', '相關'],
      ['context', '參考'],
      ['noise', '忽略'],
    ]
    body = `
      <div class="filter-row">
        <span class="filter-label">範圍</span>
        <button type="button" class="chip${classifyUseFilter ? ' active' : ''}" data-action="classify-scope" data-value="filtered" aria-pressed="${classifyUseFilter}">套用目前篩選 (${filteredSummaries.length})</button>
        <button type="button" class="chip${!classifyUseFilter ? ' active' : ''}" data-action="classify-scope" data-value="all" aria-pressed="${!classifyUseFilter}">全部事件 (${allSummaries.length})</button>
      </div>
      <div class="filter-top">
        <input id="classify-search-input" class="filter-search" type="search" placeholder="搜尋事件標題…" autocomplete="off" value="${esc(classifySearch)}" />
        <button type="button" class="chip${classifyTitleFilter === 'unclassified' ? ' active' : ''}" data-action="classify-filter" data-value="unclassified">未分類 (${unclassifiedTotal})</button>
        <button type="button" class="chip${classifyTitleFilter === 'classified' ? ' active' : ''}" data-action="classify-filter" data-value="classified">已分類 (${classifiedTotal})</button>
        <button type="button" class="chip${classifyTitleFilter === 'all' ? ' active' : ''}" data-action="classify-filter" data-value="all">全部 (${activeSummaries.length})</button>
      </div>
      <ul class="classify-list">
        ${
          visible.length === 0
            ? `<li class="empty">${
                classifyUseFilter && filteredSummaries.length === 0 && allSummaries.length > 0
                  ? '目前篩選條件下沒有事件，可調整上方篩選或切換「全部事件」'
                  : '此分組沒有事件標題'
              }</li>`
            : visible
                .map((s) => {
                  const subParts = [`${s.count} 次`]
                  if (s.calendars.length > 0) subParts.push(s.calendars.join('、'))
                  if (s.classification.source === 'exact') subParts.push('精準規則')
                  else if (
                    s.classification.source === 'keyword' &&
                    s.classification.matchedRule !== null
                  ) {
                    subParts.push(`關鍵字「${s.classification.matchedRule.pattern}」`)
                  }
                  return `
                    <li class="classify-row">
                      <div class="classify-info">
                        <span class="classify-title">${esc(s.displayTitle)}</span>
                        <span class="classify-sub">${esc(subParts.join(' · '))}</span>
                      </div>
                      <div class="seg-group">
                        ${relOptions
                          .map(([rel, label]) => {
                            const isExact =
                              s.classification.source === 'exact' &&
                              s.classification.relevance === rel
                            const isInherited =
                              s.classification.source !== 'exact' &&
                              s.classification.relevance === rel
                            const clsName = isExact
                              ? `active-exact seg-${rel}`
                              : isInherited
                                ? 'active-inherited'
                                : ''
                            return `<button type="button" class="seg-btn ${clsName}" data-action="set-title-relevance" data-title="${esc(s.displayTitle)}" data-rel="${rel}" aria-pressed="${s.classification.relevance === rel}">${label}</button>`
                          })
                          .join('')}
                      </div>
                    </li>`
                })
                .join('')
        }
      </ul>
      ${
        filtered.length > visible.length
          ? `<div style="text-align:center"><button type="button" class="btn ghost small" data-action="classify-show-more">顯示更多（尚餘 ${filtered.length - visible.length} 項）</button></div>`
          : ''
      }`
  } else {
    body = `
      <div class="add-row" style="margin:0">
        <input id="classify-keyword-input" type="text" maxlength="60" placeholder="新增關鍵字（例如：STEM）" autocomplete="off" />
        <select id="classify-keyword-rel" aria-label="規則分類">
          <option value="linked">相關</option>
          <option value="context">參考</option>
          <option value="noise">忽略</option>
        </select>
        <button type="button" class="btn small" data-action="add-keyword-rule">新增</button>
      </div>
      <ul class="classify-list">
        ${
          keywordRules.length === 0
            ? '<li class="empty">尚無關鍵字規則</li>'
            : keywordRules
                .map(
                  (r) => `
                  <li class="classify-row">
                    <div class="classify-info">
                      <span class="classify-title">${esc(r.pattern)}</span>
                    </div>
                    <span class="rel-pill ${esc(r.relevance)}">${esc(RELEVANCE_ZH[r.relevance as EventRelevance] ?? r.relevance)}</span>
                    <button type="button" class="btn ghost small" data-action="delete-rule" data-rule-id="${esc(r.id)}">移除</button>
                  </li>`,
                )
                .join('')
        }
      </ul>`
  }

  return `
    <div class="classify-panel">
      <div class="classify-tabs">
        <button type="button" class="chip${classifySubTab === 'titles' ? ' active' : ''}" data-action="classify-subtab" data-value="titles">標題規則（優先）</button>
        <button type="button" class="chip${classifySubTab === 'keywords' ? ' active' : ''}" data-action="classify-subtab" data-value="keywords">關鍵字規則（${keywordRules.length}）</button>
      </div>
      ${body}
    </div>`
}

/** toggle in-flight 時 markup 路徑嘅不可操作標示：busy 就輸出 aria-disabled
 *  （同即時路徑喺現有 DOM 打屬性嘅產出字面一致，任何一次 render 後狀態都自洽）；
 *  未 busy 回空字串。回傳值帶前導空格，template 內插後屬性之間必定有空格。
 *  taskId 用 store 嘅 raw task id —— 同 toggleDone／togglePin 收嘅 dataset 值一致，
 *  兩邊 toggleKey 先對得上。 */
function toggleBusyAttrs(taskId: string, action: ToggleAction): string {
  return toggleGuard.isBusy(toggleKey(taskId, action)) ? ' aria-disabled="true"' : ''
}

function taskRowMarkup(task: TaskRow, state: AppState, expandedId: string | null): string {
  const done = task.status === 'done'
  const expanded = expandedId === task.id
  const id = esc(task.id)
  return `
    <li class="task-row${done ? ' done' : ''}${expanded ? ' expanded' : ''}" data-task-id="${id}">
      <div class="task-main">
        <button type="button" class="check"${toggleBusyAttrs(task.id, 'toggle-done')} data-action="toggle-done" data-task-id="${id}" aria-pressed="${done}" aria-label="${done ? '取消完成' : '標記完成'}">${done ? '✓' : ''}</button>
        <span class="task-title">${esc(task.title)}</span>
        <span class="task-meta">
          ${task.status === 'park' ? '<span class="badge park">暫緩</span>' : ''}
          ${task.due_date === null ? '' : `<span>${esc(formatDdMm(task.due_date))}</span>`}
          <span class="prio-${esc(task.priority)}">${esc(PRIORITY_ZH[task.priority] ?? task.priority)}</span>
        </span>
        <button type="button" class="pin${task.pinned ? ' pinned' : ''}" data-action="toggle-pin" data-task-id="${id}" aria-pressed="${task.pinned}" aria-label="置頂" title="${task.pinned ? '取消置頂' : '置頂'}"${toggleBusyAttrs(task.id, 'toggle-pin')}><span class="pin-glyph" aria-hidden="true">📌</span></button>
      </div>
      ${expanded ? taskDetailMarkup(task, state) : ''}
    </li>`
}

function taskDetailMarkup(task: TaskRow, state: AppState): string {
  const id = esc(task.id)
  const chips = orderTagsForTask(task.tags, state.tags, state.tagUsage)
  return `
    <div class="task-detail">
      <div class="field-row">
        <label class="field">標題
          <input type="text" data-field="title" data-task-id="${id}" value="${esc(task.title)}" autocomplete="off" />
        </label>
        <label class="field">到期日
          <input type="date" data-field="due_date" data-task-id="${id}" value="${task.due_date ?? ''}" />
        </label>
      </div>
      <label class="field">筆記
        <textarea class="notes" data-field="notes" data-task-id="${id}" rows="3">${esc(task.notes)}</textarea>
      </label>
      <div class="field-row">
        ${selectMarkup('priority', task.id, task.priority, PRIORITY_OPTIONS, '優先度')}
        ${selectMarkup('category', task.id, task.category, CATEGORY_OPTIONS, '分類')}
      </div>
      <div class="tag-row">
        ${
          chips
            .map(
              (chip) =>
                `<button type="button" class="tag-chip${chip.selected ? ' selected' : ''}" data-tag="${esc(chip.name)}" data-task-id="${id}">${esc(chip.name)}</button>`,
            )
            .join('')
        }
        <button type="button" class="tag-chip add" data-action="add-tag" data-task-id="${id}">＋ 新增</button>
        ${
          tagInputTaskId === task.id
            ? `<input id="new-tag-input" type="text" data-task-id="${id}" maxlength="40" placeholder="新標籤，Enter 確認" autocomplete="off" value="${esc(readDraft(tagDrafts, taskDraftKey(task.id)) ?? '')}" />`
            : ''
        }
      </div>
      <div class="detail-actions">
        ${task.status !== 'done' ? `<button type="button" class="btn park-toggle" data-action="toggle-park" data-task-id="${id}" aria-label="暫緩" aria-pressed="${task.status === 'park'}"${toggleBusyAttrs(task.id, 'toggle-park')}>${task.status === 'park' ? '取消暫緩' : '暫緩'}</button>` : ''}
        <button type="button" class="btn danger-ghost" data-action="delete-task" data-task-id="${id}">刪除任務</button>
      </div>
    </div>`
}

function selectMarkup(
  field: string,
  taskId: string,
  value: string,
  options: Array<[string, string]>,
  label: string,
): string {
  const opts = options
    .map(([v, text]) => `<option value="${v}"${v === value ? ' selected' : ''}>${text}</option>`)
    .join('')
  return `<label class="field">${label}<select data-field="${field}" data-task-id="${esc(taskId)}">${opts}</select></label>`
}

function managePanelMarkup(state: AppState): string {
  const entries = [...state.tags].sort(
    (a, b) =>
      (state.tagUsage.get(b.name) ?? 0) - (state.tagUsage.get(a.name) ?? 0) ||
      a.name.localeCompare(b.name, 'zh-Hant'),
  )
  return `
    <div class="manage-panel">
      <div class="add-row">
        <input id="manage-tag-input" type="text" maxlength="40" placeholder="新增標籤到目錄" autocomplete="off" value="${esc(readDraft(tagDrafts, MANAGE_DRAFT_KEY) ?? '')}" />
        <button type="button" class="btn" data-action="manage-add">新增</button>
      </div>
      <ul class="manage-list">
        ${
          entries.length === 0
            ? '<li class="empty">目錄尚無標籤</li>'
            : entries
                .map(
                  (tag) => `
          <li class="manage-row">
            <span class="manage-name">${esc(tag.name)}</span>
            <span class="manage-count">${state.tagUsage.get(tag.name) ?? 0}</span>
            <button type="button" class="btn ghost small" data-action="remove-tag" data-tag="${esc(tag.name)}">移除</button>
          </li>`,
                )
                .join('')
        }
      </ul>
    </div>`
}

function eventListMarkup(rows: readonly EventRow[], now: number): string {
  if (rows.length === 0) return '<p class="empty">無事件</p>'
  return `<ul class="event-list">${rows.map((row) => eventRowMarkup(row, now)).join('')}</ul>`
}

function eventRowMarkup(row: EventRow, now: number): string {
  const display = eventState(row, now)
  const icon = row.account_key === 'work' ? '💼' : '🏠' // 唔顯示 location
  const time = display.allDay
    ? '全日' // 全日永遠唔出 00:00
    : display.ongoing
      ? `進行中（至 ${formatHm(Date.parse(row.end_time))}）` // 跨日未結束
      : formatRange(Date.parse(row.start_time), Date.parse(row.end_time))
  return `
    <li class="event-row${row.relevance === 'linked' ? ' linked' : ''}${display.past ? ' past' : ''}${display.allDay ? ' allday' : ''}">
      <span class="ev-icon" aria-hidden="true">${icon}</span>
      <span class="ev-time">${esc(time)}</span>
      <span class="ev-title">${esc(row.title)}</span>
    </li>`
}

// ---------------------------------------------------------------------------
// 事件委派
// ---------------------------------------------------------------------------

function wireDelegation(): void {
  app.addEventListener('pointerdown', onPointerDown)
  app.addEventListener('click', onClick)
  // pointercancel（觸屏被系統介入：捲動開始／文字選取等）：清空手勢鎖定——呢條路徑
  // 冇 click 跟尾，唔清嘅話 stale 目標會留到下一次 tap 先被覆寫（賦 null 冪等）。
  app.addEventListener('pointercancel', (event) => {
    if (!event.isPrimary) return
    pendingGesture = null
    releaseGestureRender()
  })
  // 拖出視窗／喺 fixed 覆蓋層（#toast）放開時 app 收唔到事件——window capture 補底。
  // D17：用 pointerUpEpoch 標記當前手勢，快速連續點擊時過期 timer 唔會干擾新手勢。
  window.addEventListener(
    'pointerup',
    (event) => {
      if (!event.isPrimary) return
      const epoch = ++pointerUpEpoch
      setTimeout(() => {
        if (epoch === pointerUpEpoch) releaseGestureRender()
      }, 0)
    },
    true,
  )
  window.addEventListener(
    'pointercancel',
    (event) => {
      if (!event.isPrimary) return
      releaseGestureRender()
    },
    true,
  )
  window.addEventListener('blur', () => releaseGestureRender())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') releaseGestureRender()
  })
  app.addEventListener('focusout', onFocusOut)
  app.addEventListener('focusin', onFocusIn)
  app.addEventListener('compositionstart', onCompositionStart)
  app.addEventListener('compositionend', onCompositionEnd)
  app.addEventListener('change', onChange)
  app.addEventListener('input', onInput)
  app.addEventListener('keydown', onKeyDown)
}

/** m8：IME 組字開始——期間 defer render（compositionend／blur 才 flush）。 */
function onCompositionStart(event: CompositionEvent): void {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
    composing = true
  }
}

/** m8：組字結束——解除 defer，flush 期間累積嘅 render。 */
function onCompositionEnd(event: CompositionEvent): void {
  if (
    !(event.target instanceof HTMLInputElement) &&
    !(event.target instanceof HTMLTextAreaElement)
  ) {
    return
  }
  composing = false
  flushCompositionRender()
}

/** m8：compositionend／blur／keydown（N3）時 flush 期間累積嘅 render（composing 已 false → 正常排程）。 */
function flushCompositionRender(): void {
  if (!compositionRenderPending) return
  compositionRenderPending = false
  scheduleRender()
}

/** M2：focus 落任務欄位時記低當下 state 值做 baseline——冇打字嘅 draft 唔算 dirty。 */
function onFocusIn(event: FocusEvent): void {
  const el = event.target
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return
  const field = el.dataset.field
  const taskId = el.dataset.taskId
  if (field === undefined || taskId === undefined || taskId === '') return
  const stateValue = taskFieldStateValue(taskId, field)
  if (stateValue !== null) fieldBaseline.set(`${taskId}/${field}`, stateValue)
}

/**
 * 解析一次 pointer 手勢嘅目標——優先次序動作按鈕 > tag chip > 任務行（單一動作，
 * 唔會雙派發）；`.task-detail` 內唔算行身。三個都可以係 null（真空白）。
 * onPointerDown 同 onClick 鍵盤分支共用。
 */
function resolveGestureTarget(target: Element): {
  actionEl: HTMLElement | null
  tagEl: HTMLElement | null
  rowEl: HTMLElement | null
  eventRowEl: HTMLElement | null
} {
  const actionEl = target.closest<HTMLElement>('[data-action]')
  const tagEl = actionEl === null ? target.closest<HTMLElement>('[data-tag]') : null
  const rowEl =
    actionEl === null && tagEl === null && target.closest('.task-detail') === null
      ? target.closest<HTMLElement>('.task-row')
      : null
  const eventRowEl =
    actionEl === null &&
    tagEl === null &&
    rowEl === null &&
    target.closest('.event-detail') === null
      ? target.closest<HTMLElement>('.event-row.clickable')
      : null
  return { actionEl, tagEl, rowEl, eventRowEl }
}

/**
 * pointerdown 只做鎖定，唔做動作、唔 commit、唔 render：
 * 1. 解析手勢目標即刻鎖定入 pendingGesture——包括三個全 null 嘅真空白（照存、唔
 *    commit）。動作一律留待 click 派發。只認 primary pointer：多點觸控嘅第二指
 *    唔覆寫手勢鎖定。
 * 2. 不呼叫 preventDefault；焦點照常轉移；DOM 由 suppressRenderUntilClick 保護；
 *    拖動選字由 `.task-main { user-select: none }` 承擔。suppress 喺三 null gate
 *    之前設置——`.task-detail` 內嘅 input／date／select／textarea 唔會令
 *    resolveGestureTarget 出 action／tag／row（全部 null），任何 primary press 都
 *    要保護 DOM：唔係嘅話 focusout 引起嘅重繪會喺 mousedown 同 click 之間換走
 *    節點，click 就落空。三 null 早退喺 suppress 之後：空白 press 照鎖定、照保護。
 * 3. gate 內（非空白手勢先）清組字狀態，唔 flush、唔排任何 render：N3 某啲 IME
 *    路徑只 blur／唔出 compositionend（Safari 次序、切換 IME）——pointerdown 視為
 *    組字已結束，清 composing 之後下一次任何 setState → scheduleRender 唔會被
 *    composing 擋住（畫面唔會永久凍結）；compositionRenderPending 由下一次 flush
 *    （compositionend／blur／keydown）消化；flag 殘留 true 無害（`render()` 唔讀
 *    佢，`scheduleRender` 只睇 `composing`）。v4 刪走咗 v3 嘅 flush＋queueMicrotask
 *    fallback：flush 會喺按住期間排 render（IME 組字殘留路徑）、fallback 會喺按住
 *    期間派發動作——兩者都字面違反 Req1「按住任何控制期間，畫面 SHALL NOT 改變」
 *    （review R2 MAJOR-1）。
 * commit 搬咗去 onClick 兩個分支（派發之前）：按住期間零 render——唔重排、唔展開、
 * 唔閂輸入框。pointercancel 清空鎖定（wireDelegation 同一組註冊）。
 */
function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return // 右鍵／中鍵唔觸發（亦唔覆寫鎖定）
  if (!event.isPrimary) return // 多點觸控：只認第一指，避免覆寫手勢鎖定
  const target = event.target
  if (!(target instanceof Element)) return
  const gesture = resolveGestureTarget(target)
  // suppress 喺 gate 之前：任何 primary press 都保護 DOM——`.task-detail` 內嘅
  // input／date／select／textarea 全 null，gate 後先設會跳過保護（JSDoc 第 2 點）；
  // 草稿由 tagDrafts 承擔。
  pendingGesture = gesture
  suppressRenderUntilClick = true
  if (
    gesture.actionEl === null &&
    gesture.tagEl === null &&
    gesture.rowEl === null &&
    gesture.eventRowEl === null
  ) {
    return
  }
  // N3：某啲 IME 路徑只 blur／唔出 compositionend（Safari 次序、切換 IME）——
  // pointerdown 視為組字已結束，清 flag 就夠：之後任何 setState → scheduleRender
  // 唔會被 composing 擋住，render 照出；compositionRenderPending 由下一次 flush
  // （compositionend／blur／keydown）消化；flag 殘留 true 無害（`render()` 唔讀佢，
  // `scheduleRender` 只睇 `composing`）。唔 flush：按住期間唔排任何 render（R2 MAJOR-1 修法）。
  composing = false
}

/**
 * click 係動作唯一入口（v4 起 pointerdown 唔再有 fallback／flush，見 onPointerDown）：
 * detail===0（鍵盤 Enter/Space，或 detail===0 嘅合成 click）由 event target 現場
 * 解析，唔讀 pendingGesture；detail>0（指標 tap）用按下時鎖定嘅 pendingGesture——
 * 唔理 click 自家 target，用完即清。鎖定嘅 snapshot＋清空搬到函式頂（任何 early
 * return 之前）：非 primary／非 Element 出口都唔會留 stale 引用（NIT 2）。兩個
 * 分支都喺派發之前先 commitFocusedField()：dirty 值到 click 先落實，pointerdown
 * 期間零 render。
 */
function onClick(event: MouseEvent): void {
  // 對稱：非 primary／非 Element 出口唔留 stale 引用（NIT 2）——detail>0 嘅鎖定
  // snapshot 完即刻清，之後任何出口都唔會留舊引用；detail===0（鍵盤）唔讀唔清。
  // 淨加清空行、唔搬 snapshot 嘅話，下面 detail>0 分支會攞到 null、所有 tap 失效
  // （見 plan Conflicts #2）。
  try {
    const gesture = event.detail > 0 ? pendingGesture : null
    if (event.detail > 0) pendingGesture = null
    if (event.button !== 0) return // 右／中鍵冇 click（auxclick/contextmenu）；鍵盤 click button===0 照過
    const target = event.target
    if (!(target instanceof Element)) return
    if (event.detail === 0) {
      // 鍵盤啟動（Enter/Space）：先落實焦點欄位，再由 target 現場解析派發。
      commitFocusedField()
      const { actionEl, tagEl, rowEl, eventRowEl } = resolveGestureTarget(target)
      if (actionEl !== null) void runAction(actionEl)
      else if (tagEl !== null) void toggleTaskTag(tagEl)
      else if (rowEl !== null) toggleExpand(rowEl)
      else if (eventRowEl !== null) toggleEventExpand(eventRowEl)
      return
    }
    // 指標 tap：用 pointerdown 鎖定嘅目標（頂部已 snapshot），唔理 click 自家 target。
    if (gesture === null) return // 防禦：不變式話 detail>0 前必有 primary pointerdown 覆寫
    if (
      gesture.actionEl === null &&
      gesture.tagEl === null &&
      gesture.rowEl === null &&
      gesture.eventRowEl === null
    ) {
      return
    }
    // gate 過咗（非空白手勢）先 commit：dirty 值喺 DOM 到 click 仍然喺度，而家落實。
    // commit 觸發嘅 render 動唔到派發——下面用嘅係鎖定 element reference，dataset
    // 喺節點被 innerHTML 換走後仍讀得到。
    commitFocusedField()
    if (gesture.actionEl !== null) void runAction(gesture.actionEl)
    else if (gesture.tagEl !== null) void toggleTaskTag(gesture.tagEl)
    else if (gesture.rowEl !== null) toggleExpand(gesture.rowEl)
    else if (gesture.eventRowEl !== null) toggleEventExpand(gesture.eventRowEl)
  } finally {
    releaseGestureRender()
  }
}

function onFocusOut(event: FocusEvent): void {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  // N3：blur 時組字一定已結束或被放棄——先清 composing 再 flush。唔清嘅話
  // flushCompositionRender → scheduleRender 會喺 composing 檢查被擋返，
  // flush 救唔到，之後所有 render（時鐘／realtime／rollback）永久 defer。
  composing = false
  flushCompositionRender() // m8：blur 都要 flush deferred render
  if (target.id === 'new-tag-input') {
    if (!app.contains(target)) return // render 換走嘅舊節點——唔好再收一次
    tagInputTaskId = null // 開住嘅 tag 輸入框 blur 就收起
    scheduleRender()
    return
  }
  const field = target.dataset.field
  if (field === undefined) return
  const taskId = target.dataset.taskId
  if (taskId !== undefined && taskId !== '') {
    fieldBaseline.delete(`${taskId}/${field}`) // M2：離場清 baseline
  }
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    // detached（render 換走）都照 commit——元素值仍可讀，dirty check 防重複
    commitField(target, field)
  }
}

/** select / date 揀完即存（change 喺 blur 前fire），亦處理篩選日期範圍輸入。 */
function onChange(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return
  if (target instanceof HTMLInputElement && handleFilterDateChange(target)) return
  const field = target.dataset.field
  if (field === undefined) return
  commitField(target, field)
}

function handleFilterDateChange(input: HTMLInputElement): boolean {
  const tf = store.getState().taskFilter
  const ef = store.getState().eventFilter
  switch (input.id) {
    case 'task-due-from':
      store.setState({ taskFilter: { ...tf, dueFrom: input.value } })
      return true
    case 'task-due-to':
      store.setState({ taskFilter: { ...tf, dueTo: input.value } })
      return true
    case 'task-created-from':
      store.setState({ taskFilter: { ...tf, createdFrom: input.value } })
      return true
    case 'task-created-to':
      store.setState({ taskFilter: { ...tf, createdTo: input.value } })
      return true
    case 'task-completed-from':
      store.setState({ taskFilter: { ...tf, completedFrom: input.value } })
      return true
    case 'task-completed-to':
      store.setState({ taskFilter: { ...tf, completedTo: input.value } })
      return true
    case 'event-date-from':
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...ef, dateFrom: input.value } })
      return true
    case 'event-date-to':
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...ef, dateTo: input.value } })
      return true
    default:
      return false
  }
}

/** 筆記 textarea 自動高度（唔 commit——blur 先存）；兩個標籤輸入框草稿即時入 tagDrafts；篩選搜尋框即時過濾。 */
function onInput(event: Event): void {
  const target = event.target
  if (target instanceof HTMLTextAreaElement) autosize(target)
  if (target instanceof HTMLInputElement) {
    if (target.id === 'new-tag-input') {
      const taskId = target.dataset.taskId
      if (taskId !== undefined && taskId !== '') {
        saveDraft(tagDrafts, taskDraftKey(taskId), target.value)
      }
    } else if (target.id === 'manage-tag-input') {
      saveDraft(tagDrafts, MANAGE_DRAFT_KEY, target.value)
    } else if (target.id === 'task-filter-keyword') {
      const tf = store.getState().taskFilter
      store.setState({ taskFilter: { ...tf, keyword: target.value } })
    } else if (target.id === 'event-filter-keyword') {
      eventsDisplayLimit = 200
      const ef = store.getState().eventFilter
      store.setState({ eventFilter: { ...ef, keyword: target.value } })
    } else if (target.id === 'classify-search-input') {
      classifySearch = target.value
      classifyTitleLimit = 50
      resetClassifyScroll = true
      scheduleRender()
    }
  }
}

function onKeyDown(event: KeyboardEvent): void {
  // N3 保險：瀏覽器話組字已結束（isComposing === false）但我哋 flag 仲卡 true
  // （某啲 IME 路徑只 blur 唔出 compositionend）→ 就當組字已結束，解除 defer。
  // 真係組字中嘅 keydown 係 isComposing === true（Chrome keyCode 229），唔會誤清。
  if (composing && !event.isComposing) {
    composing = false
    flushCompositionRender()
  }
  if (event.key !== 'Enter' || event.isComposing) return // IME 組字中唔觸發
  if (event.repeat) return // M4：按住 Enter 嘅 OS key repeat 唔可以重複提交
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  if (target.id === 'new-task-input') {
    event.preventDefault()
    void addTask()
  } else if (target.id === 'new-tag-input') {
    event.preventDefault()
    void addTagToTask(target.dataset.taskId ?? '')
  } else if (target.id === 'manage-tag-input') {
    event.preventDefault()
    void addCatalogTag()
  } else if (target.id === 'classify-keyword-input') {
    event.preventDefault()
    void addKeywordRuleFlow()
  }
}

// ---------------------------------------------------------------------------
// 動作實作
// ---------------------------------------------------------------------------

async function runAction(el: HTMLElement): Promise<void> {
  switch (el.dataset.action) {
    case 'login': {
      if (client === null) return
      try {
        await signIn(client) // redirect 去 Google；失敗（網絡/redirect 白名單）就提示
      } catch (error) {
        console.warn('[auth] signIn 失敗', error)
        showToast('⚠️ 登入失敗，請重試')
      }
      break
    }
    case 'other-account':
      await signOutNow()
      break
    case 'retry':
      store.setState({ view: 'loading', errorMsg: null })
      // M1：重試行 enterReady()（同初次載入同一條路）——成功一樣會 ready + 訂閱
      // realtime + 開時鐘，而且會重跑 owner 閘。
      await enterReady()
      break
    case 'reload':
      location.reload()
      break
    case 'toggle-done':
      await toggleDone(el.dataset.taskId ?? '')
      break
    case 'toggle-pin':
      await togglePin(el.dataset.taskId ?? '')
      break
    case 'add-task':
      await addTask()
      break
    case 'add-tag':
      tagInputTaskId = el.dataset.taskId ?? null
      focusTagInputOnce = tagInputTaskId !== null
      scheduleRender()
      break
    case 'manage-tags':
      store.setState({ manageOpen: !store.getState().manageOpen })
      break
    case 'manage-add':
      await addCatalogTag()
      break
    case 'remove-tag':
      await removeCatalogTag(el.dataset.tag ?? '')
      break
    case 'delete-task':
      await deleteTaskFlow(el.dataset.taskId ?? '')
      break
    case 'toggle-park':
      await togglePark(el.dataset.taskId ?? '')
      break
    case 'switch-tab':
      switchTab((el.dataset.tab ?? 'home') as AppTab)
      break
    case 'toggle-task-adv':
      store.setState({ taskFilterAdvancedOpen: !store.getState().taskFilterAdvancedOpen })
      break
    case 'reset-task-filter':
      store.setState({ taskFilter: createDefaultTaskFilter() })
      break
    case 'tf-status':
      toggleTaskFilterItem('statuses', el.dataset.value as TaskStatus)
      break
    case 'tf-tag':
      toggleTaskFilterItem('tags', el.dataset.value ?? '')
      break
    case 'tf-priority':
      toggleTaskFilterItem('priorities', el.dataset.value as TaskPriority)
      break
    case 'tf-category':
      toggleTaskFilterItem('categories', el.dataset.value ?? '')
      break
    case 'tf-due-mode': {
      const mode = (el.dataset.value ?? 'all') as TaskDueMode
      store.setState({ taskFilter: { ...store.getState().taskFilter, dueMode: mode } })
      break
    }
    case 'tf-created-mode': {
      const mode = (el.dataset.value ?? 'all') as TaskCreatedMode
      store.setState({ taskFilter: { ...store.getState().taskFilter, createdMode: mode } })
      break
    }
    case 'tf-completed-mode': {
      const mode = (el.dataset.value ?? 'all') as TaskCompletedMode
      const tf = store.getState().taskFilter
      // 揀咗完成日篩選時自動納入「已完成」，避免用戶見到全空清單而困惑
      const statuses =
        mode !== 'all' && !tf.statuses.includes('done')
          ? ([...tf.statuses, 'done'] as TaskStatus[])
          : tf.statuses
      store.setState({ taskFilter: { ...tf, completedMode: mode, statuses } })
      break
    }
    case 'toggle-event-adv':
      store.setState({ eventFilterAdvancedOpen: !store.getState().eventFilterAdvancedOpen })
      break
    case 'reset-event-filter':
      eventsDisplayLimit = 200
      store.setState({ eventFilter: createDefaultEventFilter() })
      break
    case 'ef-rel':
      toggleEventFilterItem('relevances', el.dataset.value as EventRelevance)
      break
    case 'ef-date-mode': {
      const mode = (el.dataset.value ?? 'today') as EventDateMode
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...store.getState().eventFilter, dateMode: mode } })
      break
    }
    case 'ef-day':
      toggleEventFilterItem('dayCycles', el.dataset.value ?? '')
      break
    case 'ef-weekday': {
      const wd = Number(el.dataset.value)
      if (!Number.isNaN(wd)) toggleEventFilterItem('weekdays', wd)
      break
    }
    case 'ef-cal':
      toggleEventFilterItem('sourceCalendars', el.dataset.value ?? '')
      break
    case 'ef-allday': {
      const mode = (el.dataset.value ?? 'all') as EventAllDayMode
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...store.getState().eventFilter, allDayMode: mode } })
      break
    }
    case 'ef-tod':
      toggleEventFilterItem('timeOfDay', el.dataset.value as EventTimeOfDay)
      break
    case 'ef-account': {
      const account = (el.dataset.value ?? 'all') as EventAccountFilter
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...store.getState().eventFilter, account } })
      break
    }
    case 'ef-has-location': {
      const ef = store.getState().eventFilter
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...ef, hasLocation: !ef.hasLocation } })
      break
    }
    case 'ef-has-desc': {
      const ef = store.getState().eventFilter
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...ef, hasDescription: !ef.hasDescription } })
      break
    }
    case 'ef-hide-cancelled': {
      const ef = store.getState().eventFilter
      eventsDisplayLimit = 200
      store.setState({ eventFilter: { ...ef, hideCancelled: !ef.hideCancelled } })
      break
    }
    case 'events-show-more':
      eventsDisplayLimit += 200
      scheduleRender()
      break
    case 'toggle-classify':
      store.setState({ classifyOpen: !store.getState().classifyOpen })
      break
    case 'classify-subtab':
      classifySubTab = el.dataset.value === 'keywords' ? 'keywords' : 'titles'
      resetClassifyScroll = true
      scheduleRender()
      break
    case 'classify-scope':
      classifyUseFilter = el.dataset.value !== 'all'
      classifyTitleLimit = 50
      resetClassifyScroll = true
      scheduleRender()
      break
    case 'classify-filter': {
      const v = el.dataset.value
      classifyTitleFilter = v === 'classified' || v === 'all' ? v : 'unclassified'
      classifyTitleLimit = 50
      resetClassifyScroll = true
      scheduleRender()
      break
    }
    case 'classify-show-more':
      classifyTitleLimit += 50
      scheduleRender()
      break
    case 'set-title-relevance':
      await setTitleRelevanceFlow(
        el.dataset.title ?? '',
        (el.dataset.rel ?? 'context') as EventRelevance,
      )
      break
    case 'add-keyword-rule':
      await addKeywordRuleFlow()
      break
    case 'delete-rule':
      await deleteRuleFlow(el.dataset.ruleId ?? '')
      break
    default:
      break
  }
}

function switchTab(nextTab: AppTab): void {
  const valid: AppTab = nextTab === 'tasks' || nextTab === 'events' ? nextTab : 'home'
  if (store.getState().tab === valid) return
  tagInputTaskId = null
  store.setState({ tab: valid, expandedTaskId: null, expandedEventId: null })
  try {
    history.replaceState(null, '', valid === 'home' ? '#home' : `#${valid}`)
  } catch {
    // 忽略特殊環境下 replaceState 限制
  }
  window.scrollTo({ top: 0 })
  if (
    (valid === 'tasks' && !store.getState().allTasksLoaded) ||
    (valid === 'events' && !store.getState().allEventsLoaded)
  ) {
    void loadSecondaryData()
  }
}

function toggleTaskFilterItem<K extends 'statuses' | 'tags' | 'priorities' | 'categories'>(
  key: K,
  value: AppState['taskFilter'][K][number],
): void {
  const tf = store.getState().taskFilter
  const list = tf[key] as Array<typeof value>
  const next = list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
  store.setState({ taskFilter: { ...tf, [key]: next } })
}

function toggleEventFilterItem<
  K extends 'relevances' | 'dayCycles' | 'weekdays' | 'sourceCalendars' | 'timeOfDay',
>(key: K, value: AppState['eventFilter'][K][number]): void {
  const ef = store.getState().eventFilter
  const list = ef[key] as Array<typeof value>
  const next = list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
  eventsDisplayLimit = 200
  store.setState({ eventFilter: { ...ef, [key]: next } })
}

function toggleEventExpand(rowEl: HTMLElement): void {
  const id = rowEl.dataset.eventId
  if (id === undefined || id === '') return
  const current = store.getState().expandedEventId
  store.setState({ expandedEventId: current === id ? null : id })
}

/**
 * 設定或切換單一事件標題嘅精準規則（Layer 1）：
 * - 若該標題已有同一 relevance 嘅 exact 規則 → 刪除該 exact 規則（退回關鍵字／未分類）
 * - 若已有唔同 relevance 嘅 exact 規則 → 更新為新 relevance
 * - 否則 → 新增 exact 規則
 */
async function setTitleRelevanceFlow(rawTitle: string, relevance: EventRelevance): Promise<void> {
  const c = client
  const title = rawTitle.trim()
  const key = normalizeEventTitle(title)
  if (c === null || key === '') return

  const existing = store
    .getState()
    .relevanceRules.find(
      (r) => r.match_type === 'exact' && (r.pattern_key ?? normalizeEventTitle(r.pattern)) === key,
    )

  try {
    if (existing !== undefined && existing.relevance === relevance) {
      await withPendingWrite(() => deleteRelevanceRule(c, existing.id))
      removeRelevanceRule(store, existing.id)
      showToast(`已移除「${title}」精準規則`)
    } else if (existing !== undefined) {
      const updated = await withPendingWrite(() => updateRelevanceRule(c, existing.id, { relevance }))
      mergeRelevanceRule(store, updated)
    } else {
      const inserted = await withPendingWrite(() =>
        insertRelevanceRule(c, 'exact', title, relevance),
      )
      mergeRelevanceRule(store, inserted)
    }
  } catch (error) {
    console.warn('[setTitleRelevance] 失敗', error)
    showToast(ACTION_FAILED_TOAST)
  }
}

/** 新增第二層關鍵字規則（若已有同正規化關鍵字則更新其 relevance）。 */
async function addKeywordRuleFlow(): Promise<void> {
  const c = client
  if (c === null || addingKeywordRule) return
  const input = document.getElementById('classify-keyword-input')
  const relEl = document.getElementById('classify-keyword-rel')
  if (!(input instanceof HTMLInputElement)) return
  const pattern = input.value.trim()
  const key = normalizeEventTitle(pattern)
  if (key === '') {
    input.focus()
    return
  }
  const relevance = (
    relEl instanceof HTMLSelectElement ? relEl.value : 'linked'
  ) as EventRelevance
  addingKeywordRule = true
  setActionBusy('add-keyword-rule', true)
  try {
    const existing = store
      .getState()
      .relevanceRules.find(
        (r) =>
          r.match_type === 'keyword' && (r.pattern_key ?? normalizeEventTitle(r.pattern)) === key,
      )
    const row =
      existing !== undefined
        ? await withPendingWrite(() => updateRelevanceRule(c, existing.id, { pattern, relevance }))
        : await withPendingWrite(() => insertRelevanceRule(c, 'keyword', pattern, relevance))
    mergeRelevanceRule(store, row)
    skipDraftRestore.add('classify-keyword-input')
    input.value = ''
  } catch (error) {
    console.warn('[addKeywordRule] 失敗', error)
    showToast(INSERT_FAILED_TOAST)
  } finally {
    addingKeywordRule = false
    setActionBusy('add-keyword-rule', false)
  }
}

async function deleteRuleFlow(ruleId: string): Promise<void> {
  const c = client
  if (c === null || ruleId === '') return
  try {
    await withPendingWrite(() => deleteRelevanceRule(c, ruleId))
    removeRelevanceRule(store, ruleId)
  } catch (error) {
    console.warn('[deleteRule] 失敗', error)
    showToast(ACTION_FAILED_TOAST)
  }
}

/** R3-1：done→todo、其餘（todo/park）→done；park 唔還原。 */
async function toggleDone(taskId: string): Promise<void> {
  const task = findTaskById(taskId)
  if (task === undefined) return
  const key = toggleKey(taskId, 'toggle-done')
  // Req2：同一任務同一控制 in-flight——靜靜 return，唔寫入、唔 toast、唔改狀態；
  // begin===true 嗰次先擁有 end 權，try/finally 保證 end 只行一次。
  if (!toggleGuard.begin(key)) return
  try {
    setToggleBusy(taskId, 'toggle-done', true)
    // DB CHECK 保證 status ∈ {todo,done,park}；gen types 出 string，喺度收窄
    const nextStatus = toggleStatus(task.status as TaskStatus)
    // NIT5：本地樂觀補 completed_at（剔完成 → 本地 now；取消 → null），令 done 群
    // 排序同「今日完成」可見性即刻啱。DB 一直只送 status——completed_at 由
    // Phase 1 trigger 獨佔、client 冇 grant（見 api.ts）；realtime echo 會用
    // trigger 算出嘅正確值覆寫返。
    const patch: OptimisticTaskPatch =
      nextStatus === 'done'
        ? { status: nextStatus, completed_at: new Date().toISOString() }
        : { status: nextStatus, completed_at: null }
    await runOptimistic(taskId, patch, { status: nextStatus })
  } finally {
    toggleGuard.end(key)
    setToggleBusy(taskId, 'toggle-done', false)
  }
}

/** 置頂切換：只改 pinned（api 白名單已含），唔掂 status/priority/due_date/category/tags/notes；
 *  樂觀更新 + 失敗還原 + toast 全部由 runOptimistic 統一（§4.4），唔另寫一套。 */
async function togglePin(taskId: string): Promise<void> {
  // task snapshot 喺 begin 前攞——pinPatch 計嘅係 pre-toggle 值，語義不變。
  const task = findTaskById(taskId)
  if (task === undefined) return
  const key = toggleKey(taskId, 'toggle-pin')
  // Req2：同一任務同一控制 in-flight——靜靜 return，唔寫入、唔 toast、唔改狀態。
  if (!toggleGuard.begin(key)) return
  try {
    setToggleBusy(taskId, 'toggle-pin', true)
    await runOptimistic(taskId, pinPatch(task))
  } finally {
    toggleGuard.end(key)
    setToggleBusy(taskId, 'toggle-pin', false)
  }
}

/** 暫緩切換：只改 status（todo ↔ park）；done 由 UI 層排除，唔會傳入。
 *  樂觀更新 + 失敗還原 + toast 全部由 runOptimistic 統一（§4.4），唔另寫一套。 */
async function togglePark(taskId: string): Promise<void> {
  // task snapshot 喺 begin 前攞——parkPatch 計嘅係 pre-toggle 值，語義不變。
  const task = findTaskById(taskId)
  if (task === undefined) return
  if (task.status === 'done') return // 完成任務冇暫緩控制；防舊 DOM 殘留
  const key = toggleKey(taskId, 'toggle-park')
  // Req2：同一任務同一控制 in-flight——靜靜 return，唔寫入、唔 toast、唔改狀態。
  if (!toggleGuard.begin(key)) return
  try {
    setToggleBusy(taskId, 'toggle-park', true)
    await runOptimistic(taskId, parkPatch(task))
  } finally {
    toggleGuard.end(key)
    setToggleBusy(taskId, 'toggle-park', false)
  }
}

async function toggleTaskTag(el: HTMLElement): Promise<void> {
  const taskId = el.dataset.taskId
  const name = el.dataset.tag
  if (taskId === undefined || name === undefined || name === '') return
  const task = findTaskById(taskId)
  if (task === undefined) return
  await runOptimistic(taskId, { tags: toggleTagOnTask(task, name) })
}

/** 展開／收起（同時只得一行展開——store 只有一個 expandedTaskId）。 */
function toggleExpand(rowEl: HTMLElement): void {
  const id = rowEl.dataset.taskId
  if (id === undefined) return
  const current = store.getState().expandedTaskId
  const next = current === id ? null : id
  if (next !== current) tagInputTaskId = null
  store.setState({ expandedTaskId: next })
}

/**
 * 樂觀更新 + 失敗 rollback + 統一 toast（§4.4）。
 * patch（入本地 state）同 persistPatch（送 DB）可以唔同——NIT5 嘅 completed_at
 * 樂觀值只入本地，唔會送 DB（trigger 獨佔）。m6：整個寫入包喺 withPendingWrite
 * 入面，in-flight 期間 resync 會延後。
 * N7：failToast——失敗 toast 文案可以按實際中間態調整（例如 tag 已寫入目錄，
 * 唔存在「還原」一說），預設維持「已還原」。
 */
async function runOptimistic(
  taskId: string,
  patch: OptimisticTaskPatch,
  persistPatch: TaskPatch = patch,
  failToast: string = ROLLBACK_TOAST,
): Promise<boolean> {
  const c = client
  if (c === null) return false
  const success = await withPendingWrite(() =>
    optimisticUpdate(store, taskId, patch, (p) => updateTask(c, taskId, p), persistPatch),
  )
  if (!success) showToast(failToast)
  return success
}

/**
 * Req2：toggle in-flight 嘅即時路徑——喺當前 DOM 嘅 check/pin 按鈕打／除 aria-disabled
 * （markup 路徑由 taskRowMarkup 嘅 toggleBusyAttrs 輸出同一字面，任何一次
 * render 後狀態都自洽）。用 app.querySelector 攞當前節點（同 setActionBusy 一致），
 * 唔受 pendingGesture 鎖定影響；render 換走舊節點或 markup 已因 end() 出咗乾淨
 * 按鈕時 selector 落空 → 靜靜 no-op。唔用 disabled（要保留鍵盤 focus 同
 * aria-pressed 語義）；亦唔用 setActionBusy（嗰個設 .disabled，只服務 add-task
 * 一類單一按鈕）。
 */
function setToggleBusy(taskId: string, action: ToggleAction, busy: boolean): void {
  const btn = app.querySelector<HTMLButtonElement>(
    `button[data-action="${action}"][data-task-id="${CSS.escape(taskId)}"]`, // NIT1：CSS.escape 做 selector escape，唔係 esc()（HTML entity）——同 captureFocus 一致
  )
  if (btn === null) return
  if (busy) {
    btn.setAttribute('aria-disabled', 'true')
  } else {
    btn.removeAttribute('aria-disabled')
  }
}

/** 讀焦點中嘅 [data-field] 元素並落實 dirty commit（click 兩個分支派發前調用；pointerdown 唔再 commit）。 */
function commitFocusedField(): void {
  const el = document.activeElement
  if (
    !(el instanceof HTMLInputElement) &&
    !(el instanceof HTMLTextAreaElement) &&
    !(el instanceof HTMLSelectElement)
  ) {
    return
  }
  const field = el.dataset.field
  if (field !== undefined) commitField(el, field)
}

/**
 * 離開欄位 dirty 檢查 → optimistic update（§4.4：值無變就唔發 UPDATE，避免 realtime 噪音）。
 * patch 一律經 api.updateTask（九欄白名單執行期把關）。
 */
function commitField(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  field: string,
): void {
  const taskId = el.dataset.taskId
  if (taskId === undefined || taskId === '') return
  const task = findTaskById(taskId)
  if (task === undefined) return
  let patch: TaskPatch | null = null
  let revert = false
  switch (field) {
    case 'title': {
      const value = el.value.trim()
      if (value === '') revert = true // 空 title 唔送 DB（CHECK 會拒）——重繪還原
      else if (value !== task.title) patch = { title: value }
      break
    }
    case 'notes':
      if (el.value !== task.notes) patch = { notes: el.value } // 原樣儲存，唔做 markdown 處理
      break
    case 'due_date': {
      const next = el.value === '' ? null : el.value
      if (next !== task.due_date) patch = { due_date: next }
      break
    }
    case 'priority':
      if (el.value !== task.priority) patch = { priority: el.value }
      break
    case 'category':
      if (el.value !== task.category) patch = { category: el.value }
      break
    default:
      revert = true
  }
  if (patch !== null) {
    void runOptimistic(taskId, patch)
    return
  }
  if (revert) scheduleRender() // 顯示值同 state 唔一致（例如清空 title）→ 重繪還原
}

/** M4：in-flight 期間 disable 對應動作按鈕（render 重建後會復原，guard 仲喺度）。 */
function setActionBusy(action: string, busy: boolean): void {
  const btn = app.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)
  if (btn !== null) btn.disabled = busy
}

/** 新增任務：只送 title，成功先插入 state（避免 temp id 同 realtime INSERT 撞）。 */
async function addTask(): Promise<void> {
  const c = client
  if (c === null || addingTask) return // M4：in-flight guard
  const input = document.getElementById('new-task-input')
  if (!(input instanceof HTMLInputElement)) return
  const title = input.value.trim()
  if (title === '') {
    input.focus()
    return
  }
  addingTask = true
  setActionBusy('add-task', true)
  try {
    const row = await withPendingWrite(() => insertTask(c, { title }))
    mergeTask(store, row)
    skipDraftRestore.add('new-task-input')
    input.value = ''
  } catch (error) {
    console.warn('[addTask] 失敗', error)
    showToast(INSERT_FAILED_TOAST) // m2：INSERT 前失敗——乜都冇寫，唔好話「已還原」
  } finally {
    addingTask = false
    setActionBusy('add-task', false)
  }
}

/** 展開區「＋ 新增」：驗證 → insertTag → 選取到當前任務 → 收起輸入框。 */
async function addTagToTask(taskId: string): Promise<void> {
  const c = client
  if (c === null || taskId === '') return
  const input = document.getElementById('new-tag-input')
  if (!(input instanceof HTMLInputElement)) return
  const error = validateTagName(input.value)
  if (error !== null) {
    showToast(error) // 輸入框保留俾用戶改
    input.focus()
    return
  }
  const name = input.value.trim()
  let row: TagRow
  try {
    row = await withPendingWrite(() => insertTag(c, name))
  } catch (cause) {
    console.warn('[addTagToTask] 失敗', cause)
    showToast(INSERT_FAILED_TOAST) // m2：insert 失敗——目錄未加、任務未改
    return
  }
  mergeTag(store, row) // 本地即刻有（realtime INSERT 稍後 confirm，upsert 冪突）
  tagInputTaskId = null
  clearDraft(tagDrafts, taskDraftKey(taskId)) // 提交成功 → 清草稿（驗證失敗／insertTag 失敗嘅早退路徑行唔到呢步，草稿自然保留）
  const task = findTaskById(taskId)
  if (task !== undefined && !task.tags.includes(name)) {
    // N7：insertTag 已成功——tag 已寫入 public.tags（design D2 接受嘅中間態），
    // 呢個失敗唔係「已還原」，用專屬文案講清楚。
    await runOptimistic(
      taskId,
      { tags: toggleTagOnTask(task, name) }, // 即時選取
      undefined, // persistPatch 用預設（= patch）
      TAG_CATALOG_ONLY_TOAST,
    )
  }
}

/** 目錄管理面板「＋ 新增」：同一條 validateTagName 路徑；重複唔報錯。 */
async function addCatalogTag(): Promise<void> {
  const c = client
  if (c === null || addingCatalogTag) return // M4：in-flight guard
  const input = document.getElementById('manage-tag-input')
  if (!(input instanceof HTMLInputElement)) return
  const error = validateTagName(input.value)
  if (error !== null) {
    showToast(error)
    input.focus()
    return
  }
  const name = input.value.trim()
  addingCatalogTag = true
  setActionBusy('manage-add', true)
  try {
    const row = await withPendingWrite(() => insertTag(c, name))
    mergeTag(store, row)
    skipDraftRestore.add('manage-tag-input')
    clearDraft(tagDrafts, MANAGE_DRAFT_KEY) // 提交成功 → 清草稿（下個 render value=""）
    input.value = ''
  } catch (cause) {
    console.warn('[addCatalogTag] 失敗', cause)
    showToast(INSERT_FAILED_TOAST) // m2
  } finally {
    addingCatalogTag = false
    setActionBusy('manage-add', false)
  }
}

/**
 * 移除目錄 tag（§4.5，R1-4）：
 * 撈使用中行（含軟刪）→ 使用中 > 0 彈確認（顯示影響數）→ stripTag 逐行 update
 * （visible 行行樂觀更新、失敗還原；軟刪行直接 UPDATE）→ 全部成功先刪目錄行。
 * 順序刻意「先 tasks 後目錄」：中途失敗最多剩「目錄有、任務已清」（design D2 接受）。
 */
async function removeCatalogTag(name: string): Promise<void> {
  const c = client
  if (c === null || name === '') return
  let rows: Array<Pick<TaskRow, 'id' | 'tags' | 'deleted_at'>>
  try {
    rows = await fetchTaskRowsWithTag(c, name)
  } catch (cause) {
    console.warn('[removeCatalogTag] 撈行失敗', cause)
    showToast(ACTION_FAILED_TOAST) // m2：未寫任何嘢——唔係「已還原」
    return
  }
  const affected = rows.filter((row) => row.deleted_at === null).length // R1-5 口徑
  if (affected > 0) {
    const confirmed = await confirmDialog(
      `此標籤正被 ${affected} 個任務使用，確認從所有任務移除並刪除目錄項目？`,
    )
    if (!confirmed) return // 取消 → 完全不變
  }
  let strippedAny = false // N7：一行都未成功更新過 → 失敗唔係「部分已更新」
  for (const update of stripTag(rows, name)) {
    if (findTaskById(update.id) !== undefined) {
      const success = await runOptimistic(update.id, { tags: update.tags })
      if (!success) {
        // m2/N7：前面行已寫入 DB →「部分已更新」；第一行就失敗 → 乜都冇更新過，
        // 話「部分已更新」會誤導，用「移除失敗」。（runOptimistic 先講咗 rollback
        // toast，呢句覆寫做事實。）
        showToast(strippedAny ? TAG_PARTIAL_REMOVE_TOAST : TAG_REMOVE_FAILED_TOAST)
        return // 任一失敗 → 中止（目錄行唔刪）
      }
      strippedAny = true
    } else {
      try {
        // 軟刪行不在 store——直接 UPDATE（m6：包住 pending 寫入）
        await withPendingWrite(() => updateTaskTags(c, update.id, update.tags))
      } catch (cause) {
        console.warn('[removeCatalogTag] strip 失敗', cause)
        showToast(strippedAny ? TAG_PARTIAL_REMOVE_TOAST : TAG_REMOVE_FAILED_TOAST) // m2/N7
        return
      }
      strippedAny = true
    }
  }
  try {
    await withPendingWrite(() => deleteTag(c, name))
  } catch (cause) {
    console.warn('[removeCatalogTag] deleteTag 失敗', cause)
    showToast(TAG_PARTIAL_REMOVE_TOAST) // m2：任務已全部 strip，但目錄未刪
    return
  }
  store.setState({ tags: store.getState().tags.filter((tag) => tag.name !== name) }) // 本地即刻收
}

/** R3-3 刪除任務兩步確認：展開區按鈕 → <dialog> → 確認先 UPDATE deleted_at（唔發 DELETE）。 */
async function deleteTaskFlow(taskId: string): Promise<void> {
  if (taskId === '' || findTaskById(taskId) === undefined) return
  const confirmed = await confirmDialog(DELETE_CONFIRM_TEXT)
  if (!confirmed) return // 取消／Esc／click outside → 任務不變
  const deleted = await runOptimistic(taskId, { deleted_at: new Date().toISOString() })
  if (deleted) clearDraft(tagDrafts, taskDraftKey(taskId)) // 任務被刪 → 草稿冇意義，清走
}

/** 共用兩步確認對話框（刪除任務／移除使用中 tag）。回 true = 確認。 */
function confirmDialog(text: string): Promise<boolean> {
  if (dialogEl.open) return Promise.resolve(false) // 防重入
  dialogTextEl.textContent = text
  dialogEl.returnValue = ''
  dialogEl.showModal()
  return new Promise((resolve) => {
    dialogEl.addEventListener(
      'close',
      () => resolve(dialogEl.returnValue === 'ok'), // Esc / cancel 一律 false
      { once: true },
    )
  })
}

function showToast(text: string, ms = 3000): void {
  toastEl.textContent = text
  toastEl.hidden = false
  if (toastTimer !== undefined) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, ms)
}

// ---------------------------------------------------------------------------
// textarea 自動高度
// ---------------------------------------------------------------------------

function autosizeAllNotes(): void {
  for (const el of app.querySelectorAll<HTMLTextAreaElement>('textarea.notes')) autosize(el)
}

function autosize(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

boot()
