/**
 * 进程外验证 Client 半边：用假的 window.__ModuleLoader__ 和最小 React 垫片
 * 加载真正的 client.js，然后
 *   1. 检查它注册了 sidebar.panellist 和 main（id 与 key 必须一致）
 *   2. 把每个组件真的渲染成元素树（不碰 DOM），确认各状态都能出树
 *   3. 检查颜色只用了宿主主题 token，没有硬编码 hex
 *
 * 这样不用登录 Web GUI 也能证明 UI 代码是活的、状态分支都通。
 */
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')
const OUT_DIR = path.join(ROOT, '.out')

const CLIENT = path.join(ROOT, 'client.js')

// ---- 最小 React 垫片：createElement 只记录，hooks 给固定值
let hookIndex = 0
const hookSlots = []
const React = {
  createElement(type, props, ...children) {
    const kids = children.flat(Infinity).filter((c) => c != null)
    // React 把 children 也放进 props；组件靠它取插槽内容，垫片必须照做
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

/** 把元素树拍平成一串可检查的字符串；函数组件会被真的调用（这才是真实渲染路径） */
function flatten(node, out = [], depth = 0) {
  if (node == null || depth > 30) return out
  if (Array.isArray(node)) {
    for (const n of node) flatten(n, out, depth)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (node && node.$$el) {
    const { type, props, children } = node
    if (typeof type === 'function') {
      // 组件：用它的 props 调一次，把返回的元素继续拍平
      hookIndex = 0
      let rendered = null
      try {
        rendered = type(props)
      } catch {
        rendered = null
      }
      flatten(rendered, out, depth + 1)
      return out
    }
    if (type === 'Fragment') {
      for (const c of children) flatten(c, out, depth)
      return out
    }
    // 原生标签：标题/提示这类写在 props 里的文案也算可见文本
    for (const key of ['title', 'hint', 'aria-label', 'placeholder']) {
      if (typeof props?.[key] === 'string') out.push(props[key])
    }
    if (type === 'img' && typeof props?.src === 'string') out.push(props.src)
    // 组件的 children 通过 props.children 传入，渲染路径要走这里
    if (typeof props?.children === 'string') out.push(props.children)
    out.push(`<${type}>`)
    for (const c of children) flatten(c, out, depth)
    return out
  }
  return out
}

/** 收集树里所有 style 对象和 CSS 字符串，用来查硬编码颜色 */
function collectStyles(node, out = { styles: [], texts: [] }) {
  if (node == null) return out
  if (Array.isArray(node)) {
    for (const n of node) collectStyles(n, out)
    return out
  }
  if (typeof node === 'string') {
    out.texts.push(node)
    return out
  }
  if (node && node.$$el) {
    if (node.props && node.props.style) out.styles.push(node.props.style)
    for (const c of node.children) collectStyles(c, out)
  }
  return out
}

// ---- 假 window.__ModuleLoader__
let loaded = null
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      loaded = spec
    },
  },
}

await import(pathToFileURL(CLIENT).href)
if (!loaded) {
  console.error('FAIL: __ModuleLoader__.load was never called')
  process.exit(1)
}

let failures = 0
function check(label, ok, detail) {
  if (ok) console.log('PASS:', label)
  else {
    failures += 1
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300))
  }
}

check('module id is dsh-medit', loaded.id === 'dsh-medit', loaded.id)

const plugin = loaded.factory((name) => {
  if (name !== 'react') throw new Error(`client required a forbidden module: ${name}`)
  return React
})

check('factory returns inject list', Array.isArray(plugin.inject), plugin.inject)
check('inject includes slots', plugin.inject.includes('slots'), plugin.inject)
check('inject includes locale', plugin.inject.includes('locale'), plugin.inject)

