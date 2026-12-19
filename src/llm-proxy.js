/**
 * 把 DSH 的模型服务包装成一个 OpenAI 兼容的 HTTP 端点。
 *
 * 为什么需要它：medit 的「音乐生成助理」自带一套 provider 目录（Anthropic /
 * OpenAI / Gemini / Ollama …），每个都要用户自己填 key 或地址。用户要的是
 * "用 DSH 里已经配好的模型"，而 DSH 的 provider（比如 workbuddy）不是标准
 * OpenAI HTTP 端点——它有自家登录流程和 adapter，medit 直连不了。
 *
 * 所以这里在 Host 侧开一条本地路由，把 OpenAI 的 /chat/completions 协议
 * 翻译成 ctx.llm.stream()。medit 那边只需要把助手配成 "Other (OpenAI
 * compatible)"，地址填这条路由，key 填任意非空字符串。
 *
 * 协议映射：
 *   OpenAI 请求 → GenerateOptions：
 *     messages[].role/content  → messages[]（system 也留在 messages 里）
 *     tools[].function         → 忽略（medit 的助手工具是它自己的循环，见下）
 *   ctx.llm.stream() 的 chunk → OpenAI SSE：
 *     text-delta      → choices[0].delta.content
 *     tool-call-delta → choices[0].delta.tool_calls[]（medit 靠它组装工具调用）
 *     finish          → choices[0].finish_reason + [DONE]
 *
 * 关于工具：medit 的 run_openai 会把 tools 发过来、并解析返回的 tool_calls
 * 自己执行。DSH 的 llm.stream 是"纯模型调用"，不会替我们跑工具——正好，
 * 把 tool 定义原样转给模型、把 tool_calls 原样转回去，语义是对的。
 * 但 GenerateOptions 的 tools 形状与 OpenAI 不同，需要转换；模型若不支持
 * 工具调用（比如某些小模型），medit 那边会自然退化成纯文本对话。
 */

/** 把 OpenAI 的 tools[] 转成 DSH GenerateOptions 认的工具声明 */
function toDshTools(openaiTools) {
  if (!Array.isArray(openaiTools) || openaiTools.length === 0) return undefined
  const out = []
  for (const t of openaiTools) {
    const fn = t && t.function
    if (!fn || typeof fn.name !== 'string') continue
    out.push({
      name: fn.name,
      description: typeof fn.description === 'string' ? fn.description : '',
      // OpenAI 的 parameters 已经是 JSON Schema，DSH 侧同样接受 JSON Schema
      parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} },
    })
  }
  return out.length ? out : undefined
}

/**
 * 把 OpenAI 的 messages[] 转成 DSH 的 Message 形状。
 *
 * DSH 的 message content 是 block 数组：{ type: 'text', text }。
 * OpenAI 里 content 可能是字符串，也可能是 [{type:'text'|'image_url', ...}]。
 * 图片（data URL）在这里被丢弃并记一条提示——DSH 的图片要经过 attachment
 * 服务，不能直接从 base64 塞进去。medit 的助手在选模型时会带参考图，
 * 丢图会让它看不到参考，但对话仍能继续（比整轮失败好）。
 *
 * **工具对话必须完整保留**。medit 的每次聊天是一个多轮循环：
 *   第一轮模型返回 tool_calls → medit 执行 → 第二轮把
 *   「assistant(带 tool_calls) + tool(结果)」放进 history 再请求。
 * 如果这里把 role:"tool" 丢掉、或不保留 assistant 的 tool_calls，
 * 模型第二轮就看不到工具结果，只能回一个空答复——
 * 表现就是「聊天框里 AI 什么都不做」。这是踩过的坑。
 *
 * DSH 的 Message 形状（读 @deepseek-ai/dsh-llm 源码得到）：
 *   system:    { role:'system',    content:[{type:'text',text}], source:{kind:'system-prompt'} }
 *   user:      { role:'user',      content:[...],                source:{kind:'user'} }
 *   assistant: { role:'assistant', content:[{type:'tool-call', id, name, arguments}], source:{kind:'model', provider, model} }
 *   tool:      { role:'tool',      content:[...], toolCallId, isError, source:{kind:'tool', callId} }
 * 每条还要一个 id。
 */
