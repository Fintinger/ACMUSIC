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

function pct(v, base) {
  return Math.round((v / base) * 100) + '%'
}

function renderOffset() {
  const range = $('lyricOffset')
  if (range) range.value = offset
  const label = $('v-offset')
  if (label) label.textContent = (offset > 0 ? '+' : '') + offset + ' ms'
}

function syncSegs() {
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.key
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

function render() {
  if (!style) return

  $('fontSize').value = style.fontSize
  $('v-fontSize').textContent = style.fontSize.toFixed(2) + '×'

  $('bgOpacity').value = style.bgOpacity
  $('v-bgOpacity').textContent = pct(style.bgOpacity, 1)
  $('row-bgOpacity').classList.toggle('is-disabled', style.background === 'none')

  $('shadow').value = style.shadow
  $('v-shadow').textContent = pct(style.shadow, 1)

  $('showTranslation').checked = style.showTranslation !== false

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
  render()
  renderOffset()

  // 主进程回推（恢复默认、托盘改了什么）时以它为准
  window.acdl.onStyle((st) => {
    style = st
    render()
  })

  window.acdl.onOffset(({ ms }) => {
    offset = Number(ms) || 0
    renderOffset()
  })

  $('fontSize').addEventListener('input', (e) => push({ fontSize: Number(e.target.value) }))
  $('bgOpacity').addEventListener('input', (e) => push({ bgOpacity: Number(e.target.value) }))
  $('shadow').addEventListener('input', (e) => push({ shadow: Number(e.target.value) }))
  $('showTranslation').addEventListener('change', (e) => push({ showTranslation: e.target.checked }))
  $('lyricOffset').addEventListener('input', (e) => {
    offset = Number(e.target.value) || 0
    renderOffset()
    window.acdl.updateOffset(offset)
  })

  document.querySelectorAll('.seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-v]')
      if (!btn) return
      const key = seg.dataset.key
      const raw = btn.dataset.v
      push({ [key]: key === 'lines' ? Number(raw) : raw })
    })
  })

  document.querySelectorAll('#swatches .sw').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.accent === 'theme') push({ accentMode: 'theme' })
      else push({ accentMode: 'custom', accentColor: btn.dataset.accent })
    })
  })

  $('btn-reset').addEventListener('click', () => window.acdl.resetStyle())
  $('btn-lock').addEventListener('click', () => window.acdl.setLock(true))
  $('btn-close').addEventListener('click', () => window.acdl.closeSettings())

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.acdl.closeSettings()
  })
})
