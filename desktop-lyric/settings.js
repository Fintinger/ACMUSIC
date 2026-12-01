'use strict'
/**
 * 样式面板
 *
 * 只做两件事：把当前 style 渲染成控件状态；把控件变化作为 patch 发回主进程。
 * 不做本地持久化、不做预览——主进程是唯一状态源，歌词窗就是预览。
 */
const $ = (id) => document.getElementById(id)

let style = null
/** 歌词偏移（毫秒），正值 = 歌词延后 */
let offset = 0
/** 窗口层级：off | top | taskbar */
let zOrder = 'off'
/** 上一次渲染时对应的布局 tab：只在布局真的变了才切 tab，
    否则每次改设置都会把「通用」tab 拽回当前布局（用户报的 bug） */
let renderedLayout = null
/** 锁定状态（面板底部按钮是唯一能点回来的解锁入口） */
let locked = false
let lockKey = ''
let settingsKey = ''
let connected = false
let overlayVisible = false
let port = 3721
let appVersion = ''
let pairCode = ''
let pairedCount = 0
let updateState = null
/** 用户点了「下载并安装」：下载完成后自动进入静默安装 */
let autoInstall = false

const LAYOUT_TABS = ['text', 'cover', 'hud', 'disc']

function syncLockBtn() {
  const btn = $('btn-lock')
  if (!btn) return
  btn.textContent = locked ? '解锁歌词' : '锁定歌词'
  btn.title = `${locked ? '解锁' : '锁定'}${lockKey ? '（' + lockKey + '）' : ''}`
  btn.classList.toggle('is-locked', locked)
}

function syncShortcuts() {
  const el = $('behavior-shortcuts')
  if (!el) return
  const lock = lockKey || '未注册'
  const settings = settingsKey || '未注册'
  el.textContent = `快捷键：锁定 ${lock} · 设置 ${settings}`
}

function applyGate() {
  document.body.classList.toggle('is-pairing', !connected)
}

function syncConn() {
  const state = $('v-conn')
  if (state) state.textContent = connected ? '已连接' : '等待网页连接'
  const hint = $('conn-hint')
  if (hint) hint.textContent = connected
    ? '网页端已连上，歌词和播放状态会实时同步。'
    : '网页端打开 ACMUSIC 后会自动连到桌面歌词。'
  const p = $('v-port')
  if (p) p.textContent = String(port)
  applyGate()
}

/** 侧栏顶部的歌词窗开关：状态以主进程回推的 overlayVisible 为准 */
function syncOverlay() {
  const btn = $('overlay-toggle')
  if (!btn) return
  btn.setAttribute('aria-checked', overlayVisible ? 'true' : 'false')
}

function syncPair() {
  if ($('v-pairCode')) $('v-pairCode').textContent = pairCode || '------'
  if ($('pairingCode')) $('pairingCode').textContent = pairCode || '------'
  if ($('v-pairedCount')) $('v-pairedCount').textContent = String(pairedCount)
}

