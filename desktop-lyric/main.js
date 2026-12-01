'use strict'
/**
 * ACMUSIC 桌面歌词 · 伴生小窗
 *
 * 结构：
 *   ┌ 网页（Chrome/Edge） ── ws://127.0.0.1:3721 ──▶ 本进程 ──IPC──▶ 渲染层
 *
 * 为什么是「伴生」而不是「把整站再包一层 Electron」：
 *   - 用户继续用浏览器（登录态、扩展、书签都在），只多一个常驻小进程；
 *   - 网页端只需要一个几十行的桥（src/utils/desktopLyric.js）；
 *   - 窗口的透明/置顶/点透这些只有原生能做的事，集中在这里。
 *
 * 协议见 README.md。这里是「最小可用」版本，窗口能力参考了
 * lyswhut/lx-music-desktop 的 src/main/modules/winLyric/main.ts。
 */
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, globalShortcut, dialog, shell, clipboard } = require('electron')
const path = require('path')
const fs = require('fs')
const http = require('http')
const crypto = require('crypto')
const { WebSocketServer } = require('ws')
const { createUpdater } = require('./updater')

const PORT = Number(process.env.ACDL_PORT || 3721)
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json')

/**
 * 启动日志：双击没反应时唯一能查的东西（GUI 模式没有控制台）。
 * 路径：%APPDATA%\acmusic-desktop-lyric\app.log
 */
const LOG_FILE = path.join(app.getPath('userData'), 'app.log')

function flog(...args) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + args.join(' ')
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 256 * 1024) fs.rmSync(LOG_FILE)
    fs.appendFileSync(LOG_FILE, line + '\n')
  } catch (e) { /* 日志写不进去就算了 */ }
  try { console.log(line) } catch (e) { /* GUI 模式没有 stdout */ }
}

flog('---- boot ----', 'exe=' + process.execPath, 'cwd=' + process.cwd())

process.on('uncaughtException', (e) => {
  flog('uncaughtException', (e && e.stack) || String(e))
  try { dialog.showErrorBox('ACMUSIC 桌面歌词', String((e && e.message) || e)) } catch (_) { /* ignore */ }
})
process.on('unhandledRejection', (e) => flog('unhandledRejection', (e && e.stack) || String(e)))

/** 网页推过来的消息统计：排查"只显示 ♪"时，一看日志就知道 position 有没有来 */
const bridgeStats = { conns: 0, types: {} }
let statsAt = 0

function noteMsg(type) {
  bridgeStats.types[type] = (bridgeStats.types[type] || 0) + 1
  const now = Date.now()
  if (now - statsAt > 15000) {
    statsAt = now
    flog('ws stats', JSON.stringify(bridgeStats.types))
  }
}

/**
 * 样式默认值。面板（settings.html）和歌词窗（overlay.js）共用这一份 schema：
 * 主进程是唯一的状态源，面板只发 patch，歌词窗只负责把值落到 CSS 变量上。
 */
const DEFAULT_STYLE = {
  // 排版
  fontSize: 1,            // 0.4 – 1.6 倍
  // 字体：存的是字体族名（"微软雅黑" / "思源黑体"…），空串表示用内置默认栈。
  // 老版本存的是 system/hei/kai/song/mono 这套 key，loadSettings 里做迁移。
  fontFamily: '',
  lines: 2,               // 1 | 2 | 3（当前 / 当前+下一句 / 上一句+当前+下一句）
  align: 'center',        // center | left
  showTranslation: true,
  // 外观
  background: 'none',     // none | soft（整窗淡黑）| aurora（炫彩）
  bgOpacity: 0.55,        // 0.15 – 0.95
  accentMode: 'theme',    // theme = 跟网页主题色；custom = 用下面的色值
  accentColor: '#8a7ef2',
  radius: 18,             // 淡黑/炫彩背景的圆角 px
  // 逐字填充：渐变随播放推进（默认开），和下面的风格是两回事，可以叠加
  fill: true,
  // 风格：classic 白字+暗投影 / outline 描边 / soft 柔焦（非当前行缩小变淡）
  // minimal 极简（无投影，靠亮度区分）
  theme: 'classic',
  // 布局：text 纯文字 / cover 聊天气泡 / hud 单行+能量条 / disc 唱片+面包片
  layout: 'text',
  // 封面聊天记录显示几条（最新一条是当前句，其余是已经播放过的历史，最多 5 条）
  coverLines: 3,
  // 内边距（px）：上下 / 左右分开调，0 就是贴着窗口边
  padX: 16,
  padY: 4,
  // 纯文字模式的排布：h 横排 / rot 任意角度（配合 rot）
  textDir: 'h',
  // 旋转模式下是否用中文竖排（writing-mode: vertical-rl）：汉字直立、自上而下成列，
  // 整块仍然跟着 rot 转。固定宽度在这种模式下表示「每列长度」。
  cjkVertical: false,
  // 布局各自的参数
  discSpeed: 4,   // 唱片转一圈几秒（manual 模式）
  discSpeedMode: 'manual', // manual=固定秒数；bpm=按歌曲 BPM（一圈≈2拍，缺省 100）
  discPreset: 'classic',    // classic | glass | vinyl | mono
  discSize: 64,   // 唱片直径 px（唱片大小，最大 64）
  scale: 1,       // 唱片模式整体缩放
  avatarSize: 56, // 封面布局头像直径 px
  maxWidth: 560,  // 封面气泡宽度：fixed=固定宽度；auto=适应歌词时的上限
  // 封面气泡宽度模式：auto 随歌词长度伸缩（不超过 maxWidth 和整个区域宽度）；
  // fixed 固定 maxWidth（超过区域宽度时由区域宽度截断，文字省略号）
  bubbleMode: 'auto',
  bubbleGap: 10,  // 封面气泡行间距 px
  barCount: 56,   // 能量条根数
  rot: 0,
  // 宽度：auto 跟着歌词变 / fixed 用下面的固定值。
  // 旋转模式下固定值表示"歌词块沿文字方向的长度"，窗口按它的包围盒收，不再放大空白。
  widthMode: 'auto',
  fixedWidth: 560,
  // 每个布局自己的一份配置（切布局时保存/恢复，互不覆盖）
  byLayout: {},
}

/**
 * 各布局的默认外观：由应用里四个布局各调一遍后导出（layout-defaults.json）。
 * 读不到时退回 DEFAULT_STYLE，不影响启动。
 */
const LAYOUT_DEFAULTS = (() => {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'layout-defaults.json'), 'utf8').replace(/^\uFEFF/, '')
    const data = JSON.parse(raw)
    return (data && data.layouts && typeof data.layouts === 'object') ? data.layouts : {}
  } catch (e) {
    flog('layout-defaults load failed', (e && e.message) || String(e))
    return {}
  }
})()

function baseStyleFor(layout) {
  const base = { ...DEFAULT_STYLE, ...(LAYOUT_DEFAULTS[layout] || {}) }
  // 默认值表里不存 layout；不补回去的话 reset 会把当前布局重置成 DEFAULT_STYLE 的 text
  if (layout) base.layout = layout
  return base
}

/** 老版本的字体 key → 实际字体族名 */
const LEGACY_FONT_KEYS = {
  system: '',
  hei: '微软雅黑',
  kai: '楷体',
  song: '宋体',
  mono: 'Consolas',
}

