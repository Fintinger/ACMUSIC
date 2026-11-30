/**
 * 桌面歌词桥（网页端）
 *
 * 浏览器里没有「透明置顶窗口」这种东西，所以桌面歌词只能交给一个本机小进程去画。
 * 这个文件负责和那个进程（仓库里的 desktop-lyric/）握手：
 *
 *   歌曲信息 + 解析好的歌词 ──▶ ws://127.0.0.1:3721
 *   播放进度（每帧报一次）    ──▶ 同上
 *   桌面上的播放/切歌按钮     ◀── { type:'command' }
 *
 * 三条设计约束：
 * 1. **不改造播放链路**。进度从 PlayerCore 的 timeNow watcher 顺手带出来，
 *    歌词从 MusicPlayer 已经解析好的 rows 直接转，桥不在中间做任何状态。
 * 2. **连不上必须是常态**。绝大多数用户没装那个小进程，此时所有调用都是空操作，
 *    只有 enabled 之后才会真的尝试连接（面板上的按钮点了才 enabled）。
 * 3. **网页始终是播放器的拥有者**。桌面窗只发 command，不碰队列。
 */

const STORAGE_KEY = 'acmusic_desktop_lyric'
const TOKEN_KEY = 'acmusic_desktop_lyric_token'
const PORT = 3721
const RETRY_MIN = 1200
const RETRY_MAX = 8000

let socket = null
let enabled = false
let token = ''
try { token = window.localStorage.getItem(TOKEN_KEY) || '' } catch (e) { token = '' }
/**
 * idle        未开启
 * unpaired    未配对（没有 token）
 * connecting  正在连
 * connected   已连上
 * offline     曾开启，但连不上（组件没跑）
 * unsupported 浏览器不支持
 */
let status = 'idle'
let retryDelay = RETRY_MIN
let retryTimer = null

const statusListeners = []
const commandListeners = []
const offsetListeners = []

let pendingTrack = null
let pendingLyric = null
let pendingAccent = ''
let pendingPalette = null
let lastPosition = null
/**
 * 歌词偏移（毫秒，正值 = 歌词延后）。存在伴生窗的 settings.json 里，
 * 这里只是镜像——用户在哪边调都要两边一起动，所以同一条 ws 上带下来。
 */
let lyricOffset = 0

/* ------------------------------------------------------------------ 小工具 */

export function isSupported() {
  return typeof window !== 'undefined' && typeof window.WebSocket === 'function'
}

function emitStatus() {
  statusListeners.forEach((fn) => {
    try { fn(status) } catch (e) { /* 监听者自己的锅 */ }
  })
}

function persist(on) {
  try { window.localStorage.setItem(STORAGE_KEY, on ? '1' : '0') } catch (e) { /* 隐私模式 */ }
}

function send(payload) {
  if (!socket || socket.readyState !== 1) return false
  try {
    socket.send(JSON.stringify(payload))
    return true
  } catch (e) {
    return false
  }
}

function readAccent() {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--theme-accent-rgb')
    return (v || '').trim()
  } catch (e) {
    return ''
  }
}

/** 歌词正文可能带富文本标签（网页上用 v-html 渲染），桌面窗只要纯文本 */
function plainText(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim()
}

/* ------------------------------------------------------------------ 连接 */