function pct(v, base) {
  return Math.round((v / base) * 100) + '%'
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function syncZOrder() {
  const sel = $('zorder')
  if (sel) sel.value = zOrder
  syncCustomSelects()
}

function renderOffset() {
  const range = $('lyricOffset')
  if (range) range.value = offset
  const label = $('v-offset')
  if (label) label.textContent = (offset > 0 ? '+' : '') + offset + ' ms'
}

function syncSelects() {
  document.querySelectorAll('select[data-key]').forEach((el) => {
    const key = el.dataset.key
    if (style[key] == null) return
    el.value = String(style[key])
  })
}

/** 给滑块铺「已选进度」：自定义轨道靠 --fill 渲染 */
function syncRanges() {
  document.querySelectorAll('input[type="range"]').forEach((r) => {
    const min = Number(r.min)
    const max = Number(r.max)
    const pct = max > min ? ((Number(r.value) - min) / (max - min)) * 100 : 0
    r.style.setProperty('--fill', Math.max(0, Math.min(100, pct)).toFixed(2) + '%')
  })
}

/** 分段 tab 只是隐藏 select 的视觉代理 */
function syncSegTabs() {
  document.querySelectorAll('[data-seg]').forEach((group) => {
    const select = group.querySelector('select[data-key]')
    if (!select) return
    group.querySelectorAll('button[data-value]').forEach((btn) => {
      const on = btn.dataset.value === select.value
      btn.classList.toggle('is-on', on)
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    })
  })
}

function syncNumberFields() {
  document.querySelectorAll('input[data-key]').forEach((el) => {
    const key = el.dataset.key
    if (style[key] == null) return
    el.value = String(style[key])
  })
  if ($('v-textLines')) $('v-textLines').textContent = String(style.lines == null ? 2 : style.lines)
  if ($('v-hudLines')) $('v-hudLines').textContent = String(style.lines == null ? 2 : style.lines)
  if ($('v-coverLines')) $('v-coverLines').textContent = String(style.coverLines == null ? 3 : style.coverLines)
}

function syncSwatches() {
  document.querySelectorAll('#swatches .sw').forEach((btn) => {
    const isTheme = btn.dataset.accent === 'theme'
    const on = isTheme
      ? style.accentMode === 'theme'
      : style.accentMode === 'custom' && style.accentColor.toLowerCase() === btn.dataset.accent.toLowerCase()
    btn.classList.toggle('is-on', on)
  })
}

/** 对齐图标按钮组：只做现有 select 的视觉代理，状态仍以 style.align 为准 */
function syncAlignButtons() {
  const group = $('align-group')
  if (!group || !style) return
  const align = style.align === 'left' ? 'left' : 'center'
  group.querySelectorAll('button[data-align]').forEach((btn) => {
    const on = btn.dataset.align === align
    btn.classList.toggle('is-on', on)
    btn.setAttribute('aria-pressed', on ? 'true' : 'false')
  })
  const leftBtn = group.querySelector('button[data-align="left"]')
  if (leftBtn) {
    const vertical = (style.textDir || 'h') === 'rot' && style.cjkVertical === true
    leftBtn.title = vertical ? '顶部对齐' : '左对齐'
    leftBtn.setAttribute('aria-label', leftBtn.title)
  }
}

/* 字体菜单：原生 datalist 无法限高，这里用自定义列表（输入即筛选，最大 220px 滚动） */
let allFonts = []

function renderFontMenu(filter) {
  const menu = $('font-menu')
  if (!menu) return
  const q = String(filter || '').trim().toLowerCase()
  const list = (q ? allFonts.filter((n) => String(n).toLowerCase().indexOf(q) >= 0) : allFonts).slice(0, 1000)
  menu.innerHTML = list.length
    ? list.map((n) => '<button type="button" data-font="' + escapeHtml(n) + '">' + escapeHtml(n) + '</button>').join('')
    : '<div class="font-empty">没有匹配的字体</div>'
}

function toggleFontMenu(force) {
  const menu = $('font-menu')
  if (!menu) return
  const next = force === undefined ? menu.hidden : !!force
  if (next) renderFontMenu($('fontFamily').value)
  menu.hidden = !next
}

/* 自绘下拉：视觉是按钮 + 菜单，状态仍由隐藏的原生 select 持有 */
function closeSelectMenus() {
  document.querySelectorAll('[data-select]').forEach((wrap) => {
    wrap.classList.remove('is-open')
    const menu = wrap.querySelector('.select-menu')
    if (menu) menu.hidden = true
    const trigger = wrap.querySelector('.select-trigger')
    if (trigger) trigger.setAttribute('aria-expanded', 'false')
  })
}

function updateCustomSelect(wrap) {
  const sel = wrap.querySelector('select')
  const value = wrap.querySelector('.select-value')
  if (!sel || !value) return
  const opt = sel.options[sel.selectedIndex]
  value.textContent = opt ? opt.textContent : ''
  wrap.querySelectorAll('.select-menu button[data-value]').forEach((btn) => {
    const on = btn.dataset.value === sel.value
    btn.classList.toggle('is-on', on)
    btn.setAttribute('aria-selected', on ? 'true' : 'false')
  })
}

function syncCustomSelects() {
  document.querySelectorAll('[data-select]').forEach(updateCustomSelect)
}

function initCustomSelects() {
  document.querySelectorAll('[data-select]').forEach((wrap) => {
    const sel = wrap.querySelector('select')
    const trigger = wrap.querySelector('.select-trigger')
    const menu = wrap.querySelector('.select-menu')
    if (!sel || !trigger || !menu) return
    menu.innerHTML = [...sel.options]
      .map((o) => '<button type="button" role="option" data-value="' + escapeHtml(o.value) + '">' + escapeHtml(o.textContent) + '</button>')
      .join('')
    trigger.addEventListener('click', (e) => {
      e.stopPropagation()
      const shouldOpen = menu.hidden
      closeSelectMenus()
      if (!shouldOpen) return
      updateCustomSelect(wrap)
      menu.hidden = false
      wrap.classList.add('is-open')
      trigger.setAttribute('aria-expanded', 'true')
    })
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-value]')
      if (!btn) return
      sel.value = btn.dataset.value
      sel.dispatchEvent(new Event('change'))
      closeSelectMenus()
      updateCustomSelect(wrap)
    })
  })
  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-select]')) closeSelectMenus()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSelectMenus()
  })
  syncCustomSelects()
}

