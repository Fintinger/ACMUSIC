'use strict'
/**
 * 桌面歌词渲染层
 *
 * 关键决定：**进度插值放在这里做**。
 * 网页端的 timeupdate 只有约 4Hz，直接拿它驱动逐字高亮会一跳一跳；所以网页只负责
 * 每帧报一次「我在 12.34s、正在放、倍速 1」，这里用 requestAnimationFrame 自己
 * 往后推时间。网页断流超过 STALE_MS 就自动停在最后一帧，不会越跑越偏。
 */
const $ = (id) => document.getElementById(id)

const elCur = $('line-current')
const elTr = $('line-trans')
const elNext = $('line-next')
const elBadge = $('badge')

const STALE_MS = 1500

let lines = []
let pos = null // { time, playing, rate, at }
let accent = '#8685ef'
let background = 'none'
let fontSize = 1

let curIdx = -2
let wordIdx = -1
let wordSpans = []
let hasWords = false

/* ------------------------------------------------------------------ 工具 */

function accentCss(v) {
  if (!v) return '#8685ef'
  const s = String(v).trim()
  if (s.charAt(0) === '#') return s
  // 网页端传的是 CSS 变量 --theme-accent-rgb 的裸值：「134, 133, 239」
  if (/^[\d.,\s]+$/.test(s)) return `rgb(${s})`
  return s
}

function currentTime() {
  if (!pos) return 0
  if (!pos.playing) return pos.time
  const now = Date.now()
  // 网页那边停了（关标签 / 卡住）就别继续往前跑
  if (now - pos.at > STALE_MS) return pos.time
  return pos.time + ((now - pos.at) / 1000) * (pos.rate || 1)
}

function lineText(line) {
  if (!line) return ''
  if (line.words && line.words.length) return line.words.map((w) => w[1]).join('')
  return line.text || ''
}

/** 从缓存位置往两边找，避免每帧全表扫 */
function findLineIndex(t) {
  const n = lines.length
  if (!n) return -1
  if (curIdx >= 0 && curIdx < n) {
    if (lines[curIdx].t <= t && (curIdx + 1 >= n || lines[curIdx + 1].t > t)) return curIdx
  }
  let i = Math.min(curIdx >= 0 ? curIdx : n - 1, n - 1)
  while (i >= 0 && lines[i].t > t) i--
  while (i + 1 < n && lines[i + 1].t <= t) i++
  return i
}

/** 下一句有内容的行（空行是间奏，桌面歌词上留个占位就好） */
function nextLineText(idx) {
  for (let i = idx + 1; i < lines.length; i++) {
    const text = lineText(lines[i])
    if (text) return text
    if (i - idx > 1) break
  }
  return ''
}

/* ------------------------------------------------------------------ 渲染 */

function buildLine(idx) {
  curIdx = idx
  wordIdx = -1
  hasWords = false
  wordSpans = []
  elCur.textContent = ''
  elCur.classList.remove('line-only')

  if (idx < 0 || !lines[idx]) {
    const ph = document.createElement('span')
    ph.className = 'placeholder'
    ph.textContent = lines.length ? '♪' : '等待 ACMUSIC 推送…'
    elCur.appendChild(ph)
    elTr.textContent = ''
    elNext.textContent = ''
    return
  }

  const line = lines[idx]
  const text = lineText(line)
  if (!text) {
    const ph = document.createElement('span')
    ph.className = 'placeholder'
    ph.textContent = '♪'
    elCur.appendChild(ph)
  } else if (line.words && line.words.length) {
    hasWords = true
    const frag = document.createDocumentFragment()
    line.words.forEach((w) => {
      const span = document.createElement('span')
      span.className = 'w'
      span.textContent = w[1]
      wordSpans.push(span)
      frag.appendChild(span)
    })
    elCur.appendChild(frag)
  } else {
    elCur.classList.add('line-only')
    elCur.textContent = text
  }

  elTr.textContent = line.tr || ''
  elNext.textContent = nextLineText(idx)
}

function paintWords(t) {
  if (!hasWords || !lines[curIdx]) return
  const words = lines[curIdx].words
  let wi = -1
  for (let i = 0; i < words.length; i++) {
    if (words[i][0] <= t) wi = i
    else break
  }
  if (wi === wordIdx) return
  // 往回跳（用户拖了进度条）时要把已点亮的字撤掉
  const from = Math.min(wordIdx, wi)
  const to = Math.max(wordIdx, wi)
  for (let i = Math.max(from, 0); i <= to; i++) {
    const span = wordSpans[i]
    if (span) span.classList.toggle('on', i <= wi)
  }
  wordIdx = wi
}

function frame() {
  const t = currentTime()
  const idx = findLineIndex(t)
  if (idx !== curIdx) buildLine(idx)
  paintWords(t)
  requestAnimationFrame(frame)
}

/* ------------------------------------------------------------------ 输入 */

function applyState(s) {
  if (!s) return
  lines = Array.isArray(s.lines) ? s.lines.filter((l) => l && typeof l.t === 'number') : []
  if (s.accent) {
    accent = accentCss(s.accent)
    document.documentElement.style.setProperty('--accent', accent)
  }
  if (s.background) {
    background = s.background
    document.body.dataset.bg = background
  }
  if (s.fontSize) {
    fontSize = Number(s.fontSize) || 1
    document.documentElement.style.setProperty('--fs', String(fontSize))
  }
  // 换歌 / 换歌词：强制下一帧重建
  curIdx = -2
  buildLine(-1)
}

let badgeTimer = null
let locked = false

function flashBadge(text, ms) {
  elBadge.textContent = text
  document.body.dataset.lockHint = '1'
  clearTimeout(badgeTimer)
  badgeTimer = setTimeout(() => { document.body.dataset.lockHint = '0' }, ms || 2600)
}

function applyStatus(s) {
  if (!s) return
  const wasLocked = locked
  locked = !!s.locked
  document.body.dataset.locked = locked ? '1' : '0'
  if (locked && !wasLocked) flashBadge('已锁定 · Ctrl+Alt+L 解锁（可从托盘菜单操作）', 3600)
  if (!s.connected) flashBadge('等待网页连接…', 2400)
}

/* ------------------------------------------------------------------ 启动 */

if (window.acdl) {
  window.acdl.onState(applyState)
  window.acdl.onTick((p) => { pos = p })
  window.acdl.onStatus(applyStatus)

  $('btn-lock').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.setLock(true) })
  $('btn-close').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.close() })
}

document.body.dataset.bg = background
requestAnimationFrame(frame)
