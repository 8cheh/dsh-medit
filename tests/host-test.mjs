/**
 * 进程外验证 Host 半边：import 真正的 index.js，用假 ctx 跑一遍 apply()，
 * 然后像浏览器那样打 /medit/api/* 路由。
 *
 * 为什么需要它：插件一旦被 DSH 加载，改文件要重启进程才生效；这个脚本
 * 直接跑当前磁盘上的代码，所以能在不重启 DSH 的前提下证明逻辑是对的。
 */
import http from 'node:http'
import { pathToFileURL } from 'node:url'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')
const OUT_DIR = path.join(ROOT, '.out')

const PKG = SRC + '/index.js'

// ---- 假 ctx：只需要 webServer.register 和 effect
let handler = null
const effects = []
const ctx = {
  webServer: {
    register({ kind, path, handler: fn }) {
      if (kind !== 'prefix' || path !== '/medit/api') throw new Error(`unexpected route ${kind} ${path}`)
      handler = fn
      return () => {
        handler = null
      }
    },
  },
  effect(fn, label) {
    const dispose = fn()
    effects.push({ label, dispose })
    return dispose
  },
}

const mod = await import(pathToFileURL(PKG).href)
console.log('exports:', Object.keys(mod).join(','))

/**
 * 这个测试跑的是"本机真实环境"（要真的 import medit、真的探测端口），
 * 而插件的默认配置里 pythonPath 是空的（打包分发时不带机器信息）。
 * 所以这里必须显式把本机的路径传进去，从环境变量读：
 *
 *   $env:DSH_MEDIT_PYTHON = '<venv>\Scripts\python.exe'
 *   $env:DSH_MEDIT_HOME   = '<medit 数据目录>'      # 可选
 *
 * 没设的话跳过"本机环境"相关的断言，只跑与路径无关的部分。
 */
const localPython = process.env.DSH_MEDIT_PYTHON || ''
const localHome = process.env.DSH_MEDIT_HOME || ''
mod.apply(ctx, {
  ...(localPython ? { pythonPath: localPython } : {}),
  ...(localHome ? { meditHome: localHome } : {}),
})

if (typeof handler !== 'function') {
  console.error('FAIL: no handler registered')
  process.exit(1)
}
console.log('PASS: handler registered for /medit/api')

/** 起一个真端口，把 handler 挂上去，用真实 HTTP 请求打它 */
const server = http.createServer((req, res) => handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
console.log('test server on', port)

function call(method, path, body) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
          : {},
        timeout: 120000,
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (text += c))
        res.on('end', () => {
          let json = null
          try {
            json = JSON.parse(text)
          } catch {
            json = null
          }
          resolve({ status: res.statusCode, json, text })
        })
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 0, json: null, text: 'timeout' })
    })
    req.on('error', (e) => resolve({ status: 0, json: null, text: e.message }))
    if (payload) req.write(payload)
    req.end()
  })
}