const FONT_FALLBACK = ['微软雅黑', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', 'system-ui']

const DEFAULTS = {
  bounds: null,
  locked: false,
  style: { ...DEFAULT_STYLE },
  // 歌词时间轴偏移（毫秒）。正值 = 歌词延后，负值 = 歌词提前。
  // 存在顶层而不是 style 里：它是"同步"参数，不是外观。
  lyricOffset: 0,
  // 窗口层级：off（普通窗口）/ top（置顶）/ taskbar（置顶且盖住任务栏）
  // 默认「普通」：不让歌词窗默认压在所有窗口上面
  zOrder: 'off',
  // 开机自启（只在打包后生效，开发模式写启动项会把 electron 本身塞进去）
  autoStart: false,
  // 网页配对：6 位配对码 + 已下发 token；每次启动换码，token 持久
  pairCode: '',
  pairedTokens: [],
  // 自动更新的本地状态：上次检查时间 + 已经气泡提醒过的版本
  update: { lastCheckAt: 0, lastNotifiedVersion: '' },
}

/**
 * 允许连接本地桥的网页来源。生产站点 + 本地开发；其它页面一律拒绝。
 * 配对码/token 是第二层，Origin 是第三层。
 */
const ALLOWED_ORIGINS = [
  'https://music.archai.space',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
]

function newPairCode() {
  return String(crypto.randomInt(100000, 1000000))
}

function originAllowed(origin) {
  return typeof origin === 'string' && ALLOWED_ORIGINS.indexOf(origin) >= 0
}

function setCors(req, res) {
  const origin = req.headers.origin
  if (originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    // Chrome 142+ 的 Local Network Access 预检
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
  }
}

function readJsonBody(req, limit = 8 * 1024) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { resolve(null); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (e) { resolve(null) }
    })
    req.on('error', () => resolve(null))
  })
}

let win = null
let settingsWin = null
let tray = null
let wss = null
let httpServer = null
let quitting = false
let updater = null
let updateState = null
/** 设置窗还没加载完时，先把「打开更新页」记下来，ready-to-show 后再发 */
let pendingOpenUpdate = false
/** 光标是否停在歌词窗上（主进程轮询维护） */
let hovering = false
let cursorBroken = false

let settings = { ...DEFAULTS, style: baseStyleFor('text') }
/** 首次运行（没有 settings.json / 没有 style）：先弹设置窗，不弹歌词窗 */
let firstRun = false

/** 当前推送状态的网页连接（同时只认最后一个 hello 的） */
let publisher = null
/** 最近一次完整状态：网页后连上时重放，overlay 重载时也能立刻恢复 */
const state = { track: null, lines: [], accent: '', palette: null, position: null }

/* ------------------------------------------------------------------ 快捷键 */

/**
 * Ctrl+Alt+L 是**极易冲突**的组合（输入法、QQ/微信截图、各种 IDE 都用它），
 * register 失败时 Electron 只是返回 false，不报错——表现就是"按了没反应"。
 * 所以按优先级试一串候选，记住真正注册上的那个，并把结果告诉渲染层（角标要显示）。
 */
const SHORTCUTS = {
  lock: ['Control+Alt+L', 'Control+Alt+Shift+L', 'Control+Shift+L', 'Control+Alt+K'],
  settings: ['Control+Alt+S', 'Control+Alt+Shift+S', 'Control+Shift+S'],
}

/** 实际生效的加速键（给角标/托盘显示）；null = 一个都没注册上 */
let activeShortcuts = { lock: null, settings: null }

function registerShortcut(candidates, handler) {
  for (const accel of candidates) {
    try {
      if (globalShortcut.register(accel, handler)) return accel
    } catch (e) { /* 非法加速键字符串 */ }
  }
  return null
}

function registerShortcuts() {
  activeShortcuts.lock = registerShortcut(SHORTCUTS.lock, () => applyLock(!settings.locked))
  activeShortcuts.settings = registerShortcut(SHORTCUTS.settings, () => openSettingsWindow())
  console.log(`[desktop-lyric] shortcuts: lock=${activeShortcuts.lock || 'NONE'} settings=${activeShortcuts.settings || 'NONE'}`)
  if (!activeShortcuts.lock) {
    console.warn('[desktop-lyric] 锁定快捷键全部被占用，只能用托盘菜单解锁')
  }
  return activeShortcuts
}

/** 角标文案用：把 Electron 的加速键写法换成 Windows 习惯的写法 */
function prettyShortcut(accel) {
  if (!accel) return ''
  return accel.replace('Control', 'Ctrl').replace(/\+/g, '+')
}

/* ------------------------------------------------------------------ 层级 */

/**
 * 窗口层级三档：
 *   off     普通窗口，会被别的窗口盖住
 *   top     置顶，但在任务栏之下（Electron 的 floating 档）
 *   taskbar 置顶且盖住任务栏（screen-saver 档；默认是 off 普通窗口）
 * Windows 上 setAlwaysOnTop 的 level 只有这两档有区别，其余名字都等价。
 */
function zOrderLevel() {
  if (settings.zOrder === 'taskbar') return 'screen-saver'
  if (settings.zOrder === 'top') return 'floating'
  return null
}

function applyZOrder() {
  const level = zOrderLevel()
  // 样式面板跟歌词窗用同一档层级，否则调样式时面板会被歌词压住
  ;[win, settingsWin].forEach((w) => {
    if (!w || w.isDestroyed()) return
    if (!level) {
      w.setAlwaysOnTop(false)
      return
    }
    w.setAlwaysOnTop(true, level)
  })
}

/**
 * 歌词窗宽度自适应：渲染层量出「整首歌最长那句」后发过来（不是逐行量，
 * 否则每换一行窗口就变一次，左对齐时文字会左右晃）。
 * 只改宽度：居中模式保持水平中心，左对齐模式保持左边不动。
 */
const MIN_WIDTH = 120
const MAX_WIDTH = 1800
// 和样式面板里「固定尺寸」滑块的 min/max 保持一致
const FIXED_MIN = 200
const FIXED_MAX = 1600

/**
 * 切换排布（横排 / 旋转）、行数、布局时，窗口尺寸会变，默认锚点会把内容整体挪走。
 * 这段窗口期内记住旧的中心点，改尺寸时按中心摆回去；窗口期过后恢复原来的锚点规则。
 */
let centerLock = null
let centerLockAt = 0
const CENTER_LOCK_MS = 1600

function lockCenter() {
  if (!win || win.isDestroyed()) return
  // 已经在锁定窗口期内：只续期，别用"已经挪过的中心"覆盖原始中心（拖滑块时会漂移）
  if (centerLocked()) {
    centerLockAt = Date.now()
    return
  }
  const b = win.getBounds()
  centerLock = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  centerLockAt = Date.now()
  clearTimeout(lockCenter.timer)
  lockCenter.timer = setTimeout(() => { centerLock = null }, CENTER_LOCK_MS)
}

function centerLocked() {
  if (!centerLock) return false
  if (Date.now() - centerLockAt > CENTER_LOCK_MS) {
    centerLock = null
    return false
  }
  return true
}

/** 纯文字 + 旋转：窗口宽高由渲染层按文字块包围盒一次算完（fit-box），主进程不再单独改宽/高 */
function isRotatedText(s) {
  const st = s || settings.style
  return (st.layout || 'text') === 'text' && st.textDir === 'rot'
}

function fitWidth(px) {
  // 旋转走 fit-box；固定宽度（横排）由 applyFixedWidth 直接定宽，渲染层的测量值不用管
  if (isRotatedText() || settings.style.widthMode === 'fixed') return
  if (!win || win.isDestroyed()) return
  const b = win.getBounds()
  const work = screen.getDisplayMatching(b).workArea
  const maxW = Math.min(MAX_WIDTH, work.width)
  const width = Math.round(Math.min(maxW, Math.max(MIN_WIDTH, Number(px) || MIN_WIDTH)))
  if (Math.abs(width - b.width) < 8) return
  const leftAligned = settings.style && settings.style.align === 'left'
  let x
  if (centerLocked()) {
    // 切换排布期间：以旧中心为准，旋转/横排版式切换后视觉位置不跑
    x = Math.round(centerLock.x - width / 2)
  } else if (leftAligned) {
    x = b.x
  } else {
    x = Math.round(b.x + b.width / 2 - width / 2)
  }
  x = Math.round(Math.min(Math.max(x, work.x), Math.max(work.x, work.x + work.width - width)))
  win.setBounds({ x, y: b.y, width, height: b.height })
}

