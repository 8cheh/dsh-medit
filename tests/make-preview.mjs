/**
 * 生成可截图的静态 HTML 预览。
 *
 * 思路：复用 client-test.mjs 那套「假 React 垫片」，跑真实的 client.js 组件，
 * 拿到真实的元素树，再序列化成 HTML 并注入真实的 CSS 字符串。
 * 唯一被替换的是 React 的 DOM diff（它不影响布局），组件代码和样式都是真的。
 *
 * 输出 .qa/preview/*.html，用浏览器打开即可看到四种状态在浅色/深色下的样子。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')
const OUT_DIR = path.join(ROOT, '.out')

const CLIENT = path.join(ROOT, 'client.js')
const OUT = OUT_DIR

// ---- 假 React：createElement 记录树，hooks 给可控值
// hook 槽位按"名字"注入，不靠索引——组件里加一个 useState 就会让索引全部错位。
let hookIndex = 0
const hookSlots = []
const namedHooks = new Map()
const React = {
  createElement(type, props, ...children) {
    const kids = children.flat(Infinity).filter((c) => c != null)
    const merged = { ...(props || {}) }
    if (kids.length === 1) merged.children = kids[0]
    else if (kids.length > 1) merged.children = kids
    return { $$el: true, type, props: merged, children: kids }
  },
  Fragment: 'Fragment',
  useState(initial) {
    const i = hookIndex++
    if (!(i in hookSlots)) hookSlots[i] = typeof initial === 'function' ? initial() : initial
    return [hookSlots[i], () => {}]
  },
  useEffect() {
    hookIndex++
  },
  useRef(initial) {
    const i = hookIndex++
    if (!(i in hookSlots)) hookSlots[i] = { current: initial }
    return hookSlots[i]
  },
  useCallback(fn) {
    hookIndex++
    return fn
  },
}

let loaded = null
globalThis.window = { __ModuleLoader__: { load: (spec) => (loaded = spec) } }
await import(pathToFileURL(CLIENT).href)

const plugin = loaded.factory((n) => {
  if (n !== 'react') throw new Error('forbidden require: ' + n)
  return React
})

const registrations = []
let dictionaries = null
plugin.apply({
  effect: (fn) => fn(),
  locale: {
    register: (ns, dicts) => {
      dictionaries = { ns, dicts }
      return () => {}
    },
    bind: () => (key) => dictionaries.dicts.en[key] || key,
  },
  slots: {
    inject: (_n, cb) => cb(),
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  },
})

const side = registrations.find((r) => r.options.name === 'sidebar.panellist')
const main = registrations.find((r) => r.options.name === 'main')

// ---- 树 → HTML
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link'])
const ATTR_MAP = {
  className: 'class',
  htmlFor: 'for',
  referrerPolicy: 'referrerpolicy',
  strokeWidth: 'stroke-width',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeLinecap2: 'stroke-linecap',
  fillRule: 'fill-rule',
  clipRule: 'clip-rule',
  viewBox: 'viewBox',
  ariaHidden: 'aria-hidden',
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function styleToCss(obj) {
  if (!obj || typeof obj !== 'object') return ''
  return Object.entries(obj)
    .map(([k, v]) => {
      const prop = k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
      return `${prop}:${v}`
    })
    .join(';')
}

function toHtml(node) {
  if (node == null || node === false) return ''
  if (Array.isArray(node)) return node.map(toHtml).join('')
  if (typeof node === 'string' || typeof node === 'number') return esc(node)
  if (!node.$$el) return ''

  const { type, props, children } = node

  // 组件：用 props 调一次，继续展开。
  // 注意：这里不能重置 hookIndex —— React 的 hook 槽位在一整棵树里是连续
  // 编号的，重置会让子组件读到父组件的槽位（曾经因此把 iframeReady 读错，
  // 预览页里凭空冒出骨架）。父组件的槽位在调用它之前就已经铺好了。
  if (typeof type === 'function') {
    let rendered = null
    try {
      rendered = type(props)
    } catch (err) {
      return `<!-- component ${type.name} threw: ${esc(err.message)} -->`
    }
    if (process.env.MEDIT_PREVIEW_DEBUG) {
      console.log(`  comp ${type.name || '(anon)'} @slot ${hookIndex}`)
    }
    return toHtml(rendered)
  }

  if (type === 'Fragment') return children.map(toHtml).join('')

  // style 标签：内容原样输出（CSS 不能转义）
  if (type === 'style') {
    return `<style>${children.map((c) => (typeof c === 'string' ? c : toHtml(c))).join('')}</style>`
  }

  const attrs = []
  for (const [k, v] of Object.entries(props)) {
    if (k === 'children' || v == null || v === false) continue
    if (k === 'style') {
      const css = styleToCss(v)
      if (css) attrs.push(`style="${esc(css)}"`)
      continue
    }
    if (k === 'key') continue
    if (typeof v === 'function') continue
    const name = ATTR_MAP[k] || (k.startsWith('aria-') ? k : k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()))
    if (v === true) attrs.push(name)
    else attrs.push(`${name}="${esc(v)}"`)
  }

  const open = `<${type}${attrs.length ? ' ' + attrs.join(' ') : ''}>`
  if (VOID.has(type)) return open
  return open + children.map(toHtml).join('') + `</${type}>`
}

// ---- 状态样本
const base = {
  ok: true,
  installed: true,
  running: true,
  managed: true,
  starting: false,
  url: 'http://127.0.0.1:8780',
  port: 8780,
  host: '127.0.0.1',
  pythonPath: 'C:\\\\path\\\\to\\\\venv\\\\python.exe',
  meditHome: 'C:\\\\path\\\\to\\\\medit-home',
  meditHomeExists: true,
  meditVersion: '0.4.0',
  projectPath: '',
  autoStart: false,
  lastError: '',
  log: ['medit 0.4.0 - http://127.0.0.1:8780  (MCP: http://127.0.0.1:8780/mcp/)', 'StreamableHTTP session manager started'],
  // 助理模型：跟随 DSH 当前选中的模型（这是默认行为）
  assistant: {
    available: true,
    provider: '@huai_xin/dsh-workbuddy/cn',
    model: 'deepseek-v4-flash',
    message: '',
    endpoint: 'http://127.0.0.1:8780/medit/api/llm/v1',
  },
}

const STATES = {
  loading: null,
  'not-installed': { ...base, installed: false, running: false, url: '', meditVersion: '' },
  stopped: { ...base, running: false, managed: false, url: '', meditVersion: '' },
  running: base,
  // 连接失败：Host 没应答时的界面（这是 2026-11-29 那个 bug 的样子，
  // 现在必须能看到原因和重试按钮，而不是永远转圈）
  'connect-failed': { ...base, running: false, managed: false, url: '', meditVersion: '' },
}

/**
 * 注入面板的 hook 值。
 *
 * 槽位下标会随组件改动漂移（加一个 useState 就全错位），所以这里不写死下标，
 * 改成扫源码推出来。
 *
 * 关键：React 的槽位是**所有 hook 共享**的连续编号 —— useState、useEffect、
 * useCallback 各占一个。所以顺序表必须按源码里 hook 出现的先后排，不能只数
 * useState。client.js 里 MeditPanel 有 8 个 useState + 4 个 useEffect +
 * 4 个 useCallback = 16 个槽位。
 */
