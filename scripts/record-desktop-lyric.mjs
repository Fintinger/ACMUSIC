#!/usr/bin/env node
/**
 * 录制 `music.archai.space/desktop-lyric` 介绍页用的布局动图。
 *
 * 为什么不用录屏软件：overlay.html 是纯前端，样式来自主进程的 `style` 事件、
 * 歌词来自 `state`/`tick` 事件（见 desktop-lyric/preload.js）。在浏览器里注入
 * 同名桥（window.acdl）就能让真实的 overlay.js 跑起来，录到的就是线上同一套
 * CSS/JS 的渲染结果，不用起 Electron，也不会和真机跑出两个样子。
 *
 * 关键设计：
 * 1. 整屏录制 + 事后按「所有帧的画面并集」裁剪 —— 单帧量出来的框会切掉
 *    正在滑入的信息卡片（唱片模式的提示卡就是这样被截断的），并集不会。
 * 2. GIF 不保留 alpha：合成到页面里那块“屏幕”的底色上（PLATE），
 *    这样边缘不会出现 1-bit 透明造成的锯齿。
 * 3. 每帧都重新发一次 tick（带 at），渲染结果只由我们的时间轴决定，
 *    CSS 动画仍按真实时间走，导出节奏自然。
 *
 * 用法：`node scripts/record-desktop-lyric.mjs`
 * 前置：装了 Edge（或设 EDGE_PATH）、Python + Pillow。
 * 输出：intro/desktop-lyric/assets/
 *   mode-{text,cover,hud,disc}.gif    动图（hover 播放）
 *   mode-{text,cover,hud,disc}.webp   首帧静图（默认显示）
 */
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const OVERLAY = join(ROOT, 'desktop-lyric', 'overlay.html')
const OVERLAY_DIR = join(ROOT, 'desktop-lyric')
const PRESET = join(ROOT, 'intro', 'desktop-lyric', 'preset.json')
const COVER = join(ROOT, 'intro', 'desktop-lyric', 'demo-cover.png')
const OUT = join(ROOT, 'intro', 'desktop-lyric', 'assets')
const PYTHON = process.env.PYTHON || 'python'
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const LAYOUTS = ['text', 'cover', 'hud', 'disc']

/**
 * 每种布局单独给窗口尺寸。桌面歌词窗在 Electron 里是被主进程 fit 到内容大小的，
 * 而这里没有主进程：窗口多宽，`.toast` 的 88%、能量条这些百分比元素就按多宽算，
 * 统一给一个大画布会让唱片变成一根长条、能量条拉到 1000px 外。
 * 下面这些值等于各布局在真机上的自然尺寸，录完再按像素裁到实际内容。
 */
const VIEW_W = { text: 760, cover: 560, hud: 520, disc: 620 }
const VIEW_H = 420
/**
 * 3 倍像素密度。页面里这些图按固定高度 contain 显示（文本约 656 CSS 宽、
 * 能量条约 756），1.5 倍会明显发虚；3 倍在 1x 屏是缩小的、2x 屏最坏也只有
 * 1.3 倍拉伸。GIF 体积靠“只在 hover 时才加载”抵掉，首屏只付静图的钱。
 */
const DSF = 3
const FPS = 12
const FRAMES = 52
/**
 * 播放器（disc）那张要能看出「播放 → 暂停 → 继续播放」，所以单独给一条时间轴：
 * 前 40 帧播放（唱片转、卡片展开、进度走），40–60 帧暂停（卡片收下去、图标变播放、
 * 时间冻结），60 帧之后恢复播放。合计 84 帧 ≈ 7s。
 * 其余三张仍是纯播放态的 52 帧。
 */
const DISC_FRAMES = 84
const DISC_PAUSE_AT = 40
const DISC_RESUME_AT = 60
/** 起录时间：8.9s 在「疑是地上霜」中段，录到 13s 左右会跨过 11.8s 的换句 */
const START = 8.9
/**
 * 页面里那块“屏幕”的底色（和 intro/desktop-lyric/index.html 的 --plate 必须一致）。
 * GIF 合成到这个颜色上，容器底色也是它，肉眼看不到接缝。
 */
const PLATE = '#0f0f0f'