function connect() {
  if (!enabled || !isSupported() || socket) return
  if (!token) {
    status = 'unpaired'
    emitStatus()
    return
  }
  status = 'connecting'
  emitStatus()

  let ws
  try {
    ws = new WebSocket('ws://127.0.0.1:' + PORT)
  } catch (e) {
    status = 'offline'
    emitStatus()
    scheduleRetry()
    return
  }
  socket = ws

  ws.onopen = () => {
    retryDelay = RETRY_MIN
    status = 'connected'
    emitStatus()
    send({ type: 'hello', client: 'web', version: 1, token })
    flush()
  }

  ws.onmessage = (ev) => {
    let msg = null
    try { msg = JSON.parse(String(ev.data)) } catch (e) { return }
    if (!msg || typeof msg.type !== 'string') return
    if (msg.type === 'pair-required') {
      // 组件换了码或解除了配对：清 token，回到未配对
      token = ''
      try { window.localStorage.removeItem(TOKEN_KEY) } catch (e) { /* ignore */ }
      status = 'unpaired'
      emitStatus()
      if (socket) {
        const ws = socket
        socket = null
        try { ws.close() } catch (e) { /* ignore */ }
      }
      return
    }
    if (msg.type === 'command') {
      commandListeners.forEach((fn) => {
        try { fn(msg) } catch (e) { /* ignore */ }
      })
      return
    }
    if (msg.type === 'offset') {
      lyricOffset = Number(msg.ms) || 0
      offsetListeners.forEach((fn) => {
        try { fn(lyricOffset) } catch (e) { /* ignore */ }
      })
    }
  }

  ws.onclose = () => {
    socket = null
    lastPosition = null
    status = !enabled ? 'idle' : (token ? 'offline' : 'unpaired')
    emitStatus()
    if (enabled && token) scheduleRetry()
  }

  // onerror 之后一定跟一次 close，这里不重复处理
  ws.onerror = () => {}
}

function scheduleRetry() {
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => {
    if (enabled && token) connect()
  }, retryDelay)
  retryDelay = Math.min(Math.round(retryDelay * 1.6), RETRY_MAX)
}

/** 刚连上：把当前这首歌的完整状态推一遍，不然要等下一次切歌 */
function flush() {
  if (pendingTrack) send({ type: 'track', track: pendingTrack, accent: pendingAccent || readAccent() })
  if (pendingPalette) send({ type: 'palette', colors: pendingPalette })
  if (pendingLyric) send({ type: 'lyric', lines: pendingLyric })
  if (lastPosition) send({ type: 'position', time: lastPosition.time, playing: lastPosition.playing, rate: lastPosition.rate })
}

/* ------------------------------------------------------------------ 对外 */

export function isEnabled() {
  return enabled
}

export function getStatus() {
  return status
}

export function isPaired() {
  return !!token
}

/** 组件是否在跑（无鉴权健康检查，不触发配对） */
export async function health() {
  const res = await fetch('http://127.0.0.1:' + PORT + '/health', {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || ('health-' + res.status))
    err.code = data.error || 'health-failed'
    throw err
  }
  return data
}

/**
 * 用 6 位配对码换 token。成功后 token 存 localStorage，后续 hello 带着它。
 * 失败时抛出的 error.code 是组件返回的 pair-failed / too-many-attempts / origin-not-allowed。
 */
export async function pair(code) {
  const res = await fetch('http://127.0.0.1:' + PORT + '/pair', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: String(code || '').replace(/\s+/g, '') }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.token) {
    const err = new Error(data.error || ('pair-' + res.status))
    err.code = data.error || 'pair-failed'
    throw err
  }
  token = data.token
  try { window.localStorage.setItem(TOKEN_KEY, token) } catch (e) { /* 隐私模式 */ }
  status = 'idle'
  emitStatus()
  return token
}

/** 解除当前网页的配对：撤销 token、断开连接 */
export async function unpair() {
  const old = token
  if (old) {
    try {
      await fetch('http://127.0.0.1:' + PORT + '/unpair', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: old }),
      })
    } catch (e) { /* 组件没跑也允许本地解除 */ }
  }
  token = ''
  try { window.localStorage.removeItem(TOKEN_KEY) } catch (e) { /* ignore */ }
  disable()
  status = 'unpaired'
  emitStatus()
}

export function onStatus(fn) {
  if (typeof fn !== 'function') return () => {}
  statusListeners.push(fn)
  return () => {
    const i = statusListeners.indexOf(fn)
    if (i >= 0) statusListeners.splice(i, 1)
  }
}

