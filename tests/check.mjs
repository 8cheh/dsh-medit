#!/usr/bin/env node
/**
 * DSH client-bundle QA checker — independent verification harness.
 *
 * Usage:   node check.mjs <package-dir>
 * Example: node check.mjs packages/medit-dsh
 *
 * Exit code: 0 = every check PASSed (WARNs allowed)
 *            1 = at least one check FAILed
 *            2 = usage error (bad / missing package dir)
 *
 * Checks
 *   1 package.json manifest: name, version, type=module, dsh.bundle.patch, dsh.client{platform,immediately,inject}
 *   2 exports map contains ".", "./client", "./locale/*.json", "./icon"
 *   3 files[] covers every runtime file that exists in the package dir
 *   4 cordis.patch.yml: valid YAML, has an insert list, every row has id + name
 *   5 every .js file passes `node --check`
 *   6 client.js: ModuleLoader.load(, id matches package name, no top-level import,
 *     requires only 'react', registers sidebar.panellist + main
 *   7 locale/*.json parse, have meta.title + meta.description, English title sentence case
 *   8 icon.svg: exists, XML-ish, no <script>, < 256 KiB, has viewBox
 *   9 medit port: 8000 is forbidden (must be 8780); hard-coded #hex colours in client.js CSS = WARN
 *
 * This script NEVER writes into the package it inspects.
 */

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  openSync,
  closeSync,
} from 'node:fs'
import { join, relative, resolve, extname, sep, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import process from 'node:process'

/* ------------------------------------------------------------------ output */

const useColor = Boolean(process.stdout.isTTY)
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s)
const green = (s) => paint(32, s)
const red = (s) => paint(31, s)
const yellow = (s) => paint(33, s)
const cyan = (s) => paint(36, s)
const dim = (s) => paint(90, s)
const bold = (s) => paint(1, s)

class Check {
  constructor(id, title) {
    this.id = id
    this.title = title
    this.fails = []
    this.warns = []
    this.notes = []
  }
  fail(msg) {
    this.fails.push(msg)
  }
  warn(msg) {
    this.warns.push(msg)
  }
  note(msg) {
    this.notes.push(msg)
  }
  get status() {
    if (this.fails.length) return 'FAIL'
    if (this.warns.length) return 'WARN'
    return 'PASS'
  }
}

/* ------------------------------------------------------------------ helpers */

function rel(p) {
  return p.split(sep).join('/')
}

function walkDir(root) {
  const out = []
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue // dotfiles / dotdirs
      if (entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) out.push(full)
    }
  }
  return out.map((f) => rel(relative(root, f))).sort()
}

const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.svg', '.txt', '.css', '.html'])

function isTextFile(relPath) {
  return TEXT_EXT.has(extname(relPath).toLowerCase())
}

/** glob -> RegExp. Supports `*` (no slash), `**`, `?`. */
function globToRegExp(pattern) {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i++
        if (pattern[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else {
          re += '.*'
        }
      } else {
        re += '[^/]*'
      }
    } else if (ch === '?') {
      re += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      re += '\\' + ch
    } else {
      re += ch
    }
  }
  return new RegExp('^' + re + '$')
}

function matchGlob(pattern, filePath) {
  return globToRegExp(pattern).test(filePath)
}

/* ------------------------------------------------- minimal YAML (Loader dialect) */

function stripYamlComment(line) {
  let out = ''
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      out += ch
      if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          out += line[++i]
          continue
        }
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) break
    out += ch
  }
  return out
}

function tokenizeYaml(src) {
  const toks = []
  src.split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*\t/.test(raw)) {
      toks.push({ indent: -1, text: raw.trim(), line: i + 1, tab: true })
      return
    }
    const noComment = stripYamlComment(raw)
    if (!noComment.trim()) return
    const indent = noComment.length - noComment.trimStart().length
    toks.push({ indent, text: noComment.trim(), line: i + 1, tab: false })
  })
  return toks
}

