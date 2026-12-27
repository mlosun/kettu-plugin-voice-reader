// @ts-check
/// <reference path="../index.d.ts" />

// AI 朗读：把 AI 回复清洗后分段，交给小米 MiMo TTS（mimo-v2.5-tts）流式合成 PCM，
// 拼成 WAV 用系统播放器 afplay 播放。也可以切回 macOS 的 say 做离线兜底。
// 沙盒里只有全局 `kettu`；文件上半是纯函数（测试直接调），下半是事件接线。

const TTS_URL = 'https://api.xiaomimimo.com/v1/chat/completions'
const TTS_MODEL = 'mimo-v2.5-tts'
const MAX_CHUNK = 2000
const SAMPLE_RATE = 24000
const CHANNELS = 1
const BITS_PER_SAMPLE = 16
const SEND_CHUNK = 256 * 1024
const MOST_WAITING = 10
const DEFAULT_VOICE = '冰糖'

/**
 * MiMo TTS 的流式音频是 24kHz 单声道 PCM16LE；这里先收到临时文件，再由 afplay 播放。
 * 脚本里只有固定命令，不含回复文本或 API Key，文本和音频都走标准输入。
 */
const PLAY_SCRIPT =
  'tmp=$(mktemp "${TMPDIR:-/tmp}/kettu-voice-reader.XXXXXX") || exit 1; trap \'rm -f "$tmp"\' EXIT HUP INT TERM; cat > "$tmp" || exit 1; afplay "$tmp"'

/**
 * @typedef {import('../index').PluginLocale} PluginLocale
 * @typedef {import('../index').ListViewData} ListViewData
 * @typedef {import('../index').ViewRow} ViewRow
 * @typedef {import('../index').ViewBadge} ViewBadge
 * @typedef {import('../index').ViewActionResult} ViewActionResult
 * @typedef {import('../index').SlotItem} SlotItem
 * @typedef {import('../index').SessionTurn} SessionTurn
 * @typedef {'zh' | 'en'} VoiceLanguage
 * @typedef {'female' | 'male'} VoiceGender
 * @typedef {{ id: string, title: string, lang: VoiceLanguage, gender: VoiceGender }} MimoVoice
 * @typedef {'mimo' | 'system'} Engine
 * @typedef {{ text: string, about: string, engine?: Engine, voice?: string, chunkLabel?: string }} Job
 * @typedef {{ ok?: boolean, stopped?: boolean, failed?: boolean, why?: string }} PlayResult
 * @typedef {{ id: string, stopped: boolean, stderr: string, settled: boolean, finish: (result: PlayResult) => void }} Run
 */

/** @type {MimoVoice[]} */
const MIMO_VOICES = [
  { id: '冰糖', title: '冰糖', lang: 'zh', gender: 'female' },
  { id: '茉莉', title: '茉莉', lang: 'zh', gender: 'female' },
  { id: '苏打', title: '苏打', lang: 'zh', gender: 'male' },
  { id: '白桦', title: '白桦', lang: 'zh', gender: 'male' },
  { id: 'Mia', title: 'Mia', lang: 'en', gender: 'female' },
  { id: 'Chloe', title: 'Chloe', lang: 'en', gender: 'female' },
  { id: 'Milo', title: 'Milo', lang: 'en', gender: 'male' },
  { id: 'Dean', title: 'Dean', lang: 'en', gender: 'male' },
]

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    scope: 'AI read aloud',
    speaking: 'Reading aloud',
    stopReading: 'Stop reading aloud',
    stop: 'Click to stop',
    waiting: '{count} more queued',
    chunk: 'Part {index}/{total}',
    onlyCode: 'This reply is code, so there is nothing to read aloud.',
    empty: 'There is nothing to read aloud here.',
    nothing: 'Nothing is being read aloud',
    stopped: 'Stopped reading aloud',
    startedHint: 'Reading aloud. Click the speaker again or the Stop button below to stop.',
    trying: 'Playing a sample',
    noKey: 'No MiMo API key yet. Add one in the plugin settings.',
    badKey: 'MiMo rejected the API key. Check it in the plugin settings.',
    forbidden: 'This MiMo key cannot use the speech synthesis model.',
    rateLimited: 'MiMo TTS is busy or its limited-time free quota is used up. Try again later.',
    badRequest: 'MiMo rejected the request (HTTP {status})',
    server: 'MiMo TTS is unavailable right now (HTTP {status}).',
    http: 'MiMo TTS answered HTTP {status}.',
    network: 'Could not reach MiMo TTS. Check the network and try again.',
    streamBroken: 'The MiMo TTS audio stream was interrupted.',
    noAudio: 'MiMo TTS returned no audio.',
    playFailed: 'Could not play the audio: {why}',
    unknownAction: 'Unknown action',
    status: 'Status',
    engine: 'Voice engine',
    engineMimo: 'Xiaomi MiMo TTS',
    engineSystem: 'System voice (say)',
    apiKey: 'MiMo API key',
    keySet: 'Set',
    keyMissing: 'Not set',
    keyHint: 'Stored in the system key store. Reply text is sent to api.xiaomimimo.com.',
    voice: 'Voice',
    auto: 'Auto read new replies',
    announceTitle: 'Announce the session title when auto-reading',
    readWhenWaiting: 'Read when AI waits for my reply',
    stopOnSend: 'Stop reading when I send a message',
    on: 'On',
    off: 'Off',
    mimoGroup: 'MiMo TTS voices',
    systemGroup: 'Fallback',
    systemVoiceTitle: 'System voice (say)',
    systemVoiceDesc: 'Offline fallback using the system default voice',
    use: 'In use',
    try: 'Try',
    from: 'From {title}. ',
    untitledSession: 'Untitled session',
    sampleZh: 'Hello, this is how a reply will sound.',
    sampleEn: 'Hello. This is how a reply will sound.',
  },
  'zh-CN': {
    scope: 'AI 朗读',
    speaking: '正在朗读',
    stopReading: '停止朗读',
    stop: '点击停止',
    waiting: '还有 {count} 条待朗读',
    chunk: '第 {index}/{total} 段',
    onlyCode: '这条回复是代码，没有朗读。',
    empty: '这里没有可以朗读的文字。',
    nothing: '当前没有在朗读',
    stopped: '已停止朗读',
    startedHint: '开始朗读；再点一次喇叭，或点下方「停止朗读」即可停止。',
    trying: '正在试听',
    noKey: '还没填 MiMo API Key，请到插件设置里填上。',
    badKey: 'MiMo API Key 无效，请到插件设置里检查。',
    forbidden: '这个 MiMo Key 没有语音合成权限。',
    rateLimited: 'MiMo TTS 忙，或限时免费额度已用完，请稍后再试。',
    badRequest: 'MiMo 拒绝了这次请求（HTTP {status}）',
    server: 'MiMo TTS 服务暂时不可用（HTTP {status}）。',
    http: 'MiMo TTS 返回 HTTP {status}。',
    network: '连不上 MiMo TTS，请检查网络后再试。',
    streamBroken: 'MiMo TTS 返回的音频流中断了。',
    noAudio: 'MiMo TTS 没有返回音频。',
    playFailed: '播放失败：{why}',
    unknownAction: '未知操作',
    status: '当前状态',
    engine: '朗读引擎',
    engineMimo: '小米 MiMo TTS',
    engineSystem: '系统朗读（say）',
    apiKey: 'MiMo API Key',
    keySet: '已填写',
    keyMissing: '未填写',
    keyHint: '只保存在系统钥匙串里；回复文本会发送到 api.xiaomimimo.com。',
    voice: '音色',
    auto: '自动朗读新回复',
    announceTitle: '自动朗读时播报会话标题',
    readWhenWaiting: 'AI 等待我回复时朗读',
    stopOnSend: '发送新消息时停止朗读',
    on: '开',
    off: '关',
    mimoGroup: 'MiMo TTS 音色',
    systemGroup: '兜底',
    systemVoiceTitle: '系统声音（say）',
    systemVoiceDesc: '离线兜底，使用系统默认声音',
    use: '使用中',
    try: '试听',
    from: '来自 {title}。',
    untitledSession: '未命名会话',
    sampleZh: '你好，回复读出来就是这个声音。',
    sampleEn: 'Hello. This is how a reply will sound.',
  },
}

