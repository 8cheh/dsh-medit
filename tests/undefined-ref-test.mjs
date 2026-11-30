/**
 * 捕获 client.js 里"调用了但没定义"的标识符。
 *
 * 起因：2026-11-29 用户报告面板永远转圈。真实原因是我分两步改文件——
 * 先在 load() 里用了 setErrorDetail，后加 useState 声明——用户恰好在两步
 * 之间加载了插件。渲染时抛 ReferenceError，setStatus() 从未执行，
 * status 永远是 null，界面永远停在"加载中"，而异常变成未处理的
 * Promise rejection，连错误分支都进不去。
 *
 * 这类 bug 光靠"运行看看"抓不住——它只在特定的编辑窗口里出现。
 * 所以用静态分析守住：每个标识符要么是声明过的，要么是已知的全局。
 */
import fs from 'node:fs'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')
const OUT_DIR = path.join(ROOT, '.out')

const CLIENT = process.argv[2] || path.join(ROOT, 'client.js')
const src = fs.readFileSync(CLIENT, 'utf8')

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

// ---- 剥掉字符串、模板串、正则、注释，剩下的才是代码
function stripLiterals(text) {
  let out = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]
    const c2 = text[i + 1]
    if (c === '/' && c2 === '/') {
      while (i < n && text[i] !== '\n') i++
      continue
    }
    if (c === '/' && c2 === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      i++
      while (i < n) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === quote) {
          i++
          break
        }
        i++
      }
      out += '""'
      continue
    }
    out += c
    i++
  }
  return out
}

const code = stripLiterals(src)

// ---- 收集声明过的名字
const declared = new Set()

// 顶层/嵌套的 function 声明
for (const m of code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1])
// const/let/var 声明（含解构的每一部分）
for (const m of code.matchAll(/\b(?:const|let|var)\s+/g)) {
  const rest = code.slice(m.index + m[0].length)
  const head = rest.slice(0, 300)

  // 数组解构：[a, b] = ...
  const arr = head.match(/^\[([^\]]*)\]/)
  if (arr) {
    for (const part of arr[1].split(',')) {
      const t = part.trim().replace(/^\.\.\./, '')
      if (/^[A-Za-z_$][\w$]*$/.test(t)) declared.add(t)
    }
    continue
  }
  // 对象解构：{ a, b: c } = ...
  const obj = head.match(/^\{([\s\S]*?)\}/)
  if (obj) {
    for (const part of obj[1].split(',')) {
      const t = part.trim()
      const alias = t.match(/:\s*([A-Za-z_$][\w$]*)$/)
      if (alias) declared.add(alias[1])
      else if (/^\.\.\./.test(t)) {
        const rest2 = t.replace(/^\.\.\./, '').trim()
        if (/^[A-Za-z_$][\w$]*$/.test(rest2)) declared.add(rest2)
      } else if (/^[A-Za-z_$][\w$]*$/.test(t)) declared.add(t)
    }
    continue
  }
  // 单个名字
  const single = head.match(/^([A-Za-z_$][\w$]*)/)
  if (single) declared.add(single[1])
}
// 函数参数
for (const m of code.matchAll(/\(([^()]*)\)\s*=>/g)) {
  for (const part of m[1].split(',')) {
    const t = part.trim().replace(/^\.\.\./, '')
    if (/^[A-Za-z_$][\w$]*$/.test(t)) declared.add(t)
  }
}
for (const m of code.matchAll(/function\s+[\w$]*\s*\(([^()]*)\)/g)) {
  for (const part of m[1].split(',')) {
    const t = part.trim().replace(/^\.\.\./, '')
    if (/^[A-Za-z_$][\w$]*$/.test(t)) declared.add(t)
  }
}
// class 名
for (const m of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1])
// 对象解构：const { a, b } = require(...)
for (const m of code.matchAll(/const\s*\{([^}]*)\}\s*=/g)) {
  for (const part of m[1].split(',')) {
    const t = part.trim()
    const alias = t.match(/:\s*([A-Za-z_$][\w$]*)$/)
    if (alias) declared.add(alias[1])
    else if (/^[A-Za-z_$][\w$]*$/.test(t)) declared.add(t)
  }
}

// ---- 已知全局（宿主提供 / JS 内建）
const GLOBALS = new Set([
  'window', 'document', 'globalThis', 'console', 'fetch', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'queueMicrotask', 'Promise', 'Error', 'TypeError',
  'AbortError', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Math',
  'Date', 'RegExp', 'Map', 'Set', 'URL', 'URLSearchParams', 'Symbol', 'parseInt',
  'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'AbortController', 'TextEncoder', 'TextDecoder', 'undefined', 'null', 'true', 'false',
  'this', 'arguments', 'React', 'h', 'require', 'module', 'exports', '__ModuleLoader__',
  '__DSH_TRANSPORT__', '__DSH_BOOT__', 'navigator', 'location', 'history', 'alert',
  'CSS', 'NS', 'PANEL_ID', 'API', 'Text',
])

