'use strict'
/**
 * 渲染进程桥（contextIsolation 打开）。
 * 只暴露数据通道，不暴露 Node。
 * 同一个 preload 同时给歌词窗（overlay.html）和样式面板（settings.html）用，
 * 两边各取所需，多余的方法不影响。
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('acdl', {
  // 歌词窗
  onState: (cb) => ipcRenderer.on('state', (_e, payload) => cb(payload)),
  onTick: (cb) => ipcRenderer.on('tick', (_e, payload) => cb(payload)),
  onStatus: (cb) => ipcRenderer.on('status', (_e, payload) => cb(payload)),
  onHover: (cb) => ipcRenderer.on('hover', (_e, payload) => cb(payload)),
  cmd: (action, value) => ipcRenderer.send('cmd', action, value),
  setLock: (locked) => ipcRenderer.send('set-lock', locked),
  close: () => ipcRenderer.send('close'),

  // 样式（两边都收）
  onStyle: (cb) => ipcRenderer.on('style', (_e, style) => cb(style)),
  onOffset: (cb) => ipcRenderer.on('offset', (_e, payload) => cb(payload)),
  onZOrder: (cb) => ipcRenderer.on('zorder', (_e, payload) => cb(payload)),
  onFitNow: (cb) => ipcRenderer.on('fit-now', () => cb()),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  listFonts: () => ipcRenderer.invoke('list-fonts'),
  updateStyle: (patch) => ipcRenderer.send('update-style', patch),
  updateOffset: (ms) => ipcRenderer.send('update-offset', ms),
  updateZOrder: (value) => ipcRenderer.send('update-zorder', value),
  fitWidth: (px) => ipcRenderer.send('fit-width', px),
  fitHeight: (px) => ipcRenderer.send('fit-height', px),
  /** 旋转模式：宽高一次算完再发，避免两次 setBounds 各自锚点导致歌词跳 */
  fitBox: (w, h, anchor) => ipcRenderer.send('fit-box', w, h, anchor),
  // 渲染层自述状态（写进 app.log，排查"只显示 ♪"这类问题）
  report: (payload) => ipcRenderer.send('renderer-report', payload),
  // 面包片上的按钮：转给网页执行（next / prev / playpause / seek）
  command: (action, value) => ipcRenderer.send('cmd', action, value),
  setAutoStart: (enabled) => ipcRenderer.send('set-autostart', enabled),
  resetStyle: () => ipcRenderer.send('reset-style'),

  // 样式面板
  openSettings: () => ipcRenderer.send('open-settings'),
  setOverlayVisible: (visible) => ipcRenderer.send('set-overlay-visible', !!visible),
  closeSettings: () => ipcRenderer.send('close-settings'),
  openLog: () => ipcRenderer.send('open-log'),
  openReadme: () => ipcRenderer.send('open-readme'),
  refreshPairCode: () => ipcRenderer.invoke('refresh-pair-code'),
  clearPairings: () => ipcRenderer.invoke('clear-pairings'),
  copyPairCode: () => ipcRenderer.send('copy-pair-code'),

  // 自动更新（设置面板「关于」页用）
  getUpdateState: () => ipcRenderer.invoke('get-update-state'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  openReleasePage: () => ipcRenderer.send('open-release-page'),
  onUpdate: (cb) => ipcRenderer.on('update-state', (_e, s) => cb(s)),
  onOpenUpdate: (cb) => ipcRenderer.on('open-update', () => cb()),
})
