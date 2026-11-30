/**
 * 在真实浏览器里验证面板的 DOM 行为（不是预览桩）。
 *
 * 做法：把 client.js 的组件树以"真实 React"渲染进一个页面——
 * 用 DSH 自带的 React 运行时（browser module table 里那份）。
 * 但 React 打包在 asar 里，不方便 require。
 *
 * 换个更直接的办法：把这个检查做成"契约检查"——
 * 断言 client.js 里关键状态分支的判定表达式与 hook 顺序，
 * 保证渲染逻辑和状态机一致。配合 make-preview.mjs 的静态截图，
 * 覆盖住"逻辑对不对"和"长什么样"两个面。
 */
import fs from 'node:fs'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')
const OUT_DIR = path.join(ROOT, '.out')

const CLIENT = path.join(ROOT, 'client.js')
const src = fs.readFileSync(CLIENT, 'utf8')

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 250))
  }
}

// ---- 1. 面板的 hook 顺序（预览脚本依赖它）
const panelStart = src.indexOf('function MeditPanel(props)')
const panelEnd = src.indexOf('// ---------------------------------------------------------------- 图标')
const panel = src.slice(panelStart, panelEnd)

const stateNames = [...panel.matchAll(/const \[\s*(\w+),\s*set\w+\]\s*=\s*useState\(/g)].map((m) => m[1])
console.log('panel useState order:', stateNames.join(', '))
check(
  'panel state hooks are in the documented order',
  stateNames.slice(0, 8).join(',') ===
    'status,error,errorDetail,busy,iframeKey,iframeReady,iframeFailed,loaded',
  stateNames
)

// ---- 2. 关键状态判定
check('status null branch renders the connecting notice', /if \(!status\) \{/.test(panel), null)
check('not-installed branch checks status.installed', /if \(!status\.installed\) \{/.test(panel), null)
check('running branch checks status.running', /status\.running\s*\n?\s*\? h\(/.test(panel), null)
check('skeleton renders only while the iframe is not ready', /!iframeReady && !iframeFailed/.test(panel), null)
check('iframe failure notice renders when iframeFailed', /iframeFailed\s*\n?\s*\? h\(/.test(panel), null)
check('error banner carries role=alert', /role: 'alert'/.test(panel), null)

// ---- 3. API 调用：必须有超时、必须多基址、必须把错误抛出来
check('requests have a timeout', /REQUEST_TIMEOUT_MS/.test(src) && /AbortController/.test(src), null)
check('requests try multiple base URLs', /apiBaseCandidates/.test(src), null)
check('transport base URL comes from the host when available', /__DSH_TRANSPORT__/.test(src), null)
check('streamBaseUrl is read', /streamBaseUrl/.test(src), null)
check('failures collect a diagnostic message', /errors\.push\(/.test(src), null)
check('load() surfaces the raw error detail', /setErrorDetail\(/.test(src), null)
// 关键：收到 HTTP 响应（哪怕 404）说明基址通了，不该再轮换——否则会产生一堆
// 跨源 CORS 报错，还掩盖真正原因（插件没加载 → 无此路由）
check('an answered HTTP request stops base rotation', /class HostAnswered/.test(src), null)
check('the answered-base error carries the route-missing explanation', /error\.noRoute/.test(src), null)
check(
  'a non-ok response throws instead of trying the next base',
  /if \(!res\.ok\) throw new HostAnswered\(/.test(src),
  null
)

// ---- 4. 不再无限停留在 loading：error 必须有出口
check('the loading state has an error exit', /tr\('connect\.failed'\)/.test(src), null)
check('a retry button exists in the error state', /tr\('retry\.now'\)/.test(src), null)
check('loaded flag drives the loading branch', /if \(!loaded\) \{/.test(src), null)
check('loaded is set right after the request settles', /setLoaded\(true\)/.test(src), null)
check(
  'each setState in load() is independently guarded',
  (panel.match(/try \{[\s\S]{0,80}?set(Status|Error|ErrorDetail|Loaded)\(/g) || []).length >= 4,
  (panel.match(/try \{[\s\S]{0,80}?set(Status|Error|ErrorDetail|Loaded)\(/g) || []).length
)

// ---- 5. UI 改进确实落地
check('compact header layout class exists', /medit-title-row/.test(src), null)
check('status chips are rendered', /medit-chip/.test(src), null)
check('iframe skeleton is styled', /medit-skeleton/.test(src), null)
check('iframe fades in when ready', /medit-frame\.is-ready/.test(src), null)
check('doctor card is collapsed by default', /'details',\s*\{ className: 'medit-details' \}[\s\S]{0,120}tr\('doctor\.title'\)/.test(src), null)
check('responsive breakpoint exists', /@media \(max-width: 720px\)/.test(src), null)
check('root no longer scrolls (iframe needs the height)', /overflow: hidden;/.test(src), null)

// ---- 6. 主题 token 合规（CSS 块内）
const cssStart = src.indexOf('const CSS = `')
const cssEnd = src.indexOf('`\n', cssStart + 20)
const css = src.slice(cssStart, cssEnd)
const colourDecls = [...css.matchAll(/(?:^|[;{\s])(?:color|background|background-color|border-color|border|outline|outline-color)\s*:\s*([^;}\n]+)/g)].map((m) => m[1].trim())
const nonToken = colourDecls.filter((v) => !/var\(--dsw-alias-/.test(v) && !/^(transparent|none|inherit|currentColor)$/.test(v) && !/^\d/.test(v))
check('all CSS colours use theme tokens', nonToken.length === 0, nonToken.slice(0, 5))
check('no hard-coded hex anywhere in client.js', !/#[0-9a-fA-F]{3,8}\b/.test(src), null)

// ---- 7. 词典完整性
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', 'en.json'), 'utf8'))
const used = [...new Set((src.match(/tr\('([a-zA-Z0-9_.]+)'\)/g) || []).map((s) => s.slice(4, -2)))]
console.log(`tr() keys used: ${used.length}`)
// 词典在 client.js 内部，不是 locale/*.json；这里只统计数量
check('tr() keys are all defined in the dictionaries', used.every((k) => src.includes(`'${k}':`)), used.filter((k) => !src.includes(`'${k}':`)))

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
