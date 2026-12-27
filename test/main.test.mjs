import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const KEY = 'mimo_secret_test'

/** @param {number[]} pcm */
const wavOf = (pcm) => {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(24000, 24)
  header.writeUInt32LE(48000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, Buffer.from(pcm)])
}

/**
 * 生成 MiMo 流式 SSE 文本，每个分片是一段 PCM16 字节数组。
 * @param {number[][]} pcmParts
 */
function makeSse(pcmParts, { crlf = false, done = true, trailingNewline = true } = {}) {
  const nl = crlf ? '\r\n' : '\n'
  const events = pcmParts.map(
    (bytes) =>
      `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: Buffer.from(bytes).toString('base64') } } }] })}${nl}${nl}`,
  )
  if (done) events.push(`data: [DONE]${nl}${nl}`)
  const text = events.join('')
  if (!trailingNewline) return text.replace(/(\r?\n){2}$/, '')
  return text
}

/** @param {string} text @param {number} size */
function splitEvery(text, size) {
  /** @type {string[]} */
  const out = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

function createHarness(options = {}) {
  const listeners = {}
  const calls = []
  const state = {
    locale: options.locale ?? 'zh-CN',
    settings: { engine: 'mimo', voice: '冰糖', style: '', auto: false, announceTitle: true, readWhenWaiting: true, stopOnSend: true, ...options.settings },
    key: options.key === undefined ? KEY : options.key,
    openQueue: [],
    handles: new Map(),
    handleSeq: 0,
    processes: [],
    processSeq: 0,
    ui: [],
    toasts: [],
    refreshes: [],
    turns: options.turns ?? [],
    sessionsRead: [],
    delays: options.delays ?? {},
    autoExit: false,
  }

  const emit = async (name, payload) => {
    for (const fn of listeners[name] ?? []) {
      const out = await fn(payload)
      if (out !== undefined) return out
    }
    return undefined
  }

  const call = async (name, ...args) => {
    calls.push([name, ...args])
    const delayKey = name === 'settings.get' ? `settings.get:${args[0]}` : name
    const delay = state.delays[delayKey]
    if (typeof delay === 'number' && delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    if (name === 'app.locale') return state.locale
    if (name === 'settings.get') return state.settings[args[0]] ?? null
    if (name === 'settings.secret') return args[0] === 'apiKey' ? state.key : null
    if (name === 'network.open') {
      const [, url, init] = args
      const response = state.openQueue.shift()
      if (!response) throw new Error(`unexpected network.open ${url}`)
      if (response.throwError) throw new Error(response.throwError)
      const handle = `h${++state.handleSeq}`
      const chunks = response.chunks ?? splitEvery(response.text ?? '', response.chunkSize ?? 64)
      state.handles.set(handle, { chunks, index: 0, closed: false, init, url, hang: response.hang === true, readError: response.readError ?? null, waiters: [] })
      return { handle, status: response.status ?? 200, headers: response.headers ?? {}, url }
    }
    if (name === 'network.read') {
      const entry = state.handles.get(args[0])
      if (!entry) throw new Error('unknown handle')
      if (entry.closed) throw new Error('handle closed')
      if (entry.readError) throw new Error(entry.readError)
      if (entry.hang) {
        return new Promise((resolve, reject) => {
          entry.waiters.push({ resolve, reject })
        })
      }
      if (entry.index >= entry.chunks.length) return { data: '', done: true }
      const data = entry.chunks[entry.index++]
      return { data, done: entry.index >= entry.chunks.length }
    }
    if (name === 'network.close') {
      const entry = state.handles.get(args[0])
      if (entry) {
        entry.closed = true
        for (const waiter of entry.waiters.splice(0)) waiter.reject(new Error('handle closed'))
      }
      return null
    }
    if (name === 'process.start') {
      const program = args[0]
      const process = {
        id: `p${++state.processSeq}`,
        command: program.command,
        args: program.args ?? [],
        base64Chunks: [],
        textChunks: [],
        endWritten: false,
        exited: false,
        exitCode: null,
        killed: false,
      }
      state.processes.push(process)
      return { id: process.id, pid: 1000 + state.processSeq }
    }
    if (name === 'process.write') {
      const input = args[0]
      const process = state.processes.find((item) => item.id === input.id)
      if (!process) throw new Error('unknown process')
      if (typeof input.base64 === 'string') process.base64Chunks.push(input.base64)
      if (typeof input.text === 'string') process.textChunks.push(input.text)
      if (input.end) {
        process.endWritten = true
        if (state.autoExit) {
          queueMicrotask(() => {
            if (!process.exited) {
              process.exited = true
              process.exitCode = 0
              void emit('process.exit', { id: process.id, exitCode: 0, signal: null })
            }
          })
        }
      }
      return null
    }
    if (name === 'process.kill') {
      const process = state.processes.find((item) => item.id === args[0].id)
      if (!process) throw new Error('unknown process')
      process.killed = true
      return null
    }
    if (name === 'ui.setItem') {
      state.ui.push({ entry: args[0], item: args[1] })
      return null
    }
    if (name === 'ui.toast') {
      state.toasts.push({ text: args[0], tone: args[1] })
      return null
    }
    if (name === 'views.refresh') {
      state.refreshes.push(args[0])
      return null
    }
    if (name === 'sessions.read') {
      state.sessionsRead.push(args[0])
      return { total: state.turns.length, turns: state.turns, moreBefore: null }
    }
    throw new Error(`unexpected call ${name}`)
  }

  globalThis.kettu = {
    call,
    on: (name, fn) => {
      const list = listeners[name] || []
      if (!listeners[name]) listeners[name] = list
      list.push(fn)
      return () => {}
    },
  }
  delete require.cache[require.resolve('../sh.kettu/main.js')]
  const plugin = require('../sh.kettu/main.js')

  return {
    plugin,
    state,
    calls,
    emit,
    pushResponse(response) {
      state.openQueue.push(response)
    },
    requests() {
      return calls.filter(([name]) => name === 'network.open').map(([, url, init]) => ({
        url,
        init,
        body: JSON.parse(init.body),
      }))
    },
    exitProcess(process, exitCode = 0, signal = null) {
      process.exited = true
      process.exitCode = exitCode
      return emit('process.exit', { id: process.id, exitCode, signal })
    },
  }
}

async function waitFor(predicate, label, timeoutMs = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function waitForProcess(h, index) {
  const process = await waitFor(() => h.state.processes[index], `process ${index + 1}`)
  await waitFor(() => process.endWritten, `process ${index + 1} stdin end`)
  return process
}

async function waitForStatusCleared(h) {
  await waitFor(() => h.state.ui.length > 0 && h.state.ui[h.state.ui.length - 1].item === null, 'status cleared')
}

const MESSAGE = { slot: 'message.action', id: 'read', locale: 'zh-CN' }
const STARTED_NOTICE = '开始朗读；再点一次喇叭，或点下方「停止朗读」即可停止。'

// ---------- 纯函数 ----------

test('readable：去掉代码块、表格、链接地址与 Markdown 标记，给中文句加句号', () => {
  const { readable } = createHarness().plugin.__internals
  const { text, code } = readable(
    '# 标题\n\n**粗体** 和 [链接](https://example.com/a)\n\n```js\nconst a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n`/Users/a/b/file.ts` 和 `foo`',
  )
  assert.equal(code, true)
  assert.equal(text, '标题。\n粗体 和 链接。\nfile.ts 和 foo。')
})

test('readable：去掉无外侧竖线的表格与下划线斜体，保留 snake_case', () => {
  const { readable } = createHarness().plugin.__internals
  const { text, code } = readable('说明\n\na | b\n--- | ---\n1 | 2\n\n_斜体_ 与 foo_bar_baz')
  assert.equal(code, true)
  assert.equal(text, '说明。\n斜体 与 foo_bar_baz。')
})

test('readable：只有代码的回复 text 为空且 code 为 true', () => {
  const { readable } = createHarness().plugin.__internals
  const { text, code } = readable('```bash\necho hi\n```')
  assert.equal(text, '')
  assert.equal(code, true)
})

test('readable：普通纯文本返回 code false；空回复为空', () => {
  const { readable } = createHarness().plugin.__internals
  assert.deepEqual(readable('你好，世界'), { text: '你好，世界。', code: false })
  assert.deepEqual(readable('   '), { text: '', code: false })
})

test('splitChunks：按段落切分，每段不超过 2000 字', () => {
  const { splitChunks } = createHarness().plugin.__internals
  const text = `第一段\n\n第二段\n${'甲'.repeat(1990)}`
  const chunks = splitChunks(text)
  assert.equal(chunks.length, 3)
  assert.equal(chunks[0], '第一段')
  assert.equal(chunks[1], '第二段')
  assert.equal(chunks[2].length, 1990)
})

test('splitChunks：超长段落按句拆分并打包到不超过上限', () => {
  const { splitChunks } = createHarness().plugin.__internals
  const sentence = `${'好'.repeat(90)}。`
  const paragraph = sentence.repeat(30) // 2730 字
  const chunks = splitChunks(paragraph, 200)
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) assert.ok(chunk.length <= 200, `chunk too long: ${chunk.length}`)
  assert.equal(chunks.join('').length, paragraph.length)
  assert.ok(chunks.every((chunk) => chunk.endsWith('。')))
})

test('splitChunks：超长英文段落按句号切分并保留句间空格', () => {
  const { splitChunks } = createHarness().plugin.__internals
  const paragraph = 'Hello world. '.repeat(30).trim()
  const chunks = splitChunks(paragraph, 100)
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 100, `chunk too long: ${chunk.length}`)
    assert.match(chunk, /\.$/)
  }
  assert.equal(chunks.join(' '), paragraph)
})