/**
 * 旋转模式：宽高一次设置。
 *
 * 不能像以前那样先 fitWidth 再 fitHeight：两次 setBounds 用的锚点不同
 * （宽度居中、高度贴底），中间那一帧会把歌词整体挪走；而且旋转模式下
 * 宽高是一起算出来的，分开发还会互相覆盖。
 */
function fitBox(w, h, anchor) {
  if (!win || win.isDestroyed()) return
  const b = win.getBounds()
  const work = screen.getDisplayMatching(b).workArea
  const width = Math.round(Math.min(Math.min(MAX_WIDTH, work.width), Math.max(MIN_WIDTH, Number(w) || MIN_WIDTH)))
  const height = Math.round(Math.min(work.height, Math.max(40, Number(h) || 40)))
  if (Math.abs(width - b.width) < 4 && Math.abs(height - b.height) < 4) return
  // 旋转：窗口中心不动；封面聊天：底边不动，新消息从下面出现时整组往上长。
  // 左对齐时左边也不动：封面头像固定，只有消息变长、窗口向右长。
  const cx = centerLocked() ? centerLock.x : b.x + b.width / 2
  const bottomAnchored = anchor === 'bottom' || anchor === 'bottom-left'
  const leftAnchored = anchor === 'left' || anchor === 'bottom-left'
  const cy = centerLocked() ? centerLock.y : b.y + b.height / 2
  const wantedX = leftAnchored ? b.x : cx - width / 2
  const x = Math.round(Math.min(Math.max(wantedX, work.x), Math.max(work.x, work.x + work.width - width)))
  let y = bottomAnchored ? b.y + b.height - height : Math.round(cy - height / 2)
  y = Math.round(Math.min(Math.max(y, work.y), Math.max(work.y, work.y + work.height - height)))
  win.setBounds({ x, y, width, height })
}

/* ------------------------------------------------------------------ 自启 */

function applyAutoStart() {
  // 开发模式（未打包）写启动项会把 electron.exe 本身塞进去，没有意义
  if (!app.isPackaged) return
  try {
    app.setLoginItemSettings({ openAtLogin: !!settings.autoStart, path: process.execPath, args: [] })
  } catch (e) {
    console.warn('[desktop-lyric] 设置开机自启失败：', e.message)
  }
}

/* ------------------------------------------------------------------ 设置 */

function clamp(n, min, max, fallback) {
  const v = Number(n)
  if (!isFinite(v)) return fallback
  return Math.min(max, Math.max(min, v))
}

/** 把外部传进来的 style 收敛回合法范围（面板拖太快 / 手改配置文件都会用到） */
function normalizeStyle(s, layout) {
  const out = { ...baseStyleFor(layout), ...(s || {}) }
  out.fontSize = Math.round(clamp(out.fontSize, 0.4, 1.6, 1) * 100) / 100
  out.bgOpacity = Math.round(clamp(out.bgOpacity, 0.15, 0.95, 0.55) * 100) / 100
  out.radius = Math.round(clamp(out.radius, 0, 32, 18))
  out.lines = [1, 2, 3].indexOf(Number(out.lines)) >= 0 ? Number(out.lines) : 2
  // 字体：老 key 迁移成族名；族名只做长度/字符过滤，不校验是否真的装了
  // （没装的话 CSS 会回落到后面的默认栈，不会变成方块）
  let fam = String(out.fontFamily == null ? '' : out.fontFamily).trim()
  if (Object.prototype.hasOwnProperty.call(LEGACY_FONT_KEYS, fam)) fam = LEGACY_FONT_KEYS[fam]
  out.fontFamily = fam.slice(0, 64).replace(/["'\\<>]/g, '')
  out.align = out.align === 'left' ? 'left' : 'center'
  out.background = ['soft', 'aurora'].indexOf(out.background) >= 0 ? out.background : 'none'
  if (out.background === 'pill') out.background = 'soft'
  out.maxWidth = Math.round(clamp(out.maxWidth, 240, 1200, 560))
  out.bubbleMode = out.bubbleMode === 'fixed' ? 'fixed' : 'auto'
  out.bubbleGap = Math.round(clamp(out.bubbleGap, 0, 32, 10))
  out.scale = Math.round(clamp(out.scale, 0.6, 1.6, 1) * 100) / 100
  // 深拷贝：DEFAULT_STYLE.byLayout 是共享对象，switchLayout 会往里写快照；
  // 不拷贝的话「恢复默认」拿到的是被污染过的那份，切布局的配置会串
  out.byLayout = (out.byLayout && typeof out.byLayout === 'object') ? structuredClone(out.byLayout) : {}
  out.accentMode = out.accentMode === 'custom' ? 'custom' : 'theme'
  out.accentColor = /^#[0-9a-fA-F]{6}$/.test(String(out.accentColor || '')) ? String(out.accentColor) : DEFAULT_STYLE.accentColor
  // 老配置里 "填充" 是 theme 的一个取值；现在拆成独立的 fill 开关
  if (out.theme === 'fill') {
    out.theme = 'classic'
    out.fill = true
  }
  out.theme = ['classic', 'outline', 'soft', 'minimal'].indexOf(out.theme) >= 0 ? out.theme : 'classic'
  out.fill = out.fill !== false
  // 宽度：auto 跟着歌词变 / fixed 用固定值（老配置的 autoWidth=false 迁移到 fixed）
  out.widthMode = (out.widthMode === 'fixed' || out.autoWidth === false) ? 'fixed' : 'auto'
  out.fixedWidth = Math.round(clamp(out.fixedWidth, FIXED_MIN, FIXED_MAX, 560))
  out.layout = ['text', 'cover', 'hud', 'disc'].indexOf(out.layout) >= 0 ? out.layout : 'text'
  out.coverLines = Math.round(clamp(out.coverLines, 1, 5, 3))
  out.padX = Math.round(Math.min(48, Math.max(0, Number(out.padX) || 0)))
  out.padY = Math.round(Math.min(48, Math.max(0, Number(out.padY) || 0)))
  out.textDir = ['h', 'rot'].indexOf(out.textDir) >= 0 ? out.textDir : 'h'
  // 老配置的「竖排」已经合并到「旋转」，迁移成 -90°（自上而下读）
  if (out.textDir === 'v' || s && s.textDir === 'v') {
    out.textDir = 'rot'
    if (!out.rot) out.rot = -90
  }
  out.discSpeed = Math.min(12, Math.max(2, Number(out.discSpeed) || 4))
  out.discSpeedMode = out.discSpeedMode === 'bpm' ? 'bpm' : 'manual'
  out.discPreset = ['classic', 'glass', 'vinyl', 'mono'].indexOf(out.discPreset) >= 0 ? out.discPreset : 'classic'
  out.discSize = Math.min(64, Math.max(56, Number(out.discSize) || 64))
  out.avatarSize = Math.min(72, Math.max(40, Number(out.avatarSize) || 56))
  out.barCount = Math.min(72, Math.max(32, Number(out.barCount) || 56))
  out.rot = Math.round(Math.min(180, Math.max(-180, Number(out.rot) || 0)))
  out.cjkVertical = out.cjkVertical === true
  out.showTranslation = out.showTranslation !== false
  return out
}

/**
 * 枚举系统已安装的字体族名。
 *
 * 为什么走 PowerShell 而不是 reg 命令：`reg query` 的输出是控制台代码页（中文
 * Windows 是 GBK），Node 按 UTF-8 解会得到乱码字体名。PowerShell 从注册表 API
 * 拿到的是正确的 Unicode，只要先把输出编码设成 UTF-8 就行。
 * 结果缓存一次，面板每次打开不重复起进程。
 */
let fontCache = null
function listSystemFonts() {
  if (fontCache) return fontCache
  const script = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
    "$out=@();",
    "foreach($k in @('HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts','HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts')){",
    '  if(Test-Path $k){ (Get-ItemProperty $k).PSObject.Properties | Where-Object { $_.Name -notlike "PS*" } | ForEach-Object { $out += $_.Name } }',
    '};',
    '$out | ConvertTo-Json -Compress',
  ].join(' ')
  let names = []
  try {
    const raw = require('child_process').execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    )
    const parsed = raw && raw.trim() ? JSON.parse(raw) : []
    const list = Array.isArray(parsed) ? parsed : [parsed]
    const set = new Set()
    list.forEach((entry) => {
      // "微软雅黑 & Microsoft YaHei (TrueType)" 这种一条里带两个名字
      String(entry)
        .replace(/\s*\((TrueType|OpenType|Type 1|TrueType Collection)\)\s*$/i, '')
        .split(/\s*&\s*/)
        .forEach((name) => {
          const n = name.trim()
          if (n && n.length <= 64) set.add(n)
        })
    })
    names = Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  } catch (e) {
    console.warn('[desktop-lyric] 枚举字体失败，退回内置列表：', e.message)
  }
  fontCache = names.length ? names : FONT_FALLBACK.slice()
  return fontCache
}