/* ---------------- 左侧 tab：切布局 + 只显示该布局相关的行 ---------------- */

function applyTab(tab) {
  document.body.dataset.tab = tab
  const layout = (style && style.layout) || 'text'
  document.querySelectorAll('#tabs button').forEach((btn) => {
    const t = btn.dataset.tab
    // is-on：当前页（有选中底色）；is-layout：当前布局（绿点常驻，切到其它页也不消失）
    btn.classList.toggle('is-on', t === tab)
    btn.classList.toggle('is-layout', t === layout)
  })
  document.querySelectorAll('[data-for]').forEach((el) => {
    const list = String(el.dataset.for).split(/\s+/)
    el.style.display = (list.indexOf('all') >= 0 || list.indexOf(tab) >= 0) ? '' : 'none'
  })
}

function bindTabs() {
  const tabs = $('tabs')
  if (!tabs) return
  tabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]')
    if (!btn) return
    const tab = btn.dataset.tab
    applyTab(tab)
    // 只有四个布局 tab 会真的切布局；外观/行为/连接/关于只是页面
    if (LAYOUT_TABS.indexOf(tab) >= 0) push({ layout: tab })
  })
}

function render() {
  if (!style) return

  $('fontSize').value = style.fontSize
  $('v-fontSize').textContent = style.fontSize.toFixed(2) + '×'

  $('padX').value = style.padX == null ? 16 : style.padX
  $('v-padX').textContent = String(style.padX == null ? 16 : style.padX)
  $('padY').value = style.padY == null ? 4 : style.padY
  $('v-padY').textContent = String(style.padY == null ? 4 : style.padY)

  $('rot').value = style.rot || 0
  $('v-rot').textContent = (style.rot || 0) + '°'
  $('row-rot').classList.toggle('is-hidden', (style.textDir || 'h') !== 'rot')
  // 中文竖排是「旋转」的子选项：横排时这一行不出现
  $('vertCJK').checked = style.cjkVertical === true
  $('row-vertCJK').classList.toggle('is-hidden', (style.textDir || 'h') !== 'rot')
  // 竖排的「左对齐」实际是列从顶部起排；选项名跟着改，免得用户以为没生效
  const verticalActive = (style.textDir || 'h') === 'rot' && style.cjkVertical === true
  const alignLeftOption = document.querySelector('select[data-key="align"] option[value="left"]')
  if (alignLeftOption) alignLeftOption.textContent = verticalActive ? '顶部对齐' : '左对齐'

  $('discSpeed').value = style.discSpeed || 4
  $('v-discSpeed').textContent = (style.discSpeed || 4) + 's / 圈'
  $('discSize').value = style.discSize || 64
  $('v-discSize').textContent = (style.discSize || 64) + 'px'
  $('row-discSpeed').classList.toggle('is-hidden', style.discSpeedMode === 'bpm')
  $('discBpmHint').classList.toggle('is-hidden', style.discSpeedMode !== 'bpm')
  $('avatarSize').value = style.avatarSize || 56
  $('v-avatarSize').textContent = (style.avatarSize || 56) + 'px'
  $('barCount').value = style.barCount || 56
  $('v-barCount').textContent = String(style.barCount || 56)

  const nextLayout = style.layout || 'text'
  if (nextLayout !== renderedLayout) {
    renderedLayout = nextLayout
    applyTab(nextLayout)
  }

  // 字体输入框：空串表示「用默认」，不回填占位文案，否则用户会以为选了它
  $('fontFamily').value = style.fontFamily || ''

  // 主色：自定义取色器回填当前色（主题模式下也显示但不高亮）
  $('accentCustom').value = style.accentColor || '#8a7ef2'
  $('accentCustom').classList.toggle('is-on', style.accentMode === 'custom')

  const opacityPct = Math.round(style.bgOpacity * 100)
  const bgRange = $('bgOpacity')
  if (style.background === 'aurora') {
    // 炫彩背景：对外显示「透明度」，内部仍存 opacity，配色不变
    bgRange.min = 5
    bgRange.max = 85
    bgRange.value = 100 - opacityPct
    $('v-bgOpacity').textContent = (100 - opacityPct) + '%'
    $('lbl-bgOpacity').textContent = '背景透明度'
  } else {
    bgRange.min = 15
    bgRange.max = 95
    bgRange.value = opacityPct
    $('v-bgOpacity').textContent = opacityPct + '%'
    $('lbl-bgOpacity').textContent = '背景浓度'
  }
  $('row-bgOpacity').classList.toggle('is-disabled', style.background === 'none')

  $('radius').value = style.radius == null ? 18 : style.radius
  $('v-radius').textContent = (style.radius == null ? 18 : style.radius) + 'px'
  $('scale').value = Math.round((style.scale || 1) * 100)
  $('v-scale').textContent = Math.round((style.scale || 1) * 100) + '%'
  $('maxWidth').value = style.maxWidth || 560
  $('v-maxWidth').textContent = (style.maxWidth || 560) + 'px'
  $('lbl-bubbleWidth').textContent = style.bubbleMode === 'fixed' ? '固定气泡宽度' : '气泡宽度上限'
  $('bubbleGap').value = style.bubbleGap == null ? 10 : style.bubbleGap
  $('v-bubbleGap').textContent = (style.bubbleGap == null ? 10 : style.bubbleGap) + 'px'
  $('fixedWidth').value = style.fixedWidth || 560
  $('v-fixedWidth').textContent = (style.fixedWidth || 560) + 'px'
  $('row-fixedWidth').classList.toggle('is-hidden', style.widthMode !== 'fixed')

  $('showTranslation').checked = style.showTranslation !== false
  $('fill').checked = style.fill !== false

  syncSelects()
  syncCustomSelects()
  syncNumberFields()
  syncSwatches()
  syncAlignButtons()
  syncSegTabs()
  syncRanges()
  syncOverlay()
}