test('splitChunks：单个句子超过上限时按字符硬切，不拆 emoji', () => {
  const { splitChunks } = createHarness().plugin.__internals
  const long = `${'😀'.repeat(30)}`
  const chunks = splitChunks(long, 10)
  assert.ok(chunks.length >= 3)
  for (const chunk of chunks) {
    assert.ok(Array.from(chunk).length <= 10)
    assert.equal(Array.from(chunk).some((ch) => ch === '\uFFFD'), false)
  }
  assert.equal(chunks.join(''), long)
})

test('base64 编解码可逆，含 URL-safe 与无填充输入', () => {
  const { base64Encode, base64Decode } = createHarness().plugin.__internals
  for (const bytes of [Buffer.from([]), Buffer.from([0]), Buffer.from([1, 2]), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]) {
    const encoded = base64Encode(new Uint8Array(bytes))
    assert.equal(encoded, bytes.toString('base64'))
    assert.deepEqual(Buffer.from(base64Decode(encoded)), bytes)
  }
  assert.deepEqual(Buffer.from(base64Decode('-_8')), Buffer.from([0xfb, 0xff]))
})

test('wavBytes：24kHz 单声道 16 位 WAV 头与长度正确', () => {
  const { wavBytes } = createHarness().plugin.__internals
  const pcm = new Uint8Array([1, 2, 3, 4, 5, 6])
  const wav = Buffer.from(wavBytes(pcm))
  assert.equal(wav.length, 50)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(4), 42)
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt16LE(20), 1)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.equal(wav.readUInt32LE(28), 48000)
  assert.equal(wav.readUInt16LE(32), 2)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.toString('ascii', 36, 40), 'data')
  assert.equal(wav.readUInt32LE(40), 6)
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4, 5, 6])
})

test('buildRequest：正文放 assistant，风格指令放 user 且可省略', () => {
  const { buildRequest } = createHarness().plugin.__internals
  assert.deepEqual(buildRequest('你好', { voice: '茉莉', style: '语速稍慢' }), {
    model: 'mimo-v2.5-tts',
    messages: [
      { role: 'user', content: '语速稍慢' },
      { role: 'assistant', content: '你好' },
    ],
    audio: { format: 'pcm16', voice: '茉莉' },
    stream: true,
  })
  assert.deepEqual(buildRequest('hi', {}).messages, [{ role: 'assistant', content: 'hi' }])
})