// ---- 假 client ctx
const registrations = []
let dictionaries = null
const ctx = {
  effect(fn) {
    return fn()
  },
  locale: {
    register(ns, dicts) {
      dictionaries = { ns, dicts }
      return () => {}
    },
    bind(ns) {
      return (key) => {
        const dict = dictionaries && dictionaries.dicts.en
        return (dict && dict[key]) || key
      }
    },
  },
  slots: {
    inject(slotName, cb) {
      cb()
      return () => {}
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}

plugin.apply(ctx)

check('registered exactly 2 slots', registrations.length === 2, registrations.map((r) => r.options.name))
const side = registrations.find((r) => r.options.name === 'sidebar.panellist')
const main = registrations.find((r) => r.options.name === 'main')
check('sidebar.panellist registered', !!side, null)
check('main registered', !!main, null)
check('sidebar id matches main key', side?.options.id === main?.options.key, { id: side?.options.id, key: main?.options.key })
check('sidebar label is a function', typeof side?.options.label === 'function', typeof side?.options.label)
check('sidebar label resolves to a string', typeof side?.options.label() === 'string' && side.options.label().length > 0, side?.options.label?.())
check('main declares locale namespace', main?.options.locale === 'medit', main?.options.locale)
check('locale dictionaries registered for en and zh', !!dictionaries?.dicts?.en && !!dictionaries?.dicts?.zh, Object.keys(dictionaries?.dicts || {}))
check('en and zh have the same keys', JSON.stringify(Object.keys(dictionaries.dicts.en).sort()) === JSON.stringify(Object.keys(dictionaries.dicts.zh).sort()), null)

// ---- 渲染各状态
function render(component, props) {
  hookIndex = 0
  return component(props)
}

// 图标
const icon = render(side.component, { size: 16, active: true })
check('icon renders an svg', icon.$$el && icon.type === 'svg', icon.type)
check('icon uses currentColor', JSON.stringify(icon).includes('currentColor'), null)

// 面板：没拿到状态（loading）
const loading = render(main.component, { t: (k) => k })
check('panel renders loading state', flatten(loading).join(' ').includes('state.loading'), flatten(loading).slice(0, 8))

// 面板：props.t 缺失时不能崩
let noT = null
try {
  noT = render(main.component, {})
  check('panel survives missing t prop', !!noT, null)
} catch (err) {
  check('panel survives missing t prop', false, err.message)
}

// 面板：运行中状态（喂一份 status，确认 iframe 与状态条都出来了）
const runningStatus = {
  ok: true,
  installed: true,
  running: true,
  managed: true,
  starting: false,
  url: 'http://127.0.0.1:8780',
  port: 8780,
  host: '127.0.0.1',
  pythonPath: 'D:\\x\\python.exe',
  meditHome: 'D:\\x\\home',
  meditHomeExists: true,
  meditVersion: '0.4.0',
  projectPath: '',
  autoStart: false,
  lastError: '',
  log: ['medit 0.4.0 - http://127.0.0.1:8780'],
}

/**
 * 直接用 useState 的初始值注入：把 hookSlots 预置成 status。
 *
 * 槽位顺序必须与 MeditPanel 里的 hook 顺序一致：
 *   0 status  1 error  2 errorDetail  3 busy  4 iframeKey
 *   5 iframeReady  6 iframeFailed  7 loaded
 * （loaded 是后加的"已应答"标志，加在末尾以免再打乱前面的下标）
 */
function renderWithStatus(component, status) {
  hookIndex = 0
  hookSlots[0] = status // status
  hookSlots[1] = '' // error
  hookSlots[2] = '' // errorDetail
  hookSlots[3] = false // busy
  hookSlots[4] = 0 // iframeKey
  hookSlots[5] = false // iframeReady
  hookSlots[6] = false // iframeFailed
  hookSlots[7] = true // loaded（已收到过应答）
  return component({ t: (k) => k })
}

const runningTree = renderWithStatus(main.component, runningStatus)
const runningFlat = flatten(runningTree).join(' ')
check('running state renders an iframe', runningFlat.includes('<iframe>'), runningFlat.slice(0, 120))
check('running state shows the url', runningFlat.includes('http://127.0.0.1:8780'), null)
check('running state renders the Star History API chart', runningFlat.includes('https://api.star-history.com/svg?repos=8cheh/dsh-medit&type=Date'), null)
check('iframe has a sandbox-free allow list', JSON.stringify(runningTree).includes('autoplay'), null)
check('running state offers stop', runningFlat.includes('stop.button'), null)

// 未安装状态
const notInstalled = { ...runningStatus, installed: false, running: false, url: '', meditVersion: '' }
const niTree = renderWithStatus(main.component, notInstalled)
const niFlat = flatten(niTree).join(' ')
check('not-installed state shows the python path', niFlat.includes('python.exe'), niFlat.slice(0, 160))
check('not-installed state offers recheck', niFlat.includes('recheck.button'), null)
check('Star History remains available without the medit runtime', niFlat.includes('https://api.star-history.com/svg?repos=8cheh/dsh-medit&type=Date'), null)

// 未启动状态
const stopped = { ...runningStatus, running: false, managed: false, url: '' }
const stTree = renderWithStatus(main.component, stopped)
const stFlat = flatten(stTree).join(' ')
check('stopped state offers start', stFlat.includes('start.button'), null)
check('stopped state has no iframe', !stFlat.includes('<iframe>'), null)

// 主题 token / 硬编码颜色
const tree = JSON.stringify(loading)
const cssText = collectStyles(loading).texts.join('\n')
const hexes = cssText.match(/#[0-9a-fA-F]{3,8}\b/g) || []
check('no hard-coded hex colours in CSS', hexes.length === 0, hexes.slice(0, 5))
check('CSS uses host theme tokens', cssText.includes('--dsw-alias-'), null)
check('CSS is scoped under .medit-root', cssText.includes('.medit-root'), null)
check('no document.body writes', !tree.includes('document.body'), null)
check('no @deepseek-ai imports', !fs.readFileSync(CLIENT, 'utf8').includes('@deepseek-ai/'), null)

// 词表完整性：用到的 key 都在词典里
const usedKeys = [...new Set((fs.readFileSync(CLIENT, 'utf8').match(/tr\('([a-zA-Z0-9_.]+)'\)/g) || []).map((s) => s.slice(4, -2)))]
const dict = dictionaries.dicts.en
const missing = usedKeys.filter((k) => !(k in dict))
check('every tr() key exists in en dictionary', missing.length === 0, missing)
const missingZh = usedKeys.filter((k) => !(k in dictionaries.dicts.zh))
check('every tr() key exists in zh dictionary', missingZh.length === 0, missingZh)

// 中文词典确实有中文
const zhValues = Object.entries(dictionaries.dicts.zh).filter(([k]) => k !== 'lang')
check('zh dictionary contains CJK text', zhValues.some(([, v]) => /[\u4e00-\u9fff]/.test(v)), null)

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