function loadSettings() {
  let saved = {}
  try {
    // 配置文件被别人用记事本/编辑器改过时可能带 BOM；JSON.parse 会直接报错，
    // 那样所有样式都会悄悄回到默认值。这里先把 BOM 去掉再解析。
    const raw = String(fs.readFileSync(SETTINGS_FILE, 'utf8')).replace(/^\uFEFF/, '')
    saved = JSON.parse(raw) || {}
  } catch (e) { firstRun = true }
  // 文件存在但还没有任何外观配置（例如只被更新器写过检查时间）也按首次运行处理
  if (!saved.style) firstRun = true
  // 旧版本是扁平的 {background, fontSize}，一起并进来，别让老用户掉配置
  const legacy = {}
  if (typeof saved.background === 'string') legacy.background = ['soft', 'aurora'].indexOf(saved.background) >= 0 ? saved.background : 'none'
  if (typeof saved.fontSize === 'number') legacy.fontSize = saved.fontSize
  // 更老的宽度开关存在顶层 autoWidth；只有 style 里还没有 widthMode 时才拿它迁移，
  // 否则残留的 autoWidth 会盖掉用户后来在面板里选的「跟随歌词」
  const savedStyle = saved.style || {}
  if (saved.autoWidth !== undefined && savedStyle.widthMode === undefined) legacy.autoWidth = saved.autoWidth
  settings = {
    bounds: saved.bounds || null,
    locked: !!saved.locked,
    style: normalizeStyle({ ...legacy, ...savedStyle }, savedStyle.layout || 'text'),
    lyricOffset: Math.round(clamp(saved.lyricOffset, -1000, 1000, 0) / 50) * 50,
    zOrder: ['off', 'top', 'taskbar'].indexOf(saved.zOrder) >= 0 ? saved.zOrder : 'off',
    autoStart: !!saved.autoStart,
    // 每次启动换码；已配对 token 持久，重启后网页不用重新配对
    pairCode: newPairCode(),
    pairedTokens: Array.isArray(saved.pairedTokens)
      ? saved.pairedTokens.filter((t) => typeof t === 'string' && t.length > 20)
      : [],
    update: {
      lastCheckAt: Number(saved.update && saved.update.lastCheckAt) || 0,
      lastNotifiedVersion: typeof (saved.update && saved.update.lastNotifiedVersion) === 'string'
        ? saved.update.lastNotifiedVersion
        : '',
    },
  }
  flog('pair code ' + settings.pairCode)
}

let saveTimer = null

/** 立即落盘：安装更新前必须用这个，不能等 300ms 防抖 */
function flushSettings() {
  clearTimeout(saveTimer)
  saveTimer = null
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true })
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2))
  } catch (e) { /* 存不下就算了，不影响显示 */ }
}

function saveSettings() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSettings, 300)
}


/* ------------------------------------------------------------------ 窗口 */

function defaultBounds() {
  const { workArea } = screen.getPrimaryDisplay()
  const width = Math.min(900, Math.max(360, Math.round(workArea.width * 0.55)))
  const height = 150
  return {
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + workArea.height - height - 120,
  }
}

/**
 * 上次的坐标可能落在已经拔掉的显示器上。按「窗口中心落在哪块屏」判断：
 *   - 中心在某块屏里 → 就留在这块屏，只把越界的边夹回工作区；
 *   - 中心在哪都不在 → 找中心距离最近的那块屏，整窗挪过去。
 * 不能像以前那样只判断"有点交集就直接用"：多屏拔掉一块后，另一半屏幕上的
 * 坐标会正好落在剩下的屏里，看起来像"没动过"，其实已经贴边被裁了一半。
 */
function fitBounds(b) {
  if (!b || !b.width || !b.height) return defaultBounds()
  const width = Math.round(b.width)
  const height = Math.round(b.height)
  const displays = screen.getAllDisplays()
  if (!displays.length) return defaultBounds()

  const cx = b.x + width / 2
  const cy = b.y + height / 2
  let target = displays.find((d) => {
    const w = d.workArea
    return cx >= w.x && cx < w.x + w.width && cy >= w.y && cy < w.y + w.height
  })
  if (!target) {
    let bestDist = Infinity
    displays.forEach((d) => {
      const w = d.workArea
      const dx = cx - (w.x + w.width / 2)
      const dy = cy - (w.y + w.height / 2)
      const dist = dx * dx + dy * dy
      if (dist < bestDist) { bestDist = dist; target = d }
    })
  }

  const w = target.workArea
  return {
    x: Math.round(Math.min(Math.max(b.x, w.x), Math.max(w.x, w.x + w.width - width))),
    y: Math.round(Math.min(Math.max(b.y, w.y), Math.max(w.y, w.y + w.height - height))),
    width,
    height,
  }
}