test('httpErrorMessage：状态码映射成用户文案，400 带接口说明', () => {
  const { httpErrorMessage } = createHarness().plugin.__internals
  assert.equal(httpErrorMessage(401, '', 'zh-CN'), 'MiMo API Key 无效，请到插件设置里检查。')
  assert.equal(httpErrorMessage(403, '', 'en'), 'This MiMo key cannot use the speech synthesis model.')
  assert.equal(httpErrorMessage(429, '', 'zh-CN'), 'MiMo TTS 忙，或限时免费额度已用完，请稍后再试。')
  assert.equal(httpErrorMessage(503, '', 'zh-CN'), 'MiMo TTS 服务暂时不可用（HTTP 503）。')
  const bad = httpErrorMessage(400, JSON.stringify({ error: { message: 'text too long' } }), 'zh-CN')
  assert.equal(bad, 'MiMo 拒绝了这次请求（HTTP 400）：text too long')
  assert.equal(
    httpErrorMessage(400, JSON.stringify({ error: { message: 'bad' } }), 'en'),
    'MiMo rejected the request (HTTP 400): bad',
  )
})

// ---------- 手动朗读（MiMo） ----------

test('slot.run 消息按钮：请求 MiMo 流式接口、拼 WAV 播放、更新状态栏', async () => {
  const h = createHarness({ settings: { style: '语速稍慢，语气温柔', voice: '茉莉' } })
  h.pushResponse({ status: 200, text: makeSse([[1, 2, 3, 4], [5, 6]]) })

  const result = await h.emit('slot.run', { ...MESSAGE, text: '**你好**世界' })
  assert.deepEqual(result, { notice: STARTED_NOTICE })

  const process = await waitForProcess(h, 0)
  assert.equal(process.command, '/bin/sh')
  assert.deepEqual(process.args.slice(0, 1), ['-c'])

  const requests = h.requests()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://api.xiaomimimo.com/v1/chat/completions')
  assert.equal(requests[0].init.method, 'POST')
  assert.equal(requests[0].init.timeoutMs, 30_000)
  assert.equal(requests[0].init.headers['api-key'], KEY)
  assert.deepEqual(requests[0].body, {
    model: 'mimo-v2.5-tts',
    messages: [
      { role: 'user', content: '语速稍慢，语气温柔' },
      { role: 'assistant', content: '你好世界。' },
    ],
    audio: { format: 'pcm16', voice: '茉莉' },
    stream: true,
  })

  const wav = Buffer.concat(process.base64Chunks.map((chunk) => Buffer.from(chunk, 'base64')))
  assert.deepEqual(wav, wavOf([1, 2, 3, 4, 5, 6]))

  const playingItem = h.state.ui.find((entry) => entry.item !== null)?.item
  assert.equal(playingItem.text, '停止朗读')
  assert.match(playingItem.detail, /正在朗读/)
  assert.match(playingItem.detail, /点击停止/)

  await h.exitProcess(process)
  await waitForStatusCleared(h)
  assert.equal(h.state.toasts.length, 0)
  assert.equal(h.state.handles.get('h1').closed, true)
})

test('MiMo 流式 SSE：CRLF 与任意小分片边界都能正确拼接音频', async () => {
  const h = createHarness()
  const pcm = Array.from({ length: 64 }, (_, i) => i + 1)
  const sse = makeSse([pcm.slice(0, 10), pcm.slice(10, 30), pcm.slice(30)], { crlf: true })
  h.pushResponse({ status: 200, text: sse, chunkSize: 5 })

  await h.emit('slot.run', { ...MESSAGE, text: '测试分片' })
  const process = await waitForProcess(h, 0)
  const wav = Buffer.concat(process.base64Chunks.map((chunk) => Buffer.from(chunk, 'base64')))
  assert.deepEqual(wav, wavOf(pcm))
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('MiMo 流式 SSE：连续空读会中断并提示，不无限挂起', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, chunks: ['', '', 'x'] })
  await h.emit('slot.run', { ...MESSAGE, text: '空流' })
  await waitFor(() => h.state.toasts.length > 0, 'stream broken toast')
  assert.deepEqual(h.state.toasts[0], { text: 'MiMo TTS 返回的音频流中断了。', tone: 'danger' })
  assert.equal(h.state.processes.length, 0)
  await waitForStatusCleared(h)
})

test('API Key 首尾空白会去掉后再发请求', async () => {
  const h = createHarness({ key: `  ${KEY}\n` })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '你好' })
  const process = await waitForProcess(h, 0)
  assert.equal(h.requests()[0].init.headers['api-key'], KEY)
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('一键停止：再点同一条回复会停止当前播放且不重新请求', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, text: makeSse([[1, 2]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '同一段话' })
  const process = await waitForProcess(h, 0)
  assert.equal(h.state.processes.length, 1)

  const second = await h.emit('slot.run', { ...MESSAGE, text: '同一段话' })
  assert.equal(second, undefined)
  await waitFor(() => process.killed, 'process killed')
  await waitForStatusCleared(h)
  assert.equal(h.state.processes.length, 1)
  assert.equal(h.requests().length, 1)
})

test('停止朗读 action 与状态栏点击都能打断播放', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '第一段' })
  const p1 = await waitForProcess(h, 0)
  const stopped = await h.emit('action.run', { action: 'stop', locale: 'zh-CN' })
  assert.deepEqual(stopped, { notice: '已停止朗读' })
  await waitFor(() => p1.killed, 'first process killed')
  await waitForStatusCleared(h)
  const nothing = await h.emit('action.run', { action: 'stop', locale: 'zh-CN' })
  assert.deepEqual(nothing, { notice: '当前没有在朗读' })

  h.pushResponse({ status: 200, text: makeSse([[2]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '第二段' })
  const p2 = await waitForProcess(h, 1)
  const statusBar = await h.emit('slot.run', { slot: 'statusbar.item', id: 'speaking', locale: 'zh-CN' })
  assert.equal(statusBar, undefined)
  await waitFor(() => p2.killed, 'second process killed')
  await waitForStatusCleared(h)
})

test('朗读中途停止：关闭挂起的音频流，不启动播放进程也不报错', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, hang: true })
  await h.emit('slot.run', { ...MESSAGE, text: '正在合成' })
  await waitFor(() => {
    const entry = [...h.state.handles.values()][0]
    return entry && entry.waiters.length > 0
  }, 'pending network.read')
  const result = await h.emit('action.run', { action: 'stop', locale: 'zh-CN' })
  assert.deepEqual(result, { notice: '已停止朗读' })
  await waitFor(() => [...h.state.handles.values()].every((entry) => entry.closed), 'handle closed')
  await waitForStatusCleared(h)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.state.toasts.length, 0)
})

