/**
 * 端到端验证 Host 侧的助手模型路由。
 *
 * import 真实的 index.js，用假 ctx（含假 llm 与假 agentDefaultModel）跑 apply()，
 * 起真端口，按 OpenAI 协议打 /medit/api/llm/v1/chat/completions，
 * 确认：模型来自 DSH 的选择、SSE 能解析、状态接口报出模型信息。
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

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

// ---- 假 ctx：webServer 必需，llm / agentDefaultModel 可选
let handler = null
const effects = []
const llmCalls = []
const llm = {
  async *stream(options) {
    llmCalls.push(options)
    yield { type: 'block-start', index: 0 }
    yield { type: 'text-delta', text: 'pong from ' + options.model }
    yield { type: 'block-end', index: 0 }
    yield { type: 'finish', reason: 'stop' }
  },
  async listModels() {
    return [{ id: 'ds-model-a' }, { id: 'ds-model-b' }]
  },
}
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
  effect(fn) {
    const dispose = fn()
    effects.push(dispose)
    return dispose
  },
  llm,
  agentDefaultModel: {
    currentSelection: () => ({ provider: 'dsh-provider', model: 'dsh-current-model' }),
  },
}

const mod = await import(pathToFileURL(PKG).href)
mod.apply(ctx, {})
check('the host registered the /medit/api route', typeof handler === 'function')

const server = http.createServer((req, res) => handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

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
        timeout: 30000,
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c) => {
          text += c
        })
        res.on('end', () => {
          let json = null
          try {
            json = JSON.parse(text)
          } catch {
            json = null
          }
          resolve({ status: res.statusCode, text, json, headers: res.headers })
        })
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 0, text: 'timeout' })
    })
    req.on('error', (e) => resolve({ status: 0, text: e.message }))
    if (payload) req.write(payload)
    req.end()
  })
}

// 1. 助手状态：应该跟随 DSH 当前模型
let r = await call('GET', '/medit/api/assistant')
check('GET /assistant -> 200', r.status === 200, r.text)
check('assistant follows the DSH default model', r.json?.model === 'dsh-current-model', r.json)
check('assistant reports the DSH provider', r.json?.provider === 'dsh-provider', r.json)
check('assistant exposes the OpenAI endpoint path', /\/medit\/api\/llm\/v1$/.test(r.json?.endpoint || ''), r.json)
check(
  'the endpoint is an absolute URL (medit builds urls by concatenation)',
  /^https?:\/\//.test(r.json?.endpoint || ''),
  r.json?.endpoint
)

// 2. 模型列表
r = await call('GET', '/medit/api/llm/v1/models')
check('GET /llm/v1/models -> 200', r.status === 200, r.text)
check('models list is OpenAI shaped', r.json?.object === 'list' && Array.isArray(r.json.data), r.json)
check('models come from the DSH llm service', r.json?.data?.some((m) => m.id === 'ds-model-a'), r.json?.data)

// 3. 聊天（流式）—— 这是 medit 助手真正会走的路
r = await call('POST', '/medit/api/llm/v1/chat/completions', {
  model: 'ignored-by-proxy',
  messages: [
    { role: 'system', content: 'you are medit assistant' },
    { role: 'user', content: 'ping' },
  ],
  stream: true,
})
check('POST /chat/completions -> 200', r.status === 200, r.text.slice(0, 200))
check('response is SSE', /text\/event-stream/.test(r.headers?.['content-type'] || ''), r.headers)

const events = []
let done = false
for (const line of r.text.split('\n')) {
  if (!line.startsWith('data: ')) continue
  const p = line.slice(6).trim()
  if (p === '[DONE]') {
    done = true
    continue
  }
  try {
    events.push(JSON.parse(p))
  } catch {
    /* ignore */
  }
}
check('the SSE stream terminates with [DONE]', done === true, r.text.slice(-80))
const text = events
  .map((e) => (e.choices && e.choices[0] && e.choices[0].delta ? e.choices[0].delta.content : '') || '')
  .join('')
check('the reply text came through', text === 'pong from dsh-current-model', text)
check('the DSH default model was used, not the request body model', llmCalls.at(-1)?.model === 'dsh-current-model', llmCalls.at(-1))
check('the system message reached the llm service', llmCalls.at(-1)?.messages?.[0]?.content?.[0]?.text === 'you are medit assistant', llmCalls.at(-1)?.messages)

// 4. status 里带助手信息
r = await call('GET', '/medit/api/status')
check('status includes assistant info', r.json?.assistant?.model === 'dsh-current-model', r.json?.assistant)
check('status marks the assistant available', r.json?.assistant?.available === true, r.json?.assistant)

// 5. 配置了固定模型时优先用它
{
  // 重新 apply 一份配置固定的实例
  let h2 = null
  const ctx2 = {
    webServer: { register({ handler: fn }) { h2 = fn; return () => {} } },
    effect: (fn) => fn(),
    llm,
    agentDefaultModel: { currentSelection: () => ({ provider: 'dsh-provider', model: 'dsh-current-model' }) },
  }
  mod.apply(ctx2, { assistantProvider: 'pinned-provider', assistantModel: 'pinned-model' })
  const server2 = http.createServer((req, res) => h2(req, res))
  await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve))
  const port2 = server2.address().port
  const r2 = await new Promise((resolve) => {
    const req = http.request('http://127.0.0.1:' + port2 + '/medit/api/assistant', { method: 'GET', timeout: 20000 }, (res) => {
      let t = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (t += c))
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) }))
    })
    req.on('error', () => resolve({ status: 0 }))
    req.end()
  })
  check('a pinned model overrides the DSH default', r2.json?.model === 'pinned-model', r2.json)
  check('a pinned provider overrides the DSH default', r2.json?.provider === 'pinned-provider', r2.json)
  server2.close()
}

// 6. 没有 llm 服务时给出清楚的 503（而不是崩）
{
  let h3 = null
  const ctx3 = {
    webServer: { register({ handler: fn }) { h3 = fn; return () => {} } },
    effect: (fn) => fn(),
    // 故意不提供 llm
  }
  mod.apply(ctx3, {})
  const server3 = http.createServer((req, res) => h3(req, res))
  await new Promise((resolve) => server3.listen(0, '127.0.0.1', resolve))
  const port3 = server3.address().port
  const r3 = await new Promise((resolve) => {
    const req = http.request('http://127.0.0.1:' + port3 + '/medit/api/assistant', { method: 'GET', timeout: 20000 }, (res) => {
      let t = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (t += c))
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) }))
    })
    req.on('error', () => resolve({ status: 0 }))
    req.end()
  })
  check('without the llm service the assistant reports unavailable', r3.json?.ok === false, r3.json)
  check('the reason is explained', typeof r3.json?.message === 'string' && r3.json.message.length > 0, r3.json)
  server3.close()
}

for (const dispose of effects) {
  try {
    dispose()
  } catch {
    /* ignore */
  }
}
server.close()
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