/**
 * 按界面语言取文案。
 * @param {PluginLocale} locale
 * @returns {(key: string, values?: Record<string, string | number>) => string}
 */
function words(locale) {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (key, values = {}) =>
    (table[key] ?? key).replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}

/**
 * 当作对象用的值，否则 null。
 * @param {unknown} value
 * @returns {Record<string, unknown> | null}
 */
function rec(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : null
}

/**
 * 异常转成一句短文案。
 * @param {unknown} error
 * @returns {string}
 */
function reason(error) {
  const message = rec(error)?.message
  return typeof message === 'string' ? message : String(error ?? '')
}

// ---------- Markdown 清洗 ----------

/**
 * 最后一个路径段，去掉行号。
 * @param {string} path
 */
const lastPart = (path) => (path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? '').replace(/(:\d+)+$/, '')

/**
 * 句中的行内代码：名字读出来，命令或表达式不读。
 * @param {string} code
 * @returns {string}
 */
function inline(code) {
  const text = code.trim()
  if (/^[~.]?[\w@.-]*([/\\][\w@.+-]+)+[/\\]?(:\d+)*$/.test(text)) return ` ${lastPart(text)} `
  return /^[\p{L}\p{N}_.@#$-]{1,40}$/u.test(text) || (/\p{Script=Han}/u.test(text) && text.length <= 40)
    ? ` ${text} `
    : ' '
}

/**
 * 把 Markdown 变成适合朗读的纯文本：去掉代码块、表格、链接地址与标记。
 * `code` 表示删掉过一些代码或表格。沿用官方 read-aloud 的清洗规则。
 * @param {string} markdown
 * @returns {{ text: string, code: boolean }}
 */
function readable(markdown) {
  let code = false
  /** @type {string[]} */
  const kept = []
  /** @type {string | null} */
  let fence = null
  const lines = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .split('\n')
  /** @type {Set<number>} */
  const tableRows = new Set()
  const tableDelimiter = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/
  for (let i = 1; i < lines.length; i++) {
    if (!tableDelimiter.test(lines[i]) || !lines[i - 1].includes('|')) continue
    tableRows.add(i - 1)
    tableRows.add(i)
    for (let j = i + 1; j < lines.length && lines[j].includes('|'); j++) tableRows.add(j)
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const mark = /^\s*(?:>\s*)*(`{3,}|~{3,}|\${2})/.exec(line)?.[1]
    if (fence !== null) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null
      continue
    }
    if (mark) {
      code = true
      const rest = line.slice(line.indexOf(mark) + mark.length)
      if (!rest.includes(mark)) fence = mark
      continue
    }
    if (tableRows.has(i)) {
      code = true
      continue
    }
    if (/^\s*([-*_=]\s*){3,}$/.test(line) || /^\s*\[[^\]]+\]:\s/.test(line)) continue
    kept.push(line)
  }
  const text = kept
    .map((line) => {
      const said = line
        .replace(/^\s*(?:>\s*)+/, '')
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '$1')
        .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
        .replace(/(`+)([\s\S]*?)\1/g, (_all, _marks, inner) => inline(inner))
        .replace(/<?\b(?:https?|file|ftp):\/\/[^\s<>()（）「」，。；、]+>?/gi, ' ')
        .replace(/<\/?[a-z][^>]*>/gi, ' ')
        .replace(
          /(^|[\s(（「“"'：:，,])((?:~|\.{1,2})?(?:[/\\][\w@.+-]+){2,}[/\\]?(?::\d+)*|(?:[\w@.+-]+\/){2,}[\w@.+-]+(?::\d+)*)/g,
          (_all, before, path) => `${before}${lastPart(path)}`,
        )
        .replace(/(\*\*\*|\*\*|~~|\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}_])/gu, '$1')
        .replace(/\[\^[^\]]+\]/g, '')
        .replace(/\\([\\`*_{}[\]()#+.!~>|-])/g, '$1')
        .replace(
          /(?:[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{27BF}\u{2B00}-\u{2BFF}]|\uFE0F|\u200D)/gu,
          ' ',
        )
        .replace(/[ \t]+/g, ' ')
        .replace(/ (?=[，。；：、！？,.;:!?）)])/g, '')
        .trim()
      if (!/[\p{L}\p{N}]/u.test(said)) return ''
      return /[\p{L}\p{N}）)”"'」]$/u.test(said)
        ? `${said}${/\p{Script=Han}/u.test(said) ? '。' : '.'}`
        : said
    })
    .filter(Boolean)
    .join('\n')
  return { text, code: code || (text === '' && /`/.test(markdown)) }
}

// ---------- 分段 ----------

/**
 * 单句超长时按字符硬切，按 Unicode 码点切，不拆 emoji。
 * @param {string} sentence
 * @param {number} max
 * @returns {string[]}
 */
function hardSplit(sentence, max) {
  const chars = Array.from(sentence)
  /** @type {string[]} */
  const pieces = []
  for (let i = 0; i < chars.length; i += max) pieces.push(chars.slice(i, i + max).join(''))
  return pieces
}

/**
 * 拼接相邻句子：中文直接相连，英文之间补空格。
 * @param {string} left
 * @param {string} right
 * @returns {string}
 */
function joinSentences(left, right) {
  if (!left) return right
  return /[A-Za-z0-9.,!?;:'")\]]$/.test(left) && /^[A-Za-z0-9("'[]/.test(right)
    ? `${left} ${right}`
    : `${left}${right}`
}

/**
 * 按句末标点切分句子（英文句号后需有空白或到结尾）。
 * @param {string} paragraph
 * @returns {string[]}
 */
function sentenceParts(paragraph) {
  /** @type {string[]} */
  const parts = []
  let start = 0
  for (let i = 0; i < paragraph.length; i++) {
    const char = paragraph[i]
    const endsSentence =
      '。！？!?；;'.includes(char) || (char === '.' && (i + 1 === paragraph.length || /\s/.test(paragraph[i + 1])))
    if (!endsSentence) continue
    parts.push(paragraph.slice(start, i + 1))
    start = i + 1
  }
  if (start < paragraph.length) parts.push(paragraph.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

/**
 * 按段落切分，每段不超过 max（默认 2000 字）；超长段落再按句子切成多段，仍超长则硬切。
 * MiMo TTS 是 LLM 驱动的，长文本会跑偏：实测约 3000 字还行，约 10000 字开始乱说。
 * @param {string} text
 * @param {number} [max]
 * @returns {string[]}
 */
function splitChunks(text, max = MAX_CHUNK) {
  const limit = Math.max(1, Math.floor(max))
  /** @type {string[]} */
  const chunks = []
  for (const paragraph of text.split(/\n+/)) {
    const trimmed = paragraph.trim()
    if (!trimmed) continue
    if (trimmed.length <= limit) {
      chunks.push(trimmed)
      continue
    }
    const sentences = sentenceParts(trimmed)
    /** @type {string[]} */
    const pieces = []
    for (const sentence of sentences.length > 0 ? sentences : [trimmed]) {
      if (sentence.length <= limit) pieces.push(sentence)
      else pieces.push(...hardSplit(sentence, limit))
    }
    let buf = ''
    for (const piece of pieces) {
      if (!buf) {
        buf = piece
      } else if (joinSentences(buf, piece).length <= limit) {
        buf = joinSentences(buf, piece)
      } else {
        chunks.push(buf)
        buf = piece
      }
    }
    if (buf) chunks.push(buf)
  }
  return chunks
}

// ---------- Base64 与 WAV ----------

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** @type {Int16Array} */
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1)
  for (let i = 0; i < B64_ALPHABET.length; i++) table[B64_ALPHABET.charCodeAt(i)] = i
  table['-'.charCodeAt(0)] = 62
  table['_'.charCodeAt(0)] = 63
  return table
})()

/**
 * Base64（标准或 URL-safe、有无填充都可）解码成字节。
 * @param {string} input
 * @returns {Uint8Array}
 */
function base64Decode(input) {
  const clean = input.replace(/\s+/g, '').replace(/=+$/, '')
  if (clean.length % 4 === 1) throw new Error('invalid base64')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let at = 0
  let buffer = 0
  let bits = 0
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i)
    const value = code < 128 ? B64_LOOKUP[code] : -1
    if (value < 0) throw new Error('invalid base64')
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (buffer >> bits) & 0xff
      buffer &= (1 << bits) - 1
    }
  }
  return out.subarray(0, at)
}

