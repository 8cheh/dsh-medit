/**
 * 验证 probe() 的在途请求合并与缓存失效。
 *
 * 由来：/api/state 一次要 1.5 秒左右，而面板轮询 /status 时并发的两次探活
 * 会各开一条连接。缓存现在也存"在途的 Promise"，同一端口只发一条。
 *
 * 边界：
 *   - 并发的两次 /status 只探活一次
 *   - 失败的探活不进缓存（编辑器后来起来了，下一次请求要重新探）
 *   - stop() 之后缓存失效，不能继续报旧状态
 *
 * 用假的 medit HTTP 服务数 /api/state 被打了几次。
 * pythonPath 指向一个真实存在的文件（status 只做 existsSync，不会去执行它）。
 */
import http from 'node:http'
import { pathToFileURL } from 'node:url'

// 从脚本自身位置推导路径，不写死任何绝对路径
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const SRC = path.join(ROOT, 'src')

const PKG = SRC + '/index.js'
// 一个肯定存在的文件：status 只用它判断 installed
const EXISTING_PYTHON = process.execPath

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

/** 假 medit：数 /api/state 的请求次数；delayMs 模拟它 1.5 秒的慢 */
function fakeMedit({ port = 0, delayMs = 120 } = {}) {
  return new Promise((resolve) => {
    const state = { hits: 0 }
    const server = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0]
      if (url === '/api/state') {
        state.hits++
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ version: '0.4.0', ai: {} }))
        }, delayMs)
        return
      }
      res.writeHead(404)
      res.end('{}')
    })
    server.listen(port, '127.0.0.1', () => resolve({ server, state, port: server.address().port }))
  })
}

/** 起插件，返回它的 HTTP 端口 */
async function withPlugin(meditPort, config, fn) {
  let handler = null
  const ctx = {
    webServer: { register({ handler: f }) { handler = f; return () => {} } },
    effect: (f) => f(),
    get: () => undefined,
  }
  const mod = await import(pathToFileURL(PKG).href)
  mod.apply(ctx, { uiPort: meditPort, pythonPath: EXISTING_PYTHON, ...config })
  const server = http.createServer((req, res) => handler(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    return await fn(server.address().port)
  } finally {
    server.close()
  }
}

function call(port, method, p) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, timeout: 30000 }, (res) => {
      let t = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (t += c))
      res.on('end', () => {
        let json = null
        try {
          json = JSON.parse(t)
        } catch {
          json = null
        }
        resolve({ status: res.statusCode, json, text: t })
      })
    })
    req.on('error', (e) => resolve({ status: 0, text: e.message }))
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 0, text: 'timeout' })
    })
    req.end()
  })
}

// ---- 1. 并发的两次 /status 只探活一次
{
  const { server, state, port } = await fakeMedit()
  try {
    await withPlugin(port, {}, async (pluginPort) => {
      const [a, b] = await Promise.all([
        call(pluginPort, 'GET', '/medit/api/status'),
        call(pluginPort, 'GET', '/medit/api/status'),
      ])
      check('both concurrent requests succeed', a.status === 200 && b.status === 200, { a: a.status, b: b.status })
      check('the editor was probed once, not twice', state.hits === 1, state.hits)
      check('status reports the editor version', a.json?.meditVersion === '0.4.0', a.json?.meditVersion)
      check('status reports running', a.json?.running === true, a.json?.running)
    })
  } finally {
    server.close()
  }
}

// ---- 2. 失败不进缓存：编辑器后来起来了，下一次请求要重新探
{
  // 先拿一个空闲端口
  const freePort = await new Promise((resolve) => {
    const s = http.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
  await withPlugin(freePort, {}, async (pluginPort) => {
    const first = await call(pluginPort, 'GET', '/medit/api/status')
    check('with nothing listening, running is false', first.json?.running === false, first.json?.running)

    const { server } = await fakeMedit({ port: freePort })
    try {
      const second = await call(pluginPort, 'GET', '/medit/api/status')
      check('a failed probe is not cached: the editor is found once it starts', second.json?.running === true, {
        running: second.json?.running,
      })
    } finally {
      server.close()
    }
  })
}

// ---- 3. stop() 之后缓存失效：下一次请求重新探活
{
  const { server, state, port } = await fakeMedit()
  try {
    await withPlugin(port, {}, async (pluginPort) => {
      const before = await call(pluginPort, 'GET', '/medit/api/status')
      check('the editor is seen as running before stop', before.json?.running === true, before.json?.running)
      const hitsBefore = state.hits
      const stopped = await call(pluginPort, 'POST', '/medit/api/stop')
      check('stop answers 200', stopped.status === 200, stopped.text)
      check('stop does not report anything stopped (nothing was managed)', stopped.json?.stopped === false, stopped.json?.stopped)
      check('after stop the state is probed again, not served from cache', state.hits > hitsBefore, {
        before: hitsBefore,
        after: state.hits,
      })
      check('the reused instance is still reported as running', stopped.json?.running === true, stopped.json?.running)
    })
  } finally {
    server.close()
  }
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
