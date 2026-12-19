// 变异验证：把 usage 的嵌套剥离改回去，tests/llm-proxy-test.mjs 必须报 FAIL。
// （README 里说 llm-proxy 的断言用变异测试验证过，这里把这个做法固化成脚本。）
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)

const tmp = mkdtempSync(join(tmpdir(), 'dsh-medit-mut-'))
let failures = 0
try {
  cpSync(join(ROOT, 'src'), join(tmp, 'src'), { recursive: true })
  mkdirSync(join(tmp, 'tests'), { recursive: true })
  cpSync(join(ROOT, 'tests', 'llm-proxy-test.mjs'), join(tmp, 'tests', 'llm-proxy-test.mjs'))

  const proxyPath = join(tmp, 'src', 'llm-proxy.js')
  const original = readFileSync(proxyPath, 'utf8')
  const needle = "const fields = usage.usage && typeof usage.usage === 'object' ? usage.usage : usage"
  if (!original.includes(needle)) {
    console.error('FAIL: could not find the usage unwrapping line to mutate')
    process.exit(1)
  }
  writeFileSync(proxyPath, original.replace(needle, 'const fields = usage'))

  const res = spawnSync(process.execPath, [join(tmp, 'tests', 'llm-proxy-test.mjs')], { encoding: 'utf8' })
  const out = (res.stdout || '') + (res.stderr || '')
  const caught = res.status !== 0 && out.includes('nested usage is read from chunk.usage')
  if (caught) {
    console.log('PASS: mutation caught: dropping the nested usage unwrap fails the usage assertion')
  } else {
    failures++
    console.log(`FAIL: mutation not caught (exit ${res.status})\n${out.slice(-1500)}`)
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