/**
 * 字节编码成标准 Base64。
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function base64Encode(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1] : 0
    const b2 = has2 ? bytes[i + 2] : 0
    out += B64_ALPHABET[b0 >> 2]
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)]
    out += has1 ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '='
    out += has2 ? B64_ALPHABET[b2 & 63] : '='
  }
  return out
}

/**
 * 给 24kHz 单声道 PCM16LE 加上 WAV 头。
 * @param {Uint8Array} pcm
 * @returns {Uint8Array}
 */
function wavBytes(pcm) {
  const header = new Uint8Array(44)
  const view = new DataView(header.buffer)
  /** @type {(offset: number, text: string) => void} */
  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i++) header[offset + i] = text.charCodeAt(i)
  }
  const dataLength = pcm.length
  const byteRate = SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8)
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, CHANNELS, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, CHANNELS * (BITS_PER_SAMPLE / 8), true)
  view.setUint16(34, BITS_PER_SAMPLE, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataLength, true)
  const out = new Uint8Array(44 + dataLength)
  out.set(header, 0)
  out.set(pcm, 44)
  return out
}

// ---------- MiMo 请求与错误 ----------

/**
 * 构造 MiMo TTS 的流式请求体。
 * @param {string} text
 * @param {{ voice?: string, style?: string }} [options]
 * @returns {{ model: string, messages: { role: 'user' | 'assistant', content: string }[], audio: { format: 'pcm16', voice: string }, stream: true }}
 */
function buildRequest(text, options = {}) {
  const style = (options.style ?? '').trim()
  /** @type {{ role: 'user' | 'assistant', content: string }[]} */
  const messages = []
  if (style) messages.push({ role: 'user', content: style })
  messages.push({ role: 'assistant', content: text })
  return {
    model: TTS_MODEL,
    messages,
    audio: { format: 'pcm16', voice: options.voice ?? DEFAULT_VOICE },
    stream: true,
  }
}

/**
 * 从接口错误体里取一句短说明。
 * @param {string} body
 * @returns {string}
 */
function errorDetail(body) {
  const trimmed = body.trim()
  if (!trimmed) return ''
  try {
    const root = rec(JSON.parse(trimmed))
    const err = rec(root?.error)
    const message =
      typeof err?.message === 'string'
        ? err.message
        : typeof root?.message === 'string'
          ? root.message
          : typeof root?.error === 'string'
            ? root.error
            : ''
    return message.replace(/\s+/g, ' ').slice(0, 120)
  } catch {
    return trimmed.replace(/\s+/g, ' ').slice(0, 120)
  }
}

