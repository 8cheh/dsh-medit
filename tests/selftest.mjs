/**
 * Self-test for check.mjs.
 *
 * Copies the package under test into a temp directory, applies a mutation that
 * should break exactly one check, and asserts that the harness reports the
 * expected failure (and that the exit code is non-zero).
 *
 * Usage: node selftest.mjs <package-dir> [check.mjs path]
 */
import { existsSync, readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync, readdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const TESTS_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(TESTS_DIR)
const pkgDir = resolve(process.argv[2] ?? ROOT)
const checker = resolve(process.argv[3] ?? join(here, 'check.mjs'))

if (!existsSync(pkgDir)) {
  console.error(`package dir not found: ${pkgDir}`)
  process.exit(2)
}

/** Run the checker on a directory, returning { code, out }. */
function runCheck(dir) {
  const outFile = join(tmpdir(), `qa-selftest-${process.pid}-${Math.random().toString(36).slice(2)}.log`)
  const fd = require_fs_open(outFile)
  let res
  try {
    res = spawnSync(process.execPath, [checker, dir], { stdio: ['ignore', fd, fd] })
  } finally {
    require_fs_close(fd)
  }
  const out = readFileSync(outFile, 'utf8')
  rmSync(outFile, { force: true })
  return { code: res.status, out }
}

// tiny helpers (no top-level await needed)
import { openSync, closeSync } from 'node:fs'
function require_fs_open(p) {
  return openSync(p, 'w')
}
function require_fs_close(fd) {
  try {
    closeSync(fd)
  } catch {
    /* ignore */
  }
}

/** Each mutation: name, fn(dir) -> expected substring that must appear in output. */
const mutations = [
  {
    name: 'package.json: drop exports["./icon"]',
    expect: 'exports is missing "./icon"',
    fn(dir) {
      const p = join(dir, 'package.json')
      const pkg = JSON.parse(readFileSync(p, 'utf8'))
      delete pkg.exports['./icon']
      writeFileSync(p, JSON.stringify(pkg, null, 2))
    },
  },
  {
    name: 'package.json: dsh.client.immediately = false',
    expect: 'dsh.client.immediately must be a boolean',
    fn(dir) {
      const p = join(dir, 'package.json')
      const pkg = JSON.parse(readFileSync(p, 'utf8'))
      pkg.dsh.client.immediately = 'yes'
      writeFileSync(p, JSON.stringify(pkg, null, 2))
    },
  },
  {
    name: 'package.json: files[] misses client.js',
    expect: 'files[] does not cover existing runtime file: client.js',
    fn(dir) {
      const p = join(dir, 'package.json')
      const pkg = JSON.parse(readFileSync(p, 'utf8'))
      pkg.files = pkg.files.filter((f) => f !== 'client.js')
      writeFileSync(p, JSON.stringify(pkg, null, 2))
    },
  },
  {
    name: 'cordis.patch.yml: row without a name',
    expect: 'insert row has no "name"',
    fn(dir) {
      const p = join(dir, 'cordis.patch.yml')
      let src = readFileSync(p, 'utf8')
      src = src.replace(/^(\s*)name:.*$/m, '$1# name removed')
      writeFileSync(p, src)
    },
  },
  {
    name: 'client.js: syntax error',
    expect: 'client.js: node --check failed',
    fn(dir) {
      const p = join(dir, 'client.js')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src + '\nfunction broken( {\n')
    },
  },
  {
    name: 'client.js: loader id does not match package name',
    expect: 'does not match package name',
    fn(dir) {
      const p = join(dir, 'client.js')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace(/id:\s*'dsh-medit'/, "id: 'dsh-wrong'"))
    },
  },
  {
    name: 'client.js: adds an ESM import statement',
    expect: 'ESM import statement found',
    fn(dir) {
      const p = join(dir, 'client.js')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, "import x from 'react'\n" + src)
    },
  },
  {
    name: 'client.js: requires something other than react',
    // check.mjs 报的是 `requires "lodash" — only "react" may be required…`，
    // 期望串必须出现在实际输出里才算"抓到了"，所以取那句话本身
    expect: 'may be required inside the client factory',
    fn(dir) {
      const p = join(dir, 'client.js')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace("const React = require('react')", "const React = require('react')\nconst extra = require('lodash')"))
    },
  },
  {
    name: 'client.js: drops the sidebar.panellist registration',
    expect: 'does not register',
    fn(dir) {
      const p = join(dir, 'client.js')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace(/'sidebar\.panellist'/g, "'sidebar.other'"))
    },
  },
  {
    name: 'locale/en.json: title in Title Case',
    expect: 'not sentence case',
    fn(dir) {
      const p = join(dir, 'locale', 'en.json')
      const loc = JSON.parse(readFileSync(p, 'utf8'))
      loc.meta.title = 'Medit Music Editor'
      writeFileSync(p, JSON.stringify(loc, null, 2))
    },
  },
  {
    name: 'locale/zh.json: missing meta.description',
    expect: 'meta.description',
    fn(dir) {
      const p = join(dir, 'locale', 'zh.json')
      const loc = JSON.parse(readFileSync(p, 'utf8'))
      delete loc.meta.description
      writeFileSync(p, JSON.stringify(loc, null, 2))
    },
  },
  {
    name: 'icon.svg: no viewBox',
    expect: 'missing a viewBox attribute',
    fn(dir) {
      const p = join(dir, 'icon.svg')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace(/viewBox="[^"]*"/, 'data-viewbox="0 0 64 64"'))
    },
  },
  {
    name: 'icon.svg: contains a <script>',
    expect: 'contains a <script> element',
    fn(dir) {
      const p = join(dir, 'icon.svg')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace('</svg>', '<script>alert(1)</script></svg>'))
    },
  },
  {
    name: 'cordis.patch.yml: uiPort set to 8000',
    expect: 'medit must run on 8780',
    fn(dir) {
      const p = join(dir, 'cordis.patch.yml')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace('uiPort: 8780', 'uiPort: 8000'))
    },
  },
  {
    name: 'client.js: hard-coded hex colour in CSS',
    level: 'warn',
    expect: 'hard-coded hex colour',
    fn(dir) {
      const p = join(dir, 'client.js')
      const src = readFileSync(p, 'utf8')
      writeFileSync(p, src.replace('color: var(--dsw-alias-', 'color: #ff0000; background: var(--dsw-alias-'))
    },
  },
  {
    name: 'extra runtime file not listed in files[]',
    expect: 'files[] does not cover existing runtime file: extra-runtime.js',
    fn(dir) {
      writeFileSync(join(dir, 'extra-runtime.js'), 'export const x = 1\n')
    },
  },
]

