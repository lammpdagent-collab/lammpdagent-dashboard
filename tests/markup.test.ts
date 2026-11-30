/**
 * 形狀守衛（fix-task-row-gesture-model S12／Req3）：只斷言 index.html 嘅 CSS 形狀同
 * .pin 按鈕標記符合本 change 嘅結構決定，唔證明視覺正確——視覺一律交人手動驗。
 * node 環境冇 CSS global，純字串＋寬鬆 regex 處理。
 *
 * 讀兩個來源：.pin 按鈕標記由 src/main.ts taskRowMarkup() 嘅 template 生成
 * （index.html 只有 loading skeleton），case 1 讀 main.ts；case 2–4 讀 index.html
 * 嘅 <style>。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const mainTs = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const styleBlock = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? ''

type CssRule = { selector: string; body: string }

/** 寬鬆抽 rule（selector 加 body）。selector／body 都抽走 CSS 註解——註解文字會提到
 *  .pin／opacity，唔好污染判別；selector 另外壓平空白令跨行 selector 可比對。 */
function extractRules(style: string): CssRule[] {
  return [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim(),
    body: m[2]!.replace(/\/\*[\s\S]*?\*\//g, ' '),
  }))
}

/** selector 嘅最後一個 whitespace token——opacity 嘅落點（subject）就係呢個 compound selector。 */
function lastSelectorToken(selector: string): string {
  const parts = selector.trim().split(/\s+/)
  return parts[parts.length - 1] ?? ''
}

/** token 係咪以 .pin 級結尾：.pin 本體（可跟 pseudo／連 class，如 .pin:hover、
 *  .task-row.done .pin）；.pin-glyph 唔算——`\.pin` 後面唔可以跟 word char 或 '-'，
 *  咁 .pin-glyph／.pin-anything 都唔會誤中。 */
function isPinLevelToken(token: string): boolean {
  return /\.pin(?![\w-])/.test(token)
}

/** toggle-park 按鈕（detail-actions）三態成像：由 main.ts 抽出 taskDetailMarkup
 *  內嗰行 template，用字面替換模擬 template literal 求值——node 環境冇 DOM
 *  （main.ts 頂層就要 document），唔能 import 直接呼叫 taskDetailMarkup；照現有
 *  形狀守衛讀 source 嘅做法，但以替換令 todo／park／done 各自成像（T4–T7）。
 *  替換唔中（template 寫法變咗）會令下游斷言跌紅，唔會靜靜過。 */
function parkToggleMarkup(status: 'todo' | 'park' | 'done'): string {
  const line = mainTs.split('\n').find((text) => text.includes('data-action="toggle-park"')) ?? ''
  // 外層守衛結構：`status !== 'done'` 先輸出按鈕，else 係空字串——done 嘅成像。
  expect(line).toContain("${task.status !== 'done' ?")
  expect(line.trimEnd()).toMatch(/ : ''\}$/)
  if (status === 'done') return ''
  const button = /<button[\s\S]*?<\/button>/.exec(line)?.[0] ?? ''
  const parked = status === 'park'
  return button
    .replace('${id}', 'task-1')
    .replace("${task.status === 'park'}", parked ? 'true' : 'false')
    .replace("${toggleBusyAttrs(task.id, 'toggle-park')}", '') // 非 busy：aria-disabled 唔輸出
    .replace("${task.status === 'park' ? '取消暫緩' : '暫緩'}", parked ? '取消暫緩' : '暫緩')
}

