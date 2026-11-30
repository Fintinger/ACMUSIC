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
let zOrder = 'taskbar'
/** 上一次渲染时对应的布局 tab：只在布局真的变了才切 tab，
    否则每次改设置都会把「通用」tab 拽回当前布局（用户报的 bug） */
let renderedLayout = null
/** 锁定状态（面板底部按钮是唯一能点回来的解锁入口） */
let locked = false
let lockKey = ''
let settingsKey = ''
let connected = false
let port = 3721
let appVersion = ''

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

function syncConn() {
  const state = $('v-conn')
  if (state) state.textContent = connected ? '已连接' : '等待网页连接'
  const hint = $('conn-hint')
  if (hint) hint.textContent = connected
    ? '网页端已连上，歌词和播放状态会实时同步。'
    : '网页端打开 ACMUSIC 后会自动连到桌面歌词。'
  const p = $('v-port')
  if (p) p.textContent = String(port)
}

function pct(v, base) {
  return Math.round((v / base) * 100) + '%'
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function syncZOrder() {
  const seg = $('seg-zorder')
  if (!seg) return
  seg.querySelectorAll('button[data-v]').forEach((btn) => {
    btn.classList.toggle('is-on', btn.dataset.v === zOrder)
  })
}

function renderOffset() {
  const range = $('lyricOffset')
  if (range) range.value = offset
  const label = $('v-offset')
  if (label) label.textContent = (offset > 0 ? '+' : '') + offset + ' ms'
}

function syncSegs() {
  document.querySelectorAll('.seg').forEach((seg) => {
    // 只有绑了 data-key 的才是 style 字段；#seg-zorder 是窗口层级，单独同步
    const key = seg.dataset.key
    if (!key) return
    const cur = String(style[key])
    seg.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('is-on', btn.dataset.v === cur)
    })
  })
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

/* ---------------- 左侧 tab：切布局 + 只显示该布局相关的行 ---------------- */

function applyTab(tab) {
  document.body.dataset.tab = tab
  const layout = (style && style.layout) || 'text'
  document.querySelectorAll('#tabs button').forEach((btn) => {
    const t = btn.dataset.tab
    // is-on：当前页（有选中底色）；is-layout：当前布局（绿点常驻，切到通用也不消失）
    btn.classList.toggle('is-on', t === tab)
    btn.classList.toggle('is-layout', t === layout)
  })
  document.querySelectorAll('[data-for]').forEach((el) => {
    const list = String(el.dataset.for).split(/\s+/)
    el.style.display = (list.indexOf('all') >= 0 || list.indexOf(tab) >= 0) ? '' : 'none'
  })
  reportHeight()
}

/** 内容多高，窗口就多高：每个 tab 行数差别很大，固定高度会留一大块空白 */
function reportHeight() {
  requestAnimationFrame(() => {
    if (!window.acdl || !window.acdl.panelHeight) return
    const body = document.querySelector('.body')
    const titlebar = document.querySelector('.titlebar')
    if (!body) return
    // 只量当前页可见的行；.body 的 scrollHeight 会被 flex 高度撑满，短页面会留一大块空白
    const rows = [...body.children].filter((el) => el.dataset && el.dataset.for && getComputedStyle(el).display !== 'none')
    const content = rows.reduce((sum, el) => {
      const cs = getComputedStyle(el)
      return sum + el.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0)
    }, 0)
    const h = Math.ceil((titlebar ? titlebar.offsetHeight : 40) + content + 26)
    window.acdl.panelHeight(h)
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
  const alignLeftBtn = document.querySelector('.seg[data-key="align"] button[data-v="left"]')
  if (alignLeftBtn) alignLeftBtn.textContent = verticalActive ? '顶部对齐' : '左对齐'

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

  $('bgOpacity').value = style.bgOpacity
  $('v-bgOpacity').textContent = pct(style.bgOpacity, 1)
  $('row-bgOpacity').classList.toggle('is-disabled', style.background === 'none')

  $('radius').value = style.radius == null ? 18 : style.radius
  $('v-radius').textContent = (style.radius == null ? 18 : style.radius) + 'px'
  $('scale').value = style.scale || 1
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

  syncSegs()
  syncSwatches()
}

function push(patch) {
  // 先本地乐观更新，滑块拖动时不会等 IPC 回来才动
  style = { ...style, ...patch }
  render()
  if (window.acdl) window.acdl.updateStyle(patch)
}

/* ---------------- 绑定 ---------------- */

document.addEventListener('DOMContentLoaded', async () => {
  if (!window.acdl) return

  const saved = await window.acdl.getSettings()
  style = saved.style
  offset = Number(saved.lyricOffset) || 0
  zOrder = saved.zOrder || 'taskbar'
  locked = !!saved.locked
  lockKey = saved.lockKey || ''
  settingsKey = saved.settingsKey || ''
  connected = !!saved.connected
  port = Number(saved.port) || 3721
  appVersion = saved.version || ''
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
  const versionEl = $('v-version')
  if (versionEl) versionEl.textContent = appVersion || 'dev'
  bindTabs()

  // 系统字体：主进程枚举一次并缓存，这里只负责填 datalist（可搜索 + 可手打）
  try {
    const fonts = await window.acdl.listFonts()
    $('font-list').innerHTML = (fonts || [])
      .map((name) => '<option value="' + escapeHtml(name) + '"></option>')
      .join('')
  } catch (e) { /* 拿不到就只留手输 */ }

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
    syncLockBtn()
    syncShortcuts()
    syncConn()
  })

  $('fontFamily').addEventListener('change', (e) => push({ fontFamily: e.target.value.trim() }))
  $('btn-font-default').addEventListener('click', () => {
    $('fontFamily').value = ''
    push({ fontFamily: '' })
  })

  // 取色器拖的时候高频触发，直接用 input 事件（主进程只做落盘节流，不影响显示）
  $('accentCustom').addEventListener('input', (e) => push({ accentMode: 'custom', accentColor: e.target.value }))

  $('seg-zorder').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-v]')
    if (!btn) return
    zOrder = btn.dataset.v
    syncZOrder()
    window.acdl.updateZOrder(zOrder)
  })

  $('autoStart').addEventListener('change', (e) => window.acdl.setAutoStart(e.target.checked))

  $('fontSize').addEventListener('input', (e) => push({ fontSize: Number(e.target.value) }))
  $('bgOpacity').addEventListener('input', (e) => push({ bgOpacity: Number(e.target.value) }))
  $('radius').addEventListener('input', (e) => push({ radius: Number(e.target.value) }))
$('scale').addEventListener('input', (e) => push({ scale: Number(e.target.value) }))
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

  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.key
    if (!key) return
    seg.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-v]')
      if (!btn) return
      const raw = btn.dataset.v
      const numeric = key === 'lines' || key === 'coverLines'
      push({ [key]: numeric ? Number(raw) : raw })
    })
  })

  document.querySelectorAll('#swatches .sw').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.accent === 'theme') push({ accentMode: 'theme' })
      else push({ accentMode: 'custom', accentColor: btn.dataset.accent })
    })
  })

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
  $('btn-close').addEventListener('click', () => window.acdl.closeSettings())

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.acdl.closeSettings()
  })
})
