/**
 * 验证 OpenAI 兼容端点的协议映射。
 *
 * 用一个假的 llm 服务（yield 我们控制的 chunk），跑真实的 chatCompletions()，
 * 然后按 OpenAI 协议解析它写出的 SSE —— 确认 medit 那边能看懂。
 *
 * 这个测试不依赖 DSH 进程，也不真的调模型，所以能稳定跑。
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
const SRC = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'src')
const { chatCompletions, listModels, toDshMessages } = await import(pathToFileURL(path.join(SRC, 'llm-proxy.js')).href)

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

/** 假的 res：收集写出的字节 */
function fakeRes() {
  const state = { status: 0, headers: null, body: '', ended: false }
  const res = {
    writableEnded: false,
    headersSent: false,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers
      res.headersSent = true
    },
    write(chunk) {
      state.body += chunk
      return true
    },
    end(chunk) {
      if (chunk) state.body += chunk
      res.writableEnded = true
      state.ended = true
    },
    on() {},
  }
  return { res, state }
}

/** 解析 SSE：把 data: 行拆出来，[DONE] 单独标记 */
function parseSse(body) {
  const events = []
  let done = false
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: ')) continue
    const payload = line.slice(6).trim()
    if (payload === '[DONE]') {
      done = true
      continue
    }
    try {
      events.push(JSON.parse(payload))
    } catch {
      events.push({ __unparsable: payload })
    }
  }
  return { events, done }
}

/** 造一个按脚本吐 chunk 的假 llm */
function scriptedLlm(chunks, record) {
  return {
    async *stream(options) {
      if (record) record.push(options)
      for (const c of chunks) yield c
    },
    async listModels() {
      return [{ id: 'test-model' }, { id: 'other-model' }]
    },
  }
}

const deps = (llm) => ({ llm, provider: 'test-provider', model: 'test-model' })

// ---- 1. 流式：文本增量
{
  const llm = scriptedLlm([
    { type: 'block-start', index: 0 },
    { type: 'text-delta', text: 'Hello' },
    { type: 'text-delta', text: ', world' },
    { type: 'block-end', index: 0 },
    { type: 'usage', inputTokens: 10, outputTokens: 3 },
    { type: 'finish', reason: 'stop' },
  ])
  const { res, state } = fakeRes()
  await chatCompletions(deps(llm), { model: 'x', messages: [{ role: 'user', content: 'hi' }], stream: true }, res)

  check('stream responds 200', state.status === 200, state.status)
  check('stream content-type is SSE', /text\/event-stream/.test(state.headers?.['content-type'] || ''), state.headers)

  const { events, done } = parseSse(state.body)
  check('stream ends with [DONE]', done === true, state.body.slice(-80))
  const text = events
    .map((e) => (e.choices && e.choices[0] && e.choices[0].delta ? e.choices[0].delta.content : '') || '')
    .join('')
  check('stream carries the full text', text === 'Hello, world', text)
  const roleEvent = events.find((e) => e.choices && e.choices[0] && e.choices[0].delta && e.choices[0].delta.role)
  check('stream opens with an assistant role delta', !!roleEvent, events.slice(0, 2))
  const finishEvent = events.find((e) => e.choices && e.choices[0] && e.choices[0].finish_reason)
  check('stream reports finish_reason', finishEvent?.choices?.[0]?.finish_reason === 'stop', finishEvent)
  const usageEvent = events.find((e) => e.usage)
  check('stream reports usage', usageEvent?.usage?.total_tokens === 13, usageEvent)
  check('every chunk has object=chat.completion.chunk', events.every((e) => e.object === 'chat.completion.chunk' || e.usage), events[0])
}

// ---- 1b. usage 的形状是 { type:'usage', usage:{...} }（DSH 真实 chunk）
// 之前的读取只认扁平字段，拿到真实 chunk 时永远算 0；这里锁住嵌套形状。
{
  const llm = scriptedLlm([
    { type: 'text-delta', text: 'ok' },
    { type: 'usage', usage: { inputTokens: 120, outputTokens: 45 } },
    { type: 'finish', reason: 'stop' },
  ])
  const { res, state } = fakeRes()
  await chatCompletions(deps(llm), { messages: [{ role: 'user', content: 'hi' }], stream: true }, res)
  const { events } = parseSse(state.body)
  const usageEvent = events.find((e) => e.usage)
  check(
    'nested usage is read from chunk.usage',
    usageEvent?.usage?.prompt_tokens === 120 && usageEvent?.usage?.completion_tokens === 45 && usageEvent?.usage?.total_tokens === 165,
    usageEvent?.usage
  )
}

