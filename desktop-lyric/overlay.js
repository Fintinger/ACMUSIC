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
const elToast = $('toast')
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

/* ------------------------------------------------------------------ 宽度自适应 */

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
/** 整首歌最长那句的宽度：一首歌内恒定，所以换行时窗口不会左右晃 */
let fitW = 0
let fitDirty = true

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
  fitDirty = false
}

/** 歌词/样式变化后节流一下再报给主进程，由它居中（或按左对齐）改宽度 */
function scheduleFit() {
  clearTimeout(fitTimer)
  fitTimer = setTimeout(() => {
    if (!window.acdl) return
    // 宽度按当前行算，所以每次都重量（3 次 offsetWidth，很便宜）
    computeFitWidth()
    if (!fitW) {
      window.acdl.fitWidth(0)
      return
    }
    // 左右 padding ×2 + 一点余量；封面列 56 + 间距 14，封面右边还有一列时间（约 62）
    const layout = (style && style.layout) || 'text'
    const padX = style ? style.padX * 2 : 40
    // 唱片模式没有歌词行，宽度就看药丸/卡片本身，别用歌词的测量值（会剩一大块空白）
    if (layout === 'disc') {
      const shell = document.getElementById('disc-shell')
      const base = shell ? Math.max(268, Math.round(shell.getBoundingClientRect().width)) : 268
      window.acdl.fitWidth(Math.ceil(base + padX + 8))
      return
    }
    const artExtra = layout === 'cover' ? 132 : (layout === 'disc' ? 70 : 0)
    let w = fitW + artExtra + (style ? style.padX * 2 : 40) + 12
    // 旋转：直接给一个能容纳任意角度的方框（文字对角线），旋转过程中尺寸不变，不会跳也不会裁
    if (style && style.layout !== 'disc' && style.layout !== 'cover' && style.textDir === 'rot') {
      const hRow = Math.max(24, document.querySelector('.row') ? document.querySelector('.row').offsetHeight : 40)
      const px = style ? style.padX * 2 : 32
      const py = style ? style.padY * 2 : 8
      const diag = Math.ceil(Math.hypot(fitW + px, hRow + py) + 16)
      // 旋转：窗口给一个能装下旋转后文字的正方形（背景挂在 .row 上，跟着文字一起转）。
      // 固定尺寸时，它表示"文字方向上的长度"，正方形边长按对角线反算。
      const len = (style && style.widthMode === 'fixed') ? (style.fixedWidth || 560) : (fitW + px)
      const side = Math.ceil(Math.hypot(len, hRow + py) + 16)
      window.acdl.fitWidth(side)
      window.acdl.fitHeight(side)
      return
    }
    window.acdl.fitWidth(Math.ceil(w))
  }, 120)
}

/* ------------------------------------------------------------------ 高度自适应 */

let heightTimer = null

/** 内容实际占多高（不含窗口多出来的空白），主进程据此把窗口收到刚好放下 */
function contentHeight() {
  const stage = document.getElementById('stage')
  if (!stage) return 0
  let h = 0
  ;[document.querySelector('.row'), document.getElementById('rail'), document.getElementById('energy'), document.getElementById('disc-shell')].forEach((el) => {
    if (!el) return
    const cs = getComputedStyle(el)
    if (cs.display === 'none') return
    h += el.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0)
  })
  const ss = getComputedStyle(stage)
  let total = h + (parseFloat(ss.paddingTop) || 0) + (parseFloat(ss.paddingBottom) || 0) + 2
  // 旋转时高度也要按包围盒放大
  if (style && style.layout !== 'disc' && style.layout !== 'cover' && style.textDir === 'rot') {
    const rad = ((style.rot || 0) * Math.PI) / 180
    const c = Math.abs(Math.cos(rad))
    const s = Math.abs(Math.sin(rad))
    const w = Math.max(1, stage.clientWidth - (parseFloat(ss.paddingLeft) || 0) - (parseFloat(ss.paddingRight) || 0))
    total = total * c + w * s + 8
  }
  return Math.ceil(total)
}

function scheduleHeightFit() {
  clearTimeout(heightTimer)
  heightTimer = setTimeout(() => {
    if (!window.acdl) return
    const h = contentHeight()
    if (h > 0) window.acdl.fitHeight(h)
  }, 160)
}
/* ------------------------------------------------------------------ 渲染 */