describe('markup 形狀守衛', () => {
  it('.pin 按鈕內層係 pin-glyph span（aria-hidden），全 template 只出現一次', () => {
    const matches = mainTs.match(/<span class="pin-glyph" aria-hidden="true">\s*📌\s*<\/span>/g) ?? []
    // 只出現一次：圖示結構唔可以有第二份（抄漏／重複都守到）。
    expect(matches).toHaveLength(1)
    // 呢個 span 要真係住喺 .pin 按鈕入面（同一行 template），唔係游離 span。
    // 用 data-action 定位（唔用「第一條含 pin-glyph 嘅行」——將來加註解會誤紅）。
    const line = mainTs.split('\n').find((text) => text.includes('data-action="toggle-pin"')) ?? ''
    expect(line).toContain('class="pin')
    expect(line).toContain('data-action="toggle-pin"')
    expect(line).toContain('aria-label="置頂"') // 守 accessible name：唔好因改 title 結構跌咗 hard label
    expect(line).toContain('</button>')
  })

  it('冇任何淡化 opacity／filter 落喺 .pin 本體：.pin 級 selector 上 opacity 只准 1，filter 只准 brightness(1)', () => {
    const rules = extractRules(styleBlock)
    // 全檔性質：掃 <style> 內所有帶 opacity／filter 宣告嘅 rule，唔止 pin 區。
    // filter（brightness）落 .pin 本體一樣係 group filter，連 outline 乘淡，同罪。
    const opacityRules = rules.filter((rule) => /opacity\s*:|filter\s*:/.test(rule.body))
    const violations: string[] = []
    let sawPinLevel = false
    for (const rule of opacityRules) {
      for (const sel of rule.selector.split(',')) {
        if (!isPinLevelToken(lastSelectorToken(sel))) continue
        sawPinLevel = true
        for (const m of rule.body.matchAll(/opacity\s*:\s*([\d.]+)/g)) {
          // opacity: 1（本體不透明）唔算淡化；0.55／0.7／0.45／0.6／0.75 一律 fail。
          if (Number.parseFloat(m[1]!) !== 1) violations.push(`${sel.trim()} → opacity: ${m[1]}`)
        }
        for (const m of rule.body.matchAll(/filter\s*:\s*([^;]+)/g)) {
          // filter 只准 brightness(1)（零亮度改變）；brightness 非 1 或其他 filter
          // 函式一律 fail。glyph 上嘅 brightness(0.92) 唔係 pin 級 token，照過。
          const value = m[1]!.trim()
          const brightness = /^brightness\(([\d.]+)\)$/.exec(value)
          if (brightness === null || Number.parseFloat(brightness[1]!) !== 1) {
            violations.push(`${sel.trim()} → filter: ${value}`)
          }
        }
      }
    }
    expect(violations).toEqual([])
    // 非空證明：scan 真係見到 .pin 本體嗰條 opacity: 1——唔會因抽唔到 rule 而空過。
    expect(sawPinLevel).toBe(true)
    // 錨點（NIT 3）：.pin 規則本身存在——唔單靠上面嗰行 no-op opacity: 1 做非空證明。
    expect(rules.some((r) => r.selector.trim() === '.pin')).toBe(true)
    // 正樣本（NIT 4）：glyph 上嘅 brightness(0.92) 照存在——證明 filter 掃描嗰半邊
    // 唔係 vacuous（唯一 filter 落喺 .pin-glyph，唔係 pin 級 token，掃描迴圈掃唔到佢）。
    const glyphFilter = rules.find((r) => r.selector.includes('.pin-glyph') && /filter\s*:/.test(r.body))
    expect(glyphFilter, 'glyph 上嘅 brightness 應該照存在（證明掃描有效）').toBeDefined()
    // 全檔性質佐證：非 pin selector 嘅淡化（.event-row.past 0.75）照存在、照豁免——
    // 證明過濾條件係「以 .pin 級結尾」，唔係「全檔所有 opacity 都要 1」。
    const past = rules.find((rule) => rule.selector === '.event-row.past')
    expect(past, '.event-row.past 嘅淡化 rule 應該照存在').toBeDefined()
    expect(isPinLevelToken(lastSelectorToken(past!.selector))).toBe(false)
  })

  it('.check:focus-visible 同 .pin:focus-visible 嘅 outline 三項字面相同', () => {
    const rules = extractRules(styleBlock)
    const check = rules.find((rule) => rule.selector === '.check:focus-visible')
    const pin = rules.find((rule) => rule.selector === '.pin:focus-visible')
    expect(check, '.check:focus-visible rule 應該存在').toBeDefined()
    expect(pin, '.pin:focus-visible rule 應該存在').toBeDefined()
    const outlineDecls = (body: string) =>
      body
        .split(';')
        .map((decl) => decl.trim())
        .filter((decl) => decl.startsWith('outline'))
    // shorthand 蓋 width+color，加 offset 即 spec 嘅三項；兩邊宣告字串必須相等。
    expect(outlineDecls(check!.body)).toEqual(outlineDecls(pin!.body))
    for (const body of [check!.body, pin!.body]) {
      expect(body).toContain('outline: 2px solid var(--accent)')
      expect(body).toContain('outline-offset: 2px')
      // 淡化唔可以借 focus rule 走返落 button 本體（舊制 opacity 補救已刪）。
      expect(body).not.toContain('opacity')
    }
  })

  it('done 行 pin 嘅 focus 補救規則已刪（防止加返）', () => {
    const rules = extractRules(styleBlock)
    const removed = ['.task-row.done .pin:focus-visible', '.task-row.done .pin.pinned:focus-visible']
    for (const selector of removed) {
      const hits = rules.filter((rule) => rule.selector.includes(selector))
      expect(hits, `${selector} 唔應該存在`).toHaveLength(0)
    }
  })

  it('.task-main 有 user-select: none（Req③ 自動覆蓋）', () => {
    const rule = extractRules(styleBlock).find((r) => r.selector === '.task-main')
    expect(rule?.body).toMatch(/(?<!-webkit-)user-select:\s*none/)
    expect(rule?.body).toMatch(/-webkit-user-select:\s*none/)
  })

  it('.task-detail 唔受 user-select: none 限制', () => {
    const rule = extractRules(styleBlock).find((r) => r.selector === '.task-detail')
    expect(rule).toBeDefined()
    expect(rule?.body).not.toMatch(/user-select:\s*none/)
  })

  it("main.ts runAction 有 case 'toggle-park'", () => {
    const lines = mainTs.split('\n').map((l) => l.trim())
    expect(lines.some((l) => /^case 'toggle-park':/.test(l))).toBe(true)
  })
})