function createWindow() {
  const bounds = fitBounds(settings.bounds)
  win = new BrowserWindow({
    ...bounds,
    // 透明 + 无边框 + 不占任务栏：桌面歌词的三个基本前提
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // type:'toolbar' 在 Windows 上会带 WS_EX_TOOLWINDOW：
    // 不进任务栏、也不进 Alt+Tab（只靠 skipTaskbar 是删不掉的）
    type: 'toolbar',
    alwaysOnTop: true,
    show: false,
    title: 'ACMUSIC 桌面歌词',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 歌词要跟着播放进度走，后台不能把渲染层节流掉
      backgroundThrottling: false,
    },
  })

  win.setMenu(null)
  win.setIgnoreMouseEvents(false)
  applyZOrder()
  win.loadFile(path.join(__dirname, 'overlay.html'))

  win.once('ready-to-show', () => {
    // 首次运行先给设置窗（配对码/外观）；歌词窗等用户从托盘打开，或网页连上后再用
    if (firstRun) {
      flog('first-run: overlay kept hidden')
    } else {
      // showInactive：不抢用户当前窗口的焦点
      win.showInactive()
    }
    pushState()
    pushStyle()
    pushOffset()
    pushStatus()
    ensureOverlaySize()
    // 上次是「固定宽度」时，启动后也要按固定值摆一次（不能只等面板再拖一次）
    applyFixedWidth()
  })

  win.on('moved', persistBounds)
  win.on('resized', persistBounds)
  // 歌词窗显示/隐藏（托盘、快捷键、设置页开关、关闭按钮）统一回推状态，
  // 让设置面板顶部的开关和托盘菜单保持实时同步
  win.on('show', pushStatus)
  win.on('hide', pushStatus)

  // 渲染层重载/崩溃恢复后要把缓存状态补回去，否则会一直停在「等待推送」
  win.webContents.on('did-finish-load', () => {
    pushState()
    pushTick()
    pushStyle()
    pushOffset()
    pushStatus()
    // 重载后渲染层没有 hover 状态；如果光标正好在窗口里，hovering 仍是 true，
    // 轮询不会再发消息，工具栏就会永远不出现（点不到）——这里补一次
    const p = screen.getCursorScreenPoint()
    const b = win.getBounds()
    const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
    hovering = inside
    sendToOverlay('hover', { inside })
  })

  // 关窗口只隐藏，退出走托盘
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      win.hide()
    }
  })

  applyLock(!!settings.locked, { silent: true })

  /**
   * 置顶守护：Windows 上 topmost 窗口之间仍然比谁更「后」，别的 topmost 窗口
   * （某些播放器 / 下载器 / RDP）会盖上来，全屏无边框应用也会。单次
   * setAlwaysOnTop 保不住，必须周期性重设——lx-music 用的也是这招。
   */
  const topmostTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return
    // 两个窗口一起重设，层级才是"一样高"的
    applyZOrder()
  }, 1000)
  win.on('closed', () => clearInterval(topmostTimer))

  /**
   * 悬停探测：锁定（鼠标穿透）状态下渲染层收不到可靠的 :hover，
   * 只能由主进程问系统「现在光标在哪」。150ms 一次，enter/leave 才发消息，
   * 歌词变淡、工具栏浮出来都靠它。
   */
  const hoverTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return
    const p = screen.getCursorScreenPoint()
    const b = win.getBounds()
    // 某些环境下 GetCursorPos 会失败，返回一个天文数字（实测 -1145324672），
    // 这时别拿它当坐标用，否则 hover 永远是 false、工具栏永远不出现
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 100000 || Math.abs(p.y) > 100000) {
      if (!cursorBroken) {
        cursorBroken = true
        flog('cursor point unavailable, fallback to CSS :hover')
      }
      return
    }
    const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
    if (inside !== hovering) {
      hovering = inside
      sendToOverlay('hover', { inside })
    }
  }, 150)
  win.on('closed', () => clearInterval(hoverTimer))
}

let boundsTimer = null
function persistBounds() {
  if (!win || win.isDestroyed()) return
  clearTimeout(boundsTimer)
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return
    settings.bounds = win.getBounds()
    saveSettings()
  }, 400)
}

/**
 * 行数/字号调大后窗口可能装不下（会裁掉上一句或翻译），这里只做「不够就长高」，
 * 不主动缩——用户自己拖过的尺寸要保留。
 */
function ensureOverlaySize() {
  if (!win || win.isDestroyed()) return
  // 现在高度由渲染层实测内容后发 fit-height 决定，这里只兜一个最小值，
  // 避免窗口被收成一条缝（拖不动也看不见）
  const b = win.getBounds()
  if (b.height < 40) win.setBounds({ x: b.x, y: b.y, width: b.width, height: 40 })
}

/**
 * 固定尺寸：
 * - 横排：fixedWidth 对应窗口**宽度**（保持水平中心）
 * - 旋转：fixedWidth 是歌词块沿文字方向的长度，窗口由渲染层按包围盒重算（fit-box）
 * - 跟随歌词：让渲染层重新量一次
 */
function applyFixedWidth() {
  if (!win || win.isDestroyed()) return
  if (settings.style.widthMode !== 'fixed' || isRotatedText()) {
    sendToOverlay('fit-now', true)
    return
  }
  const b = win.getBounds()
  const work = screen.getDisplayMatching(b).workArea
  const size = Math.round(clamp(settings.style.fixedWidth, FIXED_MIN, FIXED_MAX, 560))
  const width = Math.min(size, work.width)
  if (Math.abs(width - b.width) < 4) return
  // 左对齐时保持左边不动（封面头像固定），否则以水平中心为准
  const leftAligned = settings.style && settings.style.align === 'left'
  const wantedX = leftAligned ? b.x : b.x + b.width / 2 - width / 2
  const x = Math.round(Math.min(
    Math.max(wantedX, work.x),
    Math.max(work.x, work.x + work.width - width)
  ))
  win.setBounds({ x, y: b.y, width, height: b.height })
}

/**
 * 高度跟随内容：渲染层量出「文字 + 进度条 + 能量条 + 内边距」的实际高度，
 * 这里把窗口收到刚好放下，**保持底边不动**（歌词一般贴着屏幕底部放，往上长更自然）。
 * 旋转模式宽高由 fitBox 一起负责，这里直接跳过。
 */
function fitHeight(px) {
  if (isRotatedText()) return
  if (!win || win.isDestroyed()) return
  const b = win.getBounds()
  const work = screen.getDisplayMatching(b).workArea
  const h = Math.round(Math.min(work.height, Math.max(40, Number(px) || 40)))
  if (Math.abs(h - b.height) < 4) return
  // 切换排布期间按旧中心摆正，平时保持底边不动（往上长更自然）
  let y = centerLocked() ? Math.round(centerLock.y - h / 2) : b.y + b.height - h
  y = Math.round(Math.min(Math.max(y, work.y), Math.max(work.y, work.y + work.height - h)))
  win.setBounds({ x: b.x, y, width: b.width, height: h })
}

/* ------------------------------------------------------------------ 锁定 */

function applyLock(locked, opts) {
  settings.locked = !!locked
  if (win && !win.isDestroyed()) {
    // 锁定只锁位置：窗口不再鼠标穿透，按钮/进度条/歌词点击照常可用；
    // 拖动由渲染层 body[data-locked] 的 no-drag 负责。
    win.setIgnoreMouseEvents(false)
    win.setMovable(!settings.locked)
  }
  if (!opts || !opts.silent) saveSettings()
  updateTrayMenu()
  pushStatus()
}

/* ------------------------------------------------------------------ 推送 */

function sendToOverlay(channel, payload) {
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send(channel, payload)
  }
}

function pushState() {
  sendToOverlay('state', {
    track: state.track,
    lines: state.lines,
    accent: state.accent,
    palette: state.palette,
  })
}

/** 样式是独立一条通道：面板一拖就推，不用等歌词/进度变化 */
function pushStyle() {
  sendToOverlay('style', settings.style)
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('style', settings.style)
  }
}

/** 歌词偏移，两个窗口都要知道（面板滑杆 + 歌词窗计算时间） */
function pushOffset() {
  const payload = { ms: settings.lyricOffset }
  sendToOverlay('offset', payload)
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('offset', payload)
  }
}

function pushTick() {
  if (!state.position) return
  sendToOverlay('tick', state.position)
}

function pushStatus() {
  const payload = {
    connected: !!publisher,
    overlayVisible: !!(win && !win.isDestroyed() && win.isVisible()),
    locked: !!settings.locked,
    lockKey: prettyShortcut(activeShortcuts.lock),
    settingsKey: prettyShortcut(activeShortcuts.settings),
    pairCode: settings.pairCode,
    pairedCount: settings.pairedTokens.length,
    pairRequired: true,
  }
  sendToOverlay('status', payload)
  // 样式面板底部也有锁定按钮：从托盘/快捷键/悬浮工具栏锁定时，面板要跟着变
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('status', payload)
  updateTrayMenu()
}