function push(patch) {
  // 先本地乐观更新，滑块拖动时不会等 IPC 回来才动
  style = { ...style, ...patch }
  render()
  if (window.acdl) window.acdl.updateStyle(patch)
}

/* ---------------- 更新 ---------------- */

function updateStatusText(s) {
  if (!s) return '尚未检查'
  if (s.status === 'checking') return '正在检查更新…'
  if (s.status === 'uptodate') return '已是最新版本'
  if (s.status === 'available') return `发现新版本 v${s.latest.versionText}`
  if (s.status === 'downloading') return `${s.updateMode === 'app' ? '正在下载增量更新' : '正在下载更新'} ${s.progress ? s.progress.percent + '%' : ''}`
  if (s.status === 'ready') return '下载完成，准备安装…'
  if (s.status === 'installing') return '正在安装，应用即将重启…'
  if (s.status === 'error') return '更新失败：' + (s.error || '网络不可达')
  return '尚未检查'
}

function renderUpdate(s) {
  updateState = s
  const statusEl = $('v-update-status')
  if (!statusEl) return
  statusEl.textContent = updateStatusText(s)

  const hasLatest = !!(s && s.latest)
  const busy = !!(s && ['downloading', 'installing', 'checking'].indexOf(s.status) >= 0)
  const downloading = !!(s && (s.status === 'downloading' || s.status === 'ready') && s.progress)

  const notes = $('update-notes')
  if (notes) {
    const showNotes = hasLatest && ['available', 'downloading', 'ready', 'installing'].indexOf(s.status) >= 0
    notes.hidden = !showNotes
    notes.textContent = showNotes ? (s.latest.notes || '（该版本没有文字说明）') : ''
  }

  const prog = $('update-progress')
  if (prog) prog.hidden = !downloading
  const bar = $('update-bar')
  if (bar) bar.style.width = (s && s.progress ? s.progress.percent : 0) + '%'
  const pct = $('update-percent')
  if (pct) pct.textContent = (s && s.progress ? s.progress.percent : 0) + '%'

  const checkBtn = $('btn-check-update')
  if (checkBtn) {
    checkBtn.hidden = !!(s && ['downloading', 'installing'].indexOf(s.status) >= 0)
    checkBtn.disabled = !!(s && s.status === 'checking')
  }

  const installBtn = $('btn-install-update')
  if (installBtn) {
    const hasUpdateSource = !!(s && s.latest && (s.latest.setup || s.latest.app))
    const canInstall = !!(s && hasUpdateSource && s.supported && !s.portable &&
      ['available', 'ready', 'error'].indexOf(s.status) >= 0)
    installBtn.hidden = !canInstall
    installBtn.disabled = busy
    installBtn.textContent = s && s.status === 'ready' ? '安装并重启' : '下载并安装'
  }

  const openBtn = $('btn-open-release')
  if (openBtn) openBtn.hidden = !hasLatest

  const hint = $('update-hint')
  if (hint) {
    if (s && s.latest && !s.latest.setup && !s.latest.app) hint.textContent = '该版本只提供绿色包，请打开发布页下载。'
    else if (s && s.portable) hint.textContent = '绿色版不支持自动安装：点「打开发布页」下载新版 zip，解压覆盖即可。'
    else if (s && s.status === 'error') hint.textContent = '不影响使用，稍后会自动重试。'
    else if (s && s.updateMode === 'app' && ['downloading', 'ready'].indexOf(s.status) >= 0) {
      const mb = s.latest && s.latest.app && s.latest.app.size ? (s.latest.app.size / 1024 / 1024).toFixed(1) : '1'
      hint.textContent = `增量更新：只下载约 ${mb} MB 应用代码，安装后自动重启。`
    }
    else if (s && s.latest) hint.textContent = `当前 v${s.currentVersion} → 最新 v${s.latest.versionText}`
    else hint.textContent = ''
  }

  // 下载完成后自动安装：只有本次点过「下载并安装」才自动，避免打开面板就突然重启
  if (s && s.status === 'ready' && autoInstall) {
    autoInstall = false
    setTimeout(() => {
      if (window.acdl && updateState && updateState.status === 'ready') window.acdl.installUpdate()
    }, 900)
  }
  if (s && ['error', 'uptodate'].indexOf(s.status) >= 0) autoInstall = false
}