function hookOrder(src, from, to) {
  const names = []
  const slice = src.slice(from, to)
  // 按出现位置排序：state / effect / callback
  const re = /const\s*\[\s*(\w+)\s*,\s*(set\w+)\s*\]\s*=\s*useState|useEffect\s*\(|useCallback\s*\(|useRef\s*\(/g
  for (const m of slice.matchAll(re)) {
    if (m[1]) names.push(m[1])
    else if (m[0].startsWith('useEffect')) names.push('#effect')
    else if (m[0].startsWith('useCallback')) names.push('#callback')
    else names.push('#ref')
  }
  return names
}

const CLIENT_SRC = fs.readFileSync(CLIENT, 'utf8')
const DOCTOR_START = CLIENT_SRC.indexOf('function DoctorCard(')
const PANEL_START = CLIENT_SRC.indexOf('function MeditPanel(')
const PANEL_END = CLIENT_SRC.indexOf('// ---------------------------------------------------------------- 图标')
const DOCTOR_ORDER = hookOrder(CLIENT_SRC, DOCTOR_START, PANEL_START)
const PANEL_ORDER = hookOrder(CLIENT_SRC, PANEL_START, PANEL_END)
console.log('DoctorCard hooks:', DOCTOR_ORDER.length, DOCTOR_ORDER.join(', '))
console.log('MeditPanel  hooks:', PANEL_ORDER.length, PANEL_ORDER.join(', '))

function renderPanel(status, lang, iframeReady = true, error = '') {
  hookIndex = 0
  hookSlots.length = 0

  const values = {
    status,
    error,
    errorDetail: error
      ? 'API: AbortError: The operation was aborted. | /medit/api/status: fetch failed'
      : '',
    busy: false,
    iframeKey: 0,
    iframeReady,
    iframeFailed: false,
    loaded: true,
    applying: false,
    applyResult: null,
  }

  // 按源码里的 hook 顺序铺值
  PANEL_ORDER.forEach((name, i) => {
    if (name in values) hookSlots[i] = values[name]
  })

  // CapabilitiesCard 是子组件，它的 hook 槽位紧跟在 MeditPanel 之后。
  // 不预置的话它会渲染成"正在检查…"，预览就看不到真正的清单。
  // 槽位数：caps, busy, error, showHints（4 个）
  const CAPS_START = PANEL_ORDER.length
  hookSlots[CAPS_START] = {
    ok: true,
    running: true,
    ready: 1,
    total: 6,
    noEngine: true,
    comfyui: { ok: false, url: 'http://127.0.0.1:8188', hint: 'ComfyUI 未在 http://127.0.0.1:8188 运行' },
    cloud: { ready: [], default: '', services: [] },
    items: [
      { id: 'song', ok: false, label: '不可用', hint: '需要 ComfyUI（含 ACE-Step 模型）在 127.0.0.1:8188 运行，或在 AI services 里填 ElevenLabs 的 key' },
      { id: 'sound', ok: false, label: '不可用', hint: '需要 ComfyUI（含 Stable Audio 模型），或 ElevenLabs / Replicate 的 key' },
      { id: 'stems', ok: false, label: '不可用', hint: 'pip install "medit-mcp[stems]" (Demucs + torch, ~2 GB)' },
      { id: 'uvr', ok: false, label: '不可用', hint: 'run `medit uvr install`' },
      { id: 'voice', ok: false, label: '不可用', hint: 'install Applio (github.com/IAHispano/Applio)' },
      { id: 'audio_to_midi', ok: true, label: '可用', hint: '' },
    ],
  }
  hookSlots[CAPS_START + 1] = false // busy
  hookSlots[CAPS_START + 2] = '' // error
  hookSlots[CAPS_START + 3] = false // showHints

  const t = (key) => dictionaries.dicts[lang][key] || key
  if (process.env.MEDIT_PREVIEW_DEBUG) {
    console.log('PANEL_ORDER:', PANEL_ORDER.join(','))
    console.log('slots before:', JSON.stringify(hookSlots.map((v) => (typeof v === 'object' ? '[obj]' : v))))
  }
  const rendered = main.component({ t })
  if (process.env.MEDIT_PREVIEW_DEBUG) {
    console.log('slots after:', JSON.stringify(hookSlots.map((v) => (typeof v === 'object' ? '[obj]' : v))))
  }
  return rendered
}

/** 侧栏图标 + 文字标签，模拟左栏那一格的样子 */
function renderNavItem(lang) {
  hookIndex = 0
  const label = dictionaries.dicts[lang]['sidebar.label']
  const glyph = side.component({ size: 16, active: true })
  return { label, glyphHtml: toHtml(glyph) }
}

// ---- 主题 token：取自 Harness 实际使用的 --dsw-alias-*
const LIGHT = `
--dsw-alias-label-primary: #1a1a1a;
--dsw-alias-label-secondary: #6b6b6b;
--dsw-alias-bg-layer-1: #ffffff;
--dsw-alias-bg-layer-2: #f5f5f5;
--dsw-alias-bg-overlay: #ebebeb;
--dsw-alias-border-l1: #e0e0e0;
--dsw-alias-border-l2: #c8c8c8;
--dsw-alias-state-success-primary: #128a4a;
--dsw-alias-state-error-primary: #c62828;
`

const DARK = `
--dsw-alias-label-primary: #e8e8e8;
--dsw-alias-label-secondary: #9a9a9a;
--dsw-alias-bg-layer-1: #1e1e1e;
--dsw-alias-bg-layer-2: #262626;
--dsw-alias-bg-overlay: #303030;
--dsw-alias-border-l1: #3a3a3a;
--dsw-alias-border-l2: #4a4a4a;
--dsw-alias-state-success-primary: #4ade80;
--dsw-alias-state-error-primary: #f87171;
`

function page({ theme, lang, statusKey }) {
  const failed = statusKey === 'connect-failed'
  const panelHtml = toHtml(
    renderPanel(
      failed ? null : STATES[statusKey],
      lang,
      true,
      failed ? 'Request failed — is the plugin’s Host side loaded?' : ''
    )
  )
  const nav = renderNavItem(lang)
  const tokens = theme === 'dark' ? DARK : LIGHT
  const bg = theme === 'dark' ? '#141414' : '#fafafa'

  return `<!DOCTYPE html>
<html lang="${lang}"><head><meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; }
  body {
    ${tokens}
    background: ${bg};
    color: var(--dsw-alias-label-primary);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    height: 100vh;
    display: flex;
    overflow: hidden;
  }
  /* 模拟 Harness 左栏 */
  .fake-sidebar {
    width: 56px;
    flex: 0 0 auto;
    border-right: 1px solid var(--dsw-alias-border-l1);
    background: var(--dsw-alias-bg-layer-2);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding-top: 12px;
    box-sizing: border-box;
  }
  .fake-nav-item {
    width: 40px; height: 40px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--dsw-alias-label-primary);
    display: flex; align-items: center; justify-content: center;
    cursor: pointer;
  }
  .fake-nav-item.is-active {
    background: var(--dsw-alias-bg-overlay);
    border-color: var(--dsw-alias-border-l2);
  }
  .fake-nav-item:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 2px; }
  .fake-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
  .medit-root { flex: 1 1 auto; }
  /* iframe 在预览里没有真内容，给个占位让它可见 */
  iframe.medit-frame { background: repeating-linear-gradient(45deg, var(--dsw-alias-bg-layer-2) 0 12px, var(--dsw-alias-bg-layer-1) 12px 24px); }
</style></head>
<body>
  <div class="fake-sidebar">
    <div class="fake-nav-item is-active" title="${esc(nav.label)}" aria-label="${esc(nav.label)}">${nav.glyphHtml}</div>
  </div>
  <div class="fake-main">${panelHtml}</div>
</body></html>`
}

fs.mkdirSync(OUT, { recursive: true })
const written = []
for (const theme of ['light', 'dark']) {
  for (const lang of ['zh', 'en']) {
    for (const statusKey of Object.keys(STATES)) {
      const file = path.join(OUT, `${theme}-${lang}-${statusKey}.html`)
      const html = page({ theme, lang, statusKey })
      // 自检：渲染状态必须与注入的 hook 槽位一致。
      // 注意只在 </head> 之后检查——CSS 里也有这些类名，匹配到 CSS 不算数。
      const bodyHtml = html.slice(html.indexOf('</head>'))
      if (statusKey === 'running') {
        if (bodyHtml.includes('编辑器页面加载失败') || bodyHtml.includes('The editor page failed to load')) {
          throw new Error('preview hook slots are misaligned: the iframe-failed notice appeared in the running state')
        }
        if (bodyHtml.includes('class="medit-skeleton"')) {
          throw new Error('preview hook slots are misaligned: the skeleton appeared although iframeReady=true')
        }
        if (!bodyHtml.includes('class="medit-frame is-ready"')) {
          throw new Error('preview hook slots are misaligned: the iframe is not marked ready')
        }
      }
      fs.writeFileSync(file, html, 'utf8')
      written.push(path.basename(file))
    }
  }
}
console.log(`wrote ${written.length} preview page(s) to ${OUT}`)
for (const f of written) console.log(' ', f)