/** 只用于截图的显示覆盖：唱片用毛玻璃预设展示（作者本机存的是 vinyl） */
const OVERRIDES = {
  disc: { discPreset: 'glass' },
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
for (const f of [OVERLAY, PRESET, COVER]) {
  if (!existsSync(f)) { console.error('[record] 缺少文件：', f); process.exit(1) }
}
if (!existsSync(EDGE)) { console.error(`[record] 找不到浏览器：${EDGE}\n用 EDGE_PATH 指定`); process.exit(1) }

const preset = JSON.parse(readFileSync(PRESET, 'utf8')).layouts

/* 演示歌词：公有领域（李白《静夜思》），和 desktop-lyric/demo-feed.mjs 同一份 */
const words = (text, start, per = 0.5) => [...text].map((ch, i) => [Number((start + i * per).toFixed(3)), ch])
const LINES = [
  { t: 0.0, text: 'ACMUSIC 桌面歌词 · 协议演示' },
  { t: 2.2, text: '《静夜思》· 李白' },
  { t: 4.6, words: words('床前明月光', 4.6), tr: 'The bright moon shines before my bed' },
  { t: 8.2, words: words('疑是地上霜', 8.2), tr: 'As if it were frost on the ground' },
  { t: 11.8, words: words('举头望明月', 11.8), tr: 'I lift my head to watch the moon' },
  { t: 15.4, words: words('低头思故乡', 15.4), tr: 'I lower it, missing home' },
]
const TRACK = {
  id: 0,
  name: '静夜思（协议演示）',
  artists: '李白',
  album: 'ACMUSIC 桌面歌词',
  cover: 'file:///' + COVER.replace(/\\/g, '/'),
  duration: 19.5,
}
const ACCENT = '134, 133, 239'
const PALETTE = [[134, 133, 239], [94, 234, 212], [244, 114, 182]]

mkdirSync(OUT, { recursive: true })
const tmpOut = mkdtempSync(join(tmpdir(), 'acdl-rec-'))
const profile = mkdtempSync(join(tmpdir(), 'acdl-edge-'))

/**
 * 先自己找一个空闲端口再启动。
 * 用 `--remote-debugging-port=0` 让浏览器挑也行，但那条路实测会拿不到可用的
 * page 标签；固定写死端口又会被上一轮残留的 Edge 占住（重录几次就踩一次）。
 */
async function freePort() {
  for (let i = 0; i < 30; i++) {
    const p = 9500 + Math.floor(Math.random() * 400)
    const ok = await new Promise((resolve) => {
      const s = createServer()
      s.once('error', () => resolve(false))
      s.once('listening', () => s.close(() => resolve(true)))
      s.listen(p, '127.0.0.1')
    })
    if (ok) return p
  }
  throw new Error('找不到空闲的调试端口')
}
const PORT = await freePort()

const edge = spawn(EDGE, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--hide-scrollbars',
  '--mute-audio',
  // 注意：不要加 --default-background-color=00000000。
  // 那面旗子会让这个 Edge 版本有时压根不创建初始 page 标签（只剩 background_page），
  // 于是整个流程卡在「找不到可用标签」。透明底改用 CDP 的
  // Emulation.setDefaultBackgroundColorOverride 设置，稳定且等效。
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
if (process.env.RECORD_DEBUG) edge.stderr.on('data', d => process.stderr.write('[edge] ' + d))

/** 收尾要把整棵进程树干掉，否则会在后台留着占端口的 Edge */
function killEdge() {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(edge.pid), '/T', '/F'], { stdio: 'ignore' })
    else edge.kill('SIGKILL')
  } catch (_) { try { edge.kill() } catch (__) { /* ignore */ } }
}

/**
 * 连浏览器级的 ws，attach 到浏览器**自带的**那个 page 标签。
 * 走过的弯路：自己 Target.createTarget 出来的标签能 navigate，但截图报
 * "Not attached to an active page"；/json/new 出来的标签则是 navigate 永不回应。
 * 初始标签是唯一一个能正常截图的。
 */
async function waitPageTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find(t => t.type === 'page')
      if (page) return page
    } catch (_) { /* 端口没起 */ }
    await sleep(250)
  }
  throw new Error('等不到可用的 page 标签')
}

const version = await (async () => {
  for (let i = 0; i < 80; i++) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json() } catch (_) { /* 端口没起 */ }
    await sleep(200)
  }
  throw new Error('调试端口未就绪')
})()

