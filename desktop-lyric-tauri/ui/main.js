'use strict'
/**
 * Tauri 版渲染层
 *
 * 数据来源和 Electron 版一样是 ws 桥（127.0.0.1:3721），区别只在传输：
 * Rust 侧收到 JSON 后 emit("bridge", value)，这里监听事件，不再用 IPC。
 * 进度插值、逐字高亮、行索引这些逻辑和 Electron 版完全一致，可以直接对比行数。
 */
const $ = (id) => document.getElementById(id)
const elPrev = $('prev')
const elCur = $('cur')
const elTr = $('tr')
const elNext = $('next')

const STALE_MS = 1500
let rows = []
let pos = null
let curIdx = -2
let wordIdx = -1
let spans = []
let locked = false

const log = (...a) => console.log('[lyric]', ...a)

function currentTime() {
  if (!pos) return 0
  if (!pos.playing) return pos.time
  const now = Date.now()
  if (now - pos.at > STALE_MS) return pos.time
  return pos.time + ((now - pos.at) / 1000) * (pos.rate || 1)
}

function lineText(line) {
  if (!line) return ''
  if (line.words && line.words.length) return line.words.map((w) => w[1]).join('')
  return line.text || ''
}

function findIndex(t) {
  let i = rows.length - 1
  while (i >= 0 && rows[i].t > t) i--
  return i
}

function nextText(idx) {
  const n = rows[idx + 1]
  return n ? lineText(n) : ''
}
function prevText(idx) {
  const p = rows[idx - 1]
  return p ? lineText(p) : ''
}

function build(idx) {
  curIdx = idx
  wordIdx = -1
  spans = []
  elCur.textContent = ''
  elCur.classList.remove('line-only')

  if (idx < 0 || !rows[idx]) {
    const ph = document.createElement('span')
    ph.className = 'ph'
    ph.textContent = rows.length ? '♪' : '等待 ACMUSIC 推送…'
    elCur.appendChild(ph)
    elTr.textContent = ''
    elPrev.textContent = ''
    elNext.textContent = ''
    return
  }

  const line = rows[idx]
  const text = lineText(line)
  if (line.words && line.words.length) {
    line.words.forEach((w) => {
      const s = document.createElement('span')
      s.className = 'w'
      s.textContent = w[1]
      spans.push(s)
      elCur.appendChild(s)
    })
  } else {
    elCur.classList.add('line-only')
    elCur.textContent = text || '♪'
  }
  elTr.textContent = line.tr || ''
  elPrev.textContent = prevText(idx)
  elNext.textContent = nextText(idx)
}

function paintWords(t) {
  if (!spans.length || !rows[curIdx] || !rows[curIdx].words) return
  const words = rows[curIdx].words
  let wi = -1
  for (let i = 0; i < words.length; i++) {
    if (words[i][0] <= t) wi = i
    else break
  }
  if (wi === wordIdx) return
  for (let i = 0; i < spans.length; i++) {
    spans[i].classList.toggle('on', i <= wi)
  }
  wordIdx = wi
}

function frame() {
  const t = currentTime() - offsetSec
  const idx = findIndex(t)
  if (idx !== curIdx) build(idx)
  paintWords(t)
  requestAnimationFrame(frame)
}

function normalizeLines(list) {
  return (list || [])
    .filter((r) => r && typeof r.t === 'number')
    .map((r) => ({
      t: r.t,
      text: r.text != null ? r.text : (r.lytxt === '<br>' ? '' : (r.lytxt || '')),
      tr: r.tr || '',
      words: Array.isArray(r.words) && r.words.length
        ? r.words.map((w) => (Array.isArray(w) ? [w[0], w[1]] : [w.t, w.txt]))
        : null,
    }))
}

/* ---------------- 与 Rust 侧通信 ---------------- */

const tauri = window.__TAURI__
if (!tauri) {
  log('未注入 __TAURI__（withGlobalTauri 没开？）')
}

if (tauri && tauri.event) {
  tauri.event.listen('bridge', (event) => {
    const msg = event.payload || {}
    switch (msg.type) {
      case 'lyric':
        rows = normalizeLines(msg.lines)
        curIdx = -2
        break
      case 'position':
        pos = { time: Number(msg.time) || 0, playing: !!msg.playing, rate: Number(msg.rate) || 1, at: Date.now() }
        break
      case 'track':
        curIdx = -2
        break
      case 'offset':
        // 偏移：渲染时间 = 播放时间 − ms/1000（Electron 版同款语义）
        offsetSec = (Number(msg.ms) || 0) / 1000
        break
      default:
        break
    }
  })
}

let offsetSec = 0

$('lock').addEventListener('click', async () => {
  locked = !locked
  await tauri.core.invoke('set_click_through', { on: locked })
  $('lock').textContent = locked ? '解' : '锁'
})

requestAnimationFrame(frame)