function splitFlow(body) {
  const parts = []
  let depth = 0
  let quote = null
  let cur = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quote) {
      cur += ch
      if (ch === quote) {
        if (quote === "'" && body[i + 1] === "'") {
          cur += body[++i]
        } else {
          quote = null
        }
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[' || ch === '{') depth++
    if (ch === ']' || ch === '}') depth--
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function parseYamlScalar(text) {
  let s = String(text == null ? '' : text).trim()
  if (s === '') return null
  if (s.startsWith('[') && s.endsWith(']')) {
    return splitFlow(s.slice(1, -1)).map((p) => parseYamlScalar(p))
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj = {}
    for (const part of splitFlow(s.slice(1, -1))) {
      const idx = part.indexOf(':')
      if (idx === -1) {
        obj[part.trim()] = null
      } else {
        obj[part.slice(0, idx).trim().replace(/^['"]|['"]$/g, '')] = parseYamlScalar(part.slice(idx + 1))
      }
    }
    return obj
  }
  if ((s.startsWith("'") && s.endsWith("'") && s.length >= 2) || (s.startsWith('"') && s.endsWith('"') && s.length >= 2)) {
    const inner = s.slice(1, -1)
    return s[0] === "'" ? inner.replace(/''/g, "'") : inner
  }
  if (s === 'true' || s === 'True') return true
  if (s === 'false' || s === 'False') return false
  if (s === 'null' || s === '~') return null
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s)
  return s
}

function matchYamlKey(text) {
  const m = /^(?:'([^']*)'|"([^"]*)"|([^:]+?))\s*:\s*(.*)$/.exec(text)
  if (!m) return null
  const key = m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3].trim()
  return { key, value: m[4].trim() }
}

function parseYaml(src) {
  const toks = tokenizeYaml(src)
  const tabTok = toks.find((t) => t.tab)
  if (tabTok) {
    const err = new Error(`tab used for indentation at line ${tabTok.line}`)
    err.tabLine = tabTok.line
    throw err
  }
  let pos = 0
  const peek = () => toks[pos]

  function parseBlock(indent) {
    const t = peek()
    if (!t) return null
    return t.text === '-' || t.text.startsWith('- ') ? parseSeq(indent) : parseMap(indent)
  }

  function parseMap(indent) {
    const obj = {}
    while (pos < toks.length) {
      const t = peek()
      if (!t || t.indent !== indent) break
      if (t.text === '-' || t.text.startsWith('- ')) break
      const m = matchYamlKey(t.text)
      if (!m) break
      pos++
      if (m.value === '') {
        const n = peek()
        obj[m.key] = n && n.indent > indent ? parseBlock(n.indent) : null
      } else {
        obj[m.key] = parseYamlScalar(m.value)
      }
    }
    return obj
  }

  function parseSeq(indent) {
    const arr = []
    while (pos < toks.length) {
      const t = peek()
      if (!t || t.indent !== indent) break
      if (!(t.text === '-' || t.text.startsWith('- '))) break
      const rest = t.text === '-' ? '' : t.text.slice(2).trim()
      const itemIndent = indent + 2
      pos++
      if (rest === '') {
        const n = peek()
        arr.push(n && n.indent > indent ? parseBlock(n.indent) : null)
        continue
      }
      const m = matchYamlKey(rest)
      if (!m) {
        arr.push(parseYamlScalar(rest))
        continue
      }
      const obj = {}
      if (m.value === '') {
        const n = peek()
        obj[m.key] = n && n.indent > itemIndent ? parseBlock(n.indent) : null
      } else {
        obj[m.key] = parseYamlScalar(m.value)
      }
      while (pos < toks.length) {
        const n = peek()
        if (!n || n.indent !== itemIndent) break
        if (n.text === '-' || n.text.startsWith('- ')) break
        const mm = matchYamlKey(n.text)
        if (!mm) break
        pos++
        if (mm.value === '') {
          const c = peek()
          obj[mm.key] = c && c.indent > itemIndent ? parseBlock(c.indent) : null
        } else {
          obj[mm.key] = parseYamlScalar(mm.value)
        }
      }
      arr.push(obj)
    }
    return arr
  }

  const doc = toks.length ? parseBlock(toks[0].indent) : null
  if (pos < toks.length) {
    const t = toks[pos]
    const err = new Error(`could not parse YAML from line ${t.line}: ${t.text}`)
    err.atLine = t.line
    throw err
  }
  return doc
}

/* ------------------------------------------------------------- sentence case */

const ACRONYMS = new Set([
  'ai', 'api', 'css', 'da', 'daw', 'html', 'id', 'io', 'js', 'json', 'mcp', 'mp3', 'os', 'pc',
  'sdk', 'ui', 'url', 'usb', 'utf8', 'wav', 'xml', 'yaml', 'gpu', 'cpu', 'llm', 'sdxl', 'cvd',
])

function isSentenceCase(title) {
  const words = title.split(/\s+/).filter(Boolean)
  if (!words.length) return { ok: false, why: 'title is empty' }
  const first = words[0]
  if (first.length > 1 && first === first.toUpperCase() && first !== first[0] + first.slice(1).toLowerCase()) {
    return { ok: false, why: `first word "${first}" is written in all caps` }
  }
  for (const w of words.slice(1)) {
    const bare = w.replace(/[^A-Za-z0-9+-]/g, '')
    if (!bare) continue
    const lower = bare.toLowerCase()
    if (ACRONYMS.has(lower)) continue
    if (/^[A-Z]/.test(bare) && !/^[A-Z0-9+-]+$/.test(bare)) {
      return { ok: false, why: `word "${w}" starts with a capital letter (expected sentence case)` }
    }
    if (/^[A-Z0-9+-]+$/.test(bare) && bare.length > 1 && !ACRONYMS.has(lower)) {
      return { ok: false, why: `word "${w}" is written in all caps (expected sentence case)` }
    }
  }
  return { ok: true }
}

/* ------------------------------------------------------------------- checks */

/**
 * Run `node --check <file>`.
 *
 * The harness may run inside a sandbox that forbids piped stdio for spawned
 * processes (spawnSync then fails with EPERM), so stdout/stderr are written to
 * a temp file that is handed to the child as a raw file descriptor instead of
 * a pipe.
 */
function runNodeCheck(file) {
  const outFile = join(tmpdir(), `qa-nodecheck-${process.pid}-${Math.random().toString(36).slice(2)}.log`)
  let fd
  try {
    fd = openSync(outFile, 'w')
    const res = spawnSync(process.execPath, ['--check', file], {
      stdio: ['ignore', fd, fd],
    })
    closeSync(fd)
    fd = undefined
    let output = ''
    try {
      output = readFileSync(outFile, 'utf8')
    } catch {
      output = ''
    }
    return { status: res.status, error: res.error, output }
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    return { status: null, error: err, output: '' }
  } finally {
    try {
      rmSync(outFile, { force: true })
    } catch {
      /* ignore */
    }
  }
}

function runChecks(pkgDir) {
  const checks = []
  const add = (id, title, fn) => {
    const c = new Check(id, title)
    checks.push(c)
    try {
      fn(c)
    } catch (err) {
      c.fail(`checker crashed: ${err && err.message ? err.message : err}`)
    }
    return c
  }

  /* ---------------------------------------------------------- 1. manifest */

  const pkgPath = join(pkgDir, 'package.json')
  let pkg = null
  let pkgRaw = null

  add('1', 'package.json manifest', (c) => {
    if (!existsSync(pkgPath)) {
      c.fail('package.json is missing')
      return
    }
    pkgRaw = readFileSync(pkgPath, 'utf8')
    try {
      pkg = JSON.parse(pkgRaw)
    } catch (err) {
      c.fail(`package.json does not parse as JSON: ${err.message}`)
      return
    }
    c.note('package.json parses as JSON')
    if (typeof pkg.name !== 'string' || !pkg.name.trim()) c.fail('package.json: missing "name"')
    else c.note(`name = ${pkg.name}`)
    if (typeof pkg.version !== 'string' || !pkg.version.trim()) c.fail('package.json: missing "version"')
    else c.note(`version = ${pkg.version}`)
    if (pkg.type !== 'module') c.fail(`package.json: "type" must be "module" (found ${JSON.stringify(pkg.type)})`)
    else c.note('type = module')

    const patch = pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch
    if (typeof patch !== 'string' || !patch.trim()) {
      c.fail('package.json: missing dsh.bundle.patch')
    } else {
      c.note(`dsh.bundle.patch = ${patch}`)
      const abs = resolve(pkgDir, patch.replace(/^\.\//, ''))
      if (!existsSync(abs)) c.fail(`package.json: dsh.bundle.patch points at ${patch}, which does not exist`)
    }

    const client = pkg.dsh && pkg.dsh.client
    if (!client || typeof client !== 'object') {
      c.fail('package.json: missing dsh.client')
      return
    }
    if (typeof client.platform !== 'string' || !client.platform.trim()) {
      c.fail('package.json: dsh.client.platform missing')
    } else {
      c.note(`dsh.client.platform = ${client.platform}`)
    }
    if (typeof client.immediately !== 'boolean') {
      c.fail(`package.json: dsh.client.immediately must be a boolean (found ${JSON.stringify(client.immediately)})`)
    } else {
      c.note(`dsh.client.immediately = ${client.immediately}`)
    }
    if (!Array.isArray(client.inject) || client.inject.length === 0) {
      c.fail('package.json: dsh.client.inject must be a non-empty array')
    } else {
      c.note(`dsh.client.inject = ${JSON.stringify(client.inject)}`)
    }
  })

  /* ---------------------------------------------------------- 2. exports */

  add('2', 'exports map', (c) => {
    if (!pkg) {
      c.fail('package.json unavailable (see check 1)')
      return
    }
    const exp = pkg.exports
    if (!exp || typeof exp !== 'object' || Array.isArray(exp)) {
      c.fail('package.json: "exports" must be an object')
      return
    }
    const required = ['.', './client', './locale/*.json', './icon']
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(exp, key)) {
        c.fail(`package.json: exports is missing "${key}"`)
        continue
      }
      const target = exp[key]
      const targetStr = typeof target === 'string' ? target : null
      if (!targetStr) {
        c.warn(`package.json: exports["${key}"] is not a plain string target (${JSON.stringify(target)})`)
        continue
      }
      if (targetStr.includes('*')) {
        const prefix = targetStr.slice(0, targetStr.indexOf('*'))
        const dir = resolve(pkgDir, prefix.replace(/^\.\//, ''))
        if (!existsSync(dir)) c.fail(`package.json: exports["${key}"] -> ${targetStr}, but ${prefix} does not exist`)
        continue
      }
      const abs = resolve(pkgDir, targetStr.replace(/^\.\//, ''))
      if (!existsSync(abs)) c.fail(`package.json: exports["${key}"] -> ${targetStr}, but that file does not exist`)
      else c.note(`exports["${key}"] -> ${targetStr}`)
    }
  })

  /* ------------------------------------------------------ 3. files coverage */

  const allFiles = walkDir(pkgDir).filter(
  // tests/ 和 docs/ 是仓库内容，不是运行时文件；.out/ 是生成的产物；
  // playlist/ 是本地的音乐制作产物（不是插件运行时，也不进 npm 包）。
  // 它们都不该进 npm 包，所以 files[] 覆盖检查里要跳过。
  (f) => !/^(tests|docs|playlist|\.out|\.git)\//.test(f.replace(/\\/g, '/'))
)

  add('3', 'files[] coverage', (c) => {
    if (!pkg) {
      c.fail('package.json unavailable (see check 1)')
      return
    }
    const files = pkg.files
    if (!Array.isArray(files) || files.length === 0) {
      c.fail('package.json: "files" must be a non-empty array')
      return
    }
    const patterns = files.filter((f) => typeof f === 'string').map((f) => f.replace(/^\.\//, ''))
    c.note(`files[] has ${patterns.length} pattern(s): ${patterns.join(', ')}`)
    // npm 总是打包这些文件，不用列进 files[]
    const exempt = new Set(['package.json', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'README.md'])
    const uncovered = []
    for (const f of allFiles) {
      if (exempt.has(f)) continue
      if (!patterns.some((p) => matchGlob(p, f))) uncovered.push(f)
    }
    for (const f of uncovered) {
      c.fail(`files[] does not cover existing runtime file: ${f}`)
    }
    // reverse direction: literal patterns that resolve to nothing
    for (const p of patterns) {
      if (p.includes('*')) continue
      if (!existsSync(join(pkgDir, p.replace(/\//g, sep)))) {
        c.warn(`files[] lists "${p}" but no such file exists in the package`)
      }
    }
    if (!uncovered.length) c.note(`all ${allFiles.length - exempt.size} runtime file(s) covered by files[]`)
  })

  /* ---------------------------------------------------------- 4. patch yml */

  add('4', 'cordis.patch.yml', (c) => {
    const patchPath = join(pkgDir, 'cordis.patch.yml')
    if (!existsSync(patchPath)) {
      c.fail('cordis.patch.yml is missing')
      return
    }
    const src = readFileSync(patchPath, 'utf8')
    let doc
    try {
      doc = parseYaml(src)
    } catch (err) {
      c.fail(`cordis.patch.yml is not valid YAML: ${err.message}`)
      return
    }
    c.note('cordis.patch.yml parses as YAML')

    const insertLists = []
    const collect = (node) => {
      if (Array.isArray(node)) {
        for (const item of node) collect(item)
      } else if (node && typeof node === 'object') {
        if (Array.isArray(node.insert)) insertLists.push(node.insert)
        for (const key of Object.keys(node)) {
          if (key === 'insert') continue
          const v = node[key]
          if (v && typeof v === 'object') collect(v)
        }
      }
    }
    collect(doc)
    if (!insertLists.length) {
      c.fail('cordis.patch.yml: no "insert" list found')
      return
    }
    c.note(`found ${insertLists.length} insert list(s)`)

    // locate the source line of every `id:` key so findings can point at a line
    const idLines = []
    src.split(/\r?\n/).forEach((raw, i) => {
      const m = /^\s*(?:-\s+)?id\s*:\s*(.+?)\s*$/.exec(raw)
      if (m) idLines.push({ value: parseYamlScalar(m[1]), line: i + 1 })
    })

    let idx = 0
    for (const list of insertLists) {
      list.forEach((row, i) => {
        const where = idLines[idx] ? `cordis.patch.yml:${idLines[idx].line}` : `cordis.patch.yml insert[${i}]`
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          c.fail(`${where}: insert row is not a mapping`)
          return
        }
        if (typeof row.id !== 'string' || !row.id.trim()) {
          c.fail(`${where}: insert row has no "id"`)
        }
        if (typeof row.name !== 'string' || !row.name.trim()) {
          c.fail(`${where}: insert row has no "name"`)
        }
        if (typeof row.id === 'string' && row.id.trim()) idx++
      })
    }
  })

  /* ------------------------------------------------------- 5. node --check */

  add('5', 'node --check on every .js file', (c) => {
    const jsFiles = allFiles.filter((f) => ['.js', '.mjs', '.cjs'].includes(extname(f).toLowerCase()))
    if (!jsFiles.length) {
      c.warn('no .js files found in the package')
      return
    }
    const typeModule = !pkg || pkg.type === 'module'
    const tmp = mkdtempSync(join(tmpdir(), 'qa-nodecheck-'))
    try {
      for (const relFile of jsFiles) {
        const abs = join(pkgDir, relFile.replace(/\//g, sep))
        let res = runNodeCheck(abs)
        if (res.status !== 0 && typeModule && res.status !== null) {
          // retry as an ES module (same content, .mjs extension)
          const tmpFile = join(tmp, basename(relFile).replace(/\.[^.]+$/, '') + '.mjs')
          writeFileSync(tmpFile, readFileSync(abs, 'utf8'))
          const retry = runNodeCheck(tmpFile)
          if (retry.status === 0) {
            c.note(`${relFile}: passes node --check (ESM mode)`)
            continue
          }
          res = retry
        }
        if (res.error) {
          c.fail(`${relFile}: could not run node --check (${res.error.code || res.error.message})`)
          continue
        }
        if (res.status === 0) {
          c.note(`${relFile}: passes node --check`)
          continue
        }
        const stderr = (res.output || '').trim()
        c.fail(`${relFile}: node --check failed (exit ${res.status})${stderr ? '\n      ' + stderr.split(/\r?\n/).join('\n      ') : ''}`)
      }
      if (!c.fails.length) c.note(`${jsFiles.length} JS file(s) parsed cleanly`)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  /* ---------------------------------------------------------- 6. client.js */

  add('6', 'client.js loader contract', (c) => {
    const clientPath = join(pkgDir, 'client.js')
    if (!existsSync(clientPath)) {
      c.fail('client.js is missing')
      return
    }
    const src = readFileSync(clientPath, 'utf8')
    const lines = src.split(/\r?\n/)

    const loadIdx = src.indexOf('window.__ModuleLoader__.load(')
    if (loadIdx === -1) {
      c.fail('client.js: does not contain window.__ModuleLoader__.load(')
    } else {
      const line = src.slice(0, loadIdx).split(/\r?\n/).length
      c.note(`client.js:${line}: window.__ModuleLoader__.load( found`)
      const idM = /window\.__ModuleLoader__\.load\(\s*\{[\s\S]{0,600}?\bid\s*:\s*['"]([^'"]+)['"]/.exec(src)
      if (!idM) {
        c.fail('client.js: could not read the module id passed to window.__ModuleLoader__.load(')
      } else {
        const idLine = src.slice(0, idM.index).split(/\r?\n/).length
        const pkgName = pkg && pkg.name
        if (!pkgName) {
          c.fail('client.js: package name unknown (package.json unavailable)')
        } else if (idM[1] !== pkgName) {
          c.fail(`client.js:${idLine}: loader id "${idM[1]}" does not match package name "${pkgName}"`)
        } else {
          c.note(`client.js:${idLine}: loader id "${idM[1]}" matches package name`)
        }
      }
    }

    // no ESM import statements at line start (the client is a classic script)
    let importCount = 0
    lines.forEach((line, i) => {
      if (/^\s*import\s+[\w{*'"]/.test(line)) {
        importCount++
        c.fail(`client.js:${i + 1}: ESM import statement found — the client half must be a classic script: ${line.trim()}`)
      }
      if (/^\s*export\s+(default|const|function|class|\{)/.test(line)) {
        c.warn(`client.js:${i + 1}: ESM export statement found — the loader factory normally returns a plain object`)
      }
    })
    if (!importCount) c.note('client.js: no top-level import statements')

    // requires: only 'react' is allowed
    const requires = new Map()
    const re = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
    let m
    while ((m = re.exec(src)) !== null) {
      const line = src.slice(0, m.index).split(/\r?\n/).length
      if (!requires.has(m[1])) requires.set(m[1], line)
    }
    if (!requires.has('react')) {
      c.fail("client.js: does not require('react')")
    }
    for (const [mod, line] of requires) {
      if (mod === 'react') continue
      c.fail(`client.js:${line}: requires "${mod}" — only "react" may be required inside the client factory`)
    }
    if (requires.size === 1 && requires.has('react')) c.note("client.js: requires only 'react'")

    // slot registrations
    const sidebarRe = /slots\.register\(\s*\{[^}]*name\s*:\s*['"]sidebar\.panellist['"][\s\S]{0,240}?\}/.exec(src)
    const mainRe = /slots\.register\(\s*\{[^}]*name\s*:\s*['"]main['"][\s\S]{0,240}?\}/.exec(src)
    const sidebarInject = /slots?\.(?:inject|register)\(\s*['"]sidebar\.panellist['"]/.exec(src)
    const mainInject = /slots?\.(?:inject|register)\(\s*['"]main['"]/.exec(src)
    if (sidebarRe || sidebarInject) {
      const line = src.slice(0, (sidebarRe || sidebarInject).index).split(/\r?\n/).length
      c.note(`client.js:${line}: registers sidebar.panellist`)
    } else {
      c.fail("client.js: does not register the 'sidebar.panellist' slot")
    }
    if (mainRe || mainInject) {
      const line = src.slice(0, (mainRe || mainInject).index).split(/\r?\n/).length
      c.note(`client.js:${line}: registers main`)
    } else {
      c.fail("client.js: does not register the 'main' slot")
    }

    // sidebar id must equal main key (selection mechanism)
    const panelIdM = /(?:const|let|var)\s+PANEL_ID\s*=\s*['"]([^'"]+)['"]/.exec(src)
    if (panelIdM) {
      const panelId = panelIdM[1]
      const idField = /slots\.register\(\s*\{[^}]*name\s*:\s*['"]sidebar\.panellist['"][^}]*id\s*:\s*([A-Za-z_$][\w$]*)/.exec(src)
      const keyField = /slots\.register\(\s*\{[^}]*name\s*:\s*['"]main['"][^}]*key\s*:\s*([A-Za-z_$][\w$]*)/.exec(src)
      const idVal = idField ? idField[1] : null
      const keyVal = keyField ? keyField[1] : null
      if (idVal && keyVal && idVal !== keyVal) {
        c.warn(`client.js: sidebar id (${idVal}) and main key (${keyVal}) differ — the sidebar button would not open the page`)
      } else if (idVal && keyVal && idVal === keyVal && panelId) {
        c.note(`client.js: sidebar id and main key both use ${panelId} ("${panelId}")`)
      }
    }
  })

  /* ------------------------------------------------------------ 7. locale */

  add('7', 'locale/*.json', (c) => {
    const localeFiles = allFiles.filter((f) => /^locale\/.*\.json$/i.test(f))
    if (!localeFiles.length) {
      c.fail('no locale/*.json files found')
      return
    }
    for (const relFile of localeFiles) {
      const abs = join(pkgDir, relFile.replace(/\//g, sep))
      const raw = readFileSync(abs, 'utf8')
      let json
      try {
        json = JSON.parse(raw)
      } catch (err) {
        c.fail(`${relFile}: does not parse as JSON: ${err.message}`)
        continue
      }
      const meta = json && json.meta
      const titleLine = (raw.split(/\r?\n/).findIndex((l) => /"title"\s*:/.test(l)) + 1) || 0
      const descLine = (raw.split(/\r?\n/).findIndex((l) => /"description"\s*:/.test(l)) + 1) || 0
      if (!meta || typeof meta !== 'object') {
        c.fail(`${relFile}: missing "meta" object`)
        continue
      }
      if (typeof meta.title !== 'string' || !meta.title.trim()) {
        c.fail(`${relFile}${titleLine ? ':' + titleLine : ''}: missing meta.title`)
      }
      if (typeof meta.description !== 'string' || !meta.description.trim()) {
        c.fail(`${relFile}${descLine ? ':' + descLine : ''}: missing meta.description`)
      }
      const isEnglish = /^locale\/en(\.[A-Za-z-]+)?\.json$/i.test(relFile)
      if (isEnglish && typeof meta.title === 'string' && meta.title.trim()) {
        const sc = isSentenceCase(meta.title)
        if (!sc.ok) c.fail(`${relFile}${titleLine ? ':' + titleLine : ''}: English title is not sentence case — ${sc.why} (title: "${meta.title}")`)
        else c.note(`${relFile}: meta.title "${meta.title}" is sentence case`)
      }
    }
  })

  /* -------------------------------------------------------------- 8. icon */

  add('8', 'icon.svg', (c) => {
    const iconPath = join(pkgDir, 'icon.svg')
    if (!existsSync(iconPath)) {
      c.fail('icon.svg is missing')
      return
    }
    const stat = statSync(iconPath)
    const src = readFileSync(iconPath, 'utf8')
    if (!src.trimStart().startsWith('<svg')) c.fail('icon.svg: does not start with "<svg"')
    else c.note('icon.svg starts with <svg')
    if (/<script[\s>]/i.test(src)) {
      const line = src.split(/\r?\n/).findIndex((l) => /<script[\s>]/i.test(l)) + 1
      c.fail(`icon.svg:${line}: contains a <script> element`)
    } else {
      c.note('icon.svg has no <script>')
    }
    if (stat.size >= 256 * 1024) c.fail(`icon.svg: ${stat.size} bytes exceeds the 256 KiB limit`)
    else c.note(`icon.svg is ${stat.size} bytes (< 256 KiB)`)
    // 用 (?<![-\w]) 排除 data-viewbox 这类伪装：真属性前面不能是连字符或字母
    if (!/(?<![-\w])viewBox\s*=/i.test(src)) c.fail('icon.svg: missing a viewBox attribute')
    else {
      const line = src.split(/\r?\n/).findIndex((l) => /(?<![-\w])viewBox\s*=/i.test(l)) + 1
      c.note(`icon.svg:${line}: has a viewBox attribute`)
    }
  })

  /* -------------------------------------------------------------- 9. port */

  add('9', 'medit port + colour policy', (c) => {
    // 9a: 8000 must not be used as the medit port anywhere in the package.
    // A bare prose mention ("not 8000") is not a port assignment: it is only
    // reported (WARN), while an actual assignment/URL is a FAIL.
    let hits8000 = 0
    let bare8000 = 0
    for (const relFile of allFiles) {
      if (!isTextFile(relFile)) continue
      const abs = join(pkgDir, relFile.replace(/\//g, sep))
      let raw = ''
      try {
        raw = readFileSync(abs, 'utf8')
      } catch {
        continue
      }
      raw.split(/\r?\n/).forEach((line, i) => {
        if (!/(^|[^\d])8000([^\d]|$)/.test(line)) return
        const isAssignment =
          /(?:uiPort|webPort|\bport\b|Port)\s*[:=]\s*8000\b/.test(line) ||
          /localhost:8000\b/i.test(line) ||
          /127\.0\.0\.1:8000\b/.test(line) ||
          /:\s*8000\b/.test(line) ||
          /https?:\/\/[^/\s]*:8000\b/.test(line)
        const isNegated =
          /\b(?:not|never|instead of|rather than|no|without)\s+8000\b/i.test(line) ||
          /不是\s*8000/.test(line) ||
          /而非\s*8000/.test(line) ||
          /[≠!]\s*8000/.test(line) ||
          /8000\s*(?:不是|而非|而不是)/.test(line)
        if (isAssignment && !isNegated) {
          hits8000++
          c.fail(`${relFile}:${i + 1}: uses port 8000 — medit must run on 8780: ${line.trim()}`)
        } else if (isNegated) {
          bare8000++
          c.note(`${relFile}:${i + 1}: mentions 8000 only to reject it — not a port assignment`)
        } else {
          bare8000++
          c.warn(`${relFile}:${i + 1}: mentions 8000 — verify it is not the medit port: ${line.trim()}`)
        }
      })
    }
    if (!hits8000 && !bare8000) c.note('no reference to port 8000 anywhere in the package')
    else if (!hits8000) c.note('port 8000 never appears as an assignment (only as prose)')

    // 9b: the configured medit port must be 8780
    const patchPath = join(pkgDir, 'cordis.patch.yml')
    if (existsSync(patchPath)) {
      const src = readFileSync(patchPath, 'utf8')
      const portM = /^\s*(?:-\s+)?(?:uiPort|port)\s*:\s*(\d+)\s*$/m.exec(src)
      if (portM) {
        const line = src.slice(0, portM.index).split(/\r?\n/).length
        if (Number(portM[1]) !== 8780) c.fail(`cordis.patch.yml:${line}: medit port is ${portM[1]}, expected 8780`)
        else c.note(`cordis.patch.yml:${line}: medit port = 8780`)
      } else {
        c.warn('cordis.patch.yml: no uiPort/port key found — cannot verify the medit port')
      }
    }

    // 9c: 8780 should be referenced somewhere in the package
    const mentions8780 = allFiles.some((relFile) => {
      if (!isTextFile(relFile)) return false
      try {
        return readFileSync(join(pkgDir, relFile.replace(/\//g, sep)), 'utf8').includes('8780')
      } catch {
        return false
      }
    })
    if (!mentions8780) c.warn('no file in the package references 8780 — check that the client/host agree on the port')

    // 9d: hard-coded hex colours inside client.js CSS = WARN only
    const clientPath = join(pkgDir, 'client.js')
    if (existsSync(clientPath)) {
      const src = readFileSync(clientPath, 'utf8')
      const hexHits = []
      src.split(/\r?\n/).forEach((line, i) => {
        const re = /#[0-9a-fA-F]{3,8}\b/g
        let m
        while ((m = re.exec(line)) !== null) {
          hexHits.push({ line: i + 1, value: m[0] })
        }
      })
      if (hexHits.length) {
        const shown = hexHits.slice(0, 12).map((h) => `client.js:${h.line} (${h.value})`).join(', ')
        c.warn(`client.js contains hard-coded hex colour(s): ${shown}${hexHits.length > 12 ? ` … +${hexHits.length - 12} more` : ''} — prefer the theme tokens (var(--dsw-alias-…))`)
      } else {
        c.note('client.js uses theme tokens only (no hard-coded hex colours)')
      }
    }
  })

  return checks
}

/* -------------------------------------------------------------------- main */

const arg = process.argv[2]
if (!arg) {
  console.error(red('usage: node check.mjs <package-dir>'))
  process.exit(2)
}
const pkgDir = resolve(arg)
if (!existsSync(pkgDir) || !statSync(pkgDir).isDirectory()) {
  console.error(red(`not a directory: ${pkgDir}`))
  process.exit(2)
}

console.log(bold(`\nQA check: ${pkgDir}\n`))
const checks = runChecks(pkgDir)

let failed = 0
let warned = 0
for (const c of checks) {
  const status = c.status
  const tag = status === 'PASS' ? green('PASS') : status === 'FAIL' ? red('FAIL') : yellow('WARN')
  console.log(`[${c.id}] ${tag}  ${c.title}`)
  for (const n of c.notes) console.log(`      ${dim('·')} ${n}`)
  for (const w of c.warns) console.log(`      ${yellow('WARN')} ${w}`)
  for (const f of c.fails) console.log(`      ${red('FAIL')} ${f}`)
  if (status === 'FAIL') failed++
  if (status === 'WARN') warned++
  console.log('')
}

const total = checks.length
console.log(bold(`Summary: ${total} check(s) — ${total - failed - warned} PASS, ${warned} WARN, ${failed} FAIL`))
if (failed) {
  console.log(red(`RESULT: FAIL — ${failed} check(s) failed.\n`))
  process.exit(1)
}
console.log(green(`RESULT: PASS — no failing checks (${warned} warning(s)).\n`))
process.exit(0)