/* ------------------------------------------------------------------ 更新 */

/** 更新状态变化：推给设置面板、落「上次检查时间」、刷新托盘 */
function pushUpdateState(s) {
  const prevStatus = updateState && updateState.status
  updateState = s
  if (s && s.checkedAt && s.checkedAt > (settings.update.lastCheckAt || 0)) {
    settings.update.lastCheckAt = s.checkedAt
    saveSettings()
  }
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('update-state', s)
  // 下载进度会高频推送：托盘菜单只在状态真正变化时重建，别每个 chunk 都刷
  if (!s || prevStatus !== s.status) updateTrayMenu()
}

/** 发现新版本：每个版本只弹一次托盘气泡，之后靠托盘菜单项/设置页 */
function notifyUpdate(latest) {
  if (!latest) return
  if (settings.update.lastNotifiedVersion === latest.versionText) return
  settings.update.lastNotifiedVersion = latest.versionText
  saveSettings()
  flog('update available', latest.versionText)
  if (tray) {
    try {
      tray.displayBalloon({
        title: 'ACMUSIC 桌面歌词',
        content: `发现新版本 v${latest.versionText}，点击查看更新`,
        iconType: 'info',
      })
    } catch (e) { flog('balloon failed', (e && e.message) || String(e)) }
  }
  updateTrayMenu()
}

/** 打开设置面板并切到「关于」页（更新日志就在那） */
function openUpdateTab() {
  const created = openSettingsWindow()
  if (created) {
    // ready-to-show 可能晚于这次调用，先记下来
    pendingOpenUpdate = true
  } else if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('open-update')
  }
}

/** 安装前：停掉托盘、把设置落盘、退出主进程，交给 Inno 覆盖安装 */
function prepareInstall() {
  quitting = true
  try { if (tray) tray.destroy() } catch (e) { /* ignore */ }
  flushSettings()
  // 给增量更新的 PowerShell helper 留足启动时间；它要等本进程退出后才能替换 app.asar。
  // 用 exit 而不是 quit：更新路径上不跑窗口关闭确认，确保 helper 不会永远等 PID。
  setTimeout(() => app.exit(0), 3000)
}

function initUpdater() {
  updater = createUpdater({
    currentVersion: app.getVersion(),
    runtimeVersion: process.versions.electron,
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    log: flog,
    onState: pushUpdateState,
    onAvailable: notifyUpdate,
    onBeforeInstall: prepareInstall,
    // 启动 10 秒后再查：先让歌词窗/托盘就位，别抢首屏
    startupDelay: 10000,
  })
  updater.start()
}

/* ------------------------------------------------------------------ WS 桥 */

function startBridge() {
  let pairFails = 0
  let pairResetAt = 0

  httpServer = http.createServer(async (req, res) => {
    setCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const origin = req.headers.origin
    let pathname = '/'
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname } catch (e) { /* ignore */ }

    // 无鉴权健康检查：网页弹窗用它判断「组件在跑」，不触发配对
    if (pathname === '/health' && req.method === 'GET') {
      if (!originAllowed(origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'origin-not-allowed' }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        ok: true,
        app: 'acmusic-desktop-lyric',
        version: app.getVersion(),
        pairRequired: true,
        paired: settings.pairedTokens.length,
      }))
      return
    }

    // 配对：网页提交 6 位码，换一个长期 token
    if (pathname === '/pair' && req.method === 'POST') {
      if (!originAllowed(origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'origin-not-allowed' }))
        return
      }
      if (Date.now() > pairResetAt) {
        pairFails = 0
        pairResetAt = Date.now() + 60000
      }
      if (pairFails >= 5) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'too-many-attempts' }))
        return
      }
      const body = await readJsonBody(req)
      const code = body && String(body.code || '').replace(/\s+/g, '')
      if (code !== settings.pairCode) {
        pairFails += 1
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'pair-failed' }))
        return
      }
      const token = crypto.randomBytes(24).toString('hex')
      settings.pairedTokens.push(token)
      saveSettings()
      updateTrayMenu()
      pushStatus()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, token }))
      return
    }

    // 解除配对（网页带着自己的 token 来撤销）
    if (pathname === '/unpair' && req.method === 'POST') {
      if (!originAllowed(origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'origin-not-allowed' }))
        return
      }
      const body = await readJsonBody(req)
      const token = body && String(body.token || '')
      const i = settings.pairedTokens.indexOf(token)
      if (i >= 0) {
        settings.pairedTokens.splice(i, 1)
        saveSettings()
        updateTrayMenu()
        pushStatus()
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('ACMUSIC desktop-lyric bridge is running. Pair first, then connect with WebSocket.\n')
  })

  wss = new WebSocketServer({ server: httpServer, maxPayload: 4 * 1024 * 1024 })

  wss.on('connection', (ws, req) => {
    const origin = req.headers.origin
    if (!originAllowed(origin)) {
      try { ws.close(1008, 'origin-not-allowed') } catch (e) { /* ignore */ }
      return
    }
    ws.origin = origin
    ws.paired = false
    ws.isAlive = true
    ws.on('pong', () => { ws.isAlive = true })
    flog('ws connected (total ' + (++bridgeStats.conns) + ')')

    ws.on('message', (raw) => {
      let msg
      try { msg = JSON.parse(String(raw)) } catch (e) { return }
      if (!msg || typeof msg.type !== 'string') return
      noteMsg(msg.type)
      if (msg.type === 'hello') {
        if (!msg.token || settings.pairedTokens.indexOf(String(msg.token)) < 0) {
          try {
            ws.send(JSON.stringify({ type: 'pair-required' }))
            ws.close(1008, 'pair-required')
          } catch (e) { /* ignore */ }
          return
        }
        ws.paired = true
        publisher = ws
        ws.send(JSON.stringify({ type: 'ready', overlay: !!win, locked: !!settings.locked, port: PORT }))
        pushStatus()
        // 网页刚连上：把断线前最后一次状态塞回去，避免歌词要等下一次切歌才出现
        if (state.track) ws.send(JSON.stringify({ type: 'track', track: state.track, accent: state.accent }))
        if (state.palette) ws.send(JSON.stringify({ type: 'palette', colors: state.palette }))
        if (state.lines.length) ws.send(JSON.stringify({ type: 'lyric', lines: state.lines }))
        if (state.position) ws.send(JSON.stringify({ type: 'position', ...state.position }))
        // 偏移是"两边都要对齐"的参数：网页端的面板歌词也跟着一起移
        ws.send(JSON.stringify({ type: 'offset', ms: settings.lyricOffset }))
        return
      }
      if (!ws.paired) return
      switch (msg.type) {
        case 'track':
          state.track = msg.track || null
          if (typeof msg.accent === 'string' && msg.accent) state.accent = msg.accent
          pushState()
          break
        case 'palette':
          state.palette = Array.isArray(msg.colors) ? msg.colors : null
          pushState()
          break
        case 'lyric':
          state.lines = Array.isArray(msg.lines) ? msg.lines : []
          pushState()
          break
        case 'position':
          state.position = {
            time: Number(msg.time) || 0,
            playing: !!msg.playing,
            rate: Number(msg.rate) || 1,
            at: Date.now(),
          }
          pushTick()
          break
        case 'ping':
          break
        default:
          break
      }
    })

    ws.on('close', () => {
      if (publisher === ws) {
        publisher = null
        pushStatus()
      }
    })
    ws.on('error', () => { /* 单连接出错不影响其它 */ })
  })

  // 半死连接清理（网页标签被强杀时不会发 close）
  const heartbeat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate()
      ws.isAlive = false
      try { ws.ping() } catch (e) { /* ignore */ }
    })
  }, 30000)
  wss.on('close', () => clearInterval(heartbeat))

  httpServer.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      dialog.showErrorBox('端口被占用', `桌面歌词需要监听 127.0.0.1:${PORT}，但这个端口已经被别的程序占用了。\n\n可以用环境变量 ACDL_PORT 换一个端口（网页端要同步改）。`)
      app.quit()
      return
    }
    console.error('[bridge]', err)
  })

  httpServer.listen(PORT, '127.0.0.1', () => {
    flog('bridge listening on ws://127.0.0.1:' + PORT)
  })
}

