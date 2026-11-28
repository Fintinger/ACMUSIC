'use strict'
/**
 * 渲染进程桥（contextIsolation 打开）。
 * 只暴露数据通道，不暴露 Node。
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('acdl', {
  onState: (cb) => ipcRenderer.on('state', (_e, payload) => cb(payload)),
  onTick: (cb) => ipcRenderer.on('tick', (_e, payload) => cb(payload)),
  onStatus: (cb) => ipcRenderer.on('status', (_e, payload) => cb(payload)),
  cmd: (action, value) => ipcRenderer.send('cmd', action, value),
  setLock: (locked) => ipcRenderer.send('set-lock', locked),
  close: () => ipcRenderer.send('close'),
})