test('新点击会取代旧任务：挂起的旧合成被关闭，只保留最后一次朗读', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, hang: true })
  h.pushResponse({ status: 200, text: makeSse([[4, 5]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '旧任务' })
  await waitFor(() => {
    const entry = [...h.state.handles.values()][0]
    return entry && entry.waiters.length > 0
  }, 'old task waiting')

  const second = await h.emit('slot.run', { ...MESSAGE, text: '新任务' })
  assert.deepEqual(second, { notice: STARTED_NOTICE })
  const process = await waitForProcess(h, 0)
  await waitFor(() => [...h.state.handles.values()].every((entry) => entry.closed), 'old handle closed')
  assert.equal(h.state.processes.length, 1)
  assert.equal(h.state.toasts.length, 0)
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('并发点击朗读：旧任务立即失效，只保留一个在播进程', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.pushResponse({ status: 200, text: makeSse([[2]]) })
  const [first, second] = await Promise.all([
    h.emit('slot.run', { ...MESSAGE, text: '先点的' }),
    h.emit('slot.run', { ...MESSAGE, text: '后点的' }),
  ])
  assert.deepEqual(first, { notice: STARTED_NOTICE })
  assert.deepEqual(second, { notice: STARTED_NOTICE })
  await waitFor(() => h.state.processes.some((process) => !process.killed), 'one live process')
  await new Promise((resolve) => setTimeout(resolve, 10))
  const live = h.state.processes.filter((process) => !process.killed)
  assert.equal(live.length, 1)
  await waitFor(() => live[0].endWritten, 'live process stdin end')
  await h.exitProcess(live[0])
  await waitForStatusCleared(h)
})

test('播放失败时取消预取的下一段并清空队列', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.pushResponse({ status: 200, hang: true })
  await h.emit('slot.run', { ...MESSAGE, text: '第一段\n第二段' })
  const process = await waitForProcess(h, 0)
  await waitFor(() => [...h.state.handles.values()].some((entry) => entry.waiters.length > 0), 'prefetched stream')
  await h.exitProcess(process, 1)
  await waitFor(() => h.state.toasts.length > 0, 'play failure toast')
  assert.match(h.state.toasts[0].text, /^播放失败：/)
  await waitFor(() => [...h.state.handles.values()].every((entry) => entry.closed), 'all handles closed')
  await waitForStatusCleared(h)
  assert.equal(h.state.processes.length, 1)
})

test('读取音频流前断线：按网络失败提示', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, readError: 'connection cut' })
  await h.emit('slot.run', { ...MESSAGE, text: '你好' })
  await waitFor(() => h.state.toasts.length > 0, 'network error toast')
  assert.deepEqual(h.state.toasts[0], { text: '连不上 MiMo TTS，请检查网络后再试。', tone: 'danger' })
  assert.equal(h.state.processes.length, 0)
  await waitForStatusCleared(h)
})

test('只有代码的回复：按钮给提示，不发请求', async () => {
  const h = createHarness()
  const result = await h.emit('slot.run', { ...MESSAGE, text: '```js\nconst a = 1\n```' })
  assert.deepEqual(result, { notice: '这条回复是代码，没有朗读。' })
  assert.equal(h.requests().length, 0)
  assert.equal(h.state.processes.length, 0)
})

test('没填 API Key：消息按钮返回设置提示，不联网', async () => {
  const h = createHarness({ key: null })
  const result = await h.emit('slot.run', { ...MESSAGE, text: '你好' })
  assert.deepEqual(result, { error: '还没填 MiMo API Key，请到插件设置里填上。' })
  assert.equal(h.requests().length, 0)
  assert.equal(h.state.processes.length, 0)
})

test('接口 401：toast 显示中文错误，不把 key 写进提示', async () => {
  const h = createHarness()
  h.pushResponse({ status: 401, text: JSON.stringify({ error: { message: 'Invalid API key' } }) })
  const result = await h.emit('slot.run', { ...MESSAGE, text: '你好' })
  assert.deepEqual(result, { notice: STARTED_NOTICE })
  await waitFor(() => h.state.toasts.length > 0, 'error toast')
  assert.deepEqual(h.state.toasts[0], { text: 'MiMo API Key 无效，请到插件设置里检查。', tone: 'danger' })
  assert.equal(JSON.stringify(h.state.toasts).includes(KEY), false)
  assert.equal(h.state.processes.length, 0)
  await waitForStatusCleared(h)
})

test('网络失败：toast 提示连不上 MiMo TTS', async () => {
  const h = createHarness()
  h.pushResponse({ throwError: 'connect ECONNREFUSED' })
  await h.emit('slot.run', { ...MESSAGE, text: '你好' })
  await waitFor(() => h.state.toasts.length > 0, 'network error toast')
  assert.deepEqual(h.state.toasts[0], { text: '连不上 MiMo TTS，请检查网络后再试。', tone: 'danger' })
  await waitForStatusCleared(h)
})

test('播放进程异常退出：toast 带 stderr 最后一行', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, text: makeSse([[1, 2]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '你好' })
  const process = await waitForProcess(h, 0)
  await h.emit('process.output', { id: process.id, stream: 'stderr', text: 'afplay: audio device busy\n' })
  await h.exitProcess(process, 1)
  await waitFor(() => h.state.toasts.length > 0, 'play error toast')
  assert.deepEqual(h.state.toasts[0], { text: '播放失败：afplay: audio device busy', tone: 'danger' })
  await waitForStatusCleared(h)
})

// ---------- 自动朗读与排队 ----------