/**
 * 只复制构成包的文件：本地产物（playlist/、.out/、.medit/…）和 node_modules
 * 既不参与检查，复制一遍又慢又占空间（playlist 有 800 MB+）。
 */
function shouldCopy(src) {
  const name = src.split(/[\\/]/).pop()
  if (src === pkgDir) return true
  if (name === 'node_modules' || name === 'playlist') return false
  if (name.startsWith('.') && name !== '.') return false
  return true
}

let pass = 0
let fail = 0
const tmpRoot = mkdtempSync(join(tmpdir(), 'qa-selftest-'))
try {
  // 1) the unmutated package must pass
  const clean = join(tmpRoot, 'clean')
  cpSync(pkgDir, clean, { recursive: true, filter: shouldCopy })
  const cleanRes = runCheck(clean)
  if (cleanRes.code === 0) {
    console.log(`PASS  baseline: unmodified package exits 0`)
    pass++
  } else {
    console.log(`FAIL  baseline: unmodified package exits ${cleanRes.code}\n${cleanRes.out}`)
    fail++
  }

  // 2) each mutation must be caught
  for (const mut of mutations) {
    const dir = join(tmpRoot, `mut-${mutations.indexOf(mut)}`)
    cpSync(pkgDir, dir, { recursive: true, filter: shouldCopy })
    mut.fn(dir)
    const res = runCheck(dir)
    // WARN 级别的检查按设计不改退出码，只要求那句话出现在输出里；
    // FAIL 级别才要求非零退出。混为一谈会让 selftest 自己误报。
    const isWarn = mut.level === 'warn'
    const textHit = res.out.includes(mut.expect)
    const codeOk = isWarn ? res.code === 0 : res.code !== 0
    const caught = textHit && codeOk
    if (caught) {
      console.log(`PASS  mutation caught${isWarn ? ' (warn-level)' : ''}: ${mut.name}`)
      pass++
    } else {
      console.log(
        `FAIL  mutation NOT caught: ${mut.name} (exit ${res.code}, textHit ${textHit}, expected "${mut.expect}")`
      )
      console.log(res.out)
      fail++
    }
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(`\nSelf-test: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
