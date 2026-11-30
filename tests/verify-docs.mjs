/**
 * 独立复核队友的两份产出：
 *   1. docs/medit-tools.md 的工具清单是否真的 95 个、与源码 STRUMENTI 双向一致
 *   2. QA 脚本报的 client.js 硬编码 hex 是否真实存在
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 从脚本自身位置推导路径
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300))
  }
}

// ---- 1. 文档
const doc = fs.readFileSync('docs/medit-tools.md', 'utf8')
console.log(`docs: ${Buffer.byteLength(doc)} bytes, ${doc.split('\n').length} lines`)

const rows = [...doc.matchAll(/^\|\s*`([a-z_][a-z0-9_]*)`\s*\|/gm)].map((m) => m[1])
const unique = [...new Set(rows)]
console.log(`doc tool rows: ${rows.length}, unique: ${unique.length}`)
check('doc lists exactly 95 tool rows', rows.length === 95, rows.length)
check('doc has no duplicate tool rows', unique.length === rows.length, rows.length - unique.length)

// 类别小节计数
const sections = [...doc.matchAll(/^## \d+\. .*?（(\d+) 个工具）/gm)].map((m) => Number(m[1]))
console.log('section counts:', sections.join(' + '), '=', sections.reduce((a, b) => a + b, 0))
check('section counts sum to 95', sections.reduce((a, b) => a + b, 0) === 95, sections)
check('10 sections present', sections.length === 10, sections.length)

// 覆盖表也应是 95
const coverRows = [...doc.matchAll(/^\| [^|]+ \| (\d+) \| /gm)].map((m) => Number(m[1]))
const coverSum = coverRows.reduce((a, b) => a + b, 0)
console.log('coverage table counts sum:', coverSum)
check('coverage table sums to 95', coverSum === 95, coverSum)

// 每个工具都带源码行号引用
const lineRefs = [...doc.matchAll(/`mcp_server\.py:(\d+)`/g)].map((m) => Number(m[1]))
console.log('source line refs:', lineRefs.length)
check('every tool row cites a source line', lineRefs.length >= 95, lineRefs.length)
check('source lines are plausible (1..1259)', lineRefs.every((n) => n >= 1 && n <= 1259), lineRefs.filter((n) => n < 1 || n > 1259))

// 与真实源码的 STRUMENTI 名单比对
// 上游源码解包目录是可清理的临时物；不在了就退化成"只查文档自身一致性"，
// 并明确打印 SKIP，绝不静默通过假装比对过了。
const SRC_PATH = path.join(ROOT, '.upstream', 'medit_mcp-0.4.0', 'backend', 'medit', 'mcp_server.py')
let src = null
try {
  src = fs.readFileSync(SRC_PATH, 'utf8')
} catch {
  src = null
}

if (src === null) {
  console.log(`SKIP: 上游源码不在（${SRC_PATH}），跳过与源码的集合比对`)
  console.log('      （重新解包 medit-mcp 0.4.0 到该路径可恢复这项检查）')
} else {
  // @_strumento() 后面紧跟 def/async def 的函数名
  const decorated = [...src.matchAll(/@_strumento\([^)]*\)\s*\n(?:async )?def ([a-z_][a-z0-9_]*)\(/g)].map((m) => m[1])
  console.log(`source @_strumento tools: ${decorated.length}`)
  check('source has 95 decorated tools', decorated.length === 95, decorated.length)

  const srcSet = new Set(decorated)
  const docSet = new Set(unique)
  const missingFromDoc = [...srcSet].filter((t) => !docSet.has(t))
  const extraInDoc = [...docSet].filter((t) => !srcSet.has(t))
  check('no source tool missing from doc', missingFromDoc.length === 0, missingFromDoc)
  check('no doc tool absent from source', extraInDoc.length === 0, extraInDoc)
}

// ---- 2. client.js 硬编码颜色
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const hexes = [...client.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0])
console.log('hex colours in client.js:', hexes.length ? hexes : '(none)')
check('client.js has no hard-coded hex colour', hexes.length === 0, hexes)

// 逐行确认第 566 行到底是什么
const line566 = client.split('\n')[565]
console.log('client.js:566 =', JSON.stringify(line566))
check('client.js:566 is not a hex colour', !/#[0-9a-fA-F]{3,8}/.test(line566), line566)

// 主题 token 覆盖率：所有颜色声明都应走 var(--dsw-alias-*)
// 注意 React 内联样式里可以传 JS 变量（如 background: colour），那不是字面值，
// 需要顺着变量名回到它的赋值处确认。这里只检查 CSS 字符串里的字面值。
const cssStart = client.indexOf('const CSS = `')
const cssEnd = client.indexOf('`\n', cssStart + 20)
const cssOnly = client.slice(cssStart, cssEnd)
const colourDecls = [...cssOnly.matchAll(/(?:^|[;{\s])(?:color|background|background-color|border-color|border|outline|outline-color)\s*:\s*([^;}\n]+)/g)]
  .map((m) => m[1].trim())
const nonToken = colourDecls.filter(
  (v) => !/var\(--dsw-alias-/.test(v) && !/^(transparent|none|inherit|currentColor)$/.test(v) && !/^\d/.test(v)
)
console.log(`CSS colour declarations: ${colourDecls.length}, non-token: ${nonToken.length}`)
if (nonToken.length) console.log('  non-token values:', [...new Set(nonToken)].slice(0, 12))
check('all CSS colour declarations use theme tokens', nonToken.length === 0, nonToken.slice(0, 5))

// 内联样式里用变量的那处：确认变量本身只被赋主题 token
const dotFn = client.slice(client.indexOf('function Dot('), client.indexOf('function Btn('))
const dotBranches = [...dotFn.matchAll(/'([^']*)'/g)].map((m) => m[1]).filter((s) => s.startsWith('var(--') || s.startsWith('#'))
check(
  'inline style variable only holds theme tokens',
  dotBranches.length > 0 && dotBranches.every((s) => s.startsWith('var(--dsw-alias-')),
  dotBranches
)

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
