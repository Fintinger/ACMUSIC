/**
 * 演示推送源：不打开网页也能看到桌面歌词窗的效果。
 *
 *   node demo-feed.mjs            # 默认 ws://127.0.0.1:3721
 *   node demo-feed.mjs 3721       # 指定端口
 *
 * 它扮演「网页端」的角色，走的协议和 src/utils/desktopLyric.js 完全一致。
 */
import WebSocket from 'ws'

const PORT = Number(process.argv[2] || process.env.ACDL_PORT || 3721)
const URL = `ws://127.0.0.1:${PORT}`

/** 把一行中文按字切开，逐字给时间（0.5s/字），用来演示逐字高亮 */
function words(text, start, perChar = 0.5) {
  return [...text].map((ch, i) => [Number((start + i * perChar).toFixed(3)), ch])
}

// 版权安全的演示文本：李白《静夜思》（公有领域）
const LINES = [
  { t: 0.0, text: 'ACMUSIC 桌面歌词 · 协议演示' },
  { t: 2.2, text: '《静夜思》· 李白' },
  { t: 4.6, words: words('床前明月光', 4.6), tr: 'The bright moon shines before my bed' },
  { t: 8.2, words: words('疑是地上霜', 8.2), tr: 'As if it were frost on the ground' },
  { t: 11.8, words: words('举头望明月', 11.8), tr: 'I lift my head to watch the moon' },
  { t: 15.4, words: words('低头思故乡', 15.4), tr: 'I lower it, missing home' },
]

const TOTAL = 19.5

const TRACK = {
  id: 0,
  name: '静夜思（协议演示）',
  artists: '李白',
  album: 'ACMUSIC 桌面歌词',
  cover: '',
  duration: TOTAL,
}

let ws = null
let timer = null
let startedAt = 0

function connect() {
  console.log(`[demo] 连接 ${URL} …`)
  ws = new WebSocket(URL)

  ws.on('open', () => {
    console.log('[demo] 已连接，开始推送')
    send({ type: 'hello', client: 'demo-feed', version: 1 })
    send({ type: 'track', track: TRACK, accent: '134, 133, 239' })
    send({ type: 'lyric', lines: LINES })
    startedAt = Date.now()
    clearInterval(timer)
    timer = setInterval(tick, 200)
  })

  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(String(raw)) } catch (e) { return }
    if (msg.type === 'command') console.log('[demo] 收到命令', msg)
  })

  ws.on('close', () => {
    clearInterval(timer)
    console.log('[demo] 连接断开，2s 后重试（桌面歌词程序没在跑？）')
    setTimeout(connect, 2000)
  })

  ws.on('error', () => { /* close 会跟着触发 */ })
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj))
  }
}

function tick() {
  const elapsed = (Date.now() - startedAt) / 1000
  send({
    type: 'position',
    time: Number((elapsed % TOTAL).toFixed(3)),
    playing: true,
    rate: 1,
  })
}

connect()
process.on('SIGINT', () => {
  console.log('\n[demo] 退出')
  try { ws && ws.close() } catch (e) { /* ignore */ }
  process.exit(0)
})