test('自动朗读：开关关闭、失败回合、子会话、已归档都不朗读', async () => {
  const h = createHarness({ settings: { auto: false } })
  const session = { id: 's1', title: '会话', parentId: null, archived: false }
  const reply = (text) =>
    h.emit('session.output', {
      sessionId: 's1',
      origin: 'user',
      chunks: [{ entry: 'r1', kind: 'reply', text }],
    })

  await reply('回复一')
  await h.emit('session.turnEnded', { session, outcome: 'end_turn', durationMs: 1 })
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.state.sessionsRead.length, 0)

  h.state.settings.auto = true
  await reply('回复二')
  await h.emit('session.turnEnded', { session, outcome: 'error', durationMs: 1 })
  await reply('回复三')
  await h.emit('session.turnEnded', { session: { ...session, parentId: 'p' }, outcome: 'end_turn', durationMs: 1 })
  await reply('回复四')
  await h.emit('session.turnEnded', { session: { ...session, archived: true }, outcome: 'end_turn', durationMs: 1 })
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.state.sessionsRead.length, 0)

  // 没有捕获到最终回复时不会读工具步骤，也不会启动朗读
  await h.emit('session.turnEnded', { session, outcome: 'end_turn', durationMs: 1 })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.state.sessionsRead.length, 0)
})

test('questionTextFromTurns：从 input.questions 提取问题与选项', () => {
  const { questionTextFromTurns } = createHarness().plugin.__internals
  const turns = [
    {
      number: 1,
      agent: 'pi',
      user: 'u',
      assistant: '',
      tools: [
        {
          id: 'q1',
          title: '你更喜欢哪个颜色？',
          kind: 'other',
          status: 'pending',
          input: JSON.stringify({
            questions: [
              { question: '你更喜欢哪个颜色？', options: [{ label: '红色' }, { label: '蓝色' }] },
              { question: '要做几个？' },
            ],
          }),
          output: '',
          inputChars: 1,
          outputChars: 0,
        },
      ],
    },
  ]
  assert.equal(questionTextFromTurns(turns), '你更喜欢哪个颜色？选项：1. 红色；2. 蓝色。\n要做几个？')
})

test('questionTextFromTurns：无 input 时读 kind=other 的标题，忽略普通工具审批', () => {
  const { questionTextFromTurns } = createHarness().plugin.__internals
  const turn = (tool) => [{ number: 1, agent: 'pi', user: 'u', assistant: '', tools: [tool] }]
  const base = { id: 't', status: 'pending', output: '', inputChars: 0, outputChars: 0 }
  assert.equal(
    questionTextFromTurns(turn({ ...base, title: '要继续吗？', kind: 'other', input: null })),
    '要继续吗？',
  )
  assert.equal(
    questionTextFromTurns(turn({ ...base, title: 'Run command', kind: 'execute', input: JSON.stringify({ command: 'ls' }) })),
    '',
  )
  assert.equal(questionTextFromTurns(turn({ ...base, title: 'Ask user question', kind: 'other', input: null })), '')
  assert.equal(
    questionTextFromTurns(turn({ ...base, title: '已完成的问题', kind: 'other', status: 'completed', input: null })),
    '',
  )
})

test('questionTextFromTurns：有 input.questions 时忽略同卡 pi-ui 标题占位，避免重复', () => {
  const { questionTextFromTurns } = createHarness().plugin.__internals
  const turns = [
    {
      number: 1,
      agent: 'pi',
      user: 'u',
      assistant: '',
      tools: [
        {
          id: 'call-1',
          title: '你更喜欢哪个颜色？',
          kind: 'other',
          status: 'pending',
          input: JSON.stringify({
            questions: [{ question: '你更喜欢哪个颜色？', options: [{ label: '红色' }, { label: '蓝色' }] }],
          }),
          output: '',
          inputChars: 1,
          outputChars: 0,
        },
        {
          id: 'pi-ui-1',
          title: '你更喜欢哪个颜色？',
          kind: 'other',
          status: 'pending',
          input: null,
          output: '',
          inputChars: 0,
          outputChars: 0,
        },
      ],
    },
  ]
  assert.equal(questionTextFromTurns(turns), '你更喜欢哪个颜色？选项：1. 红色；2. 蓝色。')
})

test('AI 等待回复时朗读提问前的说明和问题卡（含选项）', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.pushResponse({ status: 200, text: makeSse([[2]]) })
  h.state.turns = [
    {
      number: 1,
      agent: 'pi',
      user: 'u',
      assistant: '',
      tools: [
        {
          id: 'q1',
          title: '你更喜欢哪个颜色？',
          kind: 'other',
          status: 'pending',
          input: JSON.stringify({
            questions: [{ question: '你更喜欢哪个颜色？', options: [{ label: '红色' }, { label: '蓝色' }] }],
          }),
          output: '',
          inputChars: 1,
          outputChars: 0,
        },
      ],
    },
  ]
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '我先确认一下。' }],
  })
  await h.emit('session.needsUser', {
    session: { id: 's', title: '会话', parentId: null, archived: false, state: 'awaiting_permission', doing: null },
    reason: 'permission',
  })
  const p0 = await waitForProcess(h, 0)
  await waitFor(() => h.requests().length === 2, 'two question chunks requested')
  const contents = h.requests().map((request) => request.body.messages.at(-1).content)
  assert.deepEqual(contents, ['来自 会话。我先确认一下。', '你更喜欢哪个颜色？选项：1. 红色；2. 蓝色。'])
  await h.exitProcess(p0)
  const p1 = await waitForProcess(h, 1)
  await h.exitProcess(p1)
  await waitForStatusCleared(h)
})

test('同一张问题卡的重复或并发 needsUser 事件都只朗读一次', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.state.turns = [
    {
      number: 1,
      agent: 'pi',
      user: 'u',
      assistant: '',
      tools: [
        {
          id: 'q1',
          title: '要继续吗？',
          kind: 'other',
          status: 'pending',
          input: JSON.stringify({ questions: [{ question: '要继续吗？' }] }),
          output: '',
          inputChars: 1,
          outputChars: 0,
        },
      ],
    },
  ]
  const need = () =>
    h.emit('session.needsUser', {
      session: { id: 's', title: '会话', parentId: null, archived: false, state: 'awaiting_permission', doing: null },
      reason: 'permission',
    })
  await Promise.all([need(), need()])
  const p0 = await waitForProcess(h, 0)
  await need()
  assert.equal(h.state.processes.length, 1)
  assert.equal(h.requests().length, 1)
  await h.exitProcess(p0)
  await waitForStatusCleared(h)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(h.state.processes.length, 1)
  assert.equal(h.state.toasts.length, 0)
})