describe('toggle-park 按鈕（taskDetailMarkup detail-actions）', () => {
  it('todo 任務：按鈕含 data-action／data-task-id／aria-label「暫緩」、aria-pressed=false、文字「暫緩」', () => {
    const markup = parkToggleMarkup('todo')
    expect(markup).toContain('data-action="toggle-park"')
    expect(markup).toContain('data-task-id="task-1"')
    expect(markup).toContain('aria-label="暫緩"')
    expect(markup).toContain('aria-pressed="false"')
    expect(markup).toContain('>暫緩</button>')
  })

  it('park 任務：aria-pressed=true、文字「取消暫緩」、aria-label 恒定「暫緩」', () => {
    const markup = parkToggleMarkup('park')
    expect(markup).toContain('aria-pressed="true"')
    expect(markup).toContain('>取消暫緩</button>')
    expect(markup).toContain('aria-label="暫緩"')
    expect(markup).not.toContain('aria-pressed="false"')
  })

  it('done 任務：唔輸出 toggle-park 按鈕', () => {
    // helper 已斷言 template 有 `${task.status !== 'done' ?` 守衛＋` : ''` 空 else
    // ——守衛一唔喺度，呢條測試（連同其他三條）就會紅。
    expect(parkToggleMarkup('done')).toBe('')
  })

  it('按鈕同時帶 data-action="toggle-park" 同 data-task-id——setToggleBusy selector 依賴', () => {
    // setToggleBusy 用 button[data-action="${action}"][data-task-id="${CSS.escape(taskId)}"]
    // 搵節點——兩個 data 屬性一定要落喺同一個 button element 上。
    const button = /<button[\s\S]*?<\/button>/.exec(parkToggleMarkup('todo'))?.[0] ?? ''
    expect(button).not.toBe('')
    expect(button).toContain('class="btn park-toggle"')
    expect(button).toContain('data-action="toggle-park"')
    expect(button).toContain('data-task-id="task-1"')
    // 屬性同序（D2 原樣）：aria-label 恒定「暫緩」，aria-pressed 反映狀態，busy attrs 墊尾。
    expect(button).toMatch(
      /data-action="toggle-park" data-task-id="task-1" aria-label="暫緩" aria-pressed="false"/,
    )
  })
})