let failures = 0
function check(label, ok, detail) {
  if (ok) console.log('PASS:', label)
  else {
    failures += 1
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

// 1. status
let r = await call('GET', '/medit/api/status')
check('GET /status -> 200', r.status === 200, r.text)
// pythonPath 留空是合法状态（打包分发时不带机器信息），只有传了才断言
if (localPython) {
  check('status.installed is true', r.json?.installed === true, r.json)
  check('status has the configured python path', r.json?.pythonPath === localPython, r.json)
} else {
  check('without pythonPath, installed is false', r.json?.installed === false, r.json)
  check('without pythonPath, lastError explains what to set', /pythonPath/.test(r.json?.lastError || ''), r.json?.lastError)
}

// 2. doctor
r = await call('GET', '/medit/api/doctor')
check('GET /doctor -> 200', r.status === 200, r.text)
if (localPython) {
  check('doctor.ok is true', r.json?.ok === true, r.json)
  check('doctor reports 95 tools', r.json?.tools === 95, r.json)
  check('doctor reports version 0.4.0', r.json?.meditVersion === '0.4.0', r.json)
} else {
  check('without pythonPath, doctor.ok is false', r.json?.ok === false, r.json)
  check('doctor hints mention how to configure', (r.json?.hints || []).some((h) => /pythonPath/.test(h)), r.json?.hints)
}

// 3. start (the real thing)
//
// 两种情形，断言不同：
//  - 端口空着：插件自己起进程，managed=true，stop 会真的把它停掉。
//  - 端口已经有个 medit 在跑（常见：MCP 的 open_ui 起了同进程的 UI）：
//    插件必须复用而不是再起一个（两个实例会抢同一个工程文件），
//    此时 managed=false，stop 不会去动那个不是自己起的实例。
const occupiedBefore = await new Promise((resolve) => {
  const req = http.request('http://127.0.0.1:8780/api/state', { method: 'GET', timeout: 4000 }, (res) => {
    res.resume()
    resolve(true)
  })
  req.on('error', () => resolve(false))
  req.on('timeout', () => {
    req.destroy()
    resolve(false)
  })
  req.end()
})
console.log(`port 8780 before start: ${occupiedBefore ? 'OCCUPIED (expect reuse)' : 'free (expect plugin to spawn)'}`)

const t0 = Date.now()
r = await call('POST', '/medit/api/start', {})
const startMs = Date.now() - t0
check('POST /start -> 200', r.status === 200, r.text)

if (!localPython) {
  // 没配 pythonPath 时，start 应该干净地拒绝，而不是崩或者假装在跑
  check('without pythonPath, start does not pretend to run', r.json?.running === false, r.json)
  check('without pythonPath, start explains what to configure', /pythonPath/.test(r.json?.lastError || ''), r.json?.lastError)
} else {
  check('start reports running', r.json?.running === true, r.json)
  check(
    occupiedBefore ? 'start reuses the running instance (managed=false)' : 'start spawns its own instance (managed=true)',
    r.json?.managed === !occupiedBefore,
    { managed: r.json?.managed, occupiedBefore }
  )
  check('start reports a url', typeof r.json?.url === 'string' && r.json.url.startsWith('http://127.0.0.1:'), r.json)
  check('start reports version', r.json?.meditVersion === '0.4.0', r.json)
  check(`start finished under 90s (took ${startMs}ms)`, startMs < 90000, startMs)
}

// 4. the URL really serves the DAW
if (r.json?.url) {
  const page = await new Promise((resolve) => {
    const req = http.request(r.json.url + '/', { method: 'GET', timeout: 20000 }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }))
    })
    req.on('error', (e) => resolve({ status: 0, text: e.message }))
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 0, text: 'timeout' })
    })
    req.end()
  })
  check('DAW page serves 200', page.status === 200, page.status)
  check('DAW page is the built frontend', /<div id="root"|<script/.test(page.text), page.text.slice(0, 200))
  check('no X-Frame-Options (iframe embeddable)', page.headers?.['x-frame-options'] === undefined, page.headers?.['x-frame-options'])
  check('no frame-ancestors CSP', !String(page.headers?.['content-security-policy'] || '').includes('frame-ancestors'), page.headers?.['content-security-policy'])
}

// 5. status now reports running（只有真的起了实例才有意义）
if (localPython) {
  r = await call('GET', '/medit/api/status')
  check('status.running after start', r.json?.running === true, r.json)
  check('status.managed after start matches the start result', r.json?.managed === !occupiedBefore, r.json)
}

// 6. stop
if (localPython) {
  r = await call('POST', '/medit/api/stop', {})
  check('POST /stop -> 200', r.status === 200, r.text)
  if (occupiedBefore) {
    // 复用的实例不是插件起的，插件不会去停它——但状态必须如实报告"还在跑"
    check('stop leaves a reused instance running', r.json?.running === true, r.json)
    check('stop reports it did not stop anything', r.json?.stopped === false, r.json)
  } else {
    check('stop reports not running', r.json?.running === false, r.json)
    check('stop reports stopped=true', r.json?.stopped === true, r.json)
  }
}

// 7. stopped means really stopped (no orphan) — only applies when we owned it
if (localPython) {
  await new Promise((resolve) => setTimeout(resolve, 1200))
  const after = await new Promise((resolve) => {
    const req = http.request('http://127.0.0.1:8780/api/state', { method: 'GET', timeout: 4000 }, (res) => {
      res.resume()
      resolve('up')
    })
    req.on('error', () => resolve('down'))
    req.on('timeout', () => {
      req.destroy()
      resolve('down')
    })
    req.end()
  })
  if (occupiedBefore) {
    check('a reused instance is left running on purpose', after === 'up', after)
  } else {
    check('port 8780 released after stop (no orphan)', after === 'down', after)
  }
}

// 8. bad endpoint
r = await call('GET', '/medit/api/nope')
check('unknown endpoint -> 404', r.status === 404, r.status)

// 9. dispose must not throw and must drop the route
for (const { label, dispose } of effects) {
  try {
    dispose()
    console.log('PASS: dispose ok -', label)
  } catch (err) {
    failures += 1
    console.log('FAIL: dispose threw -', label, err.message)
  }
}
check('handler removed after dispose', handler === null, handler)

server.close()
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