const page = await waitPageTarget()
const ws = new WebSocket(version.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('连接 CDP 超时：' + version.webSocketDebuggerUrl)), 10000)
  ws.onopen = () => { clearTimeout(t); res() }
  ws.onerror = (e) => { clearTimeout(t); rej(e) }
})

let seq = 0
const pending = new Map()
ws.onmessage = ev => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id)
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result)
  }
}
const rawSend = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq
  // 超时是必要的：任一命令没回应就整轮卡死，且不会有任何报错
  const timer = setTimeout(() => {
    pending.delete(id)
    reject(new Error(`CDP 超时：${method}`))
  }, 20000)
  pending.set(id, {
    resolve: (v) => { clearTimeout(timer); resolve(v) },
    reject: (e) => { clearTimeout(timer); reject(e) },
  })
  ws.send(JSON.stringify({ id, method, params, sessionId }))
})

const { sessionId } = await rawSend('Target.attachToTarget', { targetId: page.id, flatten: true })
/** attach 之后所有页面级命令都要带 sessionId */
const send = (method, params = {}) => rawSend(method, params, sessionId)
console.log('[record] 已接管页面标签', page.id.slice(0, 8))

const evaluate = async expression => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception))
  return r.result && r.result.value
}
/** 无头浏览器不主动出帧：连拍几张小图把渲染推起来，否则截图是空白 */
async function forceFrames(n = 3) {
  for (let i = 0; i < n; i++) {
    await send('Page.captureScreenshot', { format: 'png' })
    await sleep(80)
  }
}

/* 不发 Page.enable / Runtime.enable：截图和 evaluate 都不需要它们，
   而这两个命令在新版 Edge 的 headless 上偶发不回应（会白等 20s 超时）。
   少一条命令就少一处能卡住的地方。 */

const FAKE = `
window.__acdl = {};
window.acdl = {
  onState: cb => { window.__acdl.state = cb },
  onTick: cb => { window.__acdl.tick = cb },
  onStatus: cb => { window.__acdl.status = cb },
  onStyle: cb => { window.__acdl.style = cb },
  onHover: cb => { window.__acdl.hover = cb },
  onOffset: cb => { window.__acdl.offset = cb },
  onFitNow: cb => { window.__acdl.fitnow = cb },
  onZOrder () {}, onUpdate () {}, onOpenUpdate () {},
  getSettings: async () => ({}), listFonts: async () => [],
  refreshPairCode: async () => '', clearPairings: async () => ({}),
  getUpdateState: async () => ({}), checkUpdate: async () => ({}),
  downloadUpdate: async () => ({}), installUpdate: async () => ({}),
  fitWidth () {}, fitHeight () {}, fitBox () {}, report () {},
  cmd () {}, command () {}, setLock () {}, close () {}, openSettings () {},
  updateStyle () {}, updateOffset () {}, updateZOrder () {}, setAutoStart () {},
  resetStyle () {}, setOverlayVisible () {}, closeSettings () {}, openLog () {},
  openReadme () {}, openReleasePage () {}, copyPairCode () {},
};
`
/* Page.enable 必须发：不发的话 addScriptToEvaluateOnNewDocument 会静默不生效，
   表现就是页面加载了但 window.__acdl 是 undefined。 */
await send('Page.enable')
await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE })
await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
await send('Emulation.setDeviceMetricsOverride', { width: VIEW_W.text, height: VIEW_H, deviceScaleFactor: DSF, mobile: false })

/**
 * 用本地 http 起 overlay.html，不用 file://。
 * 被 CDP 接管的那个初始标签在 file:// 下会被拦（navigate 不报错但页面没换），
 * 表现就是「evaluate 里 window.__acdl 是 undefined」这种莫名其妙的错。
 */
const staticSrv = createHttpServer((req, res) => {
  const name = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '') || 'overlay.html'
  // 占位封面放在 intro/ 下（不发布），单独让一个名字出去即可
  const file = name === 'demo-cover.png' ? COVER : join(OVERLAY_DIR, name)
  if (name !== 'demo-cover.png' && !file.startsWith(OVERLAY_DIR)) { res.writeHead(403); res.end(); return }
  readFile(file).then((buf) => {
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
    const type = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' }[ext] || 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type })
    res.end(buf)
  }).catch(() => { res.writeHead(404); res.end() })
})
await new Promise((r) => staticSrv.listen(0, '127.0.0.1', r))
const baseUrl = `http://127.0.0.1:${staticSrv.address().port}`
const pageUrl = `${baseUrl}/overlay.html`
TRACK.cover = `${baseUrl}/demo-cover.png`