/* ------------------------------------------------------------------ 托盘 */

function trayIconPath() {
  const ico = path.join(__dirname, 'assets', 'tray.ico')
  if (fs.existsSync(ico)) return ico
  const png = path.join(__dirname, 'assets', 'tray.png')
  if (fs.existsSync(png)) return png
  return null
}

function updateTrayMenu() {
  if (!tray) return
  const visible = win && !win.isDestroyed() && win.isVisible()
  const connected = !!publisher
  const template = [
    { label: 'ACMUSIC 桌面歌词', enabled: false },
    {
      label: connected ? `网页已连接 · 端口 ${PORT}` : `等待网页连接 · 端口 ${PORT}`,
      enabled: false,
    },
    { label: `配对码 ${settings.pairCode}`, enabled: false },
    {
      label: '复制配对码',
      click: () => clipboard.writeText(settings.pairCode),
    },
    { type: 'separator' },
    {
      label: '显示歌词窗',
      type: 'checkbox',
      checked: visible,
      click: (item) => {
        if (!win || win.isDestroyed()) return
        if (item.checked) win.showInactive()
        else win.hide()
        updateTrayMenu()
      },
    },
    {
      label: '锁定位置',
      type: 'checkbox',
      checked: !!settings.locked,
      accelerator: activeShortcuts.lock || undefined,
      click: (item) => applyLock(item.checked),
    },
  ]
  if (!activeShortcuts.lock) {
    template.push({ label: '  锁定快捷键被占用，只能从这里解锁', enabled: false })
  }
  template.push(
    {
      label: '重置窗口位置',
      click: () => {
        if (!win || win.isDestroyed()) return
        settings.bounds = null
        saveSettings()
        win.setBounds(defaultBounds())
      },
    },
    { type: 'separator' },
    ...(updateState && updateState.latest &&
      ['available', 'ready', 'downloading', 'installing'].indexOf(updateState.status) >= 0
      ? [{
          label: updateState.status === 'ready'
            ? `新版本 v${updateState.latest.versionText} 已下载（点击安装）`
            : `发现新版本 v${updateState.latest.versionText}（点击查看）`,
          click: () => openUpdateTab(),
        }, { type: 'separator' }]
      : []),
    {
      label: '设置…',
      accelerator: activeShortcuts.settings || undefined,
      click: () => openSettingsWindow(),
    },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit() } },
  )
  tray.setContextMenu(Menu.buildFromTemplate(template))
  tray.setToolTip(connected ? 'ACMUSIC 桌面歌词（已连接）' : 'ACMUSIC 桌面歌词（等待网页连接）')
}

/* ------------------------------------------------------------------ 样式面板 */

/**
 * 样式面板：独立一个不透明窗口，改一下立刻同步到歌词窗（歌词窗本身就是预览）。
 * 面板不做预览画布——用户在桌面上看真的那句歌词，比看一个假预览准。
 */
function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show()
    settingsWin.focus()
    return false
  }
  const { workArea } = screen.getPrimaryDisplay()
  const width = 560
  // 第一次打开就用最小尺寸（= minWidth/minHeight），用户可手动放大
  const height = 600
  settingsWin = new BrowserWindow({
    width,
    height,
    x: Math.round(workArea.x + workArea.width - width - 48),
    y: Math.round(workArea.y + Math.max(24, (workArea.height - height) / 2)),
    frame: false,
    resizable: true,
    minWidth: 560,
    minHeight: 600,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    // 面板要一直浮在浏览器上面，不然调两下就点到网页后面去了
    alwaysOnTop: true,
    backgroundColor: '#15171f',
    show: false,
    title: '桌面歌词设置',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  settingsWin.loadFile(path.join(__dirname, 'settings.html'))
  settingsWin.once('ready-to-show', () => {
    settingsWin.show()
    applyZOrder()
    pushOffset()
    if (updater) pushUpdateState(updater.getState())
    if (pendingOpenUpdate) {
      pendingOpenUpdate = false
      settingsWin.webContents.send('open-update')
    }
  })
  // 关闭设置窗 = 隐藏到托盘；只有托盘「退出」才真正退出
  settingsWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      hideSettingsWindow()
    }
  })
  settingsWin.on('closed', () => { settingsWin = null })
  return true
}

function hideSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.hide()
}

function createTray() {
  const icon = trayIconPath()
  if (!icon) console.warn('[desktop-lyric] 缺少 assets/tray.ico，托盘图标会是空白（仍可从托盘菜单退出）')
  tray = new Tray(icon ? icon : require('electron').nativeImage.createEmpty())
  tray.setIgnoreDoubleClickEvents(true)
  updateTrayMenu()
  // Windows：托盘气泡点一下直接切到「关于」页
  tray.on('balloon-click', () => openUpdateTab())
  tray.on('click', () => {
    if (!win || win.isDestroyed()) return
    win.isVisible() ? win.hide() : win.showInactive()
    updateTrayMenu()
  })
}

/* ------------------------------------------------------------------ 生命周期 */

ipcMain.on('cmd', (_e, action, value) => {
  // 渲染层点按钮 → 转给网页执行（网页才是播放器的拥有者）
  if (!publisher) return
  try { publisher.send(JSON.stringify({ type: 'command', action, value })) } catch (e) { /* ignore */ }
})

ipcMain.on('set-lock', (_e, locked) => applyLock(!!locked))

ipcMain.on('close', () => {
  if (win && !win.isDestroyed()) win.hide()
  updateTrayMenu()
})

// ---- 样式 ----
ipcMain.handle('get-settings', () => ({
  style: settings.style,
  locked: !!settings.locked,
  lockKey: prettyShortcut(activeShortcuts.lock),
  settingsKey: prettyShortcut(activeShortcuts.settings),
  lyricOffset: settings.lyricOffset,
  zOrder: settings.zOrder,
  autoStart: !!settings.autoStart,
  packaged: !!app.isPackaged,
  connected: !!publisher,
  overlayVisible: !!(win && !win.isDestroyed() && win.isVisible()),
  port: PORT,
  version: app.getVersion(),
  pairCode: settings.pairCode,
  pairedCount: settings.pairedTokens.length,
  pairRequired: true,
}))

ipcMain.handle('refresh-pair-code', () => {
  settings.pairCode = newPairCode()
  saveSettings()
  updateTrayMenu()
  pushStatus()
  return settings.pairCode
})

ipcMain.handle('clear-pairings', () => {
  settings.pairedTokens = []
  saveSettings()
  if (publisher) {
    const ws = publisher
    publisher = null
    try { ws.close(1008, 'unpaired') } catch (e) { /* ignore */ }
  }
  updateTrayMenu()
  pushStatus()
  return true
})

ipcMain.on('copy-pair-code', () => {
  clipboard.writeText(settings.pairCode)
})

ipcMain.handle('list-fonts', () => listSystemFonts())

// 渲染层量好宽度后发过来（自己会节流，这里只做夹取）
ipcMain.on('fit-width', (_e, px) => fitWidth(px))

