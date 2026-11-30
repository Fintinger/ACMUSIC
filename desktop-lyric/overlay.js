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
const elChat = $('chat')
const elStaticLines = $('static-lines')
const elCaret = document.createElement('span')
elCaret.className = 'caret'
elCaret.setAttribute('aria-hidden', 'true')
const elDiscImg = $('disc-img')
const elToastFill = $('toast-fill')
const elDiscBar = $('disc-bar')
const elToastTime = $('toast-time')
const elToastLyric = $('toast-lyric')
const elIcoPlay = $('ico-play')

const ICON_PLAY = '<path d="M8.5 5.2v13.6L19 12z" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>'
const ICON_PAUSE = '<rect x="7.6" y="5" width="3.6" height="14" rx="1.5"/><rect x="12.8" y="5" width="3.6" height="14" rx="1.5"/>'

/** 当前歌曲信息（封面 / 时长 / BPM），B/F 布局要用 */
let track = null
let trackBpm = 0
let duration = 0
let lastProgress = -1
let energyBars = []
let lastEnergyAt = 0
let lastEnergyKey = ''
let energyWasPlaying = null
let toastLyricSpans = []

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

  // 唱片：量的是缩放后的真实包围盒（getBoundingClientRect 已含 scale），
  // 宽高一起交给 fitBox，避免 scale>1 时窗口高度没跟着长而把唱片顶部裁掉、
  // scale<1 时窗口又留一大截空白。整体宽度固定时按「通用」里的整体宽度。
  if (layout === 'disc') {
    const shell = document.getElementById('disc-shell')
    if (!shell) return
    const rect = shell.getBoundingClientRect()
    // 唱片窗始终贴合唱片的真实包围盒；「整体宽度固定」只服务于文字/封面，
    // 否则固定 600/900 时左右会留一大块透明边。
    const w = Math.ceil(rect.width + style.padX * 2 + 8)
    const h = Math.ceil(rect.height + style.padY * 2 + 2)
    window.acdl.fitBox(w, h, 'bottom')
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
    // 底边不动：新消息在下面出现，聊天记录整体往上长。
    // 左对齐时左边也不动：封面头像固定在左边，只有消息和窗口向右变长。
    window.acdl.fitBox(w, h, style.align === 'left' ? 'bottom-left' : 'bottom')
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
  // 旋转模式的宽高由 fitRotated 一次算完；封面/唱片的宽高也由 applyFit 的
  // 对应分支统一处理（唱片量缩放后的包围盒），这里再发一次 fit-height 会互相覆盖。
  if (isRotated() || (style && (style.layout === 'cover' || style.layout === 'disc'))) return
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

/** 封面消息列表：key = 歌词行下标（-1 = 前奏占位），当前句始终是最后一条 */
const chatMsgs = new Map()
let liveMsgKey = null

function coverLinesCount() {
  const n = Number(style && style.coverLines)
  return Math.min(5, Math.max(1, Number.isFinite(n) ? n : 3))
}

/** 当前句之前、已经播放过的非空行（从旧到新，最多 count 条） */
function historyLineIndices(idx, count) {
  const out = []
  for (let i = idx - 1; i >= 0 && out.length < count; i--) {
    if (lineText(lines[i])) out.push(i)
  }
  return out.reverse()
}

function setMsgMeta(msg, line) {
  const meta = msg && msg.querySelector('.msg-meta')
  if (!meta || meta.children.length < 2) return
  meta.children[0].textContent = line ? fmtTime(line.t) : '0:00'
  meta.children[1].textContent = '/ ' + fmtTime(duration)
}

function createMsg(key, isCurrent) {
  const msg = document.createElement('div')
  msg.className = 'msg ' + (isCurrent ? 'msg-cur' : 'msg-hist')
  msg.dataset.idx = String(key)
  const avatar = document.createElement('i')
  avatar.className = 'msg-avatar'
  avatar.setAttribute('aria-hidden', 'true')
  const body = document.createElement('div')
  body.className = 'msg-body'
  const meta = document.createElement('div')
  meta.className = 'msg-meta'
  const t = document.createElement('span')
  t.className = 'msg-time'
  t.textContent = '0:00'
  const d = document.createElement('span')
  d.className = 'msg-dur'
  d.textContent = '/ 0:00'
  meta.appendChild(t)
  meta.appendChild(d)
  body.appendChild(meta)
  msg.appendChild(avatar)
  msg.appendChild(body)
  return msg
}

/** 把实时行（当前句）和翻译搬进当前气泡 */
function moveLiveTo(msg) {
  const body = msg.querySelector('.msg-body')
  const meta = msg.querySelector('.msg-meta')
  elCur.classList.remove('hist')
  elCur.classList.add('cur')
  if (elCur.parentNode !== body) body.insertBefore(elCur, meta)
  if (elTr.parentNode !== body) body.insertBefore(elTr, meta)
}

function makeHistoryLine(line) {
  const el = document.createElement('div')
  el.className = 'line hist'
  renderStaticLine(el, line, true)
  return el
}

function ensureHistoryMsg(key) {
  let msg = chatMsgs.get(key)
  if (!msg) {
    msg = createMsg(key, false)
    const body = msg.querySelector('.msg-body')
    const meta = msg.querySelector('.msg-meta')
    body.insertBefore(makeHistoryLine(lines[key]), meta)
    chatMsgs.set(key, msg)
  } else {
    msg.classList.remove('msg-cur')
    msg.classList.add('msg-hist')
    const body = msg.querySelector('.msg-body')
    const meta = msg.querySelector('.msg-meta')
    if (!body.querySelector('.line')) body.insertBefore(makeHistoryLine(lines[key]), meta)
  }
  setMsgMeta(msg, lines[key])
  return msg
}

/** 打字机光标：放在最后一个已唱 span 后面 */
function moveCaret(wi) {
  if (!elCaret.parentNode) return
  const next = wordSpans[wi + 1]
  if (next) elCur.insertBefore(elCaret, next)
  else elCur.appendChild(elCaret)
}

/** 离开封面 / 换歌时把实时行放回静态结构并清空列表 */
function mountStaticLines() {
  if (elCur.parentNode !== elStaticLines) elStaticLines.insertBefore(elCur, elNext)
  if (elTr.parentNode !== elStaticLines) elStaticLines.insertBefore(elTr, elNext)
}

function resetChat() {
  mountStaticLines()
  chatMsgs.clear()
  elChat.innerHTML = ''
  liveMsgKey = null
}

/**
 * 按当前行重建封面聊天列表：
 * - 当前句永远最后；上面是已经播放过的 N-1 条（最多 5 条）
 * - 已有的消息节点保留，靠 FLIP（offsetTop 差 → translateY → 0）做整体上移
 * - 新出现的当前消息用 msg-in 动画淡入 + 轻微缩放
 */
function renderChat(idx) {
  if (!isCoverLayout()) return
  const max = coverLinesCount()
  const curKey = idx < 0 ? -1 : idx
  const hist = idx >= 0 ? historyLineIndices(idx, max - 1) : []
  const visible = hist.concat(curKey)

  const prevStyles = new Map()
  chatMsgs.forEach((el, key) => prevStyles.set(key, { top: el.offsetTop, opacity: Number(getComputedStyle(el).opacity) }))
  const oldLiveKey = liveMsgKey
  const fadeLines = []
  // 上个渲染里给“新当前句”加过 msg-enter；消息变成历史/重新 append 时这个 CSS 动画
  // 会重新启动并盖掉 FLIP 的 transform 和分级透明度，所以每轮先清掉。
  chatMsgs.forEach((el) => el.classList.remove('msg-enter'))

  // 1) 去掉不再可见的消息（先留着装着实时行的旧消息，等实时行搬走）
  chatMsgs.forEach((el, key) => {
    if (visible.indexOf(key) >= 0 || key === oldLiveKey) return
    el.remove()
    chatMsgs.delete(key)
  })

  // 2) 当前消息：存在就复用（可能原先是历史行），不存在就新建
  let curMsg = chatMsgs.get(curKey)
  if (!curMsg) {
    curMsg = createMsg(curKey, true)
    chatMsgs.set(curKey, curMsg)
  } else {
    curMsg.classList.remove('msg-hist')
    curMsg.classList.add('msg-cur')
    const body = curMsg.querySelector('.msg-body')
    const meta = curMsg.querySelector('.msg-meta')
    body.querySelectorAll('.line.hist').forEach((el) => el.remove())
    if (!elTr.parentNode) body.insertBefore(elTr, meta)
  }
  curMsg.dataset.idx = String(curKey)
  moveLiveTo(curMsg)
  setMsgMeta(curMsg, curKey >= 0 ? lines[curKey] : null)

  // 3) 旧当前句变成历史：用静态（全亮）行替换实时行
  if (oldLiveKey != null && oldLiveKey !== curKey) {
    const old = chatMsgs.get(oldLiveKey)
    if (old) {
      if (visible.indexOf(oldLiveKey) >= 0) {
        old.classList.remove('msg-cur')
        old.classList.add('msg-hist')
        const body = old.querySelector('.msg-body')
        const meta = old.querySelector('.msg-meta')
        body.querySelectorAll('.line').forEach((el) => el.remove())
        const oldLine = makeHistoryLine(lines[oldLiveKey])
        // 从"当前句"的 100% 开始，让它在消息滑上去的同时淡到历史档位
        oldLine.style.opacity = '1'
        body.insertBefore(oldLine, meta)
        fadeLines.push(oldLine)
        setMsgMeta(old, lines[oldLiveKey])
      } else {
        old.remove()
        chatMsgs.delete(oldLiveKey)
      }
    }
  }
  liveMsgKey = curKey

  // 4) 补齐 / 更新历史消息
  hist.forEach((key) => ensureHistoryMsg(key))

  // 5) 清理 + 排序（旧 → 新，当前在最后）
  chatMsgs.forEach((el, key) => {
    if (visible.indexOf(key) < 0) {
      el.remove()
      chatMsgs.delete(key)
    }
  })
  visible.forEach((key) => {
    const el = chatMsgs.get(key)
    if (el) elChat.appendChild(el)
  })

  // 每条消息带上该句起始时间：点一下就让网页播放器 seek 到这一段
  visible.forEach((key) => {
    const el = chatMsgs.get(key)
    if (!el) return
    const line = key >= 0 ? lines[key] : null
    if (line && Number.isFinite(Number(line.t))) el.dataset.t = String(line.t)
    else el.removeAttribute('data-t')
  })

  // 6) 历史消息按离当前的距离分级透明度（CSS 里 1=50% … 4=22%）
  hist.forEach((key, i) => {
    const el = chatMsgs.get(key)
    if (el) el.dataset.age = String(hist.length - i)
  })
  if (curMsg) curMsg.removeAttribute('data-age')

  // 7) 先让窗口跟上新的高度（封面跟随歌词时窗口向上长，底部不动）
  applyFit()

  // 8) FLIP：老消息从旧位置滑到新位置、透明度从旧档位渐变到新档位；
  //    新当前句用 msg-enter 淡入 + 轻微缩放
  const anims = []
  chatMsgs.forEach((el, key) => {
    if (!el.isConnected) return
    const ps = prevStyles.get(key)
    if (!ps) {
      if (key === curKey) {
        el.classList.remove('msg-enter')
        void el.offsetWidth
        el.classList.add('msg-enter')
      }
      return
    }
    const dy = ps.top - el.offsetTop
    const targetOpacity = Number(getComputedStyle(el).opacity)
    const opChanged = Math.abs(ps.opacity - targetOpacity) > 0.01
    if (Math.abs(dy) <= 0.5 && !opChanged) return
    // 先瞬时回到旧位置/旧透明度（不触发过渡），下一帧再一起过渡到新值
    el.style.transition = 'none'
    if (Math.abs(dy) > 0.5) el.style.transform = 'translateY(' + dy + 'px)'
    if (opChanged) el.style.opacity = String(ps.opacity)
    anims.push(el)
  })
  if (anims.length || fadeLines.length) {
    void elChat.offsetHeight
    anims.forEach((el) => {
      el.style.transition = 'transform 360ms cubic-bezier(.22, 1, .36, 1), opacity 260ms ease'
      el.style.transform = 'translateY(0)'
      el.style.opacity = ''
    })
    // 历史行的 opacity 交给 .line.hist 的 transition（从内联 1 回到 CSS 档位）
    fadeLines.forEach((el) => { el.style.opacity = '' })
  }
}

function buildLine(idx) {
  // 离开封面布局：把实时行放回静态结构并清空聊天列表
  if (!isCoverLayout() && liveMsgKey !== null) resetChat()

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
    renderToastLyric(-1)
    if (cover) {
      renderChat(-1)
      scheduleFit()
      return
    }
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
  if (!cover) {
    elPrev.classList.remove('line-only')
    elNext.classList.remove('line-only')
    elPrev.textContent = prevLineText(idx)
    elNext.textContent = nextLineText(idx)
  }

  if (isTypewriter() && wordSpans.length) {
    // 还没唱到的字在 CSS 里是 visibility:hidden；光标先放在第一个字前面，
    // paintWords 会随着逐字进度把它往后挪
    elCur.insertBefore(elCaret, wordSpans[0] || null)
  } else if (isTypewriter() && text) {
    // 单字行（没有拆分 span）也给一个光标；纯占位行（♪）不加
    elCur.appendChild(elCaret)
  }

  if (cover) renderChat(idx)
  renderToastLyric(idx)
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
    const toastSpan = toastLyricSpans[i]
    if (toastSpan) toastSpan.classList.toggle('on', i <= wi)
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
  // 网页端停止推送超过 1.5s 也按暂停处理：唱片停止旋转、卡片收起、窗口收回
  const effectivePlaying = !!(pos && pos.playing && Date.now() - pos.at <= STALE_MS)
  if (effectivePlaying !== lastPlaying) {
    lastPlaying = effectivePlaying
    document.body.dataset.playing = effectivePlaying ? '1' : '0'
    if (elIcoPlay) elIcoPlay.innerHTML = effectivePlaying ? ICON_PAUSE : ICON_PLAY
    // 唱片卡片在固定窗口内滑动（不再改窗口高度），避免暂停/播放时整窗闪烁跳动
    if (style && style.layout === 'disc') {
      // no window fit
    } else {
      scheduleHeightFit()
      setTimeout(scheduleHeightFit, 280)
    }
  }
  if (elToastTime) elToastTime.textContent = fmtTime(t) + ' / ' + fmtTime(duration)
  if (!duration || duration <= 0) return
  const p = Math.min(1, Math.max(0, t / duration))
  if (Math.abs(p - lastProgress) < 0.001) return
  lastProgress = p
  elRailFill.style.width = (p * 100).toFixed(2) + '%'
  if (elToastFill) elToastFill.style.width = (p * 100).toFixed(2) + '%'
  document.documentElement.style.setProperty('--disc-progress', String(p))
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
  // 暂停/网页端掉线时不再随机跳动：暂停瞬间直接冻住当前高度；
  // 只有在暂停中拖了进度（位置真的变了）才允许重画一次。
  const playing = !!(pos && pos.playing && Date.now() - pos.at <= STALE_MS)
  const justPaused = energyWasPlaying === true && !playing
  energyWasPlaying = playing
  elEnergy.classList.toggle('is-paused', !playing)
  if (justPaused) {
    lastEnergyKey = curIdx + '|' + (currentTime() - offsetSec).toFixed(2)
    return
  }
  if (now - lastEnergyAt < 110) return
  const t = currentTime() - offsetSec
  if (!playing) {
    const key = curIdx + '|' + t.toFixed(2)
    if (key === lastEnergyKey) return
    lastEnergyKey = key
  }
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
  lastEnergyKey = ''
  energyWasPlaying = null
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
  if (elDiscBar) {
    const name = (track && track.name) || ''
    const artists = (track && track.artists) || ''
    elDiscBar.title = name ? (artists ? name + ' — ' + artists : name) : ''
  }
  if (elDiscImg) {
    if (track && track.cover) {
      if (elDiscImg.getAttribute('src') !== track.cover) elDiscImg.src = track.cover
    } else {
      elDiscImg.removeAttribute('src')
    }
  }
}

/** 唱片转速：manual=面板固定秒数；bpm=一圈约 8 拍（480/BPM），无 BPM 按 100，钳在 2.4–8s */
function applyDiscSpin() {
  if (!style) return
  let sec = Number(style.discSpeed) || 4
  if (style.discSpeedMode === 'bpm') {
    const bpm = Number(trackBpm) || 100
    sec = Math.min(8, Math.max(2.4, 480 / bpm))
  }
  document.documentElement.style.setProperty('--spin', String(sec) + 's')
}

/** 唱片卡片里歌手下面那行歌词：只一行、字号同歌手，逐字填充用同一套时间轴 */
function renderToastLyric(idx) {
  if (!elToastLyric) return
  toastLyricSpans = []
  elToastLyric.textContent = ''
  elToastLyric.classList.remove('line-only')
  const line = idx >= 0 && lines[idx] ? lines[idx] : null
  const text = line ? lineText(line) : ''
  if (!text) return
  const fill = document.body.dataset.fill === '1'
  if (fill && line.words && line.words.length) {
    const frag = document.createDocumentFragment()
    line.words.forEach((w) => {
      const span = document.createElement('span')
      span.className = 'w'
      span.textContent = w[1]
      toastLyricSpans.push(span)
      frag.appendChild(span)
    })
    elToastLyric.appendChild(frag)
  } else if (fill && Array.from(text).length > 1) {
    const frag = document.createDocumentFragment()
    Array.from(text).forEach((ch) => {
      const span = document.createElement('span')
      span.className = 'w'
      span.textContent = ch
      toastLyricSpans.push(span)
      frag.appendChild(span)
    })
    elToastLyric.appendChild(frag)
  } else {
    elToastLyric.textContent = text
    elToastLyric.classList.add('line-only')
  }
}
/* ------------------------------------------------------------------ 输入 */

function applyState(s) {
  if (!s) return
  track = s.track || null
  trackBpm = Number(track && track.bpm) || 0
  applyDiscSpin()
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
  const prevCoverLines = style && style.coverLines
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
  root.style.setProperty('--bubble-gap', String(st.bubbleGap == null ? 10 : st.bubbleGap) + 'px')
  // 正文色固定白（自定义文字颜色实测对整行主色无效，已从面板去掉）
  root.style.setProperty('--text', '#ffffff')
  document.body.dataset.bg = st.background
  document.body.dataset.align = st.align
  document.body.dataset.bubble = st.bubbleMode === 'fixed' ? 'fixed' : 'auto'
  document.body.dataset.discPreset = st.discPreset || 'classic'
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
  root.style.setProperty('--disc', String(st.discSize || 64) + 'px')
  applyDiscSpin()
  root.style.setProperty('--avatar', String(st.avatarSize || 56) + 'px')
  if (st.barCount && st.barCount !== energyCount) rebuildEnergy(st.barCount)
  document.body.dataset.layout = st.layout || 'text'
  // 切走唱片布局时把面包片收起来，别让它挂在别的布局上
  if (st.layout === 'hud' && !energyBars.length) buildEnergy(st.barCount || 56)
  background = st.background
  fontSize = st.fontSize

  // 行数/逐字填充/布局变了要重建当前行（封面聊天记录、打字机光标、逐字 span 都跟这些有关）。
  // 不要先把 curIdx 设成 -2：buildLine 会把它当成“换行”而触发上移动画，拖样式滑块时会一直闪。
  if (prevLines !== st.lines || prevCoverLines !== st.coverLines || prevFill !== (st.fill !== false) || prevLayout !== st.layout) {
    buildLine(curIdx)
  }
  // 字号/字体/行数都会影响尺寸，立刻重算
  scheduleFit()
  // 高度只在配置变化时重算：跟着歌词逐行变会让文字上下跳
  scheduleHeightFit()
}

let badgeTimer = null
let locked = false
let lastConnected = null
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
  // 只有真正断线（连过→断开）才提示；锁定等其它 status 不该顶出“等待网页连接…”
  if (lastConnected === true && !s.connected) flashBadge('等待网页连接…', 2400)
  lastConnected = !!s.connected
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

  // 点封面里的当前句/历史句：跳到该句起始时间（网页端负责 seek + 播放）
  elChat.addEventListener('click', (e) => {
    const msg = e.target && e.target.closest ? e.target.closest('.msg[data-t]') : null
    if (!msg) return
    const t = Number(msg.dataset.t)
    if (!Number.isFinite(t)) return
    window.acdl.command('seek', t)
  })

  // 唱片卡片里的进度条：点击/拖动 seek（网页端有音频，桌面端只发命令）
  const toastRail = document.querySelector('.toast-rail')
  if (toastRail) {
    let dragSeek = false
    let lastSeekAt = 0
    const seekFrom = (e, force) => {
      if (!duration || duration <= 0) return
      const r = toastRail.getBoundingClientRect()
      if (!r.width) return
      const p = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
      if (elToastFill) elToastFill.style.width = (p * 100).toFixed(2) + '%'
      document.documentElement.style.setProperty('--disc-progress', String(p))
      const now = Date.now()
      if (force || now - lastSeekAt >= 60) {
        lastSeekAt = now
        window.acdl.command('seek', p * duration)
      }
    }
    toastRail.addEventListener('pointerdown', (e) => {
      if (!duration) return
      e.preventDefault()
      dragSeek = true
      try { toastRail.setPointerCapture(e.pointerId) } catch (_) { /* ignore */ }
      seekFrom(e, true)
    })
    toastRail.addEventListener('pointermove', (e) => { if (dragSeek) seekFrom(e, false) })
    const endSeek = (e) => {
      if (!dragSeek) return
      dragSeek = false
      seekFrom(e, true)
      try { toastRail.releasePointerCapture(e.pointerId) } catch (_) { /* ignore */ }
    }
    toastRail.addEventListener('pointerup', endSeek)
    toastRail.addEventListener('pointercancel', () => { dragSeek = false })
  }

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
