#!/usr/bin/env node
/**
 * 本地预览 `/desktop-lyric/` 介绍页的极简静态服务器（只为看一眼，不要拿去上线）。
 *
 * 默认 8080 只是沿用仓库里 dev server 的端口习惯；页面本身不访问任何本机端口，
 * 换端口看效果不影响任何东西。
 *
 * 用法：
 *   yarn preview:intro
 *   → http://127.0.0.1:8080/desktop-lyric/
 */
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, resolve, extname, normalize, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASE = resolve(process.argv[2] || join(ROOT, 'dist'))
const PORT = Number(process.env.PORT || 8080)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
}

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent((req.url || '/').split('?')[0])
    if (p === '/') { res.writeHead(302, { Location: '/desktop-lyric/' }); return res.end() }
    p = normalize(p).replace(/^([/\\])+/, '')
    let file = join(BASE, p)
    if (!file.startsWith(BASE)) { res.writeHead(403); return res.end('forbidden') }
    let st = null
    try { st = await stat(file) } catch (_) { /* 不存在走 404 */ }
    if (st && st.isDirectory()) { file = join(file, 'index.html'); st = null }
    const body = await readFile(file)
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    })
    res.end(body)
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('404 —— 先跑 node scripts/build-intro.mjs')
  }
})

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error(`[preview] ${PORT} 被占用了。先停掉占用它的进程（yarn serve:stop 之类）再试。`)
    process.exit(1)
  }
  throw e
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[preview] 本地预览： http://127.0.0.1:${PORT}/desktop-lyric/`)
  console.log(`[preview] 根目录： ${BASE}`)
  console.log('[preview] Ctrl+C 结束')
})