/* ---------------- 绑定 ---------------- */

document.addEventListener('DOMContentLoaded', async () => {
  if (!window.acdl) return

  const saved = await window.acdl.getSettings()
  style = saved.style
  offset = Number(saved.lyricOffset) || 0
  zOrder = saved.zOrder || 'off'
  locked = !!saved.locked
  lockKey = saved.lockKey || ''
  settingsKey = saved.settingsKey || ''
  connected = !!saved.connected
  overlayVisible = !!saved.overlayVisible
  port = Number(saved.port) || 3721
  appVersion = saved.version || ''
  pairCode = saved.pairCode || ''
  pairedCount = Number(saved.pairedCount) || 0
  $('autoStart').checked = !!saved.autoStart
  if (saved.packaged) {
    $('autostart-hint').textContent = ''
  } else {
    $('autoStart').disabled = true
    $('autostart-hint').textContent = '仅打包版可用'
  }
  render()
  renderOffset()
  syncZOrder()
  syncLockBtn()
  syncShortcuts()
  syncConn()
  syncPair()
  syncOverlay()
  const versionEl = $('v-version')
  if (versionEl) versionEl.textContent = appVersion || 'dev'
  bindTabs()
  initCustomSelects()

  // 自动更新：初始状态 + 主进程推送 + 托盘「打开更新页」的跳转
  try { renderUpdate(await window.acdl.getUpdateState()) } catch (e) { renderUpdate(null) }
  window.acdl.onUpdate((s) => renderUpdate(s))
  window.acdl.onOpenUpdate(() => applyTab('about'))
  const checkBtn = $('btn-check-update')
  if (checkBtn) checkBtn.addEventListener('click', () => { if (window.acdl) window.acdl.checkUpdate() })
  const installBtn = $('btn-install-update')
  if (installBtn) {
    installBtn.addEventListener('click', () => {
      if (!window.acdl) return
      if (updateState && updateState.status === 'ready') {
        window.acdl.installUpdate()
      } else {
        autoInstall = true
        window.acdl.downloadUpdate()
      }
    })
  }
  const openBtn = $('btn-open-release')
  if (openBtn) openBtn.addEventListener('click', () => { if (window.acdl) window.acdl.openReleasePage() })

  // 系统字体：主进程枚举一次并缓存，这里填自定义菜单（输入筛选 + 限高滚动）
  try {
    allFonts = (await window.acdl.listFonts()) || []
    renderFontMenu('')
  } catch (e) { allFonts = [] }

  // 主进程回推（恢复默认、托盘改了什么）时以它为准
  window.acdl.onStyle((st) => {
    style = st
    render()
  })

  window.acdl.onOffset(({ ms }) => {
    offset = Number(ms) || 0
    renderOffset()
  })

  window.acdl.onZOrder(({ value }) => {
    zOrder = value
    syncZOrder()
  })

  // 从托盘 / 快捷键 / 歌词窗悬浮按钮锁定时，面板底部的「解锁歌词」要跟着变，
  // 否则面板还显示「锁定歌词」，再点一下反而又锁一次（用户报过）
  window.acdl.onStatus((s) => {
    if (!s) return
    locked = !!s.locked
    if (typeof s.lockKey === 'string') lockKey = s.lockKey
    if (typeof s.settingsKey === 'string') settingsKey = s.settingsKey
    if (typeof s.connected === 'boolean') connected = s.connected
    if (typeof s.overlayVisible === 'boolean') overlayVisible = s.overlayVisible
    if (typeof s.pairCode === 'string') pairCode = s.pairCode
    if (typeof s.pairedCount === 'number') pairedCount = s.pairedCount
    syncLockBtn()
    syncShortcuts()
    syncConn()
    syncPair()
    syncOverlay()
  })

  $('fontFamily').addEventListener('change', (e) => {
    toggleFontMenu(false)
    push({ fontFamily: e.target.value.trim() })
  })
  $('fontFamily').addEventListener('input', () => {
    renderFontMenu($('fontFamily').value)
    toggleFontMenu(true)
  })
  $('fontFamily').addEventListener('focus', () => toggleFontMenu(true))
  $('fontFamily').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toggleFontMenu(false)
  })
  $('btn-font-menu').addEventListener('click', (e) => {
    e.stopPropagation()
    toggleFontMenu()
  })
  $('font-menu').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-font]')
    if (!btn) return
    $('fontFamily').value = btn.dataset.font
    toggleFontMenu(false)
    $('fontFamily').dispatchEvent(new Event('change'))
  })
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#font-picker')) toggleFontMenu(false)
  })
  $('btn-font-default').addEventListener('click', () => {
    $('fontFamily').value = ''
    toggleFontMenu(false)
    push({ fontFamily: '' })
  })

  // 取色器拖的时候高频触发，直接用 input 事件（主进程只做落盘节流，不影响显示）
  $('accentCustom').addEventListener('input', (e) => push({ accentMode: 'custom', accentColor: e.target.value }))

  $('zorder').addEventListener('change', (e) => {
    zOrder = e.target.value
    syncZOrder()
    window.acdl.updateZOrder(zOrder)
  })

  $('autoStart').addEventListener('change', (e) => window.acdl.setAutoStart(e.target.checked))

  $('fontSize').addEventListener('input', (e) => push({ fontSize: Number(e.target.value) }))
  $('bgOpacity').addEventListener('input', (e) => {
    const v = Number(e.target.value)
    // 炫彩背景的滑块显示「透明度」，存储仍是 opacity
    push({ bgOpacity: style.background === 'aurora' ? (100 - v) / 100 : v / 100 })
  })
  $('radius').addEventListener('input', (e) => push({ radius: Number(e.target.value) }))
