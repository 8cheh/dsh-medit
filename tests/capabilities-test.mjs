/**
 * 验证 /medit/api/capabilities —— 把 medit 的 ai_status 翻译成"能不能用、缺什么"。
 *
 * 由来：用户看到 medit 弹
 *   "no AI engine available: ComfyUI is not running at http://127.0.0.1:8188;
 *    or add an ElevenLabs / Replicate key ..."
 * 那是给开发者看的技术错误。这条端点把 medit 自己的 ai_status 拉过来，
 * 逐项说明并给安装指引，面板上直接显示，用户不用去猜"后端是不是坏了"。
 *
 * 测试用假 medit HTTP 服务（可控的 ai 状态），不依赖真的 ComfyUI。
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

/** 造一个假的 medit：/api/state 返回给定 ai 字段，/api/llm 返回空配置 */
function fakeMedit(aiState) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0]
      if (url === '/api/state') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ version: '0.4.0', ai: aiState }))
        return
      }
      if (url === '/api/llm') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ provider: 'custom', providers: [] }))
        return
      }
      res.writeHead(404)
      res.end('{}')
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

const EMPTY_AI = {
  song: { comfyui: false, cloud: [] },
  sound: { comfyui: false, cloud: [] },
  comfyui: { ok: false, url: 'http://127.0.0.1:8188', hint: 'start ComfyUI' },
  cloud: {
    services: {
      elevenlabs: { name: 'ElevenLabs Music', ready: false, note: 'songs with vocals', vocals: true },
      replicate: { name: 'Replicate', ready: false, note: 'any audio model', vocals: false },
    },
    default: '',
  },
  stems: { ok: false, hint: 'pip install "medit-mcp[stems]"' },
  uvr: { ok: false, hint: 'run `medit uvr install`', models: [] },
  voice: { ok: false, hint: 'install Applio' },
  audio_to_midi: { ok: true, modes: ['melody', 'drums'] },
}

const FULL_AI = {
  song: { comfyui: true, cloud: [] },
  sound: { comfyui: true, cloud: [] },
  comfyui: { ok: true, url: 'http://127.0.0.1:8188', song_model: 'ace-step', audio_model: 'stable-audio' },
  cloud: {
    services: {
      elevenlabs: { name: 'ElevenLabs Music', ready: true, note: 'songs', vocals: true },
      replicate: { name: 'Replicate', ready: false, note: 'any', vocals: false },
    },
    default: 'elevenlabs',
  },
  stems: { ok: true },
  uvr: { ok: true, models: ['mdx_extra', 'roformer'] },
  voice: { ok: true, path: 'C:/applio' },
  audio_to_midi: { ok: true, modes: ['melody', 'drums'] },
}