test('关闭等待回复朗读时，问题卡不触发朗读', async () => {
  const h = createHarness({ settings: { auto: true, readWhenWaiting: false } })
  h.state.turns = [
    {
      number: 1,
      agent: 'pi',
      user: 'u',
      assistant: '',
      tools: [
        { id: 'q1', title: '要继续吗？', kind: 'other', status: 'pending', input: null, output: '', inputChars: 0, outputChars: 0 },
      ],
    },
  ]
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '等我确认。' }],
  })
  await h.emit('session.needsUser', {
    session: { id: 's', title: '会话', parentId: null, archived: false, state: 'awaiting_permission', doing: null },
    reason: 'permission',
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.requests().length, 0)
  assert.equal(h.state.sessionsRead.length, 0)
})

test('普通工具权限等待不读成问题卡', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.state.turns = [
    {
      number: 1,
      agent: 'pi',
      user: 'u',
      assistant: '',
      tools: [
        {
          id: 't1',
          title: 'Run command',
          kind: 'execute',
          status: 'pending',
          input: JSON.stringify({ command: 'ls' }),
          output: '',
          inputChars: 1,
          outputChars: 0,
        },
      ],
    },
  ]
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '我准备执行命令。' }],
  })
  await h.emit('session.needsUser', {
    session: { id: 's', title: '会话', parentId: null, archived: false, state: 'awaiting_permission', doing: null },
    reason: 'permission',
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.requests().length, 0)
  assert.equal(h.state.sessionsRead.length, 1)
})

test('正在朗读时另一会话新回复只排队，不会同时播放叠音', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.pushResponse({ status: 200, text: makeSse([[2]]) })
  const sessionA = { id: 'a', title: '会话A', parentId: null, archived: false }
  const sessionB = { id: 'b', title: '会话B', parentId: null, archived: false }

  await h.emit('session.output', {
    sessionId: 'a',
    origin: 'user',
    chunks: [{ entry: 'a1', kind: 'reply', text: '正在朗读的回复' }],
  })
  await h.emit('session.turnEnded', { session: sessionA, outcome: 'end_turn', durationMs: 1 })
  const first = await waitForProcess(h, 0)

  await h.emit('session.output', {
    sessionId: 'b',
    origin: 'user',
    chunks: [{ entry: 'b1', kind: 'reply', text: '另一会话的新回复' }],
  })
  await h.emit('session.turnEnded', { session: sessionB, outcome: 'end_turn', durationMs: 1 })
  await waitFor(() => /还有 1 条待朗读/.test(h.state.ui[h.state.ui.length - 1].item.detail), 'queued')
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(h.state.processes.length, 1)
  assert.equal(h.requests().length, 1)
  assert.equal(first.killed, false)
  assert.equal(h.state.processes[0], first)

  await h.exitProcess(first)
  const second = await waitForProcess(h, 1)
  await waitFor(() => h.requests().length === 2, 'second request after first ends')
  assert.equal(h.requests()[1].body.messages.at(-1).content, '来自 会话B。另一会话的新回复。')
  assert.equal(h.state.processes.length, 2)
  assert.equal(h.state.processes[0].exited, true)
  assert.equal(second.killed, false)
  await h.exitProcess(second)
  await waitForStatusCleared(h)
})

test('两个会话几乎同时完成时也只启动一个播放进程，另一个排队', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.pushResponse({ status: 200, text: makeSse([[2]]) })
  const sessionA = { id: 'a', title: '会话A', parentId: null, archived: false }
  const sessionB = { id: 'b', title: '会话B', parentId: null, archived: false }

  await h.emit('session.output', {
    sessionId: 'a',
    origin: 'user',
    chunks: [{ entry: 'a1', kind: 'reply', text: '同时回复A' }],
  })
  await h.emit('session.output', {
    sessionId: 'b',
    origin: 'user',
    chunks: [{ entry: 'b1', kind: 'reply', text: '同时回复B' }],
  })
  await Promise.all([
    h.emit('session.turnEnded', { session: sessionA, outcome: 'end_turn', durationMs: 1 }),
    h.emit('session.turnEnded', { session: sessionB, outcome: 'end_turn', durationMs: 1 }),
  ])
  await waitFor(() => h.state.processes.length >= 1, 'one process')
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(h.state.processes.length, 1)
  assert.equal(h.requests().length, 1)
  assert.match(h.state.ui[h.state.ui.length - 1].item.detail, /还有 1 条待朗读/)

  const first = await waitForProcess(h, 0)
  await h.exitProcess(first)
  const second = await waitForProcess(h, 1)
  await waitFor(() => h.requests().length === 2, 'second request')
  assert.equal(h.state.processes.length, 2)
  assert.equal(second.killed, false)
  await h.exitProcess(second)
  await waitForStatusCleared(h)
})

test('自动朗读：多个会话排队，每条都先播报会话标题', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  h.pushResponse({ status: 200, text: makeSse([[2]]) })
  const sessionA = { id: 'a', title: '会话A', parentId: null, archived: false }
  const sessionB = { id: 'b', title: '会话B', parentId: null, archived: false }

  await h.emit('session.output', {
    sessionId: 'a',
    origin: 'user',
    chunks: [{ entry: 'a1', kind: 'reply', text: '第一条回复' }],
  })
  await h.emit('session.turnEnded', { session: sessionA, outcome: 'end_turn', durationMs: 1 })
  const p0 = await waitForProcess(h, 0)
  assert.equal(h.requests()[0].body.messages.at(-1).content, '来自 会话A。第一条回复。')

  await h.emit('session.output', {
    sessionId: 'b',
    origin: 'user',
    chunks: [{ entry: 'b1', kind: 'reply', text: '第二条回复' }],
  })
  await h.emit('session.turnEnded', { session: sessionB, outcome: 'end_turn', durationMs: 1 })
  await waitFor(() => /还有 1 条待朗读/.test(h.state.ui[h.state.ui.length - 1].item.detail), 'queued')

  await h.exitProcess(p0)
  const p1 = await waitForProcess(h, 1)
  await waitFor(() => h.requests().length === 2, 'two requests')
  const requests = h.requests()
  assert.equal(requests[1].body.messages.at(-1).content, '来自 会话B。第二条回复。')
  assert.equal(p1.command, '/bin/sh')
  const playingItem = h.state.ui[h.state.ui.length - 1].item
  assert.equal(playingItem.text, '停止朗读')
  assert.match(playingItem.detail, /会话B/)
  await h.exitProcess(p1)
  await waitForStatusCleared(h)
  assert.equal(h.state.toasts.length, 0)
})