function newId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 12)}`
}

/** 把 OpenAI 的 content（字符串 / 数组）翻译成 DSH 的 content 块数组 */
function toDshBlocks(content) {
  const blocks = []
  let dropped = 0
  if (typeof content === 'string') {
    if (content !== '') blocks.push({ type: 'text', text: content })
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'text' && typeof part.text === 'string') {
        blocks.push({ type: 'text', text: part.text })
      } else if (part.type === 'image_url') {
        dropped += 1
      }
    }
  }
  return { blocks, dropped }
}

/**
 * 把 OpenAI 的 messages 翻译成 DSH 的 Message。
 *
 * 导出是为了让测试能直接断言翻译结果（多轮工具对话是踩过的坑，
 * 不能只靠端到端碰运气）。
 */
export function toDshMessages(openaiMessages) {
  const messages = []
  let droppedImages = 0

  for (const m of openaiMessages || []) {
    if (!m || typeof m !== 'object') continue
    const role = m.role

    // ---- 工具结果：必须保留，否则模型的下一轮看不到自己调用的结果
    if (role === 'tool') {
      const { blocks } = toDshBlocks(m.content, m)
      if (blocks.length === 0) blocks.push({ type: 'text', text: '' })
      const callId = typeof m.tool_call_id === 'string' ? m.tool_call_id : ''
      messages.push({
        id: newId('tool'),
        role: 'tool',
        content: blocks,
        toolCallId: callId,
        isError: false,
        source: { kind: 'tool', callId },
      })
      continue
    }

    if (role !== 'system' && role !== 'user' && role !== 'assistant') continue

    const { blocks, dropped } = toDshBlocks(m.content, m)
    droppedImages += dropped

    // ---- assistant 带上 tool_calls：与下面的 tool 结果成对，模型才知道自己调了什么
    if (role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const fn = (tc && tc.function) || {}
        if (!fn.name) continue
        blocks.push({
          type: 'tool-call',
          id: tc.id || newId('call'),
          name: String(fn.name),
          // DSH 的 arguments 是 JSON 字符串；OpenAI 侧本来也是字符串
          arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {}),
        })
      }
    }

    if (blocks.length === 0) blocks.push({ type: 'text', text: '' })

    if (role === 'system') {
      messages.push({ id: newId('sys'), role: 'system', content: blocks, source: { kind: 'system-prompt' } })
    } else if (role === 'user') {
      messages.push({ id: newId('user'), role: 'user', content: blocks, source: { kind: 'user' } })
    } else {
      messages.push({
        id: newId('asst'),
        role: 'assistant',
        content: blocks,
        source: { kind: 'model', provider: '', model: '' },
      })
    }
  }

  return { messages, droppedImages }
}

/** 从 ctx.llm.stream() 的 chunk 里抽出要写回 OpenAI SSE 的部分 */
function chunkToOpenaiDelta(chunk) {
  if (!chunk || typeof chunk !== 'object') return null
  switch (chunk.type) {
    case 'text-delta':
      return chunk.text ? { content: chunk.text } : null
    case 'tool-call-delta': {
      // DSH 的增量形状：{ type:'tool-call-delta', index, id?, name?, argumentsDelta? }
      const tc = { index: chunk.index ?? 0 }
      if (chunk.id) tc.id = chunk.id
      const fn = {}
      if (chunk.name) fn.name = chunk.name
      if (chunk.argumentsDelta) fn.arguments = chunk.argumentsDelta
      if (Object.keys(fn).length) tc.function = fn
      return { tool_calls: [tc] }
    }
    default:
      return null
  }
}

/**
 * 从一个 chunk 里取 token 数。
 *
 * DSH 的 usage chunk 形状是 { type:'usage', usage:{ ... } }，字段名没有在公开
 * README 里写死，不同 adapter 可能给 inputTokens / input_tokens / promptTokens /
 * prompt_tokens 中的任意一种。这里先剥掉外面那层（调用方直接传 chunk.usage 时
 * 也能用），再挨个试字段名，取到就用，取不到算 0——medit 不显示 token 数，
 * 所以缺了不影响功能，但给对了更便于排查（也符合 OpenAI 协议的期望）。
 */
function readUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  // 调用方给的可能是整个 chunk（{ type:'usage', usage:{...} }），剥一层
  const fields = usage.usage && typeof usage.usage === 'object' ? usage.usage : usage
  const pick = (...names) => {
    for (const n of names) {
      const v = fields[n]
      if (typeof v === 'number' && Number.isFinite(v)) return v
    }
    return 0
  }
  const prompt = pick('inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens')
  const completion = pick('outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens')
  const total = pick('totalTokens', 'total_tokens') || prompt + completion
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total }
}

/** 把 DSH 的 finish 原因映射成 OpenAI 的 */
function finishReason(chunk) {
  const r = chunk && chunk.reason
  if (r === 'tool-calls' || r === 'tool_calls') return 'tool_calls'
  if (r === 'length' || r === 'max-tokens') return 'length'
  if (r === 'stop' || r === 'end') return 'stop'
  return 'stop'
}

/**
 * 处理一次 /chat/completions。
 *
 * @param {object} deps  { llm, model, provider }
 * @param {object} body  OpenAI 请求体
 * @param {import('node:http').ServerResponse} res
 */
export async function chatCompletions(deps, body, res) {
  const { llm, provider, model } = deps

  const wantsStream = body && body.stream === true
  const { messages, droppedImages } = toDshMessages(body && body.messages)
  const tools = toDshTools(body && body.tools)

  if (messages.length === 0) {
    writeJson(res, 400, { error: { message: 'messages must not be empty', type: 'invalid_request_error' } })
    return
  }

  const options = {
    provider,
    model,
    messages,
  }
  if (tools) options.tools = tools
  // 尊重调用方给的输出上限（medit 不传，就让它用模型默认）
  if (body && Number.isFinite(body.max_tokens) && body.max_tokens > 0) {
    options.maxTokens = Math.floor(body.max_tokens)
  }

  const id = 'chatcmpl-' + Math.random().toString(36).slice(2, 12)
  const created = Math.floor(Date.now() / 1000)

  let emittedText = false
  let usage = null
  let finish = 'stop'

  if (!wantsStream) {
    // 非流式：攒完再回一个完整 JSON
    let text = ''
    const toolCalls = []
    try {
      for await (const chunk of llm.stream(options)) {
        if (chunk.type === 'text-delta' && chunk.text) text += chunk.text
        else if (chunk.type === 'tool-call-delta') {
          const slot = (toolCalls[chunk.index ?? 0] ||= { id: '', name: '', arguments: '' })
          if (chunk.id) slot.id = chunk.id
          if (chunk.name) slot.name += chunk.name
          if (chunk.argumentsDelta) slot.arguments += chunk.argumentsDelta
        } else if (chunk.type === 'usage') usage = chunk
        else if (chunk.type === 'finish') finish = finishReason(chunk)
      }
    } catch (err) {
      writeJson(res, 502, { error: { message: errText(err), type: 'upstream_error' } })
      return
    }
    const message = { role: 'assistant', content: text || null }
    if (toolCalls.length) {
      message.tool_calls = toolCalls.map((tc, i) => ({
        id: tc.id || `call_${i}`,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments || '{}' },
      }))
      message.content = null
    }
    const usageOut = readUsage(usage)
    writeJson(res, 200, {
      id,
      object: 'chat.completion',
      created,
      model,
      choices: [{ index: 0, message, finish_reason: finish }],
      usage: usageOut || undefined,
    })
    return
  }

  // 流式：SSE
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })

  const send = (obj) => {
    if (res.writableEnded) return
    res.write('data: ' + JSON.stringify(obj) + '\n\n')
  }
  const sendDelta = (delta, finishReasonValue) => {
    send({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReasonValue || null }],
    })
  }

  // 先给一个 role 头，OpenAI 客户端习惯这样
  sendDelta({ role: 'assistant' })

  try {
    for await (const chunk of llm.stream(options)) {
      if (res.writableEnded) break
      if (chunk.type === 'text-delta' && chunk.text) {
        emittedText = true
        sendDelta({ content: chunk.text })
      } else if (chunk.type === 'tool-call-delta') {
        const delta = chunkToOpenaiDelta(chunk)
        if (delta) sendDelta(delta)
      } else if (chunk.type === 'usage') {
        usage = chunk
      } else if (chunk.type === 'finish') {
        finish = finishReason(chunk)
      }
    }
  } catch (err) {
    // 已经发了 200 和 SSE 头，只能在流里报错
    send({ error: { message: errText(err), type: 'upstream_error' } })
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n')
      res.end()
    }
    return
  }

  if (droppedImages > 0 && !emittedText) {
    // 只有图片、没有文本时给个说明，别让调用方拿到空回复
    sendDelta({ content: `(${droppedImages} reference image(s) could not be forwarded to this model)` })
  }
  sendDelta({}, finish)
  const usageOut = readUsage(usage)
  if (usageOut) {
    send({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [],
      usage: usageOut,
    })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

/** 列模型：OpenAI 的 GET /v1/models */
export async function listModels(deps, res) {
  const { llm, provider, model } = deps
  let models = []
  try {
    const list = await llm.listModels(provider)
    models = (list || []).map((m) => ({
      id: m.id || m.model || String(m),
      object: 'model',
      owned_by: provider,
    }))
  } catch {
    models = []
  }
  if (models.length === 0) models = [{ id: model, object: 'model', owned_by: provider }]
  writeJson(res, 200, { object: 'list', data: models })
}

function writeJson(res, status, payload) {
  if (res.writableEnded || res.headersSent) return
  let body
  try {
    body = JSON.stringify(payload)
  } catch {
    body = '{"error":{"message":"response could not be serialised"}}'
  }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function errText(err) {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  return String(err.message || err)
}
