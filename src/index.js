/**
 * dsh-medit —— Host 半边
 *
 * 职责三件：
 *   1. 管理 medit Web 编辑器进程（启动 / 探活 / 停止），
 *   2. 通过 /medit/api/* 把它的状态交给 Client 半边（client.js），
 *   3. 把 DSH 已配置的模型包装成 OpenAI 兼容端点，供 medit 的
 *      「音乐生成助理」使用（见 llm-proxy.js 顶部的说明）。
 *
 * 为什么不在这里注册 agent 工具：medit 的 95 个工具由 bundle 里另一条
 * `@deepseek-ai/dsh-mcp-client` 行（stdio）直接暴露成 mcp__medit__<tool>，
 * 再包一层只会重复注册、并且和上游的 schema 漂移。Host 这边只负责"界面"。
 *
 * 关键约束（都已实测，改之前先想清楚）：
 *   - medit 把预设/记忆/云配置放在 MEDIT_HOME（缺省 ~/.medit）。有些受限的
 *     Windows 账户建不出 ~/.medit（WinError 5），presets.py 会抛
 *     PermissionError，GET /api/state 直接 500，DAW 白屏。所以默认把
 *     MEDIT_HOME 放到插件自己的数据目录下，MCP 那条行也用同一个值，
 *     两边共享同一份记忆。用户可用配置覆盖。
 *   - `medit ui` 默认会自己开浏览器，嵌进面板时必须 --no-browser。
 *   - uvicorn 会拉起子进程，Windows 上只 kill 父进程会留下孤儿，必须 taskkill /T /F。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

import { chatCompletions, listModels } from './llm-proxy.js'

// Cordis 的 inject 只接受**字符串数组**（必需服务）。对象写法 { required, optional }
// 不会被解析成依赖声明——它会把 'required' 和 'optional' 当成两个服务名去等待，
// 插件就永远停在 pending，apply() 一次都不执行，路由全部 404。
//
// 可选依赖必须用 ctx.inject([...], cb) 在 apply 内部挂，见下面 llm 相关代码。
export const inject = ['webServer']

const PREFIX = '/medit/api'
const LOG_LIMIT = 40
/**
 * medit 的 /api/state 不是轻量探针：它每次都把 effects / sounds / chains 全量算一遍，
 * 实测稳定在 1.5-1.6 秒。所以超时给宽，并且缓存结果，避免轮询时反复打它。
 */
const PROBE_TIMEOUT_MS = 12000
const PROBE_CACHE_MS = 2000
const POLL_INTERVAL_MS = 500

/** 本机回环地址白名单：/medit/api 能启动进程，绝不能从局域网调用 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1'])

/**
 * 插件默认配置。
 *
 * pythonPath / meditHome / demucsPython 一律**留空**：插件不猜路径、不碰
 * 用户的家目录。留空时面板和 /doctor 会明确说"还没配 Python"，用户照着
 * README 填自己的路径即可。这样打包分发时不带任何本机信息。
 */
const DEFAULTS = {
  pythonPath: '',
  meditHome: '',
  /**
   * 分轨用的独立 Python（装了 Demucs）。
   *
   * torch 很大，不该进编辑器进程；medit 也支持用 MEDIT_DEMUCS_PYTHON
   * 指向另一套环境。留空 = 不启用分轨（separate_stems 会提示怎么装）。
   */
  demucsPython: '',
  uiHost: '127.0.0.1',
  uiPort: 8780,
  autoStart: false,
  startTimeoutMs: 60000,
  projectPath: '',
  /**
   * 给 medit 的「音乐生成助理」用哪个 DSH 模型。
   *
   * provider/model 留空表示"跟随 DSH 当前选中的默认模型"——用户换模型时
   * 助理跟着换，不用回来改插件配置。指定了就固定用那个。
   */
  assistantProvider: '',
  assistantModel: '',
  /** 把 DSH 模型暴露成 OpenAI 兼容端点的开关 */
  exposeLlmEndpoint: true,
}

// ---------------------------------------------------------------- 通用工具

/** 安全写 JSON：已经发过 header 就放弃，避免 ERR_HTTP_HEADERS_SENT */
function sendJson(res, status, payload) {
  if (!res || res.writableEnded || res.headersSent) return
  let body
  try {
    body = JSON.stringify(payload === undefined ? null : payload)
  } catch {
    body = '{"ok":false,"message":"response could not be serialised"}'
  }
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    })
    res.end(body)
  } catch {
    try {
      res.destroy()
    } catch {
      /* 连接已经断了 */
    }
  }
}