/**
 * HTTP 状态码转成面向用户的错误文案。
 * @param {number} status
 * @param {string} body
 * @param {PluginLocale} locale
 * @returns {string}
 */
function httpErrorMessage(status, body, locale) {
  const say = words(locale)
  if (status === 401) return say('badKey')
  if (status === 403) return say('forbidden')
  if (status === 402 || status === 429) return say('rateLimited')
  if (status >= 500) return say('server', { status })
  if (status === 400) {
    const detail = errorDetail(body)
    const separator = locale === 'zh-CN' ? '：' : ': '
    return `${say('badRequest', { status })}${detail ? `${separator}${detail}` : ''}`
  }
  return say('http', { status })
}

/**
 * 音色说明。
 * @param {MimoVoice} voice
 * @param {PluginLocale} locale
 * @returns {string}
 */
function voiceDescription(voice, locale) {
  if (locale === 'zh-CN') {
    return `${voice.lang === 'zh' ? '中文' : '英文'} · ${voice.gender === 'female' ? '女声' : '男声'}`
  }
  return `${voice.lang === 'zh' ? 'Chinese' : 'English'} · ${voice.gender}`
}

// ---------- 状态与设置 ----------

/** @type {Job | null} */
let playingJob = null
/** @type {Job[]} */
let waiting = []
/** 每次停止或新任务递增；旧任务醒来看到不一致就安静退出。 */
let generation = 0
/** 用户发送消息的序号；收尾中的旧自动朗读醒来发现递增了就不再开始。 */
let sendEpoch = 0
/** @type {Run | null} */
let currentRun = null
/** @type {Set<string>} */
const activeHandles = new Set()

/** @returns {Promise<Engine>} */
async function engineOf() {
  const value = await kettu.call('settings.get', 'engine')
  return value === 'system' ? 'system' : 'mimo'
}

/** @returns {Promise<string>} */
async function voiceOf() {
  const value = await kettu.call('settings.get', 'voice')
  return typeof value === 'string' && MIMO_VOICES.some((voice) => voice.id === value) ? value : DEFAULT_VOICE
}

/** @returns {Promise<string | null>} */
async function apiKeyOf() {
  const key = await kettu.call('settings.secret', 'apiKey')
  return typeof key === 'string' && key.trim() !== '' ? key.trim() : null
}

/** @returns {Promise<boolean>} */
async function hasKey() {
  return (await apiKeyOf()) !== null
}

/** 默认开启；老用户或未明确关闭时都按开启处理。 @returns {Promise<boolean>} */
async function stopOnSendEnabled() {
  return (await kettu.call('settings.get', 'stopOnSend')) !== false
}

/** 默认开启：自动朗读前先报会话标题，方便分辨哪个会话在说话。 @returns {Promise<boolean>} */
async function announceTitleEnabled() {
  return (await kettu.call('settings.get', 'announceTitle')) !== false
}

/** 默认开启：AI 弹出问题卡等待回复时，先读它说的话和问题卡文本。 @returns {Promise<boolean>} */
async function readWhenWaitingEnabled() {
  return (await kettu.call('settings.get', 'readWhenWaiting')) !== false
}

/** @returns {Promise<PluginLocale>} */
async function localeOf() {
  try {
    return await kettu.call('app.locale')
  } catch {
    return 'en'
  }
}

/** 更新 composer 下方状态栏的那一行。 */
async function show() {
  const say = words(await localeOf())
  if (!playingJob) {
    await kettu.call('ui.setItem', 'speaking', null)
    return
  }
  const details = []
  if (playingJob.about) details.push(playingJob.about)
  details.push(say('speaking'))
  if (playingJob.chunkLabel) details.push(playingJob.chunkLabel)
  if (waiting.length > 0) details.push(say('waiting', { count: waiting.length }))
  details.push(say('stop'))
  /** @type {SlotItem} */
  const item = {
    text: say('stopReading').slice(0, 80),
    detail: details.join(' · ').slice(0, 200),
    tone: 'info',
  }
  await kettu.call('ui.setItem', 'speaking', item)
}

/** 关闭所有正在等待的音频网络句柄，让挂起的 network.read 尽快失败。 */
function closeActiveNetwork() {
  for (const handle of activeHandles) {
    activeHandles.delete(handle)
    void kettu.call('network.close', handle).catch(() => {})
  }
}

/**
 * 让当前播放与在途请求失效：递增 generation、关闭音频句柄、结束并终止当前进程。
 * 不修改任务队列，由 stop 与 startJob 各自决定；返回终止进程的请求（若有）。
 * @returns {Promise<unknown> | null}
 */
function invalidate() {
  generation += 1
  closeActiveNetwork()
  const run = currentRun
  currentRun = null
  if (!run) return null
  run.stopped = true
  run.finish({ stopped: true })
  return kettu.call('process.kill', { id: run.id }).catch(() => {})
}

/**
 * 停止当前播放并清空队列。
 * @returns {Promise<boolean>} 之前是否确实有东西在朗读或排队
 */
async function stop() {
  const had = playingJob !== null || currentRun !== null || waiting.length > 0
  playingJob = null
  waiting = []
  const killing = invalidate()
  await show()
  if (killing) await killing
  return had
}

// ---------- 进程播放 ----------

/**
 * 登记一个 process.start 启动的进程，返回可等待的结果。
 * @param {{ id: string }} started
 * @returns {{ run: Run, promise: Promise<PlayResult> }}
 */
function trackRun(started) {
  /** @type {(result: PlayResult) => void} */
  let settle = () => {}
  const promise = new Promise((/** @type {(result: PlayResult) => void} */ resolve) => {
    settle = resolve
  })
  /** @type {Run} */
  const run = {
    id: started.id,
    stopped: false,
    stderr: '',
    settled: false,
    finish(result) {
      if (run.settled) return
      run.settled = true
      if (currentRun === run) currentRun = null
      settle(result)
    },
  }
  currentRun = run
  return { run, promise }
}