const nav = await send('Page.navigate', { url: pageUrl })
if (nav && nav.errorText) throw new Error('导航失败：' + nav.errorText)
await sleep(1400)

/* 裁剪范围不用 DOM 去猜：整屏录下来，最后按「所有帧里真正有像素的区域」求并集。
   DOM 那套启发式（只收叶子节点）会把气泡的内边距、圆角和描边漏掉，
   唱片模式的信息卡就是这么被切掉右下角的。像素不会骗人。 */

/**
 * 让页面进入“正在播放”状态。
 * 这版无头 Edge 里 requestAnimationFrame 的节奏不稳定，overlay.js 要等 rAF 才把
 * data-playing 切到 1；等不到就直接写属性——录的是视觉，不是应用逻辑。
 */
async function ensurePlaying() {
  for (let i = 0; i < 24; i++) {
    await evaluate(`window.__acdl.tick({ time: ${START}, playing: true, rate: 1, at: Date.now() }); 'ok'`)
    await forceFrames(1)
    if (await evaluate("document.body.dataset.playing || ''") === '1') return false
    await sleep(80)
  }
  await evaluate("document.body.dataset.playing = '1'; 'ok'")
  return true
}

/** 等一段时间，但持续强制出帧 —— CSS 过渡只靠出帧才会往前走 */
async function waitFrames(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    await forceFrames(1)
    await sleep(70)
  }
}

const frameMs = 1000 / FPS
for (const layout of LAYOUTS) {
  const style = { ...preset[layout], ...(OVERRIDES[layout] || {}), layout }
  const state = { track: TRACK, lines: LINES, accent: ACCENT, palette: PALETTE }
  const dir = join(tmpOut, layout)
  mkdirSync(dir, { recursive: true })

  // 先把窗口调成这套布局的自然尺寸，再喂样式（百分比元素按新宽度解析）
  await send('Emulation.setDeviceMetricsOverride', {
    width: VIEW_W[layout], height: VIEW_H, deviceScaleFactor: DSF, mobile: false,
  })
  await sleep(150)

  await evaluate(`(() => {
    document.body.dataset.hover = '0'
    window.__acdl.style(${JSON.stringify(style)})
    window.__acdl.status({ locked: false, connected: true })
    window.__acdl.state(${JSON.stringify(state)})
    window.__acdl.tick({ time: ${START}, playing: true, rate: 1, at: Date.now() })
    return 'ok'
  })()`)

  // 等信息卡片滑出来、首行建好，再开始录 —— 否则前几帧是空窗
  const forced = await ensurePlaying()
  if (forced) console.log(`  ${layout.padEnd(6)} （rAF 没把 data-playing 切上来，已直接置 1）`)
  // 卡片滑上来 + 淡入的时长；用强制帧推进，别只 sleep（过渡要靠出帧才走）
  await waitFrames(1000)
  await forceFrames(2)

  const total = layout === 'disc' ? DISC_FRAMES : FRAMES
  const started = Date.now()
  let t = START
  for (let i = 0; i < total; i++) {
    // 播放器那张：40 帧之后按暂停，60 帧之后继续；暂停期间时间冻结
    const playing = layout === 'disc' ? !(i >= DISC_PAUSE_AT && i < DISC_RESUME_AT) : true
    if (playing && i > 0) t = Math.min(19.4, t + 1 / FPS)
    const at = Date.now()
    await evaluate(`window.__acdl.tick({ time: ${t}, playing: ${playing}, rate: 1, at: ${at} }); 'ok'`)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(dir, `f${String(i).padStart(3, '0')}.png`), Buffer.from(shot.data, 'base64'))

    const spent = Date.now() - started - i * frameMs
    if (spent < frameMs) await sleep(frameMs - spent)
  }
  console.log(`  ${layout.padEnd(6)} 录了 ${total} 帧 (${((Date.now() - started) / 1000).toFixed(1)}s)${layout === 'disc' ? `，第 ${DISC_PAUSE_AT}-${DISC_RESUME_AT} 帧是暂停态` : ''}`)
}