function isLoopback(addr) {
  if (!addr) return false
  const text = String(addr)
  return LOOPBACK.has(text) || LOOPBACK.has(text.replace(/^::ffff:/, ''))
}

function errText(err) {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  return String(err.message || err)
}

/** 配置归一：任何非法值都退回默认，绝不让坏配置把插件拖死 */
function normalizeConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  const pick = (key, cast, ok) => {
    const value = cast(cfg[key])
    return value !== undefined && ok(value) ? value : DEFAULTS[key]
  }
  const asString = (v) => (typeof v === 'string' ? v.trim() : undefined)
  const asNumber = (v) => {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  const asBool = (v) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined)

  return {
    pythonPath: pick('pythonPath', asString, (v) => v.length > 0),
    meditHome: pick('meditHome', asString, (v) => v.length > 0),
    // 留空是合法值：表示用户不想启用分轨
    demucsPython: (() => {
      const v = asString(cfg.demucsPython)
      return v === undefined ? DEFAULTS.demucsPython : v
    })(),
    uiHost: pick('uiHost', asString, (v) => v.length > 0),
    uiPort: pick('uiPort', asNumber, (v) => Number.isInteger(v) && v >= 1024 && v <= 65535),
    autoStart: pick('autoStart', asBool, () => true),
    startTimeoutMs: pick('startTimeoutMs', asNumber, (v) => v >= 5000 && v <= 300000),
    projectPath: (() => {
      const v = asString(cfg.projectPath)
      return v === undefined ? DEFAULTS.projectPath : v
    })(),
    // 空字符串是合法值（表示"跟随 DSH 当前模型"），所以不能用 pick 的 v.length>0
    assistantProvider: (() => {
      const v = asString(cfg.assistantProvider)
      return v === undefined ? DEFAULTS.assistantProvider : v
    })(),
    assistantModel: (() => {
      const v = asString(cfg.assistantModel)
      return v === undefined ? DEFAULTS.assistantModel : v
    })(),
    exposeLlmEndpoint: pick('exposeLlmEndpoint', asBool, () => true),
  }
}

