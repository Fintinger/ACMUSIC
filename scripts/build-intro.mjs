#!/usr/bin/env node
/**
 * 生成 `music.archai.space/desktop-lyric` 介绍页（构建期注入版本号）。
 *
 * 页面模板在 `intro/desktop-lyric/index.html`，里面三个占位符：
 *   {{DL_VERSION}}  桌面歌词自己的版本（desktop-lyric/package.json）
 *   {{DL_DATE}}     该版本在 desktop-lyric/CHANGELOG.md 里的日期
 *   {{DL_NOTES}}    该版本更新的前几条（<li> 片段）
 *   {{BUILD_TIME}}  构建时间
 *
 * 为什么不用 `public/`：public 下的文件是原样拷贝，做不了版本注入；
 * 而且模板和产物混在一起，改一次就得手工同步版本号。这里模板单独放 `intro/`，
 * 产物直接写进 `dist/desktop-lyric/`，webpack 之后由 npm 的 postbuild 调起。
 *
 * 用法：
 *   node scripts/build-intro.mjs                 # → dist/desktop-lyric/
 *   node scripts/build-intro.mjs --out <dir>     # → <dir>/desktop-lyric/
 */
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, rmSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const SRC = join(ROOT, 'intro', 'desktop-lyric')
const argOut = process.argv.indexOf('--out')
const OUT = resolve(argOut > 0 ? process.argv[argOut + 1] : join(ROOT, 'dist'))

const esc = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** CHANGELOG 里的行内语法只用得到反引号和加粗，顺手转掉 */
const inline = s => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')

/* ---------------- 版本与更新日志 ---------------- */
const pkg = JSON.parse(readFileSync(join(ROOT, 'desktop-lyric', 'package.json'), 'utf8'))
const version = pkg.version || ''

const md = readFileSync(join(ROOT, 'desktop-lyric', 'CHANGELOG.md'), 'utf8').replace(/^\uFEFF/, '')
const rows = md.split(/\r?\n/)

let date = ''
const notes = []
let inSection = false
for (let i = 0; i < rows.length; i++) {
  const row = rows[i]
  const head = row.match(/^##\s+([\w.\-]+)\s*[—–-]\s*(.+?)\s*$/)
  if (head) {
    if (inSection) break            // 第二段标题 = 当前版本段落结束
    if (head[1] === version || !version) {
      inSection = true
      date = head[2].trim()
      continue
    }
    continue                        // 不是目标版本，继续找
  }
  if (!inSection) continue
  const item = row.match(/^\s*[-*]\s+(.+)$/)
  if (item) {
    if (notes.length < 4) notes.push(item[1].trim())
    continue
  }
  if (/^###\s/.test(row) && notes.length >= 4) break
}

/** 本地时间，不是 UTC —— toISOString 会写出差 8 小时的钟点 */
const now = new Date()
const p2 = n => String(n).padStart(2, '0')
const buildTime = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`

const html =
  readFileSync(join(SRC, 'index.html'), 'utf8')
    .replace(/\{\{DL_VERSION\}\}/g, esc(version))
    .replace(/\{\{DL_DATE\}\}/g, esc(date || '发布说明见 GitHub'))
    .replace(/\{\{DL_NOTES\}\}/g, notes.length
      ? notes.map(n => '          <li>' + inline(n) + '</li>').join('\n')
      : '          <li>这一版的更新内容见 <code>GitHub Release</code> 页。</li>')
    .replace(/\{\{BUILD_TIME\}\}/g, buildTime)

const leftover = html.match(/\{\{[A-Z_]+\}\}/)
if (leftover) {
  console.error('[intro] 模板里有没替换掉的占位符：', leftover[0])
  process.exit(1)
}

/* 内联脚本的语法检查。
   页面没有打包器，<script> 里的代码是手写的：一旦少了半个括号，浏览器只会报
   "Unexpected end of input"，然后把整块脚本丢掉——滚动揭示、悬停播放、下载下拉
   全部失效，而且构建完全看不出来（踩过一次，线上整页空白）。这里用 new Function
   只做解析，不执行。 */
const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1])
inlineScripts.forEach((code, i) => {
  if (!code.trim()) return
  try {
    // eslint-disable-next-line no-new-func
    new Function(code)
  } catch (e) {
    console.error(`[intro] 第 ${i + 1} 个内联 <script> 语法错误：${e.message}`)
    process.exit(1)
  }
})

/* ---------------- 落盘 ---------------- */
const dst = join(OUT, 'desktop-lyric')
mkdirSync(dst, { recursive: true })
writeFileSync(join(dst, 'index.html'), html)

const assets = join(SRC, 'assets')
if (!existsSync(assets)) {
  console.error('[intro] 缺少素材目录：', assets, '\n先跑 node scripts/shot-desktop-lyric.mjs')
  process.exit(1)
}
// 先清掉旧素材：cpSync 是覆盖不是镜像，删掉的图会一直留在 dist 里
const dstAssets = join(dst, 'assets')
rmSync(dstAssets, { recursive: true, force: true })
cpSync(assets, dstAssets, { recursive: true })

console.log(`[intro] v${version} ${date || ''} → ${join(dst, 'index.html')}`)
console.log(`[intro] ${notes.length} 条更新日志，素材已拷贝`)