/**
 * 启动一个播放进程并跟踪它；任务在启动前后失效时立即结束它。
 * @param {import('../index').PluginProgram} program
 * @param {number} token
 * @param {(key: string, values?: Record<string, string | number>) => string} say
 * @returns {Promise<{ run: Run, promise: Promise<PlayResult> } | null>}
 */
async function startTracked(program, token, say) {
  if (token !== generation) return null
  let started
  try {
    started = await kettu.call('process.start', program)
  } catch (error) {
    throw new Error(say('playFailed', { why: reason(error) }))
  }
  const tracked = trackRun(started)
  if (token !== generation) {
    tracked.run.stopped = true
    tracked.run.finish({ stopped: true })
    await kettu.call('process.kill', { id: tracked.run.id }).catch(() => {})
    return null
  }
  return tracked
}

/**
 * 启动 afplay（通过固定的 sh 脚本把标准输入写成临时 WAV），分块送入 WAV 字节。
 * @param {Uint8Array} pcm
 * @param {number} token
 * @param {(key: string, values?: Record<string, string | number>) => string} say
 * @returns {Promise<PlayResult>}
 */
async function playPcm(pcm, token, say) {
  const tracked = await startTracked({ command: '/bin/sh', args: ['-c', PLAY_SCRIPT] }, token, say)
  if (!tracked) return { stopped: true }
  const { run, promise } = tracked
  const wav = wavBytes(pcm)
  try {
    let sent = 0
    while (sent < wav.length) {
      if (run.stopped || run.settled) break
      const end = Math.min(sent + SEND_CHUNK, wav.length)
      const last = end >= wav.length
      await kettu.call('process.write', {
        id: run.id,
        base64: base64Encode(wav.subarray(sent, end)),
        ...(last ? { end: true } : {}),
      })
      sent = end
    }
  } catch (error) {
    if (!run.settled) {
      await kettu.call('process.kill', { id: run.id }).catch(() => {})
      run.finish({ failed: true, why: reason(error) })
    }
  }
  return promise
}

/**
 * 用系统 say 朗读（离线兜底），文本走标准输入。
 * @param {string} text
 * @param {number} token
 * @param {(key: string, values?: Record<string, string | number>) => string} say
 * @returns {Promise<PlayResult>}
 */
async function playSay(text, token, say) {
  const tracked = await startTracked({ command: 'say', args: ['-f', '-'] }, token, say)
  if (!tracked) return { stopped: true }
  const { run, promise } = tracked
  try {
    await kettu.call('process.write', { id: run.id, text, end: true })
  } catch (error) {
    if (!run.settled) {
      await kettu.call('process.kill', { id: run.id }).catch(() => {})
      run.finish({ failed: true, why: reason(error) })
    }
  }
  return promise
}

// ---------- MiMo 流式合成 ----------

/**
 * 调用 MiMo TTS 流式接口，按 SSE 收 base64 PCM16 分片，拼成完整 PCM 字节。
 * @param {string} text
 * @param {Job} job
 * @param {number} token
 * @returns {Promise<Uint8Array>}
 */
