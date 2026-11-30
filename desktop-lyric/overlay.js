'use strict'
/**
 * 桌面歌词渲染层
 *
 * 两条数据流：
 *   state  —— 歌 / 歌词（换歌、歌词接口回来时才变）
 *   style  —— 样式（面板一拖就推）
 *
 * 关键决定：**进度插值放在这里做**。
 * 网页端的 timeupdate 只有约 4Hz，直接拿它驱动逐字高亮会一跳一跳；所以网页只负责
 * 报一次「我在 12.34s、正在放、倍速 1」，这里用 requestAnimationFrame 自己往后推。
 * 网页断流超过 STALE_MS 就自动停在最后一帧，不会越跑越偏。
 */
const $ = (id) => document.getElementById(id)

const elPrev = $('line-prev')
const elCur = $('line-current')
const elTr = $('line-trans')
const elNext = $('line-next')
const elBadge = $('badge')
const elMeasure = $('measure')
const elArtImg = $('art-img')
const elMetaTime = $('meta-time')
const elMetaDur = $('meta-dur')
const elRailFill = $('rail-fill')
const elEnergy = $('energy')
const elStage = $('stage')
const elRow = document.querySelector('.row')
const elMsgPrev = $('msg-prev')
const elMsgCur = $('msg-cur')
const elMsgTrans = $('msg-trans')
const elMetaPrevTime = $('meta-prev-time')
const elMetaPrevDur = $('meta-prev-dur')
const elMetaCurTime = $('meta-cur-time')
const elMetaCurDur = $('meta-cur-dur')
const elMetaNextTime = $('meta-next-time')
const elMetaNextDur = $('meta-next-dur')
const elCaret = document.createElement('span')
elCaret.className = 'caret'
elCaret.setAttribute('aria-hidden', 'true')
const elDiscImg = $('disc-img')
const elToastFill = $('toast-fill')
const elToastTitle = $('toast-title')
const elToastArtist = $('toast-artist')
const elIcoPlay = $('ico-play')

const ICON_PLAY = '<path d="M9 6l9 6-9 6z"/>'
const ICON_PAUSE = '<path d="M9 6v12"/><path d="M15 6v12"/>'

/** 当前歌曲信息（封面 / 时长），B/F 布局要用 */
let track = null
let duration = 0
let lastProgress = -1
let energyBars = []
let lastEnergyAt = 0

const STALE_MS = 1500

/**
 * 旋转模式的窗口几何（和 overlay.css 里的数值保持一致）：
 *   窗口 = 文字块旋转后的真实包围盒 + 四周投影余量 + 顶部工具栏带
 * 以前这里用 hypot(长, 厚) 当窗口边长（外接圆），文字缩在正中、按钮贴窗口角，
 * 于是固定尺寸越大，按钮离文字越远——用户看到的"按钮跑到屏幕外"。
 */
const ROT_TOOLBAR_BAND = 42 // .toolbar 的 top(8) + 高(26) + 和文字留 8
const ROT_MARGIN = 12       // 文字投影/圆角的安全边
const ROT_MIN_WIDTH = 120   // 三个按钮横排约 86px，再窄就放不下（会被窗口裁掉）

/** 兜底字体栈：用户选的字体不存在时，不至于变成方块 */
const FONT_FALLBACK = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans CJK SC",system-ui,sans-serif'

