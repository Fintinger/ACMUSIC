/**
 * 浏览器置顶歌词窗（Document Picture-in-Picture）
 *
 * 没装 desktop-lyric 伴生组件时的降级方案：不需要任何安装，浏览器给一个
 * 系统级置顶的独立窗，里面自己画歌词。
 *
 * 能力对照（详见 desktop-lyric/README.md）：
 *   能：置顶、可拖、可调大小、逐字高亮、翻译
 *   不能：窗口透明、鼠标穿透、无边框/锁位置（这些只有原生窗口做得到）
 *
 * 各条数据（歌词 / 进度 / 主题色）由 MusicPlayer / PlayerCore 在推给伴生窗的
 * 同时喂一份过来，两个后端共用同一套数据源，不重复取歌词。
 */

const STORAGE_KEY = 'acmusic_pip_lyric'

let pipWindow = null
let rows = []
/** 歌词版本号：渲染循环靠它发现"歌词换了/迟到了"，即使当前行下标没变也要重建 */
let rowsVersion = 0
let pos = null // { time, playing, rate, at }
let accent = '#8685ef'
const listeners = []

const STALE_MS = 1500

export function isSupported() {
  return typeof window !== 'undefined' && 'documentPictureInPicture' in window
}

export function isEnabled() {
  return !!pipWindow
}

export function onChange(fn) {
  if (typeof fn !== 'function') return () => {}
  listeners.push(fn)
  return () => {
    const i = listeners.indexOf(fn)
    if (i >= 0) listeners.splice(i, 1)
  }
}

function emit() {
  listeners.forEach((fn) => {
    try { fn(isEnabled()) } catch (e) { /* ignore */ }
  })
}

function currentTime() {
  if (!pos) return 0
  if (!pos.playing) return pos.time
  const now = Date.now()
  if (now - pos.at > STALE_MS) return pos.time
  return pos.time + ((now - pos.at) / 1000) * (pos.rate || 1)
}

function setVar(name, value) {
  if (!pipWindow || pipWindow.closed) return
  pipWindow.document.documentElement.style.setProperty(name, value)
}

/* ------------------------------------------------------------------ 渲染 */

function buildDocument(win) {
  const doc = win.document
  doc.title = 'ACMUSIC 桌面歌词'
  doc.documentElement.style.cssText = `
    --accent: ${accent};
    --fs: 1;
  `
  doc.body.innerHTML = `
    <div class="wrap">
      <div class="cur" id="pip-cur"><span class="ph">等待歌词…</span></div>
      <div class="tr" id="pip-tr"></div>
      <div class="next" id="pip-next"></div>
    </div>`
  const style = doc.createElement('style')
  style.textContent = `
    html, body { margin: 0; height: 100%; background: #14161c; overflow: hidden; }
    body { color: #fff; font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif; }
    .wrap { height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; gap: 2px; padding: 10px 22px; box-sizing: border-box; }
    .cur { font-size: calc(30px * var(--fs)); font-weight: 700; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    .cur .w { color: rgba(255,255,255,.38); transition: color .14s linear; }
    .cur .w.on { color: var(--accent); }
    .tr { font-size: calc(15px * var(--fs)); color: rgba(255,255,255,.6); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    .tr:empty, .next:empty { display: none; }
    .next { font-size: calc(17px * var(--fs)); color: rgba(255,255,255,.34); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    .ph { color: rgba(255,255,255,.5); font-size: 18px; font-weight: 500; }
  `
  doc.head.appendChild(style)
  startLoop(doc)
}

/**
 * 把 MusicPlayer 的歌词行转成 PiP 渲染层用的形状。
 *
 * ⚠️ 不能直接用：`MusicPlayer.lyric` 的字段是 `lytxt`（空行是 `<br>`）、
 * 逐字是 `{t, d, txt}` 对象；而这边渲染用的是 `{t, text, tr, words:[{t,txt}]}`。
 * 一开始没转，导致 `line.text` 永远是 undefined → 每行都退化成 ♪（"不显示歌词"）。
 */
function normalizeRows(list) {
  return (list || [])
    .filter((r) => r && typeof r.t === 'number')
    .map((r) => {
      const raw = r.text != null ? r.text : (r.lytxt === '<br>' ? '' : (r.lytxt || ''))
      const words = Array.isArray(r.words) && r.words.length
        ? r.words.map((w) => ({
          t: typeof w.t === 'number' ? w.t : (Array.isArray(w) ? Number(w[0]) || 0 : 0),
          txt: w && w.txt != null ? String(w.txt) : (Array.isArray(w) ? String(w[1] == null ? '' : w[1]) : ''),
        }))
        : null
      return { t: r.t, text: String(raw || ''), tr: r.tr || '', words }
    })
}

function lineText(line) {
  if (!line) return ''
  if (line.words && line.words.length) return line.words.map((w) => w.txt).join('')
  return line.text || ''
}