test('关闭播报会话标题后，自动朗读不带标题', async () => {
  const h = createHarness({ settings: { auto: true, announceTitle: false } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '回复' }],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  const process = await waitForProcess(h, 0)
  assert.equal(h.requests()[0].body.messages.at(-1).content, '回复。')
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('自动朗读只读最终回复，忽略思考过程与工具命令步骤', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [
      { entry: 'think1', kind: 'thinking', text: '思考过程不要读' },
      { entry: 'tool1', kind: 'tool', text: '[tool: ran command]\\ninput: ls -la' },
      { entry: 'early', kind: 'reply', text: '中途说明不要读' },
      { entry: 'tool2', kind: 'tool', text: '[tool: read file]\\nREADME' },
      { entry: 'final', kind: 'reply', text: '草稿' },
      { entry: 'think2', kind: 'thinking', text: '继续思考也不要读' },
      { entry: 'final', kind: 'reply', text: '最终回复', replace: true },
    ],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  const process = await waitForProcess(h, 0)
  const body = h.requests()[0].body
  assert.deepEqual(body.messages, [{ role: 'assistant', content: '来自 会话。最终回复。' }])
  const raw = JSON.stringify(body)
  for (const ignored of ['思考过程不要读', '继续思考也不要读', 'input: ls -la', '中途说明不要读', '草稿', 'README']) {
    assert.equal(raw.includes(ignored), false, `should not read ${ignored}`)
  }
  assert.equal(h.state.sessionsRead.length, 0)
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('自动朗读：多个连续 reply 分片与 entry 正确拼接和更新', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [
      { entry: 'r1', kind: 'reply', text: '第一段' },
      { entry: 'r1', kind: 'reply', text: '继续' },
      { entry: 'r2', kind: 'reply', text: '第二段' },
    ],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  const process = await waitForProcess(h, 0)
  await waitFor(() => h.requests().length === 2, 'two reply chunks requested')
  const contents = h.requests().map((request) => request.body.messages.at(-1).content)
  assert.deepEqual(contents, ['来自 会话。第一段继续。', '第二段。'])
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('自动朗读：只有代码的回复会朗读一句提示', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '```js\nconst a = 1\n```' }],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  const p = await waitForProcess(h, 0)
  assert.equal(
    h.requests()[0].body.messages.at(-1).content,
    '来自 会话。这条回复是代码，没有朗读。',
  )
  await h.exitProcess(p)
  await waitForStatusCleared(h)
})

test('自动朗读：没填 key 时提示警告且不联网', async () => {
  const h = createHarness({ settings: { auto: true }, key: null })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '回复' }],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  await waitFor(() => h.state.toasts.length > 0, 'key warning')
  assert.deepEqual(h.state.toasts[0], {
    text: '还没填 MiMo API Key，请到插件设置里填上。',
    tone: 'warning',
  })
  assert.equal(h.state.openQueue.length, 0)
  assert.equal(h.state.processes.length, 0)
})

// ---------- 系统 say 兜底 ----------

test('切回系统朗读：用 say -f - 从标准输入读，不联网', async () => {
  const h = createHarness({ settings: { engine: 'system' } })
  const result = await h.emit('slot.run', { ...MESSAGE, text: '**你好**' })
  assert.deepEqual(result, { notice: STARTED_NOTICE })
  const process = await waitForProcess(h, 0)
  assert.equal(process.command, 'say')
  assert.deepEqual(process.args, ['-f', '-'])
  assert.deepEqual(process.textChunks, ['你好。'])
  assert.equal(h.requests().length, 0)
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('发送新消息后，收尾中的旧自动朗读不会再开始', async () => {
  const h = createHarness({ settings: { auto: true }, delays: { 'settings.get:auto': 25 } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '旧回复' }],
  })
  const turn = h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  await h.emit('session.beforeSend', { sessionId: 's' })
  await turn
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(h.state.processes.length, 0)
  assert.equal(h.requests().length, 0)
})