/** 用户选的是字体族名（可能带空格），拼成合法的 font-family */
function fontStack(family) {
  const name = String(family || '').trim()
  return name ? '"' + name.replace(/"/g, '') + '", ' + FONT_FALLBACK : FONT_FALLBACK
}

let style = null
let themeAccent = '#8685ef'
let lines = []
let pos = null // { time, playing, rate, at }
let playing = false
let lastPlaying = null
let background = 'none'
let fontSize = 1
/** 歌词偏移（秒）。正值 = 歌词延后：渲染时间 = 播放时间 − 偏移 */
let offsetSec = 0

let curIdx = -2
let wordIdx = -1
let charMode = false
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

/** 实际生效的高亮色：主题色 or 面板里选的固定色 */
function resolveAccent() {
  if (style && style.accentMode === 'custom') return style.accentColor || '#8685ef'
  return themeAccent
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

/** 上一句有内容的行 */
function prevLineText(idx) {
  for (let i = idx - 1; i >= 0; i--) {
    const text = lineText(lines[i])
    if (text) return text
    if (idx - i > 1) break
  }
  return ''
}

/** 上一句 / 下一句（带行对象，封面聊天记录要显示该句的起始时间） */
function prevLineData(idx) {
  for (let i = idx - 1; i >= 0; i--) {
    if (lineText(lines[i])) return { idx: i, line: lines[i] }
    if (idx - i > 1) break
  }
  return null
}

function nextLineData(idx) {
  for (let i = idx + 1; i < lines.length; i++) {
    if (lineText(lines[i])) return { idx: i, line: lines[i] }
    if (i - idx > 1) break
  }
  return null
}

function isCoverLayout() {
  return document.body.dataset.layout === 'cover'
}

/** 封面 + 逐字填充 = 打字机（未唱到的字隐藏，光标跟在最后一个已唱字后面） */
function isTypewriter() {
  return isCoverLayout() && document.body.dataset.fill === '1'
}

/* ------------------------------------------------------------------ 尺寸自适应 */

/**
 * 量一行文字在"它自己那套字号/字重"下有多宽。
 * 用一个屏幕外的同款元素量，比 canvas measureText 准（字体族/字重/字距全都跟着 CSS 走）。
 */
function measureWidth(text, kind) {
  if (!text) return 0
  elMeasure.className = 'line measure ' + kind
  elMeasure.textContent = text
  return elMeasure.offsetWidth
}

let fitTimer = null
/** 横排 / 能量条布局：当前显示的行里最宽的那句 */
let fitW = 0

function computeFitWidth() {
  const nLines = style ? Number(style.lines) : 3
  const showTr = !style || style.showTranslation !== false
  // 按**当前显示的行**量，不要再按"整首最长那句"——
  // 那样短句会被长句撑出左右一大片空白，内边距设成 0 也看不出效果
  let max = measureWidth(elCur.textContent, 'cur')
  if (nLines > 1) max = Math.max(max, measureWidth(elNext.textContent, 'next'))
  if (nLines === 3) max = Math.max(max, measureWidth(elPrev.textContent, 'prev'))
  if (showTr) max = Math.max(max, measureWidth(elTr.textContent, 'trans'))
  fitW = max
}

/** 只有「纯文字」布局才有旋转；封面/能量条/唱片各有自己的排布 */
function isRotated() {
  if (!style) return false
  return (style.layout || 'text') === 'text' && style.textDir === 'rot'
}

/** 歌词/样式变化后节流一下再报给主进程，由它居中（或按左对齐）改尺寸 */
function scheduleFit() {
  clearTimeout(fitTimer)
  fitTimer = setTimeout(applyFit, 120)
}

function applyFit() {
  if (!window.acdl || !style) return
  const layout = style.layout || 'text'

  // 唱片：没有歌词行，宽度看药丸/卡片本身，别用歌词的测量值（会剩一大块空白）
  if (layout === 'disc') {
    const shell = document.getElementById('disc-shell')
    const base = shell ? Math.max(268, Math.round(shell.getBoundingClientRect().width)) : 268
    window.acdl.fitWidth(Math.ceil(base + style.padX * 2 + 8))
    return
  }

  // 旋转：窗口 = 文字块旋转后的真实包围盒（见 fitRotated）。
  // 以前这里是 hypot(长, 厚) 的外接正方形，文字缩在正中、窗口四周全是空白，
  // 才出现"按钮离歌词很远、固定尺寸只在放大空白"。
  if (isRotated()) {
    fitRotated()
    return
  }

  // 封面：每行是「头像 + 气泡」，窗口直接贴合这组聊天记录。
  // 跟随歌词时量 .row 的包围盒（宽高一起）；固定宽度由主进程定宽，这里只调高度。
  if (layout === 'cover') {
    if (style.widthMode === 'fixed') {
      const h = contentHeight()
      if (h > 0) window.acdl.fitHeight(h)
      return
    }
    const rect = elRow.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const w = Math.ceil(rect.width + style.padX * 2)
    const h = Math.ceil(rect.height + style.padY * 2)
    window.acdl.fitBox(w, h)
    return
  }

  computeFitWidth()
  if (!fitW) {
    window.acdl.fitWidth(0)
    return
  }
  window.acdl.fitWidth(Math.ceil(fitW + style.padX * 2 + 12))
}

/**
 * 旋转模式：宽高都取 .row 旋转后的 getBoundingClientRect()。
 * 浏览器已经把包围盒算好了，不用三角函数，也不会像 hypot 那样把窗口按外接圆放大。
 *
 * 固定宽度模式下 .row 的宽度就是面板里的固定值（CSS 的 --row-len），
 * 所以"固定尺寸"直接作用在歌词块本身，而不是只撑大窗口。
 * 顶部单独留一条工具栏的带子，三个按钮始终贴在歌词块上方。
 */
function fitRotated() {
  const rect = elRow.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const w = Math.max(ROT_MIN_WIDTH, Math.ceil(rect.width + ROT_MARGIN * 2))
  const h = Math.ceil(rect.height + ROT_TOOLBAR_BAND + ROT_MARGIN)
  window.acdl.fitBox(w, h)
}

/* ------------------------------------------------------------------ 高度自适应 */

let heightTimer = null

/** 内容实际占多高（不含窗口多出来的空白），主进程据此把窗口收到刚好放下 */
function contentHeight() {
  if (!elStage) return 0
  let h = 0
  ;[elRow, document.getElementById('rail'), document.getElementById('energy'), document.getElementById('disc-shell')].forEach((el) => {
    if (!el) return
    const cs = getComputedStyle(el)
    if (cs.display === 'none') return
    h += el.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0)
  })
  const ss = getComputedStyle(elStage)
  return Math.ceil(h + (parseFloat(ss.paddingTop) || 0) + (parseFloat(ss.paddingBottom) || 0) + 2)
}

function scheduleHeightFit() {
  // 旋转模式的宽高由 fitRotated 一次算完；这里再发一次 fit-height 会把它覆盖成
  // 另一个数（两个 debounce 互相打架），窗口尺寸就会在两套值之间跳。
  // 封面模式的宽高也由 applyFit 的 cover 分支统一处理（固定宽度时只调高）。
  if (isRotated() || (style && style.layout === 'cover')) return
  clearTimeout(heightTimer)
  heightTimer = setTimeout(() => {
    if (!window.acdl) return
    const h = contentHeight()
    if (h > 0) window.acdl.fitHeight(h)
  }, 160)
}
/* ------------------------------------------------------------------ 渲染 */

/** 静态行（上一句 / 下一句）：封面里上一句已经唱完，整句用主色；其它布局保持纯文本 */
function renderStaticLine(el, line, accent) {
  if (!el) return
  el.classList.remove('line-only')
  el.textContent = ''
  if (!line) return
  const text = lineText(line)
  if (!text) return
  if (accent && line.words && line.words.length) {
    const frag = document.createDocumentFragment()
    line.words.forEach((w) => {
      const span = document.createElement('span')
      span.className = 'w on'
      span.textContent = w[1]
      frag.appendChild(span)
    })
    el.appendChild(frag)
  } else if (accent && Array.from(text).length > 1) {
    const frag = document.createDocumentFragment()
    Array.from(text).forEach((ch) => {
      const span = document.createElement('span')
      span.className = 'w on'
      span.textContent = ch
      frag.appendChild(span)
    })
    el.appendChild(frag)
  } else {
    el.textContent = text
    if (accent) el.classList.add('line-only')
  }
}

function setChatMeta(timeEl, durEl, line) {
  if (!timeEl || !durEl) return
  timeEl.textContent = line ? fmtTime(line.t) : '0:00'
  durEl.textContent = '/ ' + fmtTime(duration)
}

/** 封面聊天记录里每条消息的「该句起始时间 / 总时长」 */
function updateChatMeta(idx) {
  const cur = idx >= 0 && lines[idx] ? lines[idx] : null
  const prev = idx >= 0 ? prevLineData(idx) : null
  let next = idx >= 0 ? nextLineData(idx) : null
  // 前奏阶段下一句位置会先显示第一句（和 buildLine 的行为一致）
  if (idx < 0 && lines.length) next = { idx: 0, line: lines[0] }
  setChatMeta(elMetaPrevTime, elMetaPrevDur, prev && prev.line)
  setChatMeta(elMetaCurTime, elMetaCurDur, cur)
  setChatMeta(elMetaNextTime, elMetaNextDur, next && next.line)
}

/** 打字机光标：放在最后一个已唱 span 后面 */
function moveCaret(wi) {
  if (!elCaret.parentNode) return
  const next = wordSpans[wi + 1]
  if (next) elCur.insertBefore(elCaret, next)
  else elCur.appendChild(elCaret)
}

/** 歌词推进时给聊天记录一个轻微的上移淡入（只在行真的变了时触发） */
function animateChatRows() {
  const rows = [elMsgPrev, elMsgCur, elMsgTrans]
  rows.forEach((el) => {
    if (!el) return
    el.classList.remove('chat-in')
    void el.offsetWidth
    el.classList.add('chat-in')
  })
}

function buildLine(idx) {
  const changed = idx !== curIdx
  curIdx = idx
  wordIdx = -1
  hasWords = false
  charMode = false
  wordSpans = []
  elCaret.remove()
  elCur.textContent = ''
  elCur.classList.remove('line-only')

  const cover = isCoverLayout()
  if (idx < 0 || !lines[idx]) {
    const ph = document.createElement('span')
    ph.className = 'placeholder'
    ph.textContent = lines.length ? '♪' : '等待 ACMUSIC 推送…'
    elCur.appendChild(ph)
    elTr.textContent = ''
    renderStaticLine(elPrev, null, false)
    // 前奏还没开始唱：下一句位置先显示第一句，别只剩一个音符让人以为坏了
    renderStaticLine(elNext, lines.length ? lines[0] : null, false)
    if (elMsgTrans) elMsgTrans.classList.add('is-empty')
    updateChatMeta(-1)
    if (changed && cover) animateChatRows()
    scheduleFit()
    return
  }

  const line = lines[idx]
  const text = lineText(line)
  if (!text) {
    const ph = document.createElement('span')
    ph.className = 'placeholder'
    ph.textContent = '♪'
    elCur.appendChild(ph)
  } else if (line.words && line.words.length && document.body.dataset.fill === '1') {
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
    // 逐字填充：没有逐字时间轴时，把整行拆成单字 span，按时间一个个点亮
    if (document.body.dataset.fill === '1' && Array.from(text).length > 1) {
      hasWords = true
      charMode = true
      const frag = document.createDocumentFragment()
      Array.from(text).forEach((ch) => {
        const span = document.createElement('span')
        span.className = 'w'
        span.textContent = ch
        wordSpans.push(span)
        frag.appendChild(span)
      })
      elCur.appendChild(frag)
    } else {
      elCur.textContent = text
    }
  }

  elTr.textContent = line.tr || ''
  if (elMsgTrans) elMsgTrans.classList.toggle('is-empty', !line.tr)
  if (cover) {
    // 上一句已经唱完：整句用主色（50% 透明度在 CSS 里），下一句保持普通文本
    const prev = prevLineData(idx)
    const next = nextLineData(idx)
    renderStaticLine(elPrev, prev && prev.line, document.body.dataset.fill === '1')
    renderStaticLine(elNext, next && next.line, false)
  } else {
    elPrev.classList.remove('line-only')
    elNext.classList.remove('line-only')
    elPrev.textContent = prevLineText(idx)
    elNext.textContent = nextLineText(idx)
  }
  updateChatMeta(idx)

  if (isTypewriter() && wordSpans.length) {
    // 还没唱到的字在 CSS 里是 visibility:hidden；光标先放在第一个字前面，
    // paintWords 会随着逐字进度把它往后挪
    elCur.insertBefore(elCaret, wordSpans[0] || null)
  } else if (isTypewriter() && text) {
    // 单字行（没有拆分 span）也给一个光标；纯占位行（♪）不加
    elCur.appendChild(elCaret)
  }

  if (changed && cover) animateChatRows()
  scheduleFit()
}

function paintWords(t) {
  if (!hasWords || !lines[curIdx]) return
  const words = lines[curIdx].words
  let wi = -1
  if (words && words.length) {
    for (let i = 0; i < words.length; i++) {
      if (words[i][0] <= t) wi = i
      else break
    }
  } else if (charMode && wordSpans.length) {
    // 整行拆字：按「这句唱多久」平均分配给每个字
    const p = timeFraction(lines[curIdx], t)
    wi = Math.min(wordSpans.length - 1, Math.floor(p * wordSpans.length) - 1)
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
  if (isTypewriter()) moveCaret(wi)
}

function frame() {
  const t = currentTime() - offsetSec
  try {
    const idx = findLineIndex(t)
    if (idx !== curIdx) buildLine(idx)
    paintWords(t)
    paintProgress(t)
    paintEnergy(performance.now())
  } catch (e) {
    // 任何一帧抛异常都不能让整个循环停掉（之前就是这么卡在 ♪ 上的）
    reportError(e)
  }
  requestAnimationFrame(frame)
}

let lastErr = ''
function reportError(e) {
  const msg = (e && e.message) || String(e)
  if (msg === lastErr) return
  lastErr = msg
  try {
    window.acdl.report({ error: msg, stack: String((e && e.stack) || '').slice(0, 400) })
  } catch (_) { /* ignore */ }
}

window.addEventListener('error', (e) => reportError(e.error || e.message))
window.addEventListener('unhandledrejection', (e) => reportError(e.reason))

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  return m + ':' + String(s % 60).padStart(2, '0')
}

/** 进度条 / 进度环 / 时间：B、D、F 三套布局共用 */
function paintProgress(t) {
  if (playing !== lastPlaying) {
    lastPlaying = playing
    document.body.dataset.playing = playing ? '1' : '0'
    if (elIcoPlay) elIcoPlay.innerHTML = playing ? ICON_PAUSE : ICON_PLAY
    // 唱片模式的卡片是"播放才展开"，展开/收起会改内容高度
    scheduleHeightFit()
    setTimeout(scheduleHeightFit, 280)
  }
  if (!duration || duration <= 0) return
  const p = Math.min(1, Math.max(0, t / duration))
  if (Math.abs(p - lastProgress) < 0.001) return
  lastProgress = p
  elRailFill.style.width = (p * 100).toFixed(2) + '%'
  if (elToastFill) elToastFill.style.width = (p * 100).toFixed(2) + '%'
  elMetaTime.textContent = fmtTime(t)
  elMetaDur.textContent = '/ ' + fmtTime(duration)
}

/**
 * D 布局的"能量条"：
 * - 从中间向两边点亮（不是从左往右扫）
 * - 亮度跟的是"当前这一句"的进度，不是整首的进度——否则刚开唱就亮了一大半
 * - 律动是假的：音频在网页端，桌面窗拿不到音频流，做不了真频谱
 */
function paintEnergy(now) {
  if (document.body.dataset.layout !== 'hud' || !energyBars.length) return
  if (now - lastEnergyAt < 110) return
  lastEnergyAt = now
  const n = energyBars.length
  const half = (n - 1) / 2
  const p = lineProgress()
  for (let i = 0; i < n; i++) {
    const dist = Math.abs(i - half) / half   // 0 = 正中，1 = 两端
    const lit = dist <= p
    const center = 1 - dist
    const h = 3 + center * 17 * (0.45 + Math.random() * 0.55) * (lit ? 1 : 0.45)
    energyBars[i].style.height = h.toFixed(0) + 'px'
    energyBars[i].style.background = lit ? 'var(--accent)' : 'rgba(0, 0, 0, 0.3)'
  }
}

/** 当前这一句的进度 0–1；没有下一句时退回整首进度 */
function lineProgress() {
  const t = currentTime() - offsetSec
  if (curIdx < 0 || !lines[curIdx]) return 0
  const row = lines[curIdx]
  const next = lines[curIdx + 1]
  if (!next) return lastProgress > 0 ? lastProgress : 0
  const span = Math.max(0.1, next.t - row.t)
  return Math.min(1, Math.max(0, (t - row.t) / span))
}

let energyCount = 0

function buildEnergy(n) {
  const count = Math.max(8, Math.min(96, Number(n) || 56))
  energyCount = count
  elEnergy.innerHTML = ''
  energyBars = []
  for (let i = 0; i < count; i++) {
    const bar = document.createElement('i')
    bar.style.height = '3px'
    energyBars.push(bar)
    elEnergy.appendChild(bar)
  }
}

/** 根数变了就重建（面板上拖「能量条数量」） */
function rebuildEnergy(n) {
  buildEnergy(n)
}

/** 只有整行时间时：按这句的时长推进。
 *  用「到下一句的间隔」当基准（正常歌曲 3–8 秒正好铺满一句）；
 *  间隔超过 12 秒（间奏/纯音乐段）才退回按字数估算。
 *  逐字时间轴（yrc）由 paintWords 按真实字坐标走，不走这里。 */
function timeFraction(row, t) {
  const next = lines[curIdx + 1]
  const chars = lineText(row).length || 8
  const est = Math.max(1.2, chars * 0.34)
  const gap = next ? next.t - row.t : 0
  const span = gap > 0 && gap <= 12 ? gap : est
  return Math.min(1, Math.max(0, (t - row.t) / Math.max(0.3, span)))
}

/* ---------------- 唱片模式：卡片信息 ---------------- */

function updateToastInfo() {
  if (elToastTitle) elToastTitle.textContent = (track && track.name) || ''
  if (elToastArtist) elToastArtist.textContent = (track && track.artists) || ''
  if (elDiscImg) {
    if (track && track.cover) {
      if (elDiscImg.getAttribute('src') !== track.cover) elDiscImg.src = track.cover
    } else {
      elDiscImg.removeAttribute('src')
    }
  }
}
/* ------------------------------------------------------------------ 输入 */

function applyState(s) {
  if (!s) return
  track = s.track || null
  // 有些歌推来的 duration 是 0/undefined——直接写 0 会把进度条抹掉，
  // 这时沿用上一首的时长（至少进度条还在，不会突然消失）
  const d = Number(track && track.duration) || 0
  if (d > 0) {
    duration = d
  } else if (!duration) {
    duration = 0
  }
  if (track && track.cover) {
    if (elArtImg.getAttribute('src') !== track.cover) elArtImg.src = track.cover
    // 封面聊天记录每个气泡左边都有头像：用 CSS 变量给 .msg-avatar 当背景
    document.documentElement.style.setProperty('--cover', `url("${String(track.cover).replace(/["\\]/g, '\\$&')}")`)
  } else {
    elArtImg.removeAttribute('src')
    document.documentElement.style.removeProperty('--cover')
  }
  lastProgress = -1
  lines = Array.isArray(s.lines) ? s.lines.filter((l) => l && typeof l.t === 'number') : []
  if (s.accent) {
    themeAccent = accentCss(s.accent)
    document.documentElement.style.setProperty('--accent', resolveAccent())
  }
  // 封面取色：炫彩背景用这三个颜色（网页端 extractPalette 的结果）
  if (Array.isArray(s.palette) && s.palette.length) {
    const root = document.documentElement
    s.palette.slice(0, 3).forEach((c, i) => {
      if (!Array.isArray(c) || c.length < 3) return
      root.style.setProperty('--c' + (i + 1), `rgb(${c[0]}, ${c[1]}, ${c[2]})`)
    })
  }
  // 换歌 / 换歌词：强制下一帧重建，宽度按新歌重算
  curIdx = -2
  buildLine(-1)
  updateToastInfo()
  scheduleHeightFit()
}

/**
 * 样式（主进程推来的完整 style 对象）。
 * 字体/尺度的变化不需要重启窗口，改 CSS 变量 + data-* 立刻生效；
 * 行数 / 逐字填充 / 布局变化要重建当前行（封面聊天记录和打字机结构跟着布局走）。
 */
function applyStyle(st) {
  if (!st) return
  const prevLines = style && style.lines
  const prevFill = style ? style.fill !== false : true
  const prevLayout = style && style.layout
  style = st
  const root = document.documentElement
  root.style.setProperty('--fs', String(st.fontSize))
  root.style.setProperty('--font', fontStack(st.fontFamily))
  root.style.setProperty('--accent', resolveAccent())
  root.style.setProperty('--bg-alpha', String(st.bgOpacity))
  root.style.setProperty('--radius', String(st.radius == null ? 18 : st.radius) + 'px')
  root.style.setProperty('--scale', String(st.scale || 1))
  root.style.setProperty('--maxw', String(st.maxWidth || 560) + 'px')
  // 正文色固定白（自定义文字颜色实测对整行主色无效，已从面板去掉）
  root.style.setProperty('--text', '#ffffff')
  document.body.dataset.bg = st.background
  document.body.dataset.align = st.align
  document.body.dataset.lines = String(st.lines)
  document.body.dataset.tr = st.showTranslation ? '1' : '0'
  document.body.dataset.theme = st.theme || 'classic'
  document.body.dataset.fill = st.fill === false ? '0' : '1'
  // 排布只对「纯文字」有意义；其余布局始终横排，避免残留的 textDir 把它们的行转歪
  document.body.dataset.dir = (st.layout || 'text') === 'text' ? (st.textDir || 'h') : 'h'
  document.body.dataset.width = st.widthMode || 'auto'
  // 中文竖排是旋转模式下的子选项：汉字用 writing-mode 直立排，整块再按 rot 转
  const cjkVertical = (st.layout || 'text') === 'text' && st.textDir === 'rot' && st.cjkVertical === true
  document.body.dataset.vert = cjkVertical ? '1' : '0'
  // 旋转模式：歌词块沿文字方向的长度。固定宽度 = 面板里的值，跟随后面 = 由内容撑开。
  // 竖排时文字方向是纵向，固定值落在 --vert-len（每列长度）上，横排的 --row-len 让给内容。
  root.style.setProperty('--row-len', st.widthMode === 'fixed' && !cjkVertical ? String(st.fixedWidth || 560) + 'px' : 'auto')
  root.style.setProperty('--vert-len', st.widthMode === 'fixed' && cjkVertical ? String(st.fixedWidth || 560) + 'px' : 'auto')
  root.style.setProperty('--tb-space', ROT_TOOLBAR_BAND + 'px')
  root.style.setProperty('--pad-x', String(st.padX == null ? 16 : st.padX) + 'px')
  root.style.setProperty('--pad-y', String(st.padY == null ? 4 : st.padY) + 'px')
  root.style.setProperty('--rot', String(st.rot || 0))
  root.style.setProperty('--spin', String(st.discSpeed || 4) + 's')
  root.style.setProperty('--disc', String(st.discSize || 76) + 'px')
  root.style.setProperty('--avatar', String(st.avatarSize || 56) + 'px')
  if (st.barCount && st.barCount !== energyCount) rebuildEnergy(st.barCount)
  document.body.dataset.layout = st.layout || 'text'
  // 切走唱片布局时把面包片收起来，别让它挂在别的布局上
  if (st.layout === 'hud' && !energyBars.length) buildEnergy(st.barCount || 56)
  background = st.background
  fontSize = st.fontSize

  // 行数/逐字填充/布局变了要重建当前行（封面聊天记录、打字机光标、逐字 span 都跟这些有关）。
  // 不要先把 curIdx 设成 -2：buildLine 会把它当成“换行”而触发上移动画，拖样式滑块时会一直闪。
  if (prevLines !== st.lines || prevFill !== (st.fill !== false) || prevLayout !== st.layout) {
    buildLine(curIdx)
  }
  // 字号/字体/行数都会影响尺寸，立刻重算
  scheduleFit()
  // 高度只在配置变化时重算：跟着歌词逐行变会让文字上下跳
  scheduleHeightFit()
}

let badgeTimer = null
let locked = false
/** 主进程实际注册上的快捷键（可能不是文档里写的默认值，也可能为空） */
let lockKey = ''
let settingsKey = ''

function flashBadge(text, ms) {
  elBadge.textContent = text
  document.body.dataset.lockHint = '1'
  clearTimeout(badgeTimer)
  badgeTimer = setTimeout(() => { document.body.dataset.lockHint = '0' }, ms || 2600)
}

/** 工具栏按钮的悬浮提示直接写实际生效的快捷键（窗口上不再单独显示快捷键） */
function syncToolbarTitles() {
  const lockTitle = locked
    ? `解锁${lockKey ? '（' + lockKey + '）' : ''}`
    : `锁定${lockKey ? '（' + lockKey + '）' : ''}`
  const settingsTitle = `样式设置${settingsKey ? '（' + settingsKey + '）' : ''}`
  if ($('btn-lock')) $('btn-lock').title = lockTitle
  if ($('btn-settings')) $('btn-settings').title = settingsTitle
}

function applyStatus(s) {
  if (!s) return
  locked = !!s.locked
  if (typeof s.lockKey === 'string') lockKey = s.lockKey
  if (typeof s.settingsKey === 'string') settingsKey = s.settingsKey
  document.body.dataset.locked = locked ? '1' : '0'
  syncToolbarTitles()
  if (!s.connected) flashBadge('等待网页连接…', 2400)
}

/* ------------------------------------------------------------------ 启动 */

document.body.dataset.bg = background
document.documentElement.style.setProperty('--fs', String(fontSize))

if (window.acdl) {
  window.acdl.onState(applyState)
  window.acdl.onTick((p) => {
    pos = p
    playing = !!(p && p.playing)
  })
  window.acdl.onStatus(applyStatus)
  window.acdl.onStyle(applyStyle)
  window.acdl.onOffset(({ ms }) => {
    offsetSec = (Number(ms) || 0) / 1000
    // 偏移一变，当前行可能整段位移：强制下一帧重算
    curIdx = -2
  })
  // 面板打开「宽度自适应」时立刻量一次
  window.acdl.onFitNow(() => scheduleFit())
  // 悬停由主进程轮询（锁定状态下 :hover 不可靠），见 main.js 的 hoverTimer
  window.acdl.onHover(({ inside }) => {
    document.body.dataset.hover = inside ? '1' : '0'
  })

  $('btn-settings').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.openSettings() })
  // 唱片：点封面弹出面包片；面包片里的按钮转给网页执行
  $('btn-prev').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.command('prev') })
  $('btn-play').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.command('playpause') })
  $('btn-next').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.command('next') })
  // 点一下切换锁定 / 解锁（锁定后本窗口点不到，只能靠快捷键或托盘）
  $('btn-lock').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.setLock(!locked) })
  $('btn-close').addEventListener('click', (e) => { e.stopPropagation(); window.acdl.close() })
}

requestAnimationFrame(frame)

// 每 15s 往 app.log 自述一次状态：出现"只显示 ♪"时看这行就知道是哪一环断了
setInterval(() => {
  if (!window.acdl) return
  window.acdl.report({
    rows: lines.length,
    curIdx,
    t: Math.round((currentTime() - offsetSec) * 10) / 10,
    dur: duration,
    playing,
    layout: document.body.dataset.layout,
    first: lines[0] ? Math.round(lines[0].t * 10) / 10 : null,
  })
}, 15000)