// ---- 2. 流式：工具调用增量（medit 靠这个组装工具调用）
{
  const llm = scriptedLlm([
    { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'add_chords', argumentsDelta: '{"prog' },
    { type: 'tool-call-delta', index: 0, argumentsDelta: 'ression":"Am F"}' },
    { type: 'finish', reason: 'tool-calls' },
  ])
  const { res, state } = fakeRes()
  await chatCompletions(deps(llm), { messages: [{ role: 'user', content: 'add chords' }], stream: true }, res)
  const { events } = parseSse(state.body)
  const deltas = events
    .map((e) => (e.choices && e.choices[0] && e.choices[0].delta ? e.choices[0].delta.tool_calls : null))
    .filter(Boolean)
  check('stream emits tool_calls deltas', deltas.length === 2, deltas)
  const first = deltas[0]?.[0]
  check('tool_call delta carries id', first?.id === 'call_1', first)
  check('tool_call delta carries function name', first?.function?.name === 'add_chords', first)
  const args = deltas.map((d) => (d[0] && d[0].function && d[0].function.arguments) || '').join('')
  check('tool_call arguments reassemble to valid JSON', (() => {
    try {
      return JSON.parse(args).progression === 'Am F'
    } catch {
      return false
    }
  })(), args)
  const finishEvent = events.find((e) => e.choices && e.choices[0] && e.choices[0].finish_reason)
  check('tool-calls finish reason maps to tool_calls', finishEvent?.choices?.[0]?.finish_reason === 'tool_calls', finishEvent)
}

// ---- 3. 非流式
{
  const llm = scriptedLlm([
    { type: 'text-delta', text: 'a song' },
    { type: 'finish', reason: 'stop' },
  ])
  const { res, state } = fakeRes()
  await chatCompletions(deps(llm), { messages: [{ role: 'user', content: 'write' }] }, res)
  check('non-stream responds 200', state.status === 200, state.status)
  const payload = JSON.parse(state.body)
  check('non-stream object is chat.completion', payload.object === 'chat.completion', payload.object)
  check('non-stream carries the text', payload.choices?.[0]?.message?.content === 'a song', payload.choices)
  check('non-stream has a finish_reason', payload.choices?.[0]?.finish_reason === 'stop', payload.choices)
}

// ---- 4. 请求翻译：system/user 消息、tools
{
  const record = []
  const llm = scriptedLlm([{ type: 'finish', reason: 'stop' }], record)
  const { res } = fakeRes()
  await chatCompletions(
    deps(llm),
    {
      messages: [
        { role: 'system', content: 'you are a music assistant' },
        { role: 'user', content: [{ type: 'text', text: 'make a beat' }] },
      ],
      tools: [{ type: 'function', function: { name: 'add_drums', description: 'add drums', parameters: { type: 'object', properties: {} } } }],
      max_tokens: 256,
    },
    res
  )
  const opts = record[0]
  check('provider and model are passed through', opts?.provider === 'test-provider' && opts?.model === 'test-model', opts)
  check('messages keep both roles', opts?.messages?.length === 2, opts?.messages)
  check('system message becomes a text block', opts?.messages?.[0]?.content?.[0]?.text === 'you are a music assistant', opts?.messages?.[0])
  check('user message becomes a text block', opts?.messages?.[1]?.content?.[0]?.text === 'make a beat', opts?.messages?.[1])
  check('tools are translated', opts?.tools?.[0]?.name === 'add_drums', opts?.tools)
  check('max_tokens becomes maxTokens', opts?.maxTokens === 256, opts?.maxTokens)
}

// ---- 5. 图片被丢弃但不崩
{
  const record = []
  const llm = scriptedLlm([{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: 'stop' }], record)
  const { res, state } = fakeRes()
  await chatCompletions(
    deps(llm),
    {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'match this reference' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ],
      stream: true,
    },
    res
  )
  check('a request with an image still succeeds', state.status === 200, state.status)
  check('the image is dropped from the forwarded messages', record[0]?.messages?.[0]?.content?.length === 1, record[0]?.messages)
}

// ---- 6. 空 messages 被拒
{
  const llm = scriptedLlm([])
  const { res, state } = fakeRes()
  await chatCompletions(deps(llm), { messages: [] }, res)
  check('empty messages returns 400', state.status === 400, state.status)
}