$('scale').addEventListener('input', (e) => push({ scale: Number(e.target.value) / 100 }))
$('maxWidth').addEventListener('input', (e) => push({ maxWidth: Number(e.target.value) }))
$('bubbleGap').addEventListener('input', (e) => push({ bubbleGap: Number(e.target.value) }))
$('fixedWidth').addEventListener('input', (e) => push({ fixedWidth: Number(e.target.value) }))
  $('showTranslation').addEventListener('change', (e) => push({ showTranslation: e.target.checked }))
$('fill').addEventListener('change', (e) => push({ fill: e.target.checked }))
$('padX').addEventListener('input', (e) => push({ padX: Number(e.target.value) }))
$('discSpeed').addEventListener('input', (e) => push({ discSpeed: Number(e.target.value) }))
$('discSize').addEventListener('input', (e) => push({ discSize: Number(e.target.value) }))
$('avatarSize').addEventListener('input', (e) => push({ avatarSize: Number(e.target.value) }))
$('barCount').addEventListener('input', (e) => push({ barCount: Number(e.target.value) }))
$('padY').addEventListener('input', (e) => push({ padY: Number(e.target.value) }))
$('rot').addEventListener('input', (e) => push({ rot: Number(e.target.value) }))
$('vertCJK').addEventListener('change', (e) => push({ cjkVertical: e.target.checked }))
  $('lyricOffset').addEventListener('input', (e) => {
    offset = Number(e.target.value) || 0
    renderOffset()
    window.acdl.updateOffset(offset)
  })

  document.querySelectorAll('select[data-key]').forEach((sel) => {
    const key = sel.dataset.key
    sel.addEventListener('change', () => {
      const raw = sel.value
      const numeric = key === 'lines' || key === 'coverLines'
      push({ [key]: numeric ? Number(raw) : raw })
    })
  })

  // 分段 tab：点按钮改隐藏 select 的值并触发原有 change 逻辑
  document.querySelectorAll('[data-seg]').forEach((group) => {
    const select = group.querySelector('select[data-key]')
    if (!select) return
    group.querySelectorAll('button[data-value]').forEach((btn) => {
      btn.addEventListener('click', () => {
        select.value = btn.dataset.value
        select.dispatchEvent(new Event('change'))
      })
    })
  })

  // 数字步进：− / + 按控件自身 step 调整，再触发原有 input 逻辑
  document.querySelectorAll('[data-stepper]').forEach((group) => {
    const input = group.querySelector('input[type="number"], input[type="range"]')
    if (!input) return
    group.querySelectorAll('[data-step-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dir = Number(btn.dataset.stepDir) || 0
        const step = Number(input.step) || 1
        const min = input.min === '' ? -Infinity : Number(input.min)
        const max = input.max === '' ? Infinity : Number(input.max)
        let next = (Number(input.value) || 0) + dir * step
        next = Math.min(max, Math.max(min, next))
        input.value = next
        input.dispatchEvent(new Event('input'))
      })
    })
  })

  document.querySelectorAll('input[data-key]').forEach((input) => {
    const key = input.dataset.key
    input.addEventListener('input', () => {
      const v = Number(input.value)
      if (!Number.isFinite(v)) return
      push({ [key]: v })
    })
  })

  document.querySelectorAll('#swatches .sw').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.accent === 'theme') push({ accentMode: 'theme' })
      else push({ accentMode: 'custom', accentColor: btn.dataset.accent })
    })
  })

  // 文字对齐：图标按钮只代理隐藏的 select，存储/联动逻辑保持不变
  const alignGroup = $('align-group')
  const alignSelect = document.querySelector('select[data-key="align"]')
  if (alignGroup && alignSelect) {
    alignGroup.querySelectorAll('button[data-align]').forEach((btn) => {
      btn.addEventListener('click', () => {
        alignSelect.value = btn.dataset.align
        alignSelect.dispatchEvent(new Event('change'))
      })
    })
  }

  // 侧栏顶部：显示 / 隐藏桌面歌词窗
  const overlayToggle = $('overlay-toggle')
  if (overlayToggle) {
    overlayToggle.addEventListener('click', () => {
      overlayVisible = !overlayVisible
      syncOverlay()
      window.acdl.setOverlayVisible(overlayVisible)
    })
  }

  $('btn-reset').addEventListener('click', () => window.acdl.resetStyle())
  $('btn-lock').addEventListener('click', () => {
  locked = !locked
  window.acdl.setLock(locked)
  syncLockBtn()
})
  const copyBtn = $('btn-copy-port')
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(String(port))
        const old = copyBtn.textContent
        copyBtn.textContent = '已复制'
        setTimeout(() => { copyBtn.textContent = old }, 1200)
      } catch (e) { /* 没有剪贴板权限就保持原样 */ }
    })
  }
  if ($('btn-open-log')) $('btn-open-log').addEventListener('click', () => window.acdl.openLog())
  if ($('btn-open-readme')) $('btn-open-readme').addEventListener('click', () => window.acdl.openReadme())
  const copyPair = $('btn-copy-pair')
  if (copyPair) {
    copyPair.addEventListener('click', () => {
      window.acdl.copyPairCode()
      const old = copyPair.textContent
      copyPair.textContent = '已复制'
      setTimeout(() => { copyPair.textContent = old }, 1200)
    })
  }
  const refreshPair = $('btn-refresh-pair')
  if (refreshPair) {
    refreshPair.addEventListener('click', async () => {
      pairCode = await window.acdl.refreshPairCode()
      syncPair()
    })
  }
  const clearPairings = $('btn-clear-pairings')
  if (clearPairings) {
    clearPairings.addEventListener('click', async () => {
      await window.acdl.clearPairings()
      pairedCount = 0
      syncPair()
    })
  }
  const pairingCode = $('pairingCode')
  const pairingTip = $('pairingCopyTip')
  let pairingTipTimer = null
  if (pairingCode) {
    pairingCode.addEventListener('click', () => {
      window.acdl.copyPairCode()
      if (pairingTip) {
        pairingTip.classList.add('is-show')
        clearTimeout(pairingTipTimer)
        pairingTipTimer = setTimeout(() => pairingTip.classList.remove('is-show'), 1500)
      }
    })
  }
  const refreshPairing = $('btn-refresh-pairing')
  if (refreshPairing) {
    refreshPairing.addEventListener('click', async (e) => {
      e.stopPropagation()
      pairCode = await window.acdl.refreshPairCode()
      syncPair()
    })
  }
  $('btn-close').addEventListener('click', () => window.acdl.closeSettings())

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.acdl.closeSettings()
  })
})
