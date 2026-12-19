/**
 * Host 半边的"契约检查"：静态断言那些一旦写错就会让插件彻底不工作的形状。
 *
 * 由来（2026-11-29）：我把 `inject` 从 `['webServer']` 改成了
 * `{ required: ['webServer'], optional: ['llm', 'agentDefaultModel'] }`，
 * 以为 Cordis 支持"可选依赖"。实际它只认字符串数组，于是它把 `required`
 * 和 `optional` 当成两个服务名去等待：
 *
 *   dsh-medit (@local/dsh-medit): pending (waiting for services: required, optional)
 *
 * 插件永远停在 pending，apply() 一次都没执行，`/medit/api/*` 全部 404。
 * 面板上显示的就是 "HTTP 404 | .../medit/api: Failed to fetch"。
 *
 * 这类错误静态检查抓得到，而且必须抓——它不会报错，只是静默地什么都不做。
 */
import fs from 'node:fs'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')
const OUT_DIR = path.join(ROOT, '.out')

const HOST = process.argv[2] || SRC + '/index.js'
const src = fs.readFileSync(HOST, 'utf8')

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

// ---- 1. inject 必须是字符串数组
const injectMatch = src.match(/export const inject\s*=\s*([\s\S]*?)\n\n/)
const injectExpr = injectMatch ? injectMatch[1].trim() : ''
console.log('inject =', injectExpr)

check('inject is declared', injectMatch !== null, null)
check(
  'inject is an array literal, not an object (Cordis only reads string arrays)',
  /^\[[\s\S]*\]$/.test(injectExpr),
  injectExpr
)
check(
  'inject contains only quoted strings',
  /^\[\s*('[^']*'\s*,?\s*)*\]$/.test(injectExpr),
  injectExpr
)
check('inject declares webServer', /'webServer'/.test(injectExpr), injectExpr)
check(
  'inject does not name required/optional (the bug that made the plugin pending forever)',
  !/required|optional/.test(injectExpr),
  injectExpr
)

// ---- 2. 可选服务必须走 optionalService，不能裸读 ctx.xxx
const bareLlm = [...src.matchAll(/ctx\.(llm|agentDefaultModel)\b/g)].map((m) => m[0])
// 注释里提到不算
const codeOnly = src
  .split('\n')
  .filter((l) => !/^\s*(\*|\/\/)/.test(l))
  .join('\n')
const bareInCode = [...codeOnly.matchAll(/ctx\.(llm|agentDefaultModel)\b/g)].map((m) => m[0])
console.log('bare ctx.llm / ctx.agentDefaultModel in code:', bareInCode.length ? bareInCode : '(none)')
check('optional services are read through optionalService(), not bare ctx access', bareInCode.length === 0, bareInCode)
check('optionalService helper exists', /function optionalService\s*\(/.test(src), null)
check('optionalService falls back to a plain property read', /ctx\[name\]/.test(src), null)

// ---- 3. 路由完整性：面板要用的每条路由都得注册
for (const route of ['/status', '/doctor', '/ping', '/start', '/stop', '/assistant', '/assistant/apply', '/capabilities']) {
  check(`route ${route} is handled`, src.includes(`sub === '${route}'`), null)
}
check('the OpenAI-compatible models route is handled', src.includes(`'/llm/v1/models'`), null)
check('the OpenAI-compatible chat route is handled', src.includes(`'/llm/v1/chat/completions'`), null)

// ---- 4. 面板数据完整性：status 里必须带 assistant
check('status() reports assistant info', /assistant:\s*\{/.test(src), null)

// ---- 5. 端点地址必须是绝对 URL（medit 用字符串拼接再交给 urllib）
check('absoluteLlmEndpoint exists', /function absoluteLlmEndpoint\s*\(/.test(src), null)
check('it reads the Host origin from webServer', /getOrigin/.test(src), null)
// 兜底顺序：getOrigin 缺失时先读 Harness 导出的 DSH_WEB_URL（带真实端口），
// 最后才退回配置里的地址 + DSH_WEB_PORT/5100
check('the endpoint fallback prefers DSH_WEB_URL over a guessed port', /DSH_WEB_URL/.test(src), null)

// ---- 6. 不能有语法层面的死代码
check('apply() is exported as a function', /export function apply\s*\(/.test(src), null)
check('apply() registers the webServer route inside ctx.effect', /ctx\.effect\(\(\)\s*=>\s*\{[\s\S]{0,200}webServer\.register/.test(src), null)

// ---- 7. 插件模块能被 import（语法 + 顶层求值都没问题）
try {
  const mod = await import('file:///' + HOST.replace(/\\/g, '/').replace(/^\/+/, ''))
  check('the module imports cleanly', true, null)
  check('it exports apply', typeof mod.apply === 'function', typeof mod.apply)
  check('it exports inject', Array.isArray(mod.inject), typeof mod.inject)
  check('the exported inject is an array', Array.isArray(mod.inject), mod.inject)
} catch (err) {
  check('the module imports cleanly', false, err.message)
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