function startLoop(doc) {
  const elCur = doc.getElementById('pip-cur')
  const elTr = doc.getElementById('pip-tr')
  const elNext = doc.getElementById('pip-next')
  let curIdx = -2
  let spans = []
  let wordIdx = -1
  let seenVersion = -1

  const find = (t) => {
    let i = rows.length - 1
    while (i >= 0 && rows[i].t > t) i--
    return i
  }

  const build = (idx) => {
    curIdx = idx
    wordIdx = -1
    spans = []
    elCur.textContent = ''
    console.log('[pipLyric] line', idx, 'rows=', rows.length, 't=', Math.round(currentTime() * 10) / 10)
    if (idx < 0 || !rows[idx]) {
      const ph = doc.createElement('span')
      ph.className = 'ph'
      ph.textContent = rows.length ? '♪' : '等待歌词…'
      elCur.appendChild(ph)
      elTr.textContent = ''
      elNext.textContent = ''
      return
    }
    const line = rows[idx]
    const text = lineText(line)
    if (line.words && line.words.length) {
      line.words.forEach((w) => {
        const s = doc.createElement('span')
        s.className = 'w'
        s.textContent = w.txt
        spans.push(s)
        elCur.appendChild(s)
      })
    } else {
      elCur.textContent = text || '♪'
    }
    elTr.textContent = line.tr || ''
    const nx = rows[idx + 1]
    elNext.textContent = nx ? lineText(nx) : ''
  }

  const paint = (t) => {
    if (!spans.length || !rows[curIdx] || !rows[curIdx].words) return
    const words = rows[curIdx].words
    let wi = -1
    for (let i = 0; i < words.length; i++) {
      if (words[i].t <= t) wi = i
      else break
    }
    if (wi === wordIdx) return
    const from = Math.max(Math.min(wordIdx, wi), 0)
    const to = Math.max(wordIdx, wi)
    for (let i = from; i <= to; i++) {
      if (spans[i]) spans[i].classList.toggle('on', i <= wi)
    }
    wordIdx = wi
  }

  /**
   * 调度下一帧。
   * ⚠️ 不能直接写 `pipWindow.requestAnimationFrame`：Document PiP 的 window
   * 在部分版本上并没有 rAF（调用直接抛错，循环只跑了一帧就死，表现就是
   * 永远停在 ♪ 占位符上）。所以按 rAF → PiP 的 setTimeout → 主窗口 setTimeout 降级。
   */
  const schedule = (fn) => {
    if (pipWindow && !pipWindow.closed) {
      if (typeof pipWindow.requestAnimationFrame === 'function') {
        pipWindow.requestAnimationFrame(fn)
        return
      }
      if (typeof pipWindow.setTimeout === 'function') {
        pipWindow.setTimeout(fn, 16)
        return
      }
    }
    setTimeout(fn, 16)
  }

  const tick = () => {
    if (!pipWindow || pipWindow.closed) return
    try {
      // 歌词迟到 / 换歌：即使当前行下标没变也要重建，否则一直停在占位符上
      if (rowsVersion !== seenVersion) {
        seenVersion = rowsVersion
        curIdx = -2
      }
      const t = currentTime()
      const idx = find(t)
      if (idx !== curIdx) build(idx)
      paint(t)
    } catch (e) {
      // 单帧出错不能让循环断掉
      console.warn('[pipLyric] tick failed', e && e.message)
    }
    schedule(tick)
  }
  schedule(tick)
}

/* ------------------------------------------------------------------ 生命周期 */

export async function enable() {
  if (!isSupported() || pipWindow) return false
  try {
    // 必须先有用户手势（按钮点击）才能调；尺寸给一个细长的歌词条
    pipWindow = await window.documentPictureInPicture.requestWindow({
      width: 760,
      height: 150,
      disallowReturnToOpener: true,
    })
  } catch (e) {
    pipWindow = null
    return false
  }
  try { window.localStorage.setItem(STORAGE_KEY, '1') } catch (e) { /* ignore */ }
  console.log('[pipLyric] enabled, rows=', rows.length, 'pos=', pos && pos.time)
  buildDocument(pipWindow)
  // 用户关掉 PiP 窗（或者关闭 opener 标签）时把状态清干净
  pipWindow.addEventListener('pagehide', () => {
    pipWindow = null
    try { window.localStorage.setItem(STORAGE_KEY, '0') } catch (e) { /* ignore */ }
    emit()
  })
  emit()
  return true
}

export function disable() {
  try { window.localStorage.setItem(STORAGE_KEY, '0') } catch (e) { /* ignore */ }
  if (pipWindow && !pipWindow.closed) {
    try { pipWindow.close() } catch (e) { /* ignore */ }
  }
  pipWindow = null
  emit()
}

export function setLyrics(list) {
  rows = normalizeRows(list)
  // 版本号让渲染循环知道"数据换了"，不必依赖当前行下标是否变化
  rowsVersion++
}

export function setPosition(time, playing, rate) {
  const t = Number(time)
  if (!isFinite(t)) return
  pos = { time: t, playing: !!playing, rate: Number(rate) || 1, at: Date.now() }
}

export function setAccent(value) {
  if (!value) return
  accent = String(value).charAt(0) === '#' ? String(value) : `rgb(${value})`
  setVar('--accent', accent)
}

/** 上次开着的话，刷新后自动恢复（浏览器仍要求一次点击，所以这里不自动开） */
export function wasEnabled() {
  try { return window.localStorage.getItem(STORAGE_KEY) === '1' } catch (e) { return false }
}