// ---------------------------------------------------------------- 进程管理

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  /** 运行期状态：child 只在"我们拉起的"时候有值 */
  const state = {
    child: null,
    managed: false,
    url: '',
    port: 0,
    startedAt: 0,
    lastError: '',
    log: [],
    starting: null,
  }

  function logLine(line) {
    const text = String(line || '').replace(/\s+$/, '')
    if (!text) return
    state.log.push(text)
    if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT)
  }

  function targetUrl(port) {
    return `http://${config.uiHost}:${port || config.uiPort}`
  }

  /**
   * 探活：GET /api/state 拿 200 且带 version 才算真的活着。
   * 不能只看 GET / ——它在前端没构建时也返回 200。
   *
   * 用 node:http 而不是全局 fetch：Host 跑在 Electron 主进程里，全局 fetch
   * 会走系统代理设置，对 127.0.0.1 也可能被代理接管而失败（实测如此）。
   * http.request 直连，不受代理影响。
   *
   * 这个接口一次要 1.5 秒左右，而 UI 每 5 秒轮询一次 status，
   * 所以结果缓存 2 秒：同一轮里 status 和 waitReady 不会各打一次。
   *
   * 另外缓存的是 Promise 而不是结果：并发的两次探活（比如面板刚打开时
   * status 和 capabilities 同时打）在同一个在途请求上等待，不会各开一条
   * 1.5 秒的连接。
   */
  let probeCache = { at: 0, port: 0, data: null, pending: null, pendingPort: 0 }
  function probe(port) {
    const now = Date.now()
    if (probeCache.data && probeCache.port === port && now - probeCache.at < PROBE_CACHE_MS) {
      return Promise.resolve(probeCache.data)
    }
    if (probeCache.pending && probeCache.pendingPort === port) return probeCache.pending
    const pending = new Promise((resolve) => {
      let settled = false
      const finish = (data) => {
        if (settled) return
        settled = true
        // 只有仍是当前在途请求时才写缓存：stop() 或换端口后不能把旧结果写回去
        if (probeCache.pending === pending) {
          probeCache = { at: data ? Date.now() : 0, port, data, pending: null, pendingPort: 0 }
        }
        resolve(data)
      }
      const req = http.request(
        {
          host: config.uiHost,
          port,
          path: '/api/state',
          method: 'GET',
          headers: { accept: 'application/json' },
          timeout: PROBE_TIMEOUT_MS,
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            finish(null)
            return
          }
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            body += chunk
          })
          res.on('end', () => {
            let data = null
            try {
              data = JSON.parse(body)
            } catch {
              data = null
            }
            if (!data || typeof data !== 'object' || !data.version) {
              finish(null)
              return
            }
            finish(data)
          })
          res.on('error', () => finish(null))
        }
      )
      req.on('timeout', () => {
        req.destroy()
        finish(null)
      })
      req.on('error', () => finish(null))
      req.end()
    })
    probeCache = { at: probeCache.at, port: probeCache.port, data: probeCache.data, pending, pendingPort: port }
    return pending
  }

  /** Windows 上必须整棵树杀掉，否则 uvicorn 的子进程会变成孤儿继续占端口 */
  function killTree(child) {
    if (!child || !child.pid) return
    if (process.platform === 'win32') {
      try {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        killer.on('error', () => {})
        killer.unref?.()
      } catch {
        /* 退化成下面的 kill */
      }
    }
    try {
      child.kill()
    } catch {
      /* 已经退了 */
    }
  }

  function childEnv() {
    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      // 面板里嵌的是 127.0.0.1，不需要 uvicorn 去猜代理头
      PYTHONUNBUFFERED: '1',
    }
    // 留空就交给 medit 自己的默认值（~/.medit）
    if (config.meditHome) env.MEDIT_HOME = config.meditHome
    // 分轨引擎（Demucs）装在独立环境里，避免 torch 进编辑器进程。
    // medit 用这个变量找它；不设的话 separate_stems 会说"没装 Demucs"。
    if (config.demucsPython && existsSync(config.demucsPython)) {
      env.MEDIT_DEMUCS_PYTHON = config.demucsPython
    }
    return env
  }

  /** 等到 /api/state 有 version 为止；超时就返回 null */
  async function waitReady(port, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!state.child && state.managed) {
        // 进程在等待期间自己退了，不用再空等
        return null
      }
      const data = await probe(port)
      if (data) return data
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }
    return null
  }

  /**
   * 启动编辑器。已经有人在端口上跑就直接复用（不重复起第二个实例，
   * 那样会抢 MEDIT_HOME 里的同一个工程文件）。
   */
  async function start() {
    if (state.starting) return state.starting

    state.starting = (async () => {
      state.lastError = ''

      // 1. 已经活着？
      const alive = await probe(config.uiPort)
      if (alive) {
        state.url = targetUrl(config.uiPort)
        state.port = config.uiPort
        state.managed = false
        if (!state.startedAt) state.startedAt = Date.now()
        return { reused: true, state: alive }
      }

      // 2. 解释器在不在（留空表示用户还没配）
      if (!config.pythonPath) {
        state.lastError = 'pythonPath 未配置：请在 bundle 配置里填装了 medit-mcp 的 Python 解释器路径（见 README「安装」）'
        return { reused: false, state: null }
      }
      if (!existsSync(config.pythonPath)) {
        state.lastError = `Python 解释器不存在：${config.pythonPath}`
        return { reused: false, state: null }
      }

      // 3. 起进程
      const args = ['-m', 'medit.cli', 'ui', '--port', String(config.uiPort), '--host', config.uiHost, '--no-browser']
      if (config.projectPath) args.push(config.projectPath)

      let child
      try {
        child = spawn(config.pythonPath, args, {
          cwd: path.dirname(config.pythonPath),
          env: childEnv(),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        state.lastError = `启动 medit 失败：${errText(err)}`
        return { reused: false, state: null }
      }

      state.child = child
      state.managed = true
      state.port = config.uiPort
      state.url = targetUrl(config.uiPort)
      state.startedAt = Date.now()

      child.stdout?.on('data', (buf) => String(buf).split(/\r?\n/).forEach(logLine))
      child.stderr?.on('data', (buf) => String(buf).split(/\r?\n/).forEach(logLine))
      child.on('error', (err) => {
        state.lastError = `medit 进程错误：${errText(err)}`
      })
      child.on('exit', (code, signal) => {
        if (state.child === child) {
          state.child = null
          state.managed = false
          if (code !== 0 && code !== null) {
            state.lastError = state.lastError || `medit 退出，代码 ${code}${signal ? ` / ${signal}` : ''}`
          }
        }
      })

      // 4. 等就绪
      const ready = await waitReady(config.uiPort, config.startTimeoutMs)
      if (!ready) {
        state.lastError =
          state.lastError || `medit 在 ${Math.round(config.startTimeoutMs / 1000)} 秒内没有就绪（端口 ${config.uiPort}）`
        killTree(state.child)
        state.child = null
        state.managed = false
        return { reused: false, state: null }
      }
      return { reused: false, state: ready }
    })()

    try {
      return await state.starting
    } finally {
      state.starting = null
    }
  }

  function stop() {
    const child = state.child
    killTree(child)
    state.child = null
    state.managed = false
    state.startedAt = 0
    state.url = ''
    state.port = 0
    // 刚杀掉的实例不能让缓存继续报"活着"
    probeCache = { at: 0, port: 0, data: null, pending: null, pendingPort: 0 }
    return Boolean(child)
  }

  /** 当前状态快照，Client 轮询这个 */
  async function status() {
    const installed = existsSync(config.pythonPath)
    const live = installed ? await probe(config.uiPort) : null
    const running = Boolean(live)
    if (running) {
      state.url = targetUrl(config.uiPort)
      state.port = config.uiPort
    }
    // 助手模型：面板上要显示"助理用的是哪个模型"，所以放进状态里
    const assistant = await resolveAssistantModel()
    return {
      ok: true,
      installed,
      running,
      managed: state.managed,
      starting: Boolean(state.starting),
      url: running ? targetUrl(config.uiPort) : '',
      port: config.uiPort,
      host: config.uiHost,
      pythonPath: config.pythonPath,
      meditHome: config.meditHome,
      meditHomeExists: existsSync(config.meditHome),
      meditVersion: live?.version || '',
      projectPath: config.projectPath,
      autoStart: config.autoStart,
      // 没配 pythonPath 时明确说出来，别让面板显示一个空白的"未安装"
      lastError: state.lastError || (config.pythonPath ? '' : 'pythonPath 未配置：请在 bundle 配置里填装了 medit-mcp 的 Python 解释器路径（见 README「安装」）'),
      log: state.log.slice(-LOG_LIMIT),
      assistant: {
        available: assistant.ok === true,
        provider: assistant.ok ? assistant.provider : '',
        model: assistant.ok ? assistant.model : '',
        message: assistant.ok ? '' : assistant.message,
        endpoint: config.exposeLlmEndpoint ? absoluteLlmEndpoint() : '',
      },
    }
  }

  /**
   * 环境自检：真的去 import 一次 medit，拿到版本和工具数量。
   * 比 existsSync(pythonPath) 可靠得多——解释器在、包不在是常见状态。
   */
  function doctor() {
    return new Promise((resolve) => {
      if (!config.pythonPath) {
        resolve({
          ok: false,
          pythonPath: '',
          pythonOk: false,
          meditVersion: '',
          tools: 0,
          hints: [
            'pythonPath 还没配置。',
            '准备一个 Python 环境（uv venv + uv pip install medit-mcp==0.4.0），',
            '然后把它的解释器路径填进 bundle 配置的 pythonPath（见 README「安装」）。',
          ],
        })
        return
      }
      if (!existsSync(config.pythonPath)) {
        resolve({
          ok: false,
          pythonPath: config.pythonPath,
          pythonOk: false,
          meditVersion: '',
          tools: 0,
          hints: [`解释器不存在：${config.pythonPath}`, '检查 bundle 的 pythonPath 配置，或重新安装 medit-mcp。'],
        })
        return
      }
      const code =
        'import json,sys\n' +
        'try:\n' +
        '    import medit\n' +
        '    import medit.mcp_server as m\n' +
        '    print(json.dumps({"version": medit.__version__, "tools": len(m.STRUMENTI)}))\n' +
        'except Exception as e:\n' +
        '    print(json.dumps({"error": type(e).__name__ + ": " + str(e)}))\n'
      const child = spawn(config.pythonPath, ['-c', code], {
        env: childEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (b) => (out += String(b)))
      child.stderr.on('data', (b) => (err += String(b)))
      child.on('error', (e) => {
        resolve({ ok: false, pythonOk: true, meditVersion: '', tools: 0, hints: [errText(e)] })
      })
      child.on('exit', () => {
        let parsed = null
        try {
          parsed = JSON.parse(out.trim().split(/\r?\n/).pop() || '{}')
        } catch {
          parsed = null
        }
        if (!parsed || parsed.error) {
          resolve({
            ok: false,
            pythonPath: config.pythonPath,
            pythonOk: true,
            meditVersion: '',
            tools: 0,
            hints: [
              `import medit 失败：${parsed?.error || err.trim() || '无输出'}`,
              '在 bundle 的 pythonPath 指向的环境里安装：uv pip install medit-mcp==0.4.0',
            ],
          })
          return
        }
        const hints = []
        if (!existsSync(config.meditHome)) hints.push(`meditHome 目录还不存在：${config.meditHome}（首次启动会自动创建）`)
        resolve({
          ok: true,
          pythonPath: config.pythonPath,
          pythonOk: true,
          meditVersion: parsed.version || '',
          tools: Number(parsed.tools) || 0,
          meditHome: config.meditHome,
          hints,
        })
      })
    })
  }

  // ---------------------------------------------------------------- 助手模型

  /**
   * 安全地拿一个可选服务。
   *
   * inject 只能声明必需依赖；llm / agentDefaultModel 是可选的（缺了只是助手
   * 端点不可用，面板本身照常）。ctx.get() 对未注册的服务返回 undefined，
   * 而直接读 ctx.llm 在未注入时会走代理/抛错，所以统一走这里。
   */
  function optionalService(name) {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
    } catch {
      return undefined
    }
  }

  /**
   * 决定「音乐生成助理」用哪个模型。
   *
   * 优先用配置里指定的 provider/model；没指定就跟随 DSH 当前选中的默认模型
   * （agentDefaultModel.currentSelection()）。这样用户在 DSH 里换模型时，
   * 助理跟着换，不需要回来改插件配置。
   */
  async function resolveAssistantModel() {
    const llm = optionalService('llm')
    if (!llm || typeof llm.stream !== 'function') {
      return { ok: false, message: 'the Host llm service is unavailable; cannot serve model calls' }
    }

    let provider = config.assistantProvider
    let model = config.assistantModel

    if (!provider || !model) {
      // 跟随 DSH 当前选择
      let selection = null
      try {
        const defaults = optionalService('agentDefaultModel')
        selection = defaults && typeof defaults.currentSelection === 'function' ? defaults.currentSelection() : null
      } catch {
        selection = null
      }
      if (!selection || !selection.provider || !selection.model) {
        return {
          ok: false,
          message:
            'no model selected: pick one in the Harness model menu, or set assistantProvider/assistantModel in this bundle\'s config',
        }
      }
      provider = provider || selection.provider
      model = model || selection.model
    }

    return { ok: true, provider, model }
  }

  /** 读请求体（限长，避免坏客户端把内存吃满） */
  function readJsonBody(req, limitBytes = 4 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > limitBytes) {
          reject(new Error(`request body exceeds ${limitBytes} bytes`))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (chunks.length === 0) {
          resolve({})
          return
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (err) {
          reject(new Error('request body is not valid JSON: ' + errText(err)))
        }
      })
      req.on('error', reject)
    })
  }

  /**
   * 把 medit 的「音乐生成助理」指向本插件暴露的 DSH 模型端点。
   *
   * medit 的助手配置存在 MEDIT_HOME/llm.json，通过它自己的 /api/llm 接口写入。
   * 这里调用那个接口，把 provider 设成 "custom"（Other, OpenAI compatible），
   * 地址指向 /medit/api/llm/v1，key 填一个占位符（本机回环，端点只认 loopback）。
   *
   * 地址必须是**绝对 URL**：medit 内部用 `_indirizzo() + "/chat/completions"`
   * 拼出完整地址再发请求，相对路径会拼成 "/medit/api/llm/v1/chat/completions"，
   * urllib 无法解析。所以这里用 webServer.getOrigin() 拿到 Host 的真实 origin。
   *
   * 幂等：已经指向我们就什么都不做，返回 alreadyConfigured。
   * 只在编辑器运行时才做（要打它的 HTTP 接口）。
   */
  async function configureAssistant() {
    const live = await probe(config.uiPort)
    if (!live) return { ok: false, message: 'the editor is not running; start it first' }

    const target = await resolveAssistantModel()
    if (!target.ok) return { ok: false, message: target.message }

    const base = `${targetUrl(config.uiPort)}/api/llm`
    const wantUrl = absoluteLlmEndpoint()

    // 先看现状，避免无谓的写入（每次写都会让 medit 重建助手状态）
    let current = null
    try {
      current = await httpJson('GET', base)
    } catch (err) {
      return { ok: false, message: `cannot read the editor's assistant settings: ${errText(err)}` }
    }
    if (current && current.provider === 'custom') {
      const provider = (current.providers || []).find((p) => p && p.id === 'custom') || null
      if (provider && provider.indirizzo === wantUrl) {
        return {
          ok: true,
          alreadyConfigured: true,
          url: wantUrl,
          model: target.model,
          provider: target.provider,
        }
      }
    }

    try {
      await httpJson('POST', base, {
        provider: 'custom',
        url: wantUrl,
        // 端点只接受 loopback，不校验这个 key；填非空值是因为 medit 要求它有值
        key: 'dsh-local',
        // 模型名传 DSH 的模型 id，medit 会把它原样回传；我们实际用的是配置里的模型
        model: target.model,
      })
    } catch (err) {
      return { ok: false, message: `cannot write the editor's assistant settings: ${errText(err)}` }
    }
    return { ok: true, alreadyConfigured: false, url: wantUrl, model: target.model, provider: target.provider }
  }

  /**
   * 本插件 OpenAI 兼容端点的绝对地址。
   *
   * medit 用 urllib 直接发请求，必须是能解析的完整 URL。优先用 Host 自己报的
   * origin（端口可能是随机的，不能写死 5100）。
   */
  function absoluteLlmEndpoint() {
    let origin = ''
    try {
      if (ctx.webServer && typeof ctx.webServer.getOrigin === 'function') {
        origin = String(ctx.webServer.getOrigin() || '')
      }
    } catch {
      origin = ''
    }
    if (!origin) {
      // 兜底：正常情况下 getOrigin 一定有值。没有时先读 Harness 自己导出的
      // DSH_WEB_URL（它带着真实端口），最后才退回配置里的 Host 地址。
      const envUrl = String(process.env.DSH_WEB_URL || '').trim()
      if (/^https?:\/\//.test(envUrl)) {
        origin = envUrl.replace(/\/+$/, '')
      } else {
        origin = `http://${config.uiHost === '0.0.0.0' ? '127.0.0.1' : config.uiHost}:${process.env.DSH_WEB_PORT || 5100}`
      }
    }
    return `${origin.replace(/\/+$/, '')}${PREFIX}/llm/v1`
  }

  /** 向 medit 的 HTTP 接口发一次 JSON 请求 */
  function httpJson(method, url, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body)
      const target = new URL(url)
      const req = http.request(
        {
          host: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method,
          headers: payload
            ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
            : {},
          timeout: 15000,
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (c) => {
            text += c
          })
          res.on('end', () => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 300)}`))
              return
            }
            try {
              resolve(text ? JSON.parse(text) : {})
            } catch {
              resolve({})
            }
          })
        }
      )
      req.on('timeout', () => {
        req.destroy()
        reject(new Error('timeout'))
      })
      req.on('error', reject)
      if (payload) req.write(payload)
      req.end()
    })
  }

  /**
   * 本机 medit 的音频 AI 能力清单。
   *
   * 数据来源是 medit 自己的 GET /api/state（里面有 ai 字段）。没在运行时返回
   * 一份"编辑器未启动"的说明，而不是报错——面板要能一直显示这块。
   *
   * 每项给：能不能用（ok）、一句话说明（label）、缺什么/怎么装（hint）。
   * hint 直接用 medit 自己给的，那些话是它针对缺失依赖写的，最准。
   */
  async function capabilities() {
    const live = await probe(config.uiPort)
    if (!live) {
      return { ok: false, running: false, items: [], message: 'the editor is not running; start it first' }
    }

    let state = null
    try {
      state = await httpJson('GET', `${targetUrl(config.uiPort)}/api/state`)
    } catch (err) {
      return { ok: false, running: true, items: [], message: `cannot read the editor state: ${errText(err)}` }
    }

    const ai = (state && state.ai) || {}
    const comfy = ai.comfyui || {}
    const cloud = ai.cloud || {}
    const services = cloud.services || {}
    const cloudReady = Object.keys(services).filter((k) => services[k] && services[k].ready)
    const comfyOk = comfy.ok === true

    // 生成整首歌：ComfyUI 有 ACE-Step，或云端有能唱的服务
    const songComfy = !!(ai.song && ai.song.comfyui)
    const songCloud = (ai.song && Array.isArray(ai.song.cloud)) ? ai.song.cloud : []
    const canSong = songComfy || songCloud.length > 0

    // 生成音频素材（loop / 乐器 / 音效）：ComfyUI 有 Stable Audio，或任一云端
    const soundComfy = !!(ai.sound && ai.sound.comfyui)
    const soundCloud = (ai.sound && Array.isArray(ai.sound.cloud)) ? ai.sound.cloud : []
    const canSound = soundComfy || soundCloud.length > 0

    const items = [
      {
        id: 'song',
        ok: canSong,
        label: canSong
          ? `可用（${songComfy ? 'ComfyUI' : songCloud.join(' / ')}）`
          : '不可用',
        hint: canSong
          ? ''
          : comfyOk
            ? comfy.song_hint || 'ComfyUI is running but has no song model (ACE-Step)'
            : '需要 ComfyUI（含 ACE-Step 模型）在 127.0.0.1:8188 运行，或在 AI services 里填 ElevenLabs 的 key',
      },
      {
        id: 'sound',
        ok: canSound,
        label: canSound
          ? `可用（${soundComfy ? 'ComfyUI' : soundCloud.join(' / ')}）`
          : '不可用',
        hint: canSound
          ? ''
          : comfyOk
            ? comfy.audio_hint || 'ComfyUI is running but has no Stable Audio model'
            : '需要 ComfyUI（含 Stable Audio 模型），或 ElevenLabs / Replicate 的 key',
      },
      {
        id: 'stems',
        ok: !!(ai.stems && ai.stems.ok),
        label: ai.stems && ai.stems.ok ? '可用（Demucs）' : '不可用',
        hint: (ai.stems && ai.stems.hint) || '',
      },
      {
        id: 'uvr',
        ok: !!(ai.uvr && ai.uvr.ok),
        label: ai.uvr && ai.uvr.ok ? `可用（${(ai.uvr.models || []).length} 个模型）` : '不可用',
        hint: (ai.uvr && ai.uvr.hint) || '',
      },
      {
        id: 'voice',
        ok: !!(ai.voice && ai.voice.ok),
        label: ai.voice && ai.voice.ok ? '可用（Applio）' : '不可用',
        hint: (ai.voice && ai.voice.hint) || '',
      },
      {
        id: 'audio_to_midi',
        ok: !!(ai.audio_to_midi && ai.audio_to_midi.ok),
        label: ai.audio_to_midi && ai.audio_to_midi.ok ? '可用' : '不可用',
        hint: '',
      },
    ]

    const ready = items.filter((i) => i.ok).length
    return {
      ok: true,
      running: true,
      ready,
      total: items.length,
      // 没有任何生成引擎时给一句总说明，面板用它解释那个技术报错
      noEngine: !canSong && !canSound,
      comfyui: {
        ok: comfyOk,
        url: comfy.url || '',
        // check_comfy=false 时 medit 不返回 hint（那是探测过才有的），
        // 这里给一句固定说明，面板上不至于空着
        hint: comfy.hint || (comfyOk ? '' : `ComfyUI 未在 ${comfy.url || '127.0.0.1:8188'} 运行`),
      },
      cloud: {
        ready: cloudReady,
        default: cloud.default || '',
        services: Object.keys(services).map((k) => ({
          id: k,
          name: services[k].name || k,
          ready: !!services[k].ready,
          note: services[k].note || '',
        })),
      },
      items,
    }
  }

  // ---------------------------------------------------------------- 路由

  async function handle(req, res) {
    if (!isLoopback(req.socket?.remoteAddress)) {
      return sendJson(res, 403, { ok: false, message: 'loopback requests only' })
    }
    const method = String(req.method || 'GET').toUpperCase()
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      return sendJson(res, 400, { ok: false, message: 'bad request url' })
    }
    const pathname = url.pathname
    if (pathname !== PREFIX && !pathname.startsWith(`${PREFIX}/`)) {
      return sendJson(res, 404, { ok: false, message: 'unknown endpoint' })
    }
    const sub = pathname.slice(PREFIX.length) || '/'

    if (sub === '/status' && (method === 'GET' || method === 'HEAD')) {
      return sendJson(res, 200, await status())
    }
    if (sub === '/doctor' && (method === 'GET' || method === 'HEAD')) {
      return sendJson(res, 200, await doctor())
    }
    // 诊断：把这次请求的头暴露出来。桌面端走 dsh-app:// 转发，会带上
    // x-dsh-desktop-renderer 和 Host 的 cookie；Web 端则只有 origin。
    // 排查"面板连不上"时，直接在浏览器里开这个地址看有没有收到请求。
    if (sub === '/ping' && (method === 'GET' || method === 'HEAD')) {
      return sendJson(res, 200, {
        ok: true,
        method,
        url: req.url,
        headers: req.headers || {},
        remoteAddress: req.socket?.remoteAddress || '',
        at: new Date().toISOString(),
      })
    }
    if (sub === '/start' && method === 'POST') {
      await start()
      return sendJson(res, 200, await status())
    }
    // 助手模型：查当前用的是哪个 DSH 模型，以及让 medit 指向它
    if (sub === '/assistant' && (method === 'GET' || method === 'HEAD')) {
      const target = await resolveAssistantModel()
      return sendJson(res, 200, {
        ok: target.ok === true,
        provider: target.ok ? target.provider : '',
        model: target.ok ? target.model : '',
        message: target.ok ? '' : target.message,
        endpoint: config.exposeLlmEndpoint ? absoluteLlmEndpoint() : '',
        configuredProvider: config.assistantProvider,
        configuredModel: config.assistantModel,
      })
    }
    if (sub === '/assistant/apply' && method === 'POST') {
      return sendJson(res, 200, await configureAssistant())
    }
    /**
     * 能力清单：medit 的音频 AI 有哪些能在这台机器上真正跑起来。
     *
     * 为什么要这条：medit 的 generate_song / generate_audio 在没有引擎时会抛
     * "no AI engine available: ComfyUI is not running ..." —— 那是给开发者看的
     * 技术错误，用户看到只会以为"后端坏了"。这里把 medit 自己的 ai_status
     * 拉过来，逐项说明"能不能用、缺什么、怎么装"，面板上直接显示。
     *
     * 注意 check_comfy=false：这个端点会被轮询，不能让每次请求都去探测
     * 8188（ComfyUI 没跑时每次都要等超时）。
     */
    if (sub === '/capabilities' && (method === 'GET' || method === 'HEAD')) {
      return sendJson(res, 200, await capabilities())
    }
    // ---- OpenAI 兼容端点：给 medit 的「音乐生成助理」用 ----
    //
    // medit 的助手只认 OpenAI 协议，而 DSH 的模型不在标准 HTTP 端点后面。
    // 这两条路由把协议翻译过去，让助手直接用 DSH 已配好的模型。
    if (config.exposeLlmEndpoint) {
      if ((sub === '/llm/v1/models' || sub === '/llm/models') && (method === 'GET' || method === 'HEAD')) {
        const target = await resolveAssistantModel()
        if (!target.ok) return sendJson(res, 503, { error: { message: target.message, type: 'no_model' } })
        return listModels({ llm: optionalService('llm'), provider: target.provider, model: target.model }, res)
      }
      if ((sub === '/llm/v1/chat/completions' || sub === '/llm/chat/completions') && method === 'POST') {
        const target = await resolveAssistantModel()
        if (!target.ok) {
          return sendJson(res, 503, { error: { message: target.message, type: 'no_model' } })
        }
        let body
        try {
          body = await readJsonBody(req)
        } catch (err) {
          return sendJson(res, 400, { error: { message: errText(err), type: 'invalid_request_error' } })
        }
        return chatCompletions({ llm: optionalService('llm'), provider: target.provider, model: target.model }, body, res)
      }
    }
    if (sub === '/stop' && method === 'POST') {
      const stopped = stop()
      const body = await status()
      return sendJson(res, 200, { ...body, stopped })
    }
    return sendJson(res, 404, { ok: false, message: `unknown endpoint: ${sub}` })
  }

  /** 最外层兜底：任何漏出来的异常都变成 JSON，绝不冒到 DSH 进程 */
  function handler(req, res) {
    Promise.resolve()
      .then(() => handle(req, res))
      .catch((err) => {
        console.warn('[dsh-medit] request failed:', errText(err))
        sendJson(res, 200, { ok: false, message: errText(err) })
      })
  }

  if (!ctx?.webServer || typeof ctx.webServer.register !== 'function') {
    console.warn('[dsh-medit] webServer service unavailable; /medit/api not registered')
    return
  }

  // MEDIT_HOME 必须在起进程前就存在，否则 medit 自己 mkdir 也可能失败。
  // 留空 = 用户没配，跳过（childEnv 里也不会设这个变量，medit 用自己的默认值）。
  if (config.meditHome) {
    try {
      mkdirSync(config.meditHome, { recursive: true })
    } catch (err) {
      console.warn('[dsh-medit] could not create meditHome:', errText(err))
    }
  }

  ctx.effect(() => {
    const dispose = ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler })
    return () => {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (err) {
        console.warn('[dsh-medit] failed to remove route:', errText(err))
      }
      // 卸载插件不能留下一个还在跑的编辑器进程
      stop()
    }
  }, 'dsh-medit: routes /medit/api')

  if (config.autoStart) {
    // 不阻塞 apply：启动失败只记录，交给 UI 显示
    start().catch((err) => logLine(`autoStart failed: ${errText(err)}`))
  }
}

