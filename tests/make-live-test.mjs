/**
 * 生成一个自包含的 HTML：把真实的 client.js 塞进去，在浏览器里真的跑一遍。
 *
 * 目的：2026-11-29 的故障是"脚本渲染时抛 ReferenceError，界面永远转圈"。
 * 静态检查抓得住未定义的标识符，抓不住"某个分支渲染时崩了"。
 * 这个页面用真实的浏览器引擎、真实的 setTimeout/fetch，跑真实的组件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const OUT = path.join(ROOT, '.out', 'live')
fs.mkdirSync(OUT, { recursive: true })

const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>medit client live test</title></head>
<body><pre id="out">running…</pre>

<script>
// ---- 记录所有错误
window.__errors = []
window.addEventListener('error', (e) =>
  window.__errors.push('onerror: ' + (e.error && e.error.stack ? e.error.stack : e.message)))
window.addEventListener('unhandledrejection', (e) =>
  window.__errors.push('unhandledrejection: ' + (e.reason && e.reason.stack ? e.reason.stack : String(e.reason))))

// ---- 最小 React 垫子（真跑 hooks）
const __hookState = []
let __hookIndex = 0
function __useHook(initial) {
  const i = __hookIndex++
  if (!(i in __hookState)) __hookState[i] = typeof initial === 'function' ? initial() : initial
  return __hookState[i]
}
const React = {
  createElement(type, props, ...children) {
    const kids = children.flat(Infinity).filter((c) => c != null)
    const merged = { ...(props || {}) }
    if (kids.length === 1) merged.children = kids[0]
    else if (kids.length > 1) merged.children = kids
    return { $$el: true, type, props: merged, children: kids }
  },
  Fragment: 'Fragment',
  useState(initial) { const v = __useHook(initial); return [v, () => {}] },
  useEffect(fn) { __hookIndex++; try { fn() } catch (e) { window.__errors.push('useEffect: ' + (e.stack || e.message)) } },
  useRef(initial) { return __useHook(initial) },
  useCallback(fn) { __hookIndex++; return fn },
}

// ---- fetch 桩：Host 已应答
const fakeStatus = {
  ok: true, installed: true, running: true, managed: true, starting: false,
  url: 'http://127.0.0.1:8780', port: 8780, host: '127.0.0.1',
  pythonPath: 'D:/x/python.exe', meditHome: 'D:/x/home', meditHomeExists: true,
  meditVersion: '0.4.0', projectPath: '', autoStart: false, lastError: '', log: ['medit 0.4.0'],
}
window.__fetched = []
window.fetch = async (url, init) => {
  window.__fetched.push(String(url) + ' ' + ((init && init.method) || 'GET'))
  return { ok: true, status: 200, json: async () => fakeStatus }
}

// ---- ModuleLoader 记录器
window.__ModuleLoader__ = { load(spec) { window.__ModuleLoader__.lastSpec = spec } }
</script>

<script>
${clientSrc}
</script>

<script>
(function () {
  const result = { ok: false, errors: window.__errors.slice(), fetched: window.__fetched.slice() }
  const finish = () => {
    result.fetched = window.__fetched.slice()
    result.errors = window.__errors.slice()
    document.getElementById('out').textContent = JSON.stringify(result, null, 2)
    window.__result = result
  }
  try {
    const spec = window.__ModuleLoader__.lastSpec
    if (!spec) throw new Error('client.js never called __ModuleLoader__.load')

    // factory 里只允许 require('react')
    const plugin = spec.factory((name) => {
      if (name !== 'react') throw new Error('client required a forbidden module: ' + name)
      return React
    })

    let mainComponent = null
    let sidebarComponent = null
    const dicts = { en: {}, zh: {} }
    const ctx = {
      effect: (fn) => fn(),
      locale: {
        register: (ns, d) => {
          Object.assign(dicts.en, d.en)
          Object.assign(dicts.zh, d.zh)
          return () => {}
        },
        bind: () => (k) => dicts.en[k] || k,
      },
      slots: {
        inject: (name, cb) => cb(),
        register: (options, component) => {
          if (options.name === 'main') mainComponent = component
          if (options.name === 'sidebar.panellist') sidebarComponent = component
          return () => {}
        },
      },
    }
    plugin.apply(ctx)
    if (!mainComponent) throw new Error('the main slot was never registered')
    if (!sidebarComponent) throw new Error('the sidebar.panellist slot was never registered')

    // 真的渲染一遍主面板
    __hookIndex = 0
    const tree = mainComponent({ t: (k) => dicts.en[k] || k })
    const text = JSON.stringify(tree)

    // 再渲染一遍侧栏图标
    __hookIndex = 0
    const icon = sidebarComponent({ size: 16, active: true })

    result.ok = true
    result.treeLength = text.length
    result.hasTitle = text.includes('medit-title')
    result.hasStrip = text.includes('medit-strip')
    result.hasFrame = text.includes('medit-frame')
    result.hasIcon = JSON.stringify(icon).includes('svg')
    result.dictKeys = Object.keys(dicts.en).length
    result.zhHasCJK = Object.values(dicts.zh).some((v) => /[\\u4e00-\\u9fff]/.test(v))
  } catch (err) {
    result.error = err.stack || String(err)
    finish()
    return
  }
  // 等一拍，让 load() 的 fetch 真的发出去
  setTimeout(finish, 50)
})()
</script>
</body></html>
`

fs.writeFileSync(path.join(OUT, 'live-test.html'), html, 'utf8')
console.log('wrote', path.join(OUT, 'live-test.html'))