test('关闭发送新消息停止朗读时，收尾中的旧自动朗读仍会开始', async () => {
  const h = createHarness({
    settings: { auto: true, stopOnSend: false },
    delays: { 'settings.get:auto': 25 },
  })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '旧回复' }],
  })
  const turn = h.emit('session.turnEnded', {
    session: { id: 's', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  await h.emit('session.beforeSend', { sessionId: 's' })
  await turn
  const process = await waitForProcess(h, 0)
  assert.equal(h.requests()[0].body.messages.at(-1).content, '来自 会话。旧回复。')
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('未设置开关时默认开启；空会话标题用未命名会话代替', async () => {
  const h = createHarness({ settings: { auto: true, stopOnSend: null, announceTitle: null } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '回复' }],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's', title: null, parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  const process = await waitForProcess(h, 0)
  assert.equal(h.requests()[0].body.messages.at(-1).content, '来自 未命名会话。回复。')
  await h.emit('session.beforeSend', { sessionId: 's' })
  await waitFor(() => process.killed, 'stopOnSend default on kills playback')
  await waitForStatusCleared(h)
})

test('发送新消息时默认停止当前朗读并清空待播队列', async () => {
  const h = createHarness({ settings: { auto: true } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('session.output', {
    sessionId: 's1',
    origin: 'user',
    chunks: [{ entry: 'r1', kind: 'reply', text: '旧回复' }],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's1', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  const process = await waitForProcess(h, 0)
  await h.emit('session.output', {
    sessionId: 's1',
    origin: 'user',
    chunks: [{ entry: 'r2', kind: 'reply', text: '排队回复' }],
  })
  await h.emit('session.turnEnded', {
    session: { id: 's1', title: '会话', parentId: null, archived: false },
    outcome: 'end_turn',
    durationMs: 1,
  })
  await waitFor(() => /还有 1 条待朗读/.test(h.state.ui[h.state.ui.length - 1].item.detail), 'queued')

  const result = await h.emit('session.beforeSend', { sessionId: 's1', session: { id: 's1' }, text: '下一条消息' })
  assert.equal(result, undefined)
  await waitFor(() => process.killed, 'process killed on next message')
  await waitForStatusCleared(h)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(h.state.processes.length, 1)
  assert.equal(h.requests().length, 1)
})

test('关闭发送新消息停止朗读后，发消息不打断当前播放', async () => {
  const h = createHarness({ settings: { stopOnSend: false } })
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '继续念' })
  const process = await waitForProcess(h, 0)
  const result = await h.emit('session.beforeSend', { sessionId: 's1' })
  assert.equal(result, undefined)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(process.killed, false)
  assert.equal(h.state.processes.length, 1)
  await h.exitProcess(process)
  await waitForStatusCleared(h)
})

test('修改音色设置会停止当前朗读并刷新声音页', async () => {
  const h = createHarness()
  h.pushResponse({ status: 200, text: makeSse([[1]]) })
  await h.emit('slot.run', { ...MESSAGE, text: '正在念' })
  const process = await waitForProcess(h, 0)
  await h.emit('settings.changed', { key: 'voice', secret: false, value: '茉莉' })
  await waitFor(() => process.killed, 'process killed on voice change')
  await waitForStatusCleared(h)
  assert.deepEqual(h.state.refreshes[0], { view: 'voices' })
})

// ---------- 视图 ----------

test('view.data：展示状态与 8 个 MiMo 音色、兜底系统声音', async () => {
  const h = createHarness({ settings: { voice: '茉莉', auto: true } })
  const view = await h.emit('view.data', { view: 'voices', locale: 'zh-CN', params: {} })
  assert.equal(view.rows.filter((row) => row.group === 'status').length, 7)
  assert.equal(view.rows.filter((row) => row.group === 'mimo').length, 8)
  assert.equal(view.rows.filter((row) => row.group === 'system').length, 1)
  assert.deepEqual(view.groups.map((group) => group.id), ['status', 'mimo', 'system'])
  const keyRow = view.rows.find((row) => row.id === 'status-key')
  assert.deepEqual(keyRow.badges, [{ text: '已填写', tone: 'success' }])
  const autoRow = view.rows.find((row) => row.id === 'status-auto')
  assert.equal(autoRow.end, '开')
  const stopRow = view.rows.find((row) => row.id === 'status-stop-send')
  assert.equal(stopRow.end, '开')
  const announceRow = view.rows.find((row) => row.id === 'status-announce')
  assert.equal(announceRow.end, '开')
  const waitingRow = view.rows.find((row) => row.id === 'status-read-waiting')
  assert.equal(waitingRow.end, '开')
  const jasmine = view.rows.find((row) => row.id === 'mimo:茉莉')
  assert.deepEqual(jasmine.badges, [{ text: '使用中', tone: 'success' }])
  assert.equal(jasmine.subtitle, '中文 · 女声')
  assert.equal(view.rows.find((row) => row.id === 'mimo:冰糖').badges.length, 0)
  assert.equal(view.rows.find((row) => row.id === 'system:say').badges.length, 0)
})

test('view.data：没填 key 与系统引擎的状态不同', async () => {
  const h = createHarness({ key: null, locale: 'en', settings: { engine: 'system' } })
  const view = await h.emit('view.data', { view: 'voices', locale: 'en', params: {} })
  const keyRow = view.rows.find((row) => row.id === 'status-key')
  assert.deepEqual(keyRow.badges, [{ text: 'Not set', tone: 'warning' }])
  assert.equal(view.rows.find((row) => row.id === 'system:say').badges[0].text, 'In use')
  assert.equal(view.rows.find((row) => row.id === 'mimo:Mia').subtitle, 'English · female')
})

test('view.action 试听：MiMo 音色按所选音色合成示例', async () => {
  const h = createHarness({ settings: { voice: '冰糖' } })
  h.pushResponse({ status: 200, text: makeSse([[7, 8]]) })
  const result = await h.emit('view.action', { view: 'voices', action: 'try', row: 'mimo:茉莉', locale: 'zh-CN' })
  assert.deepEqual(result, { notice: '正在试听' })
  const process = await waitForProcess(h, 0)
  const requests = h.requests()
  assert.equal(requests[0].body.audio.voice, '茉莉')
  assert.equal(requests[0].body.messages.at(-1).content, '你好，回复读出来就是这个声音。')
  await h.exitProcess(process)
  await waitForStatusCleared(h)

  h.pushResponse({ status: 200, text: makeSse([[9]]) })
  const english = await h.emit('view.action', { view: 'voices', action: 'try', row: 'mimo:Mia', locale: 'zh-CN' })
  assert.deepEqual(english, { notice: '正在试听' })
  const p2 = await waitForProcess(h, 1)
  assert.equal(h.requests()[1].body.audio.voice, 'Mia')
  assert.equal(h.requests()[1].body.messages.at(-1).content, 'Hello. This is how a reply will sound.')
  await h.exitProcess(p2)
  await waitForStatusCleared(h)
})

test('view.action 试听：系统声音用 say；缺 key 或未知操作返回错误', async () => {
  const h = createHarness()
  const sys = await h.emit('view.action', { view: 'voices', action: 'try', row: 'system:say', locale: 'zh-CN' })
  assert.deepEqual(sys, { notice: '正在试听' })
  const p = await waitForProcess(h, 0)
  assert.equal(p.command, 'say')
  assert.deepEqual(p.textChunks, ['你好，回复读出来就是这个声音。'])
  await h.exitProcess(p)
  await waitForStatusCleared(h)

  const unknown = await h.emit('view.action', { view: 'voices', action: 'try', row: 'mimo:不存在', locale: 'zh-CN' })
  assert.deepEqual(unknown, { error: '未知操作' })

  h.state.key = null
  const noKey = await h.emit('view.action', { view: 'voices', action: 'try', row: 'mimo:冰糖', locale: 'zh-CN' })
  assert.deepEqual(noKey, { error: '还没填 MiMo API Key，请到插件设置里填上。' })
})
