/* eslint-disable */
/**
 * dsh-medit —— Client 半边
 *
 * DSH「动态 Client 模块」格式：最外层 window.__ModuleLoader__.load(...)，
 * factory 里只能 require('react')。纯 JS，无 JSX，无构建步骤。
 *
 * 两个注册点（与 dsh-physics-lab / doubao 同一套，已在本机验证）：
 *   - sidebar.panellist  → 左栏图标入口（id 必须和下面 main 的 key 一致）
 *   - main (keyed)       → 选中该入口时渲染的整页
 *
 * 可见文案全部走 Client locale 服务（register + bind），不靠 navigator.language
 * 猜语言，切换界面语言时能跟着变。
 *
 * 数据来自 Host 半边 index.js 的同源接口 /medit/api/*。
 */
window.__ModuleLoader__.load({
  id: 'dsh-medit',
  factory: (require) => {
    'use strict'

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const NS = 'medit'
    const PANEL_ID = 'medit'
    const API = '/medit/api'

    /** 轮询节奏：启动中盯紧一点，空闲时不必太频繁 */
    const POLL_STARTING_MS = 1200
    const POLL_IDLE_MS = 5000
    /** iframe 迟迟不 onLoad 就认为失败（medit 首次加载要拉前端包，给宽一点） */
    const IFRAME_TIMEOUT_MS = 25000

    // ---------------------------------------------------------------- 词典

    const en = {
      lang: 'en',
      'sidebar.label': 'medit music editor',
      'panel.title': 'medit music editor',
      'panel.subtitle': 'AI songwriting and DAW — chords, drums, bass, melody, vocals, mixing and mastering.',
      'state.loading': 'Reading editor status…',
      'state.running': 'Running',
      'state.stopped': 'Not started',
      'state.starting': 'Starting…',
      'state.unknown': 'Unknown',
      'state.managed': 'Started by this plugin',
      'state.external': 'Instance already running',
      'notInstalled.title': 'medit runtime not found',
      'notInstalled.hint': 'The Python environment named by the bundle’s pythonPath must have medit-mcp installed.',
      'start.button': 'Start editor',
      'start.hint': 'The first start loads the audio engine and can take a while.',
      'stop.button': 'Stop',
      'stop.externalOnly': 'This instance was not started by the plugin, so it is left alone.',
      'refresh.button': 'Refresh',
      'reload.button': 'Reload page',
      'retry.button': 'Try again',
      'recheck.button': 'Check again',
      'external.button': 'Open in a new tab',
      'iframe.title': 'The editor page failed to load',
      'iframe.hint': 'The server may have been interrupted while starting, or the port is taken. Retry, or open it in a new tab to confirm.',
      'doctor.title': 'Environment check',
      'doctor.version': 'Version',
      'doctor.tools': 'MCP tools',
      'doctor.home': 'Data directory',
      'doctor.hints': 'Hints',
      'doctor.idle': 'Run the check to inspect the Python environment.',
      'log.title': 'Startup log',
      'log.empty': '(no output)',
      'error.request': 'Request failed — is the plugin’s Host side loaded?',
      'error.timeout': 'Request timed out — the Host did not answer within 15 seconds.',
      'error.generic': 'Something went wrong.',
      'error.detail': 'Diagnostics',
      'retry.now': 'Retry',
      'connect.failed': 'Cannot reach the plugin host',
      'connect.hint': 'The panel could not read the editor state. The Host side may be unloaded, or the request was blocked. The raw error is below.',
      'error.noRoute': 'The Harness answered but has no /medit/api route — the plugin is not loaded in this Host yet. Restart DSH (Host code loads only at startup).',
      'assistant.label': 'Assistant model',
      'assistant.following': 'follows the Harness model',
      'assistant.unavailable': 'no model available',
      'assistant.apply': 'Use it in the editor',
      'assistant.applied': 'The editor assistant now uses this model.',
      'assistant.already': 'The editor assistant already uses this model.',
      'assistant.applyFailed': 'Could not switch the editor assistant',
      'assistant.needsEditor': 'Start the editor first, then switch.',
      'caps.title': 'Audio AI engines',
      'caps.ready': '{ready} of {total} available',
      'caps.loading': 'Checking what this machine can run…',
      'caps.modeSynth': 'Composing with the built-in synths. Audio generation needs an extra engine — expand Details for what is missing; other AI features such as stem separation may already work.',
      'caps.modeEngine': 'Audio generation is available and the assistant can use it.',
      'caps.showDetail': 'Details',
      'caps.hideDetail': 'Hide',
      'caps.recheck': 'Recheck',
      'caps.optIn': 'If you ever want AI audio generation, install one of these:',
      'stars.title': 'GitHub star history',
      'stars.live': 'Live · refreshes every 5 min',
      'stars.refresh': 'Refresh chart',
      'stars.error': 'The Star History chart could not be loaded. Check your connection or open it on Star History.',
      'stars.open': 'Open on Star History',
    }

    const zh = {
      lang: 'zh',
      'sidebar.label': 'medit 音乐编辑器',
      'panel.title': 'medit 音乐编辑器',
      'panel.subtitle': 'AI 编曲与 DAW —— 和弦、鼓、贝斯、旋律、人声、混音与母带。',
      'state.loading': '正在读取编辑器状态…',
      'state.running': '运行中',
      'state.stopped': '未启动',
      'state.starting': '启动中',
      'state.unknown': '未知',
      'state.managed': '由本插件启动',
      'state.external': '已在运行的实例',
      'notInstalled.title': '没有找到 medit 运行环境',
      'notInstalled.hint': 'bundle 的 pythonPath 指向的 Python 环境里需要安装 medit-mcp。',
      'start.button': '启动编辑器',
      'start.hint': '首次启动要加载音频引擎，可能需要十几秒。',
      'stop.button': '停止',
      'stop.externalOnly': '这个实例不是插件启动的，插件不会去动它。',
      'refresh.button': '刷新',
      'reload.button': '重新加载页面',
      'retry.button': '重试',
      'recheck.button': '重新检测',
      'external.button': '在新标签页打开',
      'iframe.title': '编辑器页面加载失败',
      'iframe.hint': '服务可能在启动中被中断，或端口被占用。可以重试，或在新标签页里打开确认。',
      'doctor.title': '环境自检',
      'doctor.version': '版本',
      'doctor.tools': '个 MCP 工具',
      'doctor.home': '数据目录',
      'doctor.hints': '提示',
      'doctor.idle': '运行自检可以查看 Python 环境的实际情况。',
      'log.title': '启动日志',
      'log.empty': '（无输出）',
      'error.request': '请求失败 —— 插件的 Host 半边可能没有加载。',
      'error.timeout': '请求超时 —— Host 没有在 15 秒内应答。',
      'error.generic': '出错了。',
      'error.detail': '诊断信息',
      'retry.now': '重试',
      'connect.failed': '连不上插件的 Host',
      'connect.hint': '面板读不到编辑器状态。Host 半边可能没有加载，或请求被拦了。原始错误在下面。',
      'error.noRoute': 'Harness 答话了，但没有 /medit/api 这条路由——插件在这个 Host 里还没加载。重启 DSH（Host 代码只在启动时加载）。',
      'assistant.label': '助理模型',
      'assistant.following': '跟随 Harness 当前模型',
      'assistant.unavailable': '没有可用模型',
      'assistant.apply': '让编辑器用它',
      'assistant.applied': '编辑器助理已改用这个模型。',
      'assistant.already': '编辑器助理本来就在用这个模型。',
      'assistant.applyFailed': '切换编辑器助理失败',
      'assistant.needsEditor': '先启动编辑器，再切换。',
      'caps.title': '音频 AI 引擎',
      'caps.ready': '{ready}/{total} 可用',
      'caps.loading': '正在检查这台机器能跑什么…',
      'caps.modeSynth': '用内置合成器作曲。音频生成需要额外引擎——展开「详情」看缺什么；分轨等其它 AI 功能可能已经可用。',
      'caps.modeEngine': '音频生成可用，助理可以直接用它。',
      'caps.showDetail': '详情',
      'caps.hideDetail': '收起',
      'caps.recheck': '重新检查',
      'caps.optIn': '以后想用 AI 生成音频的话，从这里挑一个装：',
      'stars.title': 'GitHub Star 历史',
      'stars.live': '实时 · 每 5 分钟刷新',
      'stars.refresh': '刷新图表',
      'stars.error': 'Star History 图表加载失败。请检查网络，或前往 Star History 查看。',
      'stars.open': '在 Star History 打开',
    }

    // ---------------------------------------------------------------- HTTP

    /**
     * Host 路由的基址候选，按优先级依次尝试。
     *
     * 同源相对路径必须排第一，而且是唯一正确的选择：
     *  - 桌面端页面 origin 是 dsh-app://app，Electron 的 protocol.handle 会把
     *    dsh-app://app/<path> 转发给 Host，并带上认证头。
     *  - Web 端页面 origin 就是 Host，相对路径直接同源。
     *  - 绝对地址不能用：Host 端口是随机的（port: 0），Web GUI 又是另一个
     *    origin，写死必然有一边不通。
     *
     * __DSH_TRANSPORT__.streamBaseUrl 只作备选（它是 WebSocket mux 的基址，
     * HTTP 用不上），固定端口 2351 只作最后的兜底。
     */
    function apiBaseCandidates() {
      const list = [API]
      const transport = typeof window !== 'undefined' ? window.__DSH_TRANSPORT__ : undefined
      if (transport && typeof transport.streamBaseUrl === 'string' && transport.streamBaseUrl) {
        list.push(transport.streamBaseUrl.replace(/\/+$/, '') + API)
      }
      list.push('http://127.0.0.1:2351' + API)
      return list
    }

    /**
     * 单次请求超时。
     * /status 在本机实测毫秒级（medit 自身的 /api/state 才要 1.5 秒），
     * 所以 6 秒足够判定"这个基址不通"，又不会让用户干等。
     */
    const REQUEST_TIMEOUT_MS = 6000

    /** 记住哪个基址能用，省掉每次重试 */
    let apiBase = ''

    /** 带超时的 fetch：AbortController 保证不会无限期挂着 */
    async function fetchWithTimeout(url, options) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      try {
        return await fetch(url, { ...options, signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
    }

    /**
     * 哪个基址真的到达了 Host。
     *
     * 关键区别：收到任何 HTTP 响应（哪怕 404）都说明这个基址是通的——Host 答话了，
     * 只是没有这条路由。这种情况不该再去试别的基址：换基址只会产生一堆跨源
     * CORS 报错（旧版就是这个毛病，日志里能看到
     * "Access to fetch at 'http://127.0.0.1:.../medit/api/...' from origin 'dsh-app://app'"），
     * 而且掩盖了真正的原因（插件没加载 → 路由不存在）。
     *
     * 只有**网络层失败**（连不上、超时、跨源被拦）才说明基址不对，才轮换下一个。
     */
    class HostAnswered extends Error {
      constructor(status, base) {
        super('HTTP ' + status)
        this.name = 'HostAnswered'
        this.status = status
        this.base = base
      }
    }

    /** 依次试候选基址；返回第一个成功的 JSON */
    async function callAnyBase(path, init) {
      const errors = []
      const base = apiBase || ''
      const candidates = base ? [base, ...apiBaseCandidates()] : apiBaseCandidates()
      for (const b of candidates) {
        let res
        try {
          res = await fetchWithTimeout(b + path, init)
        } catch (err) {
          // 网络层失败：基址可能不对，试下一个
          errors.push(b + ': ' + (err && err.message ? err.message : String(err)))
          continue
        }
        // 拿到响应了：基址就是它，成败都定在这里
        if (!res.ok) throw new HostAnswered(res.status, b)
        const data = await res.json()
        if (!data || typeof data !== 'object') throw new Error(b + ': response is not a JSON object')
        apiBase = b
        return data
      }
      throw new Error(errors.join(' | '))
    }

    /** GET JSON：非 2xx / 非对象一律 throw，交给调用方兜住 */
    async function apiGet(path) {
      return callAnyBase(path, {
        method: 'GET',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      })
    }

    async function apiPost(path, body) {
      return callAnyBase(path, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body || {}),
      })
    }

    /** 把任意异常翻成一句人话，绝不把 undefined 拼进界面 */
    function errText(err, tr) {
      if (err === undefined || err === null) return tr('error.generic')
      if (typeof err === 'string') return err
      if (err.name === 'AbortError') return tr('error.timeout')
      if (err.name === 'HostAnswered') {
        // Host 答话了但没有这条路由 —— 通常是插件还没加载（Host 是旧代码），
        // 或者插件被停用了。告诉用户去看日志，而不是让他反复刷新。
        return err.status === 404 ? tr('error.noRoute') : 'HTTP ' + err.status
      }
      if (err.name === 'TypeError') return tr('error.request')
      return String(err.message || err)
    }

    // ---------------------------------------------------------------- 小部件

    function Dot({ tone }) {
      const colour =
        tone === 'ok'
          ? 'var(--dsw-alias-state-success-primary)'
          : tone === 'error'
            ? 'var(--dsw-alias-state-error-primary)'
            : tone === 'busy'
              ? 'var(--dsw-alias-label-secondary)'
              : 'var(--dsw-alias-border-l2)'
      return h('span', {
        className: 'medit-dot' + (tone === 'busy' ? ' is-busy' : ''),
        style: { background: colour },
        'aria-hidden': true,
      })
    }

    function Btn({ variant = 'default', onClick, disabled, title, ariaLabel, children }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'medit-btn medit-btn-' + variant,
          onClick,
          disabled: !!disabled,
          title,
          'aria-label': ariaLabel,
        },
        children
      )
    }

    /** 居中的单一信息块：加载中 / 未安装 / 出错都用它，保证视觉一致 */
    function Notice({ title, hint, detail, spinner, compact, children }) {
      return h(
        'div',
        { className: 'medit-notice' + (compact ? ' is-compact' : '') },
        spinner ? h('div', { className: 'medit-spinner', 'aria-hidden': true }) : null,
        h('h2', { className: 'medit-notice-title' }, title),
        hint ? h('p', { className: 'medit-notice-hint' }, hint) : null,
        detail ? h('pre', { className: 'medit-pre' }, detail) : null,
        children ? h('div', { className: 'medit-notice-actions' }, children) : null
      )
    }

    function StatusStrip({ status, busy, onStart, onStop, onReload, onRefresh, tr }) {
      const isStarting = busy || status.starting
      const tone = status.running ? 'ok' : isStarting ? 'busy' : 'idle'
      const stateText = isStarting
        ? tr('state.starting')
        : status.running
          ? tr('state.running')
          : status.installed
            ? tr('state.stopped')
            : tr('state.unknown')
      const originNote = status.running ? (status.managed ? tr('state.managed') : tr('state.external')) : ''

      return h(
        'div',
        { className: 'medit-strip' },
        h(
          'div',
          { className: 'medit-strip-main' },
          h(Dot, { tone }),
          h('span', { className: 'medit-strip-state', role: 'status', 'aria-live': 'polite' }, stateText),
          status.running && status.url
            ? h(
                'a',
                {
                  className: 'medit-strip-url',
                  href: status.url,
                  target: '_blank',
                  rel: 'noreferrer noopener',
                  title: tr('external.button'),
                },
                status.url
              )
            : null,
          status.meditVersion
            ? h('span', { className: 'medit-chip' }, 'v' + status.meditVersion)
            : null,
          status.running && status.port
            ? h('span', { className: 'medit-chip' }, ':' + status.port)
            : null,
          originNote ? h('span', { className: 'medit-chip' }, originNote) : null
        ),
        h(
          'div',
          { className: 'medit-strip-actions' },
          status.running
            ? h(Btn, { onClick: onReload, disabled: busy, title: tr('reload.button') }, tr('reload.button'))
            : null,
          status.running
            ? h(
                Btn,
                {
                  variant: 'danger',
                  onClick: onStop,
                  disabled: busy || !status.managed,
                  title: status.managed ? tr('stop.button') : tr('stop.externalOnly'),
                },
                tr('stop.button')
              )
            : null,
          !status.running
            ? h(
                Btn,
                { variant: 'primary', onClick: onStart, disabled: busy || !status.installed },
                tr('start.button')
              )
            : null,
          h(Btn, { onClick: onRefresh, disabled: busy, title: tr('refresh.button') }, tr('refresh.button'))
        )
      )
    }

    /**
     * 助理模型卡片。
     *
     * medit 自带一套 provider 目录（Anthropic / OpenAI / Ollama…），每个都要
     * 用户自己填 key。这张卡把它换成 DSH 已经配好的模型：显示当前用的是哪个，
     * 并提供一键让编辑器助理切过去（Host 侧会调 medit 的 /api/llm 写入配置）。
     */
    function AssistantCard({ status, tr, onApply, applying, applyResult }) {
      const a = status && status.assistant ? status.assistant : null
      const available = !!(a && a.available)
      const name = available ? `${a.provider} / ${a.model}` : tr('assistant.unavailable')

      return h(
        'div',
        { className: 'medit-assistant' },
        h(
          'div',
          { className: 'medit-assistant-main' },
          h('span', { className: 'medit-assistant-label' }, tr('assistant.label')),
          h('span', { className: 'medit-assistant-model', title: name }, name),
          a && a.provider && !status.assistant.configuredModel
            ? h('span', { className: 'medit-chip' }, tr('assistant.following'))
            : null
        ),
        h(
          'div',
          { className: 'medit-assistant-actions' },
          applyResult
            ? h(
                'span',
                {
                  className: 'medit-assistant-note' + (applyResult.ok ? ' is-ok' : ' is-error'),
                  role: 'status',
                },
                applyResult.text
              )
            : null,
          available && status.running
            ? h(Btn, { onClick: onApply, disabled: applying }, applying ? '…' : tr('assistant.apply'))
            : null,
          available && !status.running
            ? h('span', { className: 'medit-assistant-note' }, tr('assistant.needsEditor'))
            : null
        )
      )
    }

    /**
     * 音频 AI 引擎清单。
     *
     * 为什么要有它：medit 的 generate_song / generate_audio 在没有引擎时抛
     * "no AI engine available: ComfyUI is not running at ..." —— 那是给开发者
     * 看的技术错误，用户看到只会以为"后端坏了"。
     *
     * 但这里不该把它做成"缺了什么"的告警：没有生成引擎完全可以正常作曲，
     * medit 的内置合成器（synth / FM / 拨弦 / 鼓组 / 采样器）是纯软件合成，
     * 不依赖 AI。所以默认折叠、只显示一行当前模式；想看细节再展开。
     */
    function CapabilitiesCard({ tr }) {
      const [caps, setCaps] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [expanded, setExpanded] = useState(false)

      const run = useCallback(() => {
        setBusy(true)
        setError('')
        apiGet('/capabilities')
          .then((data) => setCaps(data))
          .catch((err) => setError(errText(err, tr)))
          .finally(() => setBusy(false))
      }, [tr])

      // 首次挂载就查一次：用户看到那个技术报错时，这里应该已经有答案了
      useEffect(() => {
        run()
      }, [run])

      if (error) {
        return h(
          'div',
          { className: 'medit-card' },
          h('h3', { className: 'medit-card-title' }, tr('caps.title')),
          h('p', { className: 'medit-err' }, error),
          h(Btn, { onClick: run, disabled: busy }, tr('caps.recheck'))
        )
      }

      if (!caps) {
        return h(
          'div',
          { className: 'medit-card' },
          h('h3', { className: 'medit-card-title' }, tr('caps.title')),
          h('p', { className: 'medit-muted' }, tr('caps.loading'))
        )
      }

      const items = caps.items || []
      const readyText = tr('caps.ready').replace('{ready}', String(caps.ready || 0)).replace('{total}', String(caps.total || 0))
      // 一行说清"现在靠什么出声"
      const modeText = caps.noEngine ? tr('caps.modeSynth') : tr('caps.modeEngine')

      return h(
        'div',
        { className: 'medit-card' },
        h(
          'div',
          { className: 'medit-card-head' },
          h(
            'div',
            { className: 'medit-caps-title-row' },
            h('h3', { className: 'medit-card-title' }, tr('caps.title')),
            h('span', { className: 'medit-chip' }, readyText)
          ),
          h(
            'div',
            { className: 'medit-caps-head-actions' },
            h(Btn, { onClick: run, disabled: busy }, busy ? '…' : tr('caps.recheck')),
            h(
              'button',
              {
                type: 'button',
                className: 'medit-linkbtn',
                onClick: () => setExpanded((v) => !v),
                'aria-expanded': expanded,
              },
              expanded ? tr('caps.hideDetail') : tr('caps.showDetail')
            )
          )
        ),
        // 折叠时只有这一行：说明现在靠内置合成器，不是故障
        h('p', { className: 'medit-caps-mode' }, modeText),
        expanded
          ? h(
              React.Fragment,
              null,
              h(
                'ul',
                { className: 'medit-caps-list' },
                items.map((item) =>
                  h(
                    'li',
                    { key: item.id, className: 'medit-caps-item' + (item.ok ? ' is-ok' : '') },
                    h(Dot, { tone: item.ok ? 'ok' : 'idle' }),
                    h('span', { className: 'medit-caps-name' }, item.id),
                    h('span', { className: 'medit-caps-label' }, item.label)
                  )
                )
              ),
              // 只有展开时才谈"缺什么"，而且语气是"想用生成功能的话"
              h(
                'p',
                { className: 'medit-caps-foot-note' },
                caps.noEngine ? tr('caps.optIn') : ''
              ),
              h(
                'ul',
                { className: 'medit-caps-hints' },
                items
                  .filter((i) => !i.ok && i.hint)
                  .map((i) => h('li', { key: i.id }, h('strong', null, i.id + '：'), i.hint))
              )
            )
          : null
      )
    }

    /** 环境自检：真的去 import 一次 medit，比"解释器存在"可靠得多 */
    function DoctorCard({ tr }) {
      const [doctor, setDoctor] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const run = useCallback(() => {
        setBusy(true)
        setError('')
        apiGet('/doctor')
          .then((data) => setDoctor(data))
          .catch((err) => setError(errText(err, tr)))
          .finally(() => setBusy(false))
      }, [tr])

      return h(
        'div',
        { className: 'medit-card' },
        h(
          'div',
          { className: 'medit-card-head' },
          h('h3', { className: 'medit-card-title' }, tr('doctor.title')),
          h(Btn, { onClick: run, disabled: busy }, busy ? '…' : tr('recheck.button'))
        ),
        error ? h('p', { className: 'medit-err' }, error) : null,
        doctor
          ? h(
              'dl',
              { className: 'medit-kv' },
              h('dt', null, 'Python'),
              h('dd', { className: 'medit-mono' }, doctor.pythonPath || '—'),
              h('dt', null, tr('doctor.version')),
              h('dd', null, doctor.meditVersion || '—'),
              h('dt', null, tr('doctor.tools')),
              h('dd', null, doctor.tools ? String(doctor.tools) : '—'),
              doctor.meditHome
                ? h(
                    React.Fragment,
                    null,
                    h('dt', null, tr('doctor.home')),
                    h('dd', { className: 'medit-mono' }, doctor.meditHome)
                  )
                : null,
              doctor.hints && doctor.hints.length
                ? h(
                    React.Fragment,
                    null,
                    h('dt', null, tr('doctor.hints')),
                    h(
                      'dd',
                      null,
                      h(
                        'ul',
                        { className: 'medit-hints' },
                        doctor.hints.map((hint, i) => h('li', { key: i }, hint))
                      )
                    )
                  )
                : null
            )
          : h('p', { className: 'medit-muted' }, busy ? tr('state.loading') : tr('doctor.idle'))
      )
    }

    function StarHistoryCard({ tr }) {
      const [expanded, setExpanded] = useState(false)
      const [revision, setRevision] = useState(() => Date.now())
      const [imageFailed, setImageFailed] = useState(false)
      const refresh = useCallback(() => {
        setImageFailed(false)
        setRevision(Date.now())
      }, [])

      useEffect(() => {
        if (!expanded) return undefined
        const timer = setInterval(refresh, 5 * 60 * 1000)
        return () => clearInterval(timer)
      }, [expanded, refresh])

      const imageUrl =
        'https://api.star-history.com/svg?repos=8cheh/dsh-medit&type=Date&t=' + revision

      return h(
        'details',
        {
          className: 'medit-details',
          onToggle: (event) => setExpanded(event.currentTarget.open),
        },
        h(
          'summary',
          null,
          tr('stars.title'),
          ' ',
          h('span', { className: 'medit-chip' }, tr('stars.live'))
        ),
        h(
          'div',
          { className: 'medit-card medit-star-card' },
          h(
            'div',
            { className: 'medit-card-head' },
            h('a', {
              className: 'medit-link',
              href: 'https://star-history.com/#8cheh/dsh-medit&Date',
              target: '_blank',
              rel: 'noreferrer noopener',
            }, tr('stars.open')),
            h(Btn, { onClick: refresh }, tr('stars.refresh'))
          ),
          imageFailed
            ? h('p', { className: 'medit-err' }, tr('stars.error'))
            : h('img', {
                key: revision,
                className: 'medit-star-chart',
                src: imageUrl,
                alt: tr('stars.title'),
                loading: 'lazy',
                referrerPolicy: 'no-referrer',
                onError: () => setImageFailed(true),
              })
        )
      )
    }

    // ---------------------------------------------------------------- 主面板

    function MeditPanel(props) {
      // locale 服务把 t 作为 prop 注入；没有就用 key 兜底，绝不崩
      const tr = typeof props.t === 'function' ? props.t : (key) => key

      const [status, setStatus] = useState(null)
      const [error, setError] = useState('')
      const [errorDetail, setErrorDetail] = useState('')
      const [busy, setBusy] = useState(false)
      const [iframeKey, setIframeKey] = useState(0)
      const [iframeReady, setIframeReady] = useState(false)
      const [iframeFailed, setIframeFailed] = useState(false)
      /**
       * 有没有收到过第一次应答。
       *
       * 之前用 `!status` 判断"还在加载"，这有个致命问题：只要 load() 里
       * 任何一步抛异常（比如引用了一个没定义的变量），setStatus 就永远不会
       * 执行，status 永远是 null，界面就永远停在"加载中"——而且异常会变成
       * 未处理的 Promise rejection，错误分支也进不去，用户看到的只有转圈。
       * 用一个独立的 loaded 标志，请求一旦有结论（成功或失败）就一定会翻，
       * 界面不可能再无声地卡住。
       */
      const [loaded, setLoaded] = useState(false)
      const [applying, setApplying] = useState(false)
      const [applyResult, setApplyResult] = useState(null)

      /**
       * 拉一次状态；失败不抛，写进 error 让界面显示。
       *
       * 每一步 setState 各自包一层 try/catch：即便其中一步抛了（比如某个
       * setter 引用有误），后面的步骤仍然会执行，界面依然能走到"失败"分支，
       * 而不是无声地卡在加载中。
       */
      const load = useCallback(async () => {
        let data = null
        let failure = null
        try {
          data = await apiGet('/status')
        } catch (err) {
          failure = err
        }

        // 先落"已应答"，这样界面一定会离开加载态
        try {
          setLoaded(true)
        } catch {
          /* 忽略：下面还要更新别的状态 */
        }

        if (failure) {
          try {
            setError(errText(failure, tr))
          } catch {
            /* 忽略 */
          }
          try {
            // 原始信息比人话更有用：它说明是超时、HTTP 状态还是连接被拒
            setErrorDetail(failure && failure.message ? String(failure.message) : '')
          } catch {
            /* 忽略 */
          }
          return null
        }

        try {
          setStatus(data)
        } catch {
          /* 忽略 */
        }
        try {
          setError('')
        } catch {
          /* 忽略 */
        }
        try {
          setErrorDetail('')
        } catch {
          /* 忽略 */
        }
        return data
      }, [tr])

      // 首次进入
      useEffect(() => {
        load()
      }, [load])

      // 轮询：只在"启动中"或"还没拿到状态"时高频，其余低频。
      // alive 是这个 effect 局部的：effect 重建时新的一份为 true，
      // 旧的在途请求回来后不会污染新状态。
      const starting = Boolean(busy || (status && status.starting))
      useEffect(() => {
        let alive = true
        const period = starting ? POLL_STARTING_MS : POLL_IDLE_MS
        const timer = setInterval(() => {
          if (!alive) return
          load()
        }, period)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [starting, load])

      // iframe 就绪/失败状态跟随 url 变化重置
      const url = status && status.running ? status.url : ''
      useEffect(() => {
        setIframeReady(false)
        setIframeFailed(false)
        setIframeKey((k) => k + 1)
      }, [url])

      // iframe 加载看门狗：跨域 iframe 拿不到 onError，只能靠超时
      useEffect(() => {
        if (!url || iframeReady) return undefined
        let alive = true
        const timer = setTimeout(() => {
          if (alive && !iframeReady) setIframeFailed(true)
        }, IFRAME_TIMEOUT_MS)
        return () => {
          alive = false
          clearTimeout(timer)
        }
      }, [url, iframeReady, iframeKey])

      const start = useCallback(async () => {
        setBusy(true)
        setError('')
        try {
          const data = await apiPost('/start', {})
          setStatus(data)
          if (data && !data.running) setError(data.lastError || tr('error.generic'))
        } catch (err) {
          setError(errText(err, tr))
        } finally {
          setBusy(false)
        }
      }, [tr])

      const stop = useCallback(async () => {
        setBusy(true)
        try {
          const data = await apiPost('/stop', {})
          setStatus(data)
        } catch (err) {
          setError(errText(err, tr))
        } finally {
          setBusy(false)
        }
      }, [tr])

      const reloadIframe = useCallback(() => {
        setIframeFailed(false)
        setIframeReady(false)
        setIframeKey((k) => k + 1)
      }, [])

      /**
       * 让编辑器助理改用 DSH 当前模型。
       *
       * Host 侧会调 medit 自己的 /api/llm 写入配置（provider=custom，
       * 地址指向插件的 OpenAI 兼容端点）。这里只负责发请求和报结果。
       */
      const applyAssistant = useCallback(async () => {
        setApplying(true)
        setApplyResult(null)
        try {
          const data = await apiPost('/assistant/apply', {})
          if (data && data.ok) {
            setApplyResult({
              ok: true,
              text: data.alreadyConfigured ? tr('assistant.already') : tr('assistant.applied'),
            })
          } else {
            setApplyResult({ ok: false, text: (data && data.message) || tr('assistant.applyFailed') })
          }
        } catch (err) {
          setApplyResult({ ok: false, text: errText(err, tr) })
        } finally {
          setApplying(false)
        }
      }, [tr])

      // ---- 还没收到第一次应答
      if (!loaded) {
        return h(
          'div',
          { className: 'medit-root' },
          h('style', { key: 'medit-css' }, CSS),
          h(Notice, { title: tr('panel.title'), hint: tr('state.loading'), spinner: true })
        )
      }

      // ---- 请求失败：显示原因和重试，而不是继续转圈
      if (error && !status) {
        return h(
          'div',
          { className: 'medit-root' },
          h('style', { key: 'medit-css' }, CSS),
          h(
            Notice,
            {
              title: tr('connect.failed'),
              hint: tr('connect.hint'),
              detail: errorDetail || error,
            },
            h(Btn, { variant: 'primary', onClick: load }, tr('retry.now'))
          )
        )
      }

      // ---- 还没拿到状态但请求已成功（理论上不会发生，兜底）
      if (!status) {
        return h(
          'div',
          { className: 'medit-root' },
          h('style', { key: 'medit-css' }, CSS),
          h(
            Notice,
            { title: tr('connect.failed'), hint: tr('connect.hint'), detail: error },
            h(Btn, { variant: 'primary', onClick: load }, tr('retry.now'))
          )
        )
      }

      // ---- 未安装
      if (!status.installed) {
        return h(
          'div',
          { className: 'medit-root' },
          h('style', { key: 'medit-css' }, CSS),
          h(Notice, { title: tr('notInstalled.title'), hint: tr('notInstalled.hint'), detail: status.pythonPath || '' },
            h(Btn, { onClick: load }, tr('recheck.button'))
          ),
          h(DoctorCard, { tr }),
          h(StarHistoryCard, { tr })
        )
      }

      const showStoppedNotice = !status.running && !starting

      return h(
        'div',
        { className: 'medit-root' },
        h('style', { key: 'medit-css' }, CSS),
        h(
          'header',
          { className: 'medit-head' },
          h(
            'div',
            { className: 'medit-head-text' },
            h(
              'div',
              { className: 'medit-title-row' },
              h('h1', { className: 'medit-title' }, tr('panel.title')),
              h(MeditGlyph, { size: 18, active: true })
            ),
            h('p', { className: 'medit-subtitle' }, tr('panel.subtitle'))
          ),
          h(StatusStrip, { status, busy, onStart: start, onStop: stop, onReload: reloadIframe, onRefresh: load, tr })
        ),
        error
          ? h(
              'div',
              { className: 'medit-banner', role: 'alert' },
              h('span', { className: 'medit-banner-text' }, error),
              errorDetail ? h('code', { className: 'medit-banner-detail' }, errorDetail) : null
            )
          : null,
        showStoppedNotice
          ? h(
              Notice,
              { title: tr('state.stopped'), hint: tr('start.hint'), compact: true },
              h(Btn, { variant: 'primary', onClick: start }, tr('start.button')),
              h(
                'a',
                { className: 'medit-link', href: 'http://127.0.0.1:' + status.port, target: '_blank', rel: 'noreferrer noopener' },
                tr('external.button')
              )
            )
          : null,
        starting ? h(Notice, { title: tr('state.starting'), hint: tr('start.hint'), spinner: true, compact: true }) : null,
        // 助理模型：告诉用户编辑器的 AI 助理用的是 DSH 的哪个模型，并能一键切过去
        h(AssistantCard, { status, tr, onApply: applyAssistant, applying, applyResult }),
        // 音频 AI 引擎：本机哪些生成能力可用（对应 medit 那句 "no AI engine available"）
        h(CapabilitiesCard, { tr }),
        h(StarHistoryCard, { tr }),
        status.running
          ? h(
              'div',
              { className: 'medit-frame-wrap' },
              iframeFailed
                ? h(
                    Notice,
                    { title: tr('iframe.title'), hint: tr('iframe.hint'), detail: url },
                    h(Btn, { variant: 'primary', onClick: reloadIframe }, tr('retry.button')),
                    h(
                      'a',
                      { className: 'medit-link', href: url, target: '_blank', rel: 'noreferrer noopener' },
                      tr('external.button')
                    )
                  )
                : null,
              // iframe 还在加载时给个骨架，而不是一大块空白
              !iframeReady && !iframeFailed
                ? h(
                    'div',
                    { className: 'medit-skeleton', 'aria-hidden': true },
                    h('div', { className: 'medit-skeleton-bar' }),
                    h('div', { className: 'medit-skeleton-bar is-short' }),
                    h('div', { className: 'medit-skeleton-canvas' })
                  )
                : null,
              h('iframe', {
                key: 'medit-frame-' + iframeKey,
                className: 'medit-frame' + (iframeReady ? ' is-ready' : ''),
                src: url,
                title: tr('panel.title'),
                // medit 的编辑器要跑 WebAudio + WebSocket，这几项都必须给
                allow: 'autoplay; microphone; clipboard-read; clipboard-write; fullscreen',
                referrerPolicy: 'no-referrer',
                onLoad: () => {
                  setIframeReady(true)
                  setIframeFailed(false)
                },
                style: iframeFailed ? { display: 'none' } : undefined,
              })
            )
          : null,
        h(
          'details',
          { className: 'medit-details' },
          h('summary', null, tr('log.title')),
          h(
            'pre',
            { className: 'medit-pre' },
            status.log && status.log.length ? status.log.join('\n') : tr('log.empty')
          )
        ),
        // 自检卡默认折叠：正常使用时不需要它，别抢 DAW 的空间
        h(
          'details',
          { className: 'medit-details' },
          h('summary', null, tr('doctor.title')),
          h(DoctorCard, { tr })
        )
      )
    }

    // ---------------------------------------------------------------- 图标

    /** 左栏图标：音符 + 波形，用 currentColor 跟随主题 */
    function MeditGlyph(props) {
      const size = Number(props && props.size) || 16
      const active = !!(props && props.active)
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          focusable: false,
          style: { display: 'block', opacity: active ? 1 : 0.7 },
        },
        h('path', {
          d: 'M9 18V6.2l8-1.7v9.6',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 6.8, cy: 18.2, r: 2.3, fill: 'currentColor' }),
        h('circle', { cx: 14.8, cy: 16.4, r: 2.3, fill: 'currentColor' })
      )
    }

    // ---------------------------------------------------------------- 样式
    // 颜色一律走宿主主题 token（--dsw-alias-*），深浅色自动跟随；
    // 作为 React 元素渲染，随组件卸载自动移除，不污染 document。

    const CSS = `
.medit-root {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 18px 16px;
  box-sizing: border-box;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
/* 顶栏：标题与状态条并排，把垂直空间让给 DAW */
.medit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  flex: 0 0 auto;
}
.medit-head-text { min-width: 0; }
.medit-title-row { display: flex; align-items: center; gap: 8px; }
.medit-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.3; white-space: nowrap; }
.medit-subtitle {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.medit-strip {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 5px 8px 5px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.medit-strip-main { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 auto; }
.medit-strip-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.medit-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
.medit-dot.is-busy { animation: medit-pulse 1.2s ease-in-out infinite; }
@keyframes medit-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
.medit-strip-state { font-weight: 600; font-size: 12px; flex: 0 0 auto; }
.medit-strip-url {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; color: var(--dsw-alias-label-secondary); text-decoration: none;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.medit-strip-url:hover { text-decoration: underline; }
.medit-chip {
  font-size: 10.5px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px;
  padding: 0 7px; white-space: nowrap; flex: 0 0 auto;
}
.medit-btn {
  appearance: none; font: inherit; font-size: 11.5px; line-height: 1;
  padding: 6px 10px; border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  cursor: pointer; white-space: nowrap;
}
.medit-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-overlay); }
.medit-btn:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 2px; }
.medit-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.medit-btn-primary {
  border-color: transparent; background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-layer-1); font-weight: 600;
}
.medit-btn-primary:hover:not(:disabled) { opacity: 0.88; background: var(--dsw-alias-label-primary); }
.medit-btn-danger { color: var(--dsw-alias-state-error-primary); }
.medit-banner {
  display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;
  padding: 7px 11px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px; flex: 0 0 auto;
}
.medit-banner-text { font-weight: 600; }
.medit-banner-detail {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; opacity: 0.85; word-break: break-word; flex: 1 1 100%;
}
.medit-notice {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; padding: 32px 24px; text-align: center;
  border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
  flex: 0 0 auto;
}
.medit-notice.is-compact { padding: 18px 20px; gap: 8px; }
.medit-notice-title { margin: 0; font-size: 14px; font-weight: 600; }
.medit-notice-hint {
  margin: 0; max-width: 60ch; font-size: 12px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}
.medit-notice-actions {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  justify-content: center; margin-top: 4px;
}
.medit-spinner {
  width: 20px; height: 20px; border-radius: 50%;
  border: 2px solid var(--dsw-alias-border-l2);
  border-top-color: var(--dsw-alias-label-primary);
  animation: medit-spin 0.8s linear infinite;
}
@keyframes medit-spin { to { transform: rotate(360deg); } }
.medit-link { font-size: 12px; color: var(--dsw-alias-label-secondary); text-decoration: underline; }
.medit-link:hover { color: var(--dsw-alias-label-primary); }
.medit-frame-wrap {
  flex: 1 1 auto; min-height: 240px;
  display: flex; flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1);
  position: relative;
}
.medit-frame {
  flex: 1 1 auto; min-height: 0; width: 100%;
  border: 0; display: block; background: var(--dsw-alias-bg-layer-1);
  opacity: 0; transition: opacity 0.2s ease;
}
.medit-frame.is-ready { opacity: 1; }
/* iframe 加载期间的骨架，避免一大块空白让人以为卡死 */
.medit-skeleton {
  position: absolute; inset: 0;
  display: flex; flex-direction: column; gap: 10px; padding: 16px;
  background: var(--dsw-alias-bg-layer-1);
}
.medit-skeleton-bar {
  height: 12px; border-radius: 6px; width: 40%;
  background: var(--dsw-alias-bg-overlay);
  animation: medit-shimmer 1.4s ease-in-out infinite;
}
.medit-skeleton-bar.is-short { width: 22%; animation-delay: 0.12s; }
.medit-skeleton-canvas {
  flex: 1 1 auto; border-radius: 8px;
  background: var(--dsw-alias-bg-overlay);
  animation: medit-shimmer 1.4s ease-in-out infinite 0.24s;
}
@keyframes medit-shimmer { 0%, 100% { opacity: 0.5; } 50% { opacity: 0.9; } }
.medit-card {
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); padding: 12px 14px;
  flex: 0 0 auto;
}
/* 放进 <details> 里的自检卡不再自带边框，避免和折叠区重复 */
.medit-details .medit-card {
  border: 0; background: transparent; padding: 8px 0 0; border-radius: 0;
}
.medit-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.medit-card-title { margin: 0; font-size: 13px; font-weight: 600; }
.medit-kv {
  display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px;
  margin: 10px 0 0; font-size: 12px;
}
.medit-kv dt { color: var(--dsw-alias-label-secondary); }
.medit-kv dd { margin: 0; word-break: break-word; }
.medit-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; }
.medit-hints { margin: 0; padding-left: 16px; }
.medit-hints li { margin: 2px 0; }
.medit-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; margin: 8px 0 0; }
.medit-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; margin: 8px 0 0; }
.medit-pre {
  margin: 8px 0 0; padding: 8px 10px; max-height: 180px; overflow: auto;
  border-radius: 8px;
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l1);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
  color: var(--dsw-alias-label-secondary);
}
/* 助理模型条：显示编辑器 AI 助理用的是哪个 DSH 模型 */
.medit-assistant {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; flex-wrap: wrap; flex: 0 0 auto;
  padding: 5px 8px 5px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.medit-assistant-main { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 auto; }
.medit-assistant-label { font-size: 11.5px; color: var(--dsw-alias-label-secondary); flex: 0 0 auto; }
.medit-assistant-model {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.medit-assistant-actions { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.medit-assistant-note { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.medit-assistant-note.is-ok { color: var(--dsw-alias-state-success-primary); }
.medit-assistant-note.is-error { color: var(--dsw-alias-state-error-primary); }
/* 音频 AI 引擎清单：默认只显示一行"现在靠什么出声"，不喧哗 */
.medit-caps-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.medit-caps-head-actions { display: flex; align-items: center; gap: 10px; }
.medit-caps-mode {
  margin: 6px 0 0;
  font-size: 11.5px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}
.medit-caps-list {
  list-style: none; margin: 10px 0 0; padding: 0;
  display: flex; flex-direction: column; gap: 3px;
}
.medit-caps-item {
  display: flex; align-items: center; gap: 8px;
  font-size: 11.5px; line-height: 1.7;
}
.medit-caps-name {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; min-width: 110px;
  color: var(--dsw-alias-label-secondary);
}
.medit-caps-label { color: var(--dsw-alias-label-secondary); }
.medit-caps-item.is-ok .medit-caps-label { color: var(--dsw-alias-label-primary); }
.medit-caps-foot-note {
  margin: 10px 0 0;
  font-size: 11px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}
.medit-linkbtn {
  appearance: none; font: inherit; font-size: 11.5px;
  padding: 0; border: 0; background: transparent;
  color: var(--dsw-alias-label-secondary);
  text-decoration: underline; cursor: pointer;
}
.medit-linkbtn:hover { color: var(--dsw-alias-label-primary); }
.medit-linkbtn:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 2px; }
.medit-caps-hints {
  margin: 8px 0 0; padding-left: 16px;
  font-size: 11px; line-height: 1.7;
  color: var(--dsw-alias-label-secondary);
}
.medit-caps-hints li { margin: 3px 0; word-break: break-word; }
.medit-caps-hints strong { color: var(--dsw-alias-label-primary); }
.medit-details {
  border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px;
  font-size: 11.5px; flex: 0 0 auto;
}.medit-details summary { cursor: pointer; color: var(--dsw-alias-label-secondary); user-select: none; }
.medit-details summary:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 2px; }
.medit-star-chart {
  display: block; width: 100%; max-height: 260px; min-height: 120px;
  object-fit: contain; margin-top: 8px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
@media (max-width: 720px) {
  .medit-head { gap: 8px; }
  .medit-subtitle { display: none; }
}
`

    // ---------------------------------------------------------------- 注册

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-medit: dictionaries')
        const t = ctx.locale.bind(NS)

        // 主面板：key 必须与侧栏 id 一致，侧栏按钮靠它切到本页
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => t('sidebar.label') },
            MeditGlyph
          )
        )
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, MeditPanel)
        )
      },
    }
  },
})