async function withPlugin(meditPort, config, fn) {
  let handler = null
  const ctx = {
    webServer: { register({ handler: f }) { handler = f; return () => {} } },
    effect: (f) => f(),
    get: () => undefined,
  }
  const mod = await import(pathToFileURL(PKG).href)
  mod.apply(ctx, { uiPort: meditPort, ...config })
  const server = http.createServer((req, res) => handler(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    return await fn(server.address().port)
  } finally {
    server.close()
  }
}

function get(port, path) {
  return new Promise((resolve) => {
    const req = http.request('http://127.0.0.1:' + port + path, { timeout: 30000 }, (res) => {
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

// ---- 1. 什么都没有的机器（用户现在的情况）
{
  const { server, port } = await fakeMedit(EMPTY_AI)
  try {
    await withPlugin(port, {}, async (pluginPort) => {
      const r = await get(pluginPort, '/medit/api/capabilities')
      check('capabilities -> 200', r.status === 200, r.text.slice(0, 200))
      check('it reports the machine is running the editor', r.json?.running === true, r.json?.running)
      check('ready/total counts only audio_to_midi', r.json?.ready === 1 && r.json?.total === 6, {
        ready: r.json?.ready,
        total: r.json?.total,
      })
      check('it flags that no generator exists', r.json?.noEngine === true, r.json?.noEngine)

      const byId = Object.fromEntries((r.json?.items || []).map((i) => [i.id, i]))
      check('song is unavailable', byId.song?.ok === false, byId.song)
      check('sound is unavailable', byId.sound?.ok === false, byId.sound)
      check('stems is unavailable', byId.stems?.ok === false, byId.stems)
      check('uvr is unavailable', byId.uvr?.ok === false, byId.uvr)
      check('voice is unavailable', byId.voice?.ok === false, byId.voice)
      check('audio_to_midi is available', byId.audio_to_midi?.ok === true, byId.audio_to_midi)

      // 关键：hint 必须是可操作的安装指引，而不是技术错误原文
      check('song hint explains what to install', /ComfyUI|ElevenLabs/.test(byId.song?.hint || ''), byId.song?.hint)
      check('stems hint carries medit\'s own install command', /pip install/.test(byId.stems?.hint || ''), byId.stems?.hint)
      check('uvr hint carries medit\'s own install command', /medit uvr install/.test(byId.uvr?.hint || ''), byId.uvr?.hint)
      check('voice hint points at Applio', /Applio/.test(byId.voice?.hint || ''), byId.voice?.hint)

      check('comfyui status is reported', r.json?.comfyui?.ok === false, r.json?.comfyui)
      check('comfyui hint is not empty', (r.json?.comfyui?.hint || '').length > 0, r.json?.comfyui)
      check('cloud services are listed', Array.isArray(r.json?.cloud?.services) && r.json.cloud.services.length === 2, r.json?.cloud)
      check('no cloud service is ready', (r.json?.cloud?.ready || []).length === 0, r.json?.cloud)
    })
  } finally {
    server.close()
  }
}

// ---- 2. 全都能用的机器
{
  const { server, port } = await fakeMedit(FULL_AI)
  try {
    await withPlugin(port, {}, async (pluginPort) => {
      const r = await get(pluginPort, '/medit/api/capabilities')
      check('a fully equipped machine reports all six ready', r.json?.ready === 6, r.json?.ready)
      check('noEngine is false when generators exist', r.json?.noEngine === false, r.json?.noEngine)
      const byId = Object.fromEntries((r.json?.items || []).map((i) => [i.id, i]))
      check('song says ComfyUI', /ComfyUI/.test(byId.song?.label || ''), byId.song?.label)
      check('uvr reports its model count', /2/.test(byId.uvr?.label || ''), byId.uvr?.label)
      check('no hints are needed when everything works', (r.json?.items || []).every((i) => i.ok || !i.hint), r.json?.items)
      check('cloud default is reported', r.json?.cloud?.default === 'elevenlabs', r.json?.cloud)
    })
  } finally {
    server.close()
  }
}

// ---- 3. 编辑器没在跑：给说明而不是报错
{
  // 必须用一个确定没人监听的端口。之前写 uiPort:1，但本机 medit 真的在 8780
  // 跑着，而 probe() 打的是配置端口——所以它连上了，测试断言就假失败。
  // 这里先拿一个系统分配的临时端口再立刻释放，保证没人占用。
  const probePort = await new Promise((resolve) => {
    const s = http.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
  await withPlugin(probePort, {}, async (pluginPort) => {
    const r = await get(pluginPort, '/medit/api/capabilities')
    check('capabilities responds 200 even when the editor is down', r.status === 200, r.status)
    check('it explains the editor is not running', r.json?.running === false && !!r.json?.message, {
      running: r.json?.running,
      message: r.json?.message,
    })
    check('items is an empty array, not undefined', Array.isArray(r.json?.items) && r.json.items.length === 0, r.json?.items)
  })
}

// ---- 4. 编辑器报错（/api/state 返回坏数据）
{
  const server = http.createServer((req, res) => {
    if ((req.url || '').startsWith('/api/state')) {
      res.writeHead(500)
      res.end('boom')
      return
    }
    res.writeHead(404)
    res.end('{}')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    await withPlugin(port, {}, async (pluginPort) => {
      const r = await get(pluginPort, '/medit/api/capabilities')
      check('a broken editor state does not crash the endpoint', r.status === 200, r.status)
      check('it reports why it could not read the state', !!r.json?.message, r.json)
    })
  } finally {
    server.close()
  }
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