ws.close()
try { staticSrv.close() } catch (_) { /* ignore */ }
killEdge()
await sleep(400)
try { rmSync(profile, { recursive: true, force: true }) } catch (_) { /* 进程没退干净 */ }

/* ------------------------------------------------------------------ 合成导出 */
const py = `
from PIL import Image
import os, glob

SRC, OUT, PLATE = r"""${tmpOut}""", r"""${OUT}""", r"""${PLATE}"""
FPS, LAYOUTS = ${FPS}, ${JSON.stringify(LAYOUTS)}
rgb = tuple(int(PLATE[i:i + 2], 16) for i in (1, 3, 5))
duration = int(round(1000 / FPS))
PAD = 9          # 设备像素
ALPHA_MIN = 3    # 阈值要低：气泡底色只有 6% 白，取高了会被当成“没东西”而裁掉右边缘

for layout in LAYOUTS:
    d = os.path.join(SRC, layout)
    files = sorted(glob.glob(os.path.join(d, "f*.png")))
    if not files:
        raise SystemExit("no frames for " + layout)

    # 1) 先扫一遍所有帧，求「真有像素」区域的并集（字重/气泡宽度在帧间会变）
    box = None
    for p in files:
        a = Image.open(p).convert("RGBA").getchannel("A").point(lambda v: 255 if v > ALPHA_MIN else 0)
        bb = a.getbbox()
        if not bb:
            continue
        box = bb if box is None else (
            min(box[0], bb[0]), min(box[1], bb[1]),
            max(box[2], bb[2]), max(box[3], bb[3]),
        )
    if not box:
        raise SystemExit("empty frames for " + layout)
    W, H = Image.open(files[0]).size
    crop = (max(0, box[0] - PAD), max(0, box[1] - PAD),
            min(W, box[2] + PAD), min(H, box[3] + PAD))

    # 2) 合成到“屏幕”底色上（GIF 只有 1-bit 透明，留 alpha 会出锯齿）
    frames = []
    for p in files:
        im = Image.open(p).convert("RGBA")
        canvas = Image.new("RGBA", (crop[2] - crop[0], crop[3] - crop[1]), rgb + (255,))
        canvas.alpha_composite(im.crop(crop))
        frames.append(canvas.convert("RGB"))

    # 3) 首帧静图（页面默认显示的那张）
    frames[0].save(os.path.join(OUT, "mode-%s.webp" % layout), "WEBP", quality=92, method=6)

    # 4) 全局调色板：逐帧各自量化会撑大体积，同一处颜色还会在帧间跳
    sample = frames[:: max(1, len(frames) // 6)]
    sheet = Image.new("RGB", (frames[0].width, frames[0].height * len(sample)))
    for i, f in enumerate(sample):
        sheet.paste(f, (0, i * frames[0].height))
    pal = sheet.quantize(colors=96, method=Image.MEDIANCUT)
    qframes = [f.quantize(palette=pal, dither=Image.NONE) for f in frames]

    gif = os.path.join(OUT, "mode-%s.gif" % layout)
    # optimize=False 是必须的：Pillow 的帧优化只写“变化区域”，实测在暂停→播放
    # 这一步会把播放键图标的更新丢掉（源帧里已经是 ▶，GIF 里还是 ⏸）。
    # 全帧写入体积大一些，但每一帧都是它自己的完整画面。
    qframes[0].save(gif, save_all=True, append_images=qframes[1:], duration=duration,
                    loop=0, optimize=False, disposal=1)
    kb = os.path.getsize(gif) // 1024
    wkb = os.path.getsize(os.path.join(OUT, "mode-%s.webp" % layout)) // 1024
    print("  %-6s %4dx%-4d gif=%4dKB webp=%3dKB" % (layout, frames[0].width, frames[0].height, kb, wkb))
`
try {
  execFileSync(PYTHON, ['-c', py], { stdio: 'inherit' })
} catch (e) {
  console.error('[record] 合成失败（需要 python + Pillow）。原始帧留在：', tmpOut)
  process.exit(1)
}
console.log('[record] 完成 →', OUT)