// ---- 找出所有被"调用"的标识符
// 关键：只算"裸调用"（前面不是 . ），否则 obj.push() 里的 push 会被误判。
// 对象方法 shorthand（{ apply(ctx) {} }）也不算——它前面的字符是 { 或空格，
// 但名字后面紧跟 ( 且属于对象字面量。用"该标识符是否也出现在 . 之后"来排除。
const called = new Map()
for (const m of code.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
  const name = m[2]
  if (GLOBALS.has(name) || declared.has(name)) continue
  // 关键字不算
  if (['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'new', 'function', 'await', 'of', 'in', 'do', 'else', 'case', 'default'].includes(name)) continue
  // 对象字面量的 shorthand 方法：{ apply(ctx) {} } —— 这不是自由变量。
  // 判断依据：名字前面（忽略空白）紧邻着 { 或 ,，说明它是对象字面量的键。
  const beforeRaw = code.slice(0, m.index + m[1].length)
  const trimmed = beforeRaw.replace(/\s+$/, '')
  if (trimmed.endsWith('{') || trimmed.endsWith(',')) {
    // 是对象字面量里的方法名，跳过
    continue
  }
  // 同一个名字如果也以 . 出现（obj.apply(...)），说明它是属性名不是自由变量
  if (new RegExp(`\\.${name}\\s*\\(`).test(code)) continue
  if (!called.has(name)) called.set(name, [])
  const line = code.slice(0, m.index + m[1].length).split('\n').length
  called.get(name).push(line)
}

const undefinedCalls = [...called.entries()]
console.log(`identifiers called but not declared: ${undefinedCalls.length}`)
for (const [name, lines] of undefinedCalls) console.log(`  ${name} @ ${lines.join(',')}`)

check('no identifier is called without being declared', undefinedCalls.length === 0, undefinedCalls.map(([n]) => n))

// ---- 专项：所有 set* setter 都必须来自 useState 的解构
// 排除宿主提供的定时器 API（setTimeout / setInterval / setImmediate）
const TIMER_APIS = new Set(['setTimeout', 'setInterval', 'setImmediate'])
const setters = [...new Set([...code.matchAll(/\b(set[A-Z][\w$]*)\s*\(/g)].map((m) => m[1]))]
const stateSetters = new Set(
  [...code.matchAll(/const\s*\[[^\]]*\b(set[A-Z][\w$]*)\b[^\]]*\]\s*=\s*useState/g)].flatMap((m) =>
    [...m[0].matchAll(/\b(set[A-Z][\w$]*)\b/g)].map((x) => x[1])
  )
)
console.log('setters used:', setters.join(', '))
console.log('setters from useState:', [...stateSetters].join(', '))
const orphanSetters = setters.filter((s) => !stateSetters.has(s) && !TIMER_APIS.has(s))
check('every set* setter comes from a useState destructure', orphanSetters.length === 0, orphanSetters)

// ---- 专项：useState 的解构项必须成对（值 + setter）
const stateDecls = [...code.matchAll(/const\s*\[([^\]]+)\]\s*=\s*useState/g)].map((m) => m[1])
const badDecl = stateDecls.filter((d) => {
  const parts = d.split(',').map((x) => x.trim()).filter(Boolean)
  return parts.length % 2 !== 0
})
check('every useState destructuring has value+setter pairs', badDecl.length === 0, badDecl)

// ---- 专项：加载态不能只由 !status 决定
check('the loading branch is driven by an explicit loaded flag', /if \(!loaded\) \{/.test(code), null)
check('loaded flag is set unconditionally after the request', /setLoaded\(true\)/.test(code), null)

// ---- 专项：apiGet 必须有超时
check('apiGet has a timeout', /AbortController/.test(code) && /REQUEST_TIMEOUT_MS/.test(code), null)

// ---- 专项：基址顺序——同源相对路径必须第一
const candidatesFn = code.match(/function apiBaseCandidates\(\)\s*\{[\s\S]*?\n    \}/)
check('apiBaseCandidates exists', !!candidatesFn, null)
if (candidatesFn) {
  const body = candidatesFn[0]
  // 相对路径：list 里第一个元素就是 API 本身
  const relIndex = body.search(/list\.push\(API\)|const list = \[API\]/)
  const transportIndex = body.indexOf('__DSH_TRANSPORT__')
  // 固定兜底端口：用正则找 127.0.0.1 附近的数字，不依赖引号形式
  const fixedMatch = body.match(/127\.0\.0\.1/)
  const fixedIndex = fixedMatch ? fixedMatch.index : body.length
  check(
    'the relative path is the first candidate',
    relIndex >= 0 && relIndex < transportIndex && relIndex < fixedIndex,
    { relIndex, transportIndex, fixedIndex }
  )
  check('the relative path is listed before the transport base', relIndex >= 0 && relIndex < transportIndex, {
    relIndex,
    transportIndex,
  })
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