function buildLine(idx) {
  curIdx = idx
  wordIdx = -1
  hasWords = false
  charMode = false
  wordSpans = []
  elCur.textContent = ''
  elCur.classList.remove('line-only')

  if (idx < 0 || !lines[idx]) {
    const ph = document.createElement('span')
    ph.className = 'placeholder'
    ph.textContent = lines.length ? '♪' : '等待 ACMUSIC 推送…'
    elCur.appendChild(ph)
    elTr.textContent = ''
    elPrev.textContent = ''
    // 前奏还没开始唱：下一句位置先显示第一句，别只剩一个音符让人以为坏了
    elNext.textContent = lines.length ? lineText(lines[0]) : ''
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
  elPrev.textContent = prevLineText(idx)
  elNext.textContent = nextLineText(idx)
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
}

function frame() {
  const t = currentTime() - offsetSec
  try {
    const idx = findLineIndex(t)
    if (idx !== curIdx) buildLine(idx)
    paintWords(t)
    paintFill(t)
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
  document.documentElement.style.setProperty('--prog', p.toFixed(4))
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

/**
 * 「逐字填充」：把进度映射成渐变的横向位置。
 *
 * - 有逐字时间轴（yrc）：按**每个字实际占的宽度**推进，唱到哪个字，渐变就停在那个字的右边缘
 * - 只有整行时间（lrc）：按"这句大概唱多久"估（每字约 0.28s），不用"到下一句的间隔"——
 *   间奏长的时候渐变会爬得特别慢，看起来就像卡住了
 * - 最后都要把"文字宽度"换算成"元素宽度"：左对齐/居中时文字只占元素的一部分，
 *   直接把比例套给 background-position 会整体偏左
 */
function paintFill(t) {
  if (document.body.dataset.fill !== '1' || curIdx < 0 || !lines[curIdx]) return
  const row = lines[curIdx]
  let p = null
  if (row.words && row.words.length && wordSpans.length) p = wordFraction(t, row.words)
  if (p == null) p = timeFraction(row, t)

  const er = elCur.getBoundingClientRect()
  if (!er.width) return
  const range = document.createRange()
  range.selectNodeContents(elCur)
  const tr = range.getBoundingClientRect()
  let frac = p
  if (tr.width > 0 && er.width > 0) frac = (tr.x - er.x + p * tr.width) / er.width
  const v = Math.max(0, Math.min(1, Math.round(frac * 1000) / 1000))
  document.documentElement.style.setProperty('--p', String(v))
}

/** 有逐字时间轴时：唱到的字占整行宽度的比例 */
function wordFraction(t, words) {
  let wi = -1
  for (let i = 0; i < words.length; i++) {
    if (words[i].t <= t) wi = i
    else break
  }
  if (wi < 0) return 0
  const first = wordSpans[0]
  const last = wordSpans[wordSpans.length - 1]
  if (!first || !last) return null
  const total = last.offsetLeft + last.offsetWidth - first.offsetLeft
  if (total <= 0) return null
  const hit = wordSpans[Math.min(wi, wordSpans.length - 1)]
  const edge = hit.offsetLeft + hit.offsetWidth - first.offsetLeft
  return Math.min(1, edge / total)
}

/** 只有整行时间时：按这句的时长推进。
 *  用「到下一句的间隔」当基准（正常歌曲 3–8 秒正好铺满一句）；
 *  间隔超过 12 秒（间奏/纯音乐段）才退回按字数估算，避免渐变爬半分钟。 */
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
  } else {
    elArtImg.removeAttribute('src')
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
  fitDirty = true
  curIdx = -2
  buildLine(-1)
  updateToastInfo()
  scheduleHeightFit()
}

/**
 * 样式（主进程推来的完整 style 对象）。
 * 字体/尺度的变化不需要重启窗口，改 CSS 变量 + data-* 立刻生效；
 * 只有行数变化要重建当前行（行变了 → 逐字 span 也要重建）。
 */
function applyStyle(st) {
  if (!st) return
  const prevLines = style && style.lines
  const prevFill = style ? style.fill !== false : true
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
  document.body.dataset.dir = st.textDir || 'h'
  document.body.dataset.width = st.widthMode || 'auto'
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

  // 行数/逐字填充变了要重建当前行（逐字填充会把整行拆成单字 span）
  if (prevLines !== st.lines || prevFill !== (st.fill !== false)) {
    const keep = curIdx
    curIdx = -2
    buildLine(keep)
  }
  // 字号/字体/行数都会影响宽度，标记重算
  fitDirty = true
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