// 高度同理：内容多高，窗口就多高
ipcMain.on('fit-height', (_e, px) => fitHeight(px))

// 旋转：宽高一起算好再发（先宽后高会把歌词挪走，见 fitBox 注释）
ipcMain.on('fit-box', (_e, w, h, anchor) => fitBox(w, h, anchor))

// 渲染层每 15s 自述一次：行数 / 当前行下标 / 播放时间 / 时长
ipcMain.on('renderer-report', (_e, p) => flog('render', JSON.stringify(p)))

ipcMain.on('update-zorder', (_e, value) => {
  if (['off', 'top', 'taskbar'].indexOf(value) < 0) return
  settings.zOrder = value
  saveSettings()
  applyZOrder()
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('zorder', { value })
})

ipcMain.on('set-autostart', (_e, enabled) => {
  settings.autoStart = !!enabled
  saveSettings()
  applyAutoStart()
})

ipcMain.on('update-offset', (_e, ms) => {
  settings.lyricOffset = Math.round(clamp(ms, -1000, 1000, 0) / 50) * 50
  saveSettings()
  pushOffset()
  // 网页端也要跟着移，否则大播放器的歌词和桌面上差半拍
  if (publisher) {
    try { publisher.send(JSON.stringify({ type: 'offset', ms: settings.lyricOffset })) } catch (e) { /* ignore */ }
  }
})

/**
 * 切布局时「各存一份」的字段。
 *
 * 外观类字段（字号/字体/背景/颜色/边距/宽度…）以前是全局共享的：在 A 布局调了字号，
 * 切到 B 也会变，再切回 A 已经被 B 覆盖。现在它们跟着布局一起存进 byLayout，
 * 每个布局各有一份，互不影响。
 */
const APPEARANCE_KEYS = [
  'fontSize', 'fontFamily', 'showTranslation', 'background', 'bgOpacity',
  'accentMode', 'accentColor', 'radius', 'padX', 'padY', 'widthMode', 'fixedWidth',
]

const PER_LAYOUT_KEYS = [
  'lines', 'coverLines', 'fill', 'theme', 'align', 'bubbleMode', 'bubbleGap', 'maxWidth',
  'textDir', 'rot', 'cjkVertical', 'discSpeed', 'discSpeedMode', 'discPreset', 'discSize',
  'scale', 'avatarSize', 'barCount',
  ...APPEARANCE_KEYS,
]

/** 切换布局：把当前布局的配置存进 byLayout，再把目标布局的配置取出来 */
function switchLayout(nextLayout) {
  const st = settings.style
  if (!st.byLayout || typeof st.byLayout !== 'object') st.byLayout = {}
  const from = st.layout || 'text'
  const snapshot = {}
  PER_LAYOUT_KEYS.forEach((k) => { snapshot[k] = st[k] })
  st.byLayout[from] = snapshot

  const defaults = LAYOUT_DEFAULTS[nextLayout] || {}
  const saved = st.byLayout[nextLayout] || {}
  // 老版本快照只有布局字段、没有外观字段：外观保持当前值，避免升级时被默认值冲掉
  const legacySnapshot = Object.keys(saved).length > 0 &&
    APPEARANCE_KEYS.every((k) => saved[k] === undefined)
  PER_LAYOUT_KEYS.forEach((k) => {
    if (saved[k] !== undefined) { st[k] = saved[k]; return }
    if (k === 'align') {
      st.align = defaults.align !== undefined ? defaults.align : (nextLayout === 'cover' ? 'left' : DEFAULT_STYLE.align)
      return
    }
    // 老快照缺外观字段 → 沿用当前值（迁移）；新布局/新快照 → 用该布局的默认外观
    if (APPEARANCE_KEYS.indexOf(k) >= 0 && legacySnapshot) return
    if (defaults[k] !== undefined) st[k] = defaults[k]
    else if (DEFAULT_STYLE[k] !== undefined) st[k] = DEFAULT_STYLE[k]
  })
  st.layout = nextLayout
}

ipcMain.on('update-style', (_e, patch) => {
  if (!patch || typeof patch !== 'object') return
  const nextLayout = ['text', 'cover', 'hud', 'disc'].indexOf(patch.layout) >= 0 && patch.layout !== settings.style.layout
    ? patch.layout
    : null
  // 这些字段一变，窗口尺寸就会变：先记住旧中心，改完按中心摆回去
  // （字号/边距不在这里：左对齐时它们本来就该保持左边不动，锁中心反而会让窗口左右漂）
  const geo = ['layout', 'textDir', 'lines', 'rot', 'fixedWidth', 'widthMode']
  if (geo.some((k) => patch[k] !== undefined)) lockCenter()
  const rest = { ...patch }
  delete rest.layout
  // 先切布局（当前布局存档、恢复目标布局），再把本次 patch 应用到目标布局。
  // 面板的布局 tab 只发 {layout}，两者不会互相覆盖；但「layout + 外观字段」一起发时，
  // 必须先切再应用，否则刚设置的值会被 switchLayout 恢复的旧快照冲掉。
  if (nextLayout) switchLayout(nextLayout)
  settings.style = normalizeStyle({ ...settings.style, ...rest }, settings.style.layout)
  saveSettings()
  // 切布局也可能改变"固定宽度"的语义（比如横排 ↔ 旋转），要重新摆一次
  if (nextLayout || patch.widthMode !== undefined || patch.fixedWidth !== undefined || patch.textDir !== undefined) {
    applyFixedWidth()
  }
  pushStyle()
  ensureOverlaySize()
})

ipcMain.on('reset-style', () => {
  lockCenter()
  settings.style = normalizeStyle({}, settings.style.layout)
  saveSettings()
  applyFixedWidth()
  pushStyle()
  ensureOverlaySize()
})

ipcMain.on('open-settings', () => openSettingsWindow())
ipcMain.on('set-overlay-visible', (_e, visible) => {
  if (!win || win.isDestroyed()) return
  if (visible) win.showInactive()
  else win.hide()
})
ipcMain.on('open-log', () => {
  shell.openPath(LOG_FILE)
})

ipcMain.on('open-readme', () => {
  try {
    // README 可能打在 asar 里，先复制到 userData 再交给系统默认程序
    const src = path.join(app.getAppPath(), 'README.md')
    const dst = path.join(app.getPath('userData'), 'README.md')
    fs.copyFileSync(src, dst)
    shell.openPath(dst)
  } catch (e) { /* 缺 README 就静默 */ }
})

ipcMain.on('close-settings', () => {
  hideSettingsWindow()
})

/* ------------------------------------------------------------------ 更新 IPC */

ipcMain.handle('get-update-state', () => (updater ? updater.getState() : null))
ipcMain.handle('check-update', () => (updater ? updater.check(true) : null))
ipcMain.handle('download-update', () => (updater ? updater.download() : null))
ipcMain.handle('install-update', () => (updater ? updater.install() : null))
ipcMain.on('open-release-page', () => {
  const latest = updateState && updateState.latest
  const url = (latest && latest.releaseUrl) || 'https://github.com/Fintinger/ACMUSIC/releases'
  shell.openExternal(url)
})

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) win.showInactive()
  })

  app.whenReady().then(() => {
  flog('ready', 'packaged=' + app.isPackaged)
    loadSettings()
    createWindow()
    startBridge()
    createTray()
    initUpdater()
    if (firstRun) openSettingsWindow()
    applyAutoStart()
    registerShortcuts()
    // 注册失败时托盘菜单里会显示提示，角标也会退化成"从托盘解锁"
    pushStatus()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    // 托盘还在，别退
  })

  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    try { if (wss) wss.close() } catch (e) { /* ignore */ }
    try { if (httpServer) httpServer.close() } catch (e) { /* ignore */ }
  })
}