export function onCommand(fn) {
  if (typeof fn !== 'function') return () => {}
  commandListeners.push(fn)
  return () => {
    const i = commandListeners.indexOf(fn)
    if (i >= 0) commandListeners.splice(i, 1)
  }
}

/** 订阅歌词偏移变化（毫秒）。伴生窗改了、或者刚连上时的初值都会走这里 */
export function onOffset(fn) {
  if (typeof fn !== 'function') return () => {}
  offsetListeners.push(fn)
  // 已经有值时立刻回调一次，别让订阅方等下一次变化
  if (lyricOffset) {
    try { fn(lyricOffset) } catch (e) { /* ignore */ }
  }
  return () => {
    const i = offsetListeners.indexOf(fn)
    if (i >= 0) offsetListeners.splice(i, 1)
  }
}

export function getOffset() {
  return lyricOffset
}

export function enable() {
  if (!isSupported()) {
    status = 'unsupported'
    emitStatus()
    return
  }
  if (!token) {
    status = 'unpaired'
    emitStatus()
    return
  }
  enabled = true
  persist(true)
  retryDelay = RETRY_MIN
  connect()
}

export function disable() {
  enabled = false
  persist(false)
  clearTimeout(retryTimer)
  retryTimer = null
  status = token ? 'idle' : 'unpaired'
  if (socket) {
    const ws = socket
    socket = null
    try { ws.close() } catch (e) { /* ignore */ }
  }
  emitStatus()
}

/** 恢复上次的开关（只有 MusicPlayer 挂载时调一次） */
export function restore() {
  let on = false
  try { on = window.localStorage.getItem(STORAGE_KEY) === '1' } catch (e) { on = false }
  if (on && token) enable()
  else if (on) {
    status = 'unpaired'
    emitStatus()
  }
  return on
}

export function setTrack(track) {
  if (!track || !track.id) {
    pendingTrack = null
    return
  }
  pendingTrack = track
  pendingAccent = readAccent()
  send({ type: 'track', track, accent: pendingAccent })
}

/**
 * @param {Array} rows MusicPlayer 里已经解析好的歌词行（parseLyricData 的输出）
 */
export function setLyrics(rows) {
  if (!Array.isArray(rows)) return
  pendingLyric = rows
    .filter((r) => r && typeof r.t === 'number' && isFinite(r.t))
    .map((r) => {
      const line = { t: Math.round(r.t * 1000) / 1000, text: plainText(r.lytxt === '<br>' ? '' : r.lytxt) }
      if (r.tr) line.tr = plainText(r.tr)
      if (r.words && r.words.length) {
        line.words = r.words
          .filter((w) => w && typeof w.t === 'number')
          .map((w) => [Math.round(w.t * 1000) / 1000, String(w.txt == null ? '' : w.txt)])
      }
      return line
    })
  send({ type: 'lyric', lines: pendingLyric })
}

/**
 * 每帧报一次进度。桌面窗自己用 rAF 往后插值，所以 4Hz 的 timeupdate 足够。
 * @param {number} time 当前播放秒数
 * @param {boolean} playing
 * @param {number} rate 倍速
 */
export function setPosition(time, playing, rate) {
  const t = Number(time)
  if (!isFinite(t) || t < 0) return
  lastPosition = { time: Math.round(t * 1000) / 1000, playing: !!playing, rate: Number(rate) || 1 }
  send({ type: 'position', time: lastPosition.time, playing: lastPosition.playing, rate: lastPosition.rate })
}

/** 封面取色结果（桌面歌词「炫彩背景」用），3 个 [r,g,b] */
export function setPalette(colors) {
  if (!Array.isArray(colors) || !colors.length) return
  pendingPalette = colors
  send({ type: 'palette', colors })
}

/** 歌词变了但歌没变（例如接口迟到）时补推一次 */
export function refreshTrack() {
  if (pendingTrack) send({ type: 'track', track: pendingTrack, accent: readAccent() })
}