async function synthMimo(text, job, token) {
  if (token !== generation) throw new Error('stopped')
  const locale = await localeOf()
  const say = words(locale)
  const key = await apiKeyOf()
  if (!key) throw new Error(say('noKey'))
  const voice = job.voice ?? (await voiceOf())
  const styleValue = await kettu.call('settings.get', 'style')
  const style = typeof styleValue === 'string' ? styleValue.trim() : ''
  if (token !== generation) throw new Error('stopped')
  const body = JSON.stringify(buildRequest(text, { voice, style }))
  let opened
  try {
    opened = await kettu.call('network.open', TTS_URL, {
      method: 'POST',
      headers: {
        'api-key': key,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body,
      timeoutMs: 30_000,
    })
  } catch {
    if (token !== generation) throw new Error('stopped')
    throw new Error(say('network'))
  }
  if (token !== generation) {
    await kettu.call('network.close', opened.handle).catch(() => {})
    throw new Error('stopped')
  }
  const handle = opened.handle
  activeHandles.add(handle)
  try {
    if (opened.status < 200 || opened.status >= 300) {
      let detail = ''
      let empties = 0
      try {
        for (let i = 0; i < 4; i++) {
          const part = await kettu.call('network.read', handle)
          if (part.data === '' && !part.done) {
            empties += 1
            if (empties >= 2) break
            continue
          }
          empties = 0
          detail += part.data
          if (part.done || detail.length > 4096) break
        }
      } catch {
        // 错误体读不到也没关系，按状态码给文案
      }
      throw new Error(httpErrorMessage(opened.status, detail, locale))
    }

    /** @type {Uint8Array[]} */
    const audioParts = []
    let total = 0
    let pending = ''

    /**
     * 处理 SSE 文本块，取出 delta.audio.data 并解码累加。
     * @param {string} chunk
     * @param {boolean} flush
     */
    const consume = (chunk, flush) => {
      pending = (pending + chunk).replace(/\r\n/g, '\n')
      const split = pending.split('\n\n')
      /** @type {string[]} */
      const blocks = flush ? split.filter(Boolean) : split.slice(0, -1)
      pending = flush ? '' : (split[split.length - 1] ?? '')
      for (const block of blocks) {
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
          .trim()
        if (!data || data === '[DONE]') continue
        let json
        try {
          json = JSON.parse(data)
        } catch {
          throw new Error(say('streamBroken'))
        }
        const record = rec(json)
        const error = rec(record?.error)
        if (error) {
          const message = typeof error.message === 'string' ? error.message.replace(/\s+/g, ' ').slice(0, 120) : ''
          throw new Error(`${say('streamBroken')}${message ? ` ${message}` : ''}`)
        }
        const choices = Array.isArray(record?.choices) ? record.choices : []
        const choice = rec(choices[0])
        const delta = rec(choice?.delta) ?? rec(choice?.message)
        const audio = rec(delta?.audio)
        const data64 = typeof audio?.data === 'string' ? audio.data : ''
        if (!data64) continue
        let bytes
        try {
          bytes = base64Decode(data64)
        } catch {
          throw new Error(say('streamBroken'))
        }
        if (bytes.length > 0) {
          audioParts.push(bytes)
          total += bytes.length
        }
      }
    }

    let emptyReads = 0
    for (;;) {
      if (token !== generation) throw new Error('stopped')
      let part
      try {
        part = await kettu.call('network.read', handle)
      } catch {
        if (token !== generation) throw new Error('stopped')
        throw new Error(say(audioParts.length > 0 ? 'streamBroken' : 'network'))
      }
      if (part.data === '' && !part.done) {
        emptyReads += 1
        if (emptyReads >= 2) throw new Error(say('streamBroken'))
        continue
      }
      emptyReads = 0
      consume(part.data, part.done)
      if (part.done) break
    }
    if (total === 0 || audioParts.length === 0) throw new Error(say('noAudio'))
    const out = new Uint8Array(total)
    let at = 0
    for (const piece of audioParts) {
      out.set(piece, at)
      at += piece.length
    }
    return out
  } finally {
    activeHandles.delete(handle)
    await kettu.call('network.close', handle).catch(() => {})
  }
}

/**
 * 朗读一个任务：MiMo 分段合成并顺序播放，边播边合成下一段；系统引擎整段交给 say。
 * @param {Job} job
 * @param {number} token
 */
async function playJob(job, token) {
  const say = words(await localeOf())
  const engine = job.engine ?? (await engineOf())
  if (engine === 'system') {
    job.chunkLabel = ''
    await show()
    const result = await playSay(job.text, token, say)
    if (token !== generation || result.stopped) return
    if (result.failed) throw new Error(say('playFailed', { why: result.why ?? '' }))
    return
  }

  const chunks = splitChunks(job.text)
  if (chunks.length === 0) throw new Error(say('empty'))
  if (token !== generation) return
  let next = synthMimo(chunks[0], job, token)
  // 停止时它可能失败而没人再 await；提前挂上 catch，避免未处理拒绝
  next.catch(() => {})

  for (let i = 0; i < chunks.length; i++) {
    if (token !== generation) return
    job.chunkLabel = chunks.length > 1 ? say('chunk', { index: i + 1, total: chunks.length }) : ''
    await show()
    if (token !== generation) return
    let audio
    try {
      audio = await next
    } catch (error) {
      if (token !== generation) return
      throw error
    }
    if (token !== generation) return
    if (audio.length === 0) throw new Error(say('noAudio'))
    if (i + 1 < chunks.length) {
      next = synthMimo(chunks[i + 1], job, token)
      next.catch(() => {})
    }
    const result = await playPcm(audio, token, say)
    if (token !== generation || result.stopped) return
    if (result.failed) throw new Error(say('playFailed', { why: result.why ?? '' }))
  }
}

/**
 * 开始朗读一个任务，播完后接着处理排队中的任务。
 * @param {Job} job
 */
async function startJob(job) {
  // 每个任务拿新的 token；即使有并发点击/排队竞争，旧任务也会立刻失效
  invalidate()
  const token = generation
  playingJob = job
  await show()
  /** @type {string | null} */
  let problem = null
  try {
    await playJob(job, token)
  } catch (error) {
    if (token === generation) problem = reason(error)
  }
  if (token !== generation || playingJob !== job) return
  if (problem !== null) {
    waiting = []
    invalidate()
    playingJob = null
    await kettu.call('ui.toast', problem.slice(0, 300), 'danger').catch(() => {})
    await show()
    return
  }
  playingJob = null
  const next = waiting.shift()
  if (next) {
    void startJob(next)
    return
  }
  await show()
}

// ---------- 事件接线 ----------

kettu.on('process.output', ({ id, stream, text }) => {
  if (currentRun?.id === id && stream === 'stderr') {
    currentRun.stderr = (currentRun.stderr + text).slice(-400)
  }
})

kettu.on('process.exit', ({ id, exitCode }) => {
  const run = currentRun
  if (!run || run.id !== id) return
  if (run.stopped) {
    run.finish({ stopped: true })
    return
  }
  if (exitCode === 0) {
    run.finish({ ok: true })
    return
  }
  const last = run.stderr.trim().split('\n').pop() ?? ''
  const why = last ? last.slice(0, 160) : `exit ${exitCode === null ? 'signal' : exitCode}`
  run.finish({ failed: true, why })
})

kettu.on('slot.item', () => null)

kettu.on('slot.run', async (request) => {
  const { slot, id, locale } = request
  if (slot === 'statusbar.item') {
    await stop()
    return
  }
  if (slot !== 'message.action' || id !== 'read') return
  const say = words(locale)
  const { text, code } = readable(request.text ?? '')
  const same = text !== '' && playingJob?.text === text
  await stop()
  if (same) return
  if (!text) return { notice: say(code ? 'onlyCode' : 'empty') }
  const engine = await engineOf()
  if (engine === 'mimo' && !(await hasKey())) return { error: say('noKey') }
  void startJob({ text, about: '' })
  return { notice: say('startedHint') }
})

kettu.on('action.run', async ({ action, locale }) => {
  if (action !== 'stop') return
  const say = words(locale)
  return { notice: say((await stop()) ? 'stopped' : 'nothing') }
})

/**
 * 暂存每个会话当前的流式输出，按 entry 拼接；tool 之后的 reply 才是最终回复。
 * @type {Map<string, { entries: Map<string, string>, trailing: string[] }>}
 */
const capturedReplies = new Map()

/**
 * 记录 session.output 的 reply 分片，忽略思考过程（thinking）与工具输出（tool）。
 * @param {{ sessionId: string, chunks: import('../index').SessionOutputChunk[] }} event
 */
function captureOutput({ sessionId, chunks }) {
  let captured = capturedReplies.get(sessionId)
  if (!captured) {
    captured = { entries: new Map(), trailing: [] }
    capturedReplies.set(sessionId, captured)
  }
  for (const chunk of chunks) {
    if (chunk.kind !== 'reply') {
      // 思考不打断同一段最终回复；工具步骤之后才开始的 reply 才是最终回复
      if (chunk.kind === 'tool') captured.trailing = []
      continue
    }
    const prior = captured.entries.get(chunk.entry)
    const text = chunk.replace === true || prior === undefined ? chunk.text : prior + chunk.text
    captured.entries.set(chunk.entry, text)
    if (!captured.trailing.includes(chunk.entry)) captured.trailing.push(chunk.entry)
  }
}

/**
 * 取走并清空某会话的最终回复文本（多个连续 reply entry 用空行拼接）。
 * @param {string} sessionId
 * @returns {string}
 */
function takeCapturedReply(sessionId) {
  const captured = capturedReplies.get(sessionId)
  if (!captured) return ''
  capturedReplies.delete(sessionId)
  return captured.trailing
    .map((entry) => captured.entries.get(entry) ?? '')
    .filter((text) => text !== '')
    .join('\n\n')
}

kettu.on('session.output', captureOutput)

/** 等 session.output 的 250ms 批处理刷出，再取提问前的回复文本。 */
const WAIT_OUTPUT_SETTLE_MS = 300
/** 问题卡的通用标题（没拿到具体问题时不必读这些）。 */
const GENERIC_QUESTION_TITLE = /^(?:ask(?:\s+the)?\s+user(?:\s+a)?\s+question|request_user_input(?:_async)?|ask|提问|询问用户|向用户提问)$/i

/**
 * 从工具调用 input 中提取问题卡的问题与选项。
 * @param {unknown} input
 * @returns {string[]}
 */
function questionLinesFromInput(input) {
  if (typeof input !== 'string' || input.trim() === '') return []
  let parsed
  try {
    parsed = JSON.parse(input)
  } catch {
    return []
  }
  const root = rec(parsed)
  if (!root) return []
  const list = Array.isArray(root.questions) ? root.questions : []
  /** @type {string[]} */
  const lines = []
  for (const item of list) {
    if (typeof item === 'string') {
      if (item.trim() !== '') lines.push(item.trim())
      continue
    }
    const entry = rec(item)
    if (!entry) continue
    const question =
      typeof entry.question === 'string'
        ? entry.question.trim()
        : typeof entry.title === 'string'
          ? entry.title.trim()
          : typeof entry.header === 'string'
            ? entry.header.trim()
            : ''
    if (question === '') continue
    /** @type {string[]} */
    const options = []
    if (Array.isArray(entry.options)) {
      for (const option of entry.options) {
        if (typeof option === 'string') {
          if (option.trim() !== '') options.push(option.trim())
          continue
        }
        const record = rec(option)
        if (!record) continue
        const label = typeof record.label === 'string' ? record.label.trim() : typeof record.name === 'string' ? record.name.trim() : typeof record.title === 'string' ? record.title.trim() : ''
        if (label !== '') options.push(label)
      }
    }
    if (options.length === 0) {
      lines.push(question)
    } else {
      const spacer = /[。！？!?；;：:]$/.test(question) ? '' : '。'
      const numbered = options.map((label, index) => `${index + 1}. ${label}`).join('；')
      lines.push(`${question}${spacer}选项：${numbered}。`)
    }
  }
  if (lines.length === 0 && typeof root.question === 'string' && root.question.trim() !== '') lines.push(root.question.trim())
  return lines
}

/**
 * 从最后一轮 pending 的工具调用里找出问题卡文本与缓存的去重 key。
 * @param {import('../index').SessionTurn[]} turns
 * @returns {{ text: string, key: string }}
 */
function pendingQuestionFromTurns(turns) {
  const last = turns[turns.length - 1]
  const tools = Array.isArray(last?.tools) ? last.tools : []
  /** @type {string[]} */
  const inputLines = []
  /** @type {string[]} */
  const inputIds = []
  /** @type {string[]} */
  const fallbackLines = []
  /** @type {string[]} */
  const fallbackIds = []
  for (const tool of tools) {
    if (tool.status !== 'pending' && tool.status !== 'in_progress') continue
    const fromInput = questionLinesFromInput(tool.input)
    if (fromInput.length > 0) {
      inputLines.push(...fromInput)
      inputIds.push(tool.id)
      continue
    }
    if (tool.kind === 'other' && (tool.input === null || tool.input.trim() === '')) {
      const title = typeof tool.title === 'string' ? tool.title.trim() : ''
      if (title !== '' && !GENERIC_QUESTION_TITLE.test(title)) {
        fallbackLines.push(title)
        fallbackIds.push(tool.id)
      }
    }
  }
  // 优先用带 input.questions 的真实提问工具；Kettu 会同时建一个 pi-ui 卡片的 title 占位条目，
  // 有 input 时不能再把它的标题算进去，否则同一问题会被拼成两段重复朗读。
  const useInput = inputLines.length > 0
  const text = [...new Set(useInput ? inputLines : fallbackLines)].join('\n')
  const ids = useInput ? inputIds : fallbackIds
  return { text, key: text === '' ? '' : ids.length > 0 ? ids.join(',') : text }
}

/**
 * 从最后一轮 pending 的工具调用里找出问题卡文本（兼容 input.questions 与 title 两种形态）。
 * @param {import('../index').SessionTurn[]} turns
 * @returns {string}
 */
function questionTextFromTurns(turns) {
  return pendingQuestionFromTurns(turns).text
}

/**
 * 读取会话当前等待中的问题卡文本与去重 key；读不到或不是问题时返回空。
 * @param {string} sessionId
 * @returns {Promise<{ text: string, key: string }>}
 */
async function pendingQuestion(sessionId) {
  try {
    const { turns } = await kettu.call('sessions.read', { id: sessionId, limit: 1, tools: true })
    return pendingQuestionFromTurns(turns)
  } catch {
    return { text: '', key: '' }
  }
}

/**
 * 把一条自动朗读文本放进同一套播放/排队流程。
 * @param {{ id: string, title: string | null, parentId: string | null, archived: boolean }} session
 * @param {string} reply
 * @param {number} epoch
 */
async function queueAutoReply(session, reply, epoch) {
  const { text, code } = readable(reply)
  if (!text && !code) return
  const say = words(await localeOf())
  const engine = await engineOf()
  if (engine === 'mimo' && !(await hasKey())) {
    await kettu.call('ui.toast', say('noKey'), 'warning')
    return
  }
  const surfaceTitle = typeof session.title === 'string' && session.title.trim() !== '' ? session.title.trim() : say('untitledSession')
  const about = surfaceTitle.slice(0, 80)
  const said = text || say('onlyCode')
  const prefix = (await announceTitleEnabled()) ? say('from', { title: about }) : ''
  const spoken = `${prefix}${said}`
  if (epoch !== sendEpoch) return
  if (!playingJob) {
    void startJob({ text: spoken, about })
    return
  }
  if (waiting.length >= MOST_WAITING) return
  waiting.push({ text: spoken, about })
  await show()
}

kettu.on('session.turnEnded', async ({ session, outcome }) => {
  const epoch = sendEpoch
  lastWaitingRead.delete(session.id)
  const reply = takeCapturedReply(session.id)
  if (outcome !== 'end_turn' || session.parentId || session.archived) return
  if (!(await kettu.call('settings.get', 'auto'))) return
  await queueAutoReply(session, reply, epoch)
})

/** 已朗读过的等待问题，避免同一次提问卡因重复/并发事件被反复朗读。 */
const lastWaitingRead = new Map()
/** 正在处理 needsUser 的会话，防止并发重复事件同时通过检查。 */
const waitingInFlight = new Set()

kettu.on('session.needsUser', async ({ session, reason }) => {
  if (reason !== 'permission' || session.parentId || session.archived) return
  if (waitingInFlight.has(session.id)) return
  waitingInFlight.add(session.id)
  try {
    if (!(await kettu.call('settings.get', 'auto'))) return
    if (!(await readWhenWaitingEnabled())) return
    const epoch = sendEpoch
    await new Promise((resolve) => setTimeout(() => resolve(undefined), WAIT_OUTPUT_SETTLE_MS))
    if (epoch !== sendEpoch) return
    const question = await pendingQuestion(session.id)
    if (question.text === '') return
    const seen = lastWaitingRead.get(session.id)
    if (seen && (seen.key === question.key || seen.text === question.text)) return
    if (epoch !== sendEpoch) return
    lastWaitingRead.set(session.id, question)
    const reply = takeCapturedReply(session.id).trim()
    const combined = reply !== '' && !question.text.includes(reply) ? `${reply}\n\n${question.text}` : question.text
    await queueAutoReply(session, combined, epoch)
  } finally {
    waitingInFlight.delete(session.id)
  }
})

kettu.on('session.beforeSend', async ({ sessionId }) => {
  if (!(await stopOnSendEnabled())) return
  sendEpoch += 1
  if (typeof sessionId === 'string') lastWaitingRead.delete(sessionId)
  if (playingJob !== null || currentRun !== null || waiting.length > 0) {
    void stop().catch(() => {})
  }
})

kettu.on('settings.changed', async ({ key }) => {
  if (key === 'engine' || key === 'voice' || key === 'style') await stop()
  if (
    key === 'apiKey' ||
    key === 'engine' ||
    key === 'voice' ||
    key === 'auto' ||
    key === 'announceTitle' ||
    key === 'readWhenWaiting' ||
    key === 'stopOnSend'
  ) {
    await kettu.call('views.refresh', { view: 'voices' })
  }
})

kettu.on('view.data', async ({ view, locale }) => {
  if (view !== 'voices') return
  const say = words(locale)
  const engine = await engineOf()
  const voice = await voiceOf()
  const auto = Boolean(await kettu.call('settings.get', 'auto'))
  const announceTitle = await announceTitleEnabled()
  const readWhenWaiting = await readWhenWaitingEnabled()
  const stopOnSend = await stopOnSendEnabled()
  const keySet = await hasKey()
  /** @type {ViewBadge[]} */
  const keyBadge = [{ text: keySet ? say('keySet') : say('keyMissing'), tone: keySet ? 'success' : 'warning' }]
  /** @type {ViewRow[]} */
  const rows = [
    {
      id: 'status-engine',
      title: say('engine'),
      subtitle: engine === 'mimo' ? say('engineMimo') : say('engineSystem'),
      icon: 'settings',
      group: 'status',
    },
    {
      id: 'status-key',
      title: say('apiKey'),
      subtitle: say('keyHint'),
      badges: keyBadge,
      group: 'status',
    },
    {
      id: 'status-voice',
      title: say('voice'),
      subtitle: engine === 'mimo' ? voice : say('systemVoiceTitle'),
      group: 'status',
    },
    {
      id: 'status-auto',
      title: say('auto'),
      end: auto ? say('on') : say('off'),
      group: 'status',
    },
    {
      id: 'status-announce',
      title: say('announceTitle'),
      end: announceTitle ? say('on') : say('off'),
      group: 'status',
    },
    {
      id: 'status-read-waiting',
      title: say('readWhenWaiting'),
      end: readWhenWaiting ? say('on') : say('off'),
      group: 'status',
    },
    {
      id: 'status-stop-send',
      title: say('stopOnSend'),
      end: stopOnSend ? say('on') : say('off'),
      group: 'status',
    },
  ]
  for (const item of MIMO_VOICES) {
    rows.push({
      id: `mimo:${item.id}`,
      title: item.title,
      subtitle: voiceDescription(item, locale),
      end: 'MiMo TTS',
      icon: 'comment',
      group: 'mimo',
      badges: engine === 'mimo' && voice === item.id ? [{ text: say('use'), tone: 'success' }] : [],
      actions: [{ id: 'try', label: say('try'), icon: 'play' }],
    })
  }
  rows.push({
    id: 'system:say',
    title: say('systemVoiceTitle'),
    subtitle: say('systemVoiceDesc'),
    icon: 'comment',
    group: 'system',
    badges: engine === 'system' ? [{ text: say('use'), tone: 'success' }] : [],
    actions: [{ id: 'try', label: say('try'), icon: 'play' }],
  })
  /** @type {ListViewData} */
  const data = {
    scope: [say('scope')],
    groups: [
      { id: 'status', title: say('status') },
      { id: 'mimo', title: say('mimoGroup') },
      { id: 'system', title: say('systemGroup') },
    ],
    rows,
  }
  return data
})

kettu.on('view.action', async (request) => {
  const { view, action, row, locale } = request
  if (view !== 'voices' || !row) return
  const say = words(locale)
  if (action !== 'try') return { error: say('unknownAction') }
  await stop()
  if (row === 'system:say') {
    void startJob({ text: say('sampleZh'), about: say('systemVoiceTitle'), engine: 'system' })
    return { notice: say('trying') }
  }
  const voiceId = row.startsWith('mimo:') ? row.slice('mimo:'.length) : ''
  const voice = MIMO_VOICES.find((item) => item.id === voiceId)
  if (!voice) return { error: say('unknownAction') }
  if (!(await hasKey())) return { error: say('noKey') }
  const sample = voice.lang === 'zh' ? say('sampleZh') : say('sampleEn')
  void startJob({ text: sample, about: voice.title, engine: 'mimo', voice: voice.id })
  return { notice: say('trying') }
})

exports.__internals = {
  readable,
  splitChunks,
  base64Encode,
  base64Decode,
  wavBytes,
  buildRequest,
  httpErrorMessage,
  questionTextFromTurns,
}