// ---- 7. 上游报错在流里可见
{
  const llm = {
    async *stream() {
      throw new Error('upstream exploded')
    },
  }
  const { res, state } = fakeRes()
  await chatCompletions(deps(llm), { messages: [{ role: 'user', content: 'x' }], stream: true }, res)
  const { events, done } = parseSse(state.body)
  const errEvent = events.find((e) => e.error)
  check('a mid-stream upstream failure is reported in the stream', !!errEvent, events)
  check('the stream still terminates cleanly', done === true, state.body.slice(-60))
}

// ---- 8. /models
{
  const llm = scriptedLlm([])
  const { res, state } = fakeRes()
  await listModels(deps(llm), res)
  const payload = JSON.parse(state.body)
  check('models returns an OpenAI list', payload.object === 'list' && Array.isArray(payload.data), payload)
  check('models includes the configured model', payload.data.some((m) => m.id === 'test-model'), payload.data)
}

// ---- 9. 多轮工具对话：这是 2026-11-30 那个"聊天框什么都不显示"的根因
//
// medit 的聊天是循环的：
//   第 1 轮 模型返回 tool_calls → medit 执行工具
//   第 2 轮 把 [assistant(带 tool_calls), tool(结果)] 放进 history 再请求
// 如果翻译时丢掉 role:"tool" 或不保留 assistant 的 tool_calls，模型第 2 轮
// 就看不到工具结果，只能回空 —— 表现就是 AI"什么都不做"。
{
  const { messages, droppedImages } = toDshMessages([
    { role: 'system', content: 'be brief' },
    { role: 'user', content: 'add drums' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_abc',
          type: 'function',
          function: { name: 'add_drums', arguments: '{"genre":"rock","bars":4}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_abc', content: '{"clip":"C1","bars":4}' },
  ])

  check('all four messages survive translation', messages.length === 4, messages.length)
  check('the tool result is kept, not dropped', messages.some((m) => m.role === 'tool'), messages.map((m) => m.role))
  check('no images were involved', droppedImages === 0, droppedImages)

  const toolMsg = messages.find((m) => m.role === 'tool')
  check('the tool message carries its call id', toolMsg?.toolCallId === 'call_abc', toolMsg)
  check('the tool message has a tool source with the call id', toolMsg?.source?.kind === 'tool' && toolMsg.source.callId === 'call_abc', toolMsg?.source)
  check('the tool message content is a block array', Array.isArray(toolMsg?.content), typeof toolMsg?.content)
  check('the tool result text is preserved', JSON.stringify(toolMsg?.content || '').includes('C1'), toolMsg?.content)
  check('every message has an id', messages.every((m) => typeof m.id === 'string' && m.id.length > 0), messages.map((m) => m.id))

  const asst = messages.find((m) => m.role === 'assistant')
  const callBlock = (asst?.content || []).find((b) => b.type === 'tool-call')
  check('the assistant keeps its tool-call block', !!callBlock, asst?.content)
  check('the tool-call block has the right name', callBlock?.name === 'add_drums', callBlock)
  check('the tool-call block keeps the call id', callBlock?.id === 'call_abc', callBlock)
  check('the tool-call arguments stay a JSON string', callBlock?.arguments === '{"genre":"rock","bars":4}', callBlock?.arguments)
  check('the assistant message has a model source', asst?.source?.kind === 'model', asst?.source)
}

// ---- 10. 第二轮请求真的能被完整转发（端到端，走 chatCompletions）
{
  const record = []
  const llm = {
    async *stream(options) {
      record.push(options)
      yield { type: 'text-delta', index: 0, text: 'Done.' }
      yield { type: 'finish', reason: 'stop' }
    },
  }
  const { res, state } = fakeRes()
  await chatCompletions(
    deps(llm),
    {
      stream: false,
      messages: [
        { role: 'user', content: 'add drums' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'add_drums', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: 'ok' },
      ],
    },
    res
  )
  const sent = record[0]?.messages || []
  check('the follow-up request forwards the tool result', sent.some((m) => m.role === 'tool'), sent.map((m) => m.role))
  check(
    'the follow-up request forwards the assistant tool call',
    sent.some((m) => m.role === 'assistant' && (m.content || []).some((b) => b.type === 'tool-call')),
    sent
  )
  check('the reply is returned to the caller', state.status === 200, state.status)
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
