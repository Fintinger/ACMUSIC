#!/usr/bin/env node
/**
 * 拍介绍页自己的截图（自查用，不参与构建）。用法：
 *   node scripts/shot-intro.mjs <url> <outDir> [width] [height]
 * 支持整页：先量 document.scrollHeight 再按段截，避免一张图太长看不清。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const URL = process.argv[2] || 'http://127.0.0.1:8080/desktop-lyric/'
const OUT = resolve(process.argv[3] || 'intro-preview')
const W = Number(process.argv[4] || 1280)
const H = Number(process.argv[5] || 900)
const THEME = process.env.THEME || ''
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = Number(process.env.CDP_PORT || 9401)
const sleep = ms => new Promise(r => setTimeout(r, ms))
if (!existsSync(EDGE)) { console.error('找不到 Edge：', EDGE); process.exit(1) }
mkdirSync(OUT, { recursive: true })

const profile = mkdtempSync(join(tmpdir(), 'intro-shot-'))
const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--mute-audio', 'about:blank',
], { stdio: 'ignore' })

async function tab() {
  try { await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' }) } catch (_) { /* 老版本用 GET */ }
}
let target = null
for (let i = 0; i < 60 && !target; i++) {
  try {
    if (i % 5 === 0) await tab()
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    target = list.find(t => t.type === 'page')
  } catch (_) { /* 等端口 */ }
  if (!target) await sleep(200)
}
if (!target) { console.error('调试端口未就绪'); edge.kill(); process.exit(1) }

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let seq = 0
const pending = new Map()
ws.onmessage = ev => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id)
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result)
  }
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async expression => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return r.result && r.result.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
if (THEME) {
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('acmusic_theme', ${JSON.stringify(THEME)}) } catch (e) {}`,
  })
}
await send('Page.navigate', { url: URL })
await sleep(2500)

// 页面用 IntersectionObserver 做进入视口揭示：不滚一遍，折叠以下的内容根本不会出现。
// 所以先整页滚一趟把揭示都触发掉，再回到顶部逐屏截图。
if (process.env.REDUCE === '1') {
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  await sleep(300)
} else if (process.env.REVEAL !== 'off') {
  // 关键：无头浏览器不主动出帧，IntersectionObserver 就不会回调。
  // 所以每滚一步都要强制截一小帧把渲染推起来，否则下半页全是空白（踩过）。
  // 另外必须先关掉 html 的 scroll-behavior:smooth，否则 scrollTo 是动画的，
  // 120ms 一步根本追不上，实际停留位置会远远落后于目标值。
  await evaluate("document.documentElement.style.scrollBehavior = 'auto'; 'ok'")
  const step = 700
  const H = await evaluate('document.documentElement.scrollHeight')
  for (let y = 0; y <= H; y += step) {
    await evaluate(`scrollTo(0, ${y}); 'ok'`)
    await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 8, height: 8, scale: 1 } })
    await sleep(140)
  }
  await evaluate("scrollTo(0, 0); 'ok'")
  await sleep(700)
  const st = await evaluate("document.querySelectorAll('[data-reveal].is-in').length + ' / ' + document.querySelectorAll('[data-reveal]').length")
  console.log('揭示状态', st)
} else {
  await evaluate("document.querySelectorAll('[data-reveal]').forEach(el => el.classList.add('is-in')); 'ok'")
  await sleep(200)
}

const height = await evaluate('Math.min(6000, document.documentElement.scrollHeight)')
console.log('页面高度', height)

let y = 0
let n = 0
while (y < height) {
  const h = Math.min(H, height - y)
  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y, width: W, height: h, scale: 1 },
  })
  const tag = (THEME ? THEME + '-' : '') + String(++n).padStart(2, '0')
  writeFileSync(join(OUT, `page-${tag}.png`), Buffer.from(shot.data, 'base64'))
  console.log('saved', `page-${tag}.png`, `${W}×${h}`, 'y=' + y)
  y += h
}
ws.close()
edge.kill()
