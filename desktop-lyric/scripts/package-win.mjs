/**
 * 打包成免安装的 Windows 目录
 *
 *   npm run package
 *   → desktop-lyric/release/ACMUSIC-DesktopLyric/
 *
 * 不引 electron-builder：它要额外下一个几十 MB 的工具链，而这个 app 的结构简单到
 * 「Electron 的 dist + 一份 resources/app」就是完整的绿色包。
 * 用户拿到整个文件夹，双击 ACMUSIC桌面歌词.exe 即可，不需要装 Node。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const electronDist = path.join(appDir, 'node_modules', 'electron', 'dist')
const outDir = path.join(appDir, 'release', 'ACMUSIC-DesktopLyric')

/** 运行时真正需要的文件（README 顺手带一份，方便拿到包的人看） */
const APP_FILES = [
  'main.js', 'preload.js',
  'overlay.html', 'overlay.css', 'overlay.js',
  'settings.html', 'settings.css', 'settings.js',
  'package.json', 'README.md',
]

function fail(msg) {
  console.error('\n[package] ' + msg + '\n')
  process.exit(1)
}

function copyDir(from, to, opts = {}) {
  if (!fs.existsSync(from)) {
    if (opts.optional) return
    fail(`缺少 ${path.relative(appDir, from)}`)
  }
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name)
    const dst = path.join(to, entry.name)
    if (entry.isDirectory()) copyDir(src, dst)
    else fs.copyFileSync(src, dst)
  }
}

function sizeMB(dir) {
  let total = 0
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name)
      if (entry.isDirectory()) walk(p)
      else total += fs.statSync(p).size
    }
  }
  walk(dir)
  return (total / 1024 / 1024).toFixed(1)
}

if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  fail('找不到 node_modules/electron/dist，先跑一次 npm install')
}

console.log('[package] 清理 release/ …')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

console.log('[package] 复制 Electron 运行时 …')
copyDir(electronDist, outDir)

// default_app.asar 是「没带 app 时显示的欢迎页」，留着反而会干扰
fs.rmSync(path.join(outDir, 'resources', 'default_app.asar'), { force: true })

console.log('[package] 写入 resources/app …')
const appRes = path.join(outDir, 'resources', 'app')
fs.mkdirSync(appRes, { recursive: true })
for (const file of APP_FILES) {
  const src = path.join(appDir, file)
  if (!fs.existsSync(src)) fail(`缺少 ${file}`)
  fs.copyFileSync(src, path.join(appRes, file))
}
copyDir(path.join(appDir, 'assets'), path.join(appRes, 'assets'))
// ws 是唯一运行时依赖，且它自己零依赖
copyDir(path.join(appDir, 'node_modules', 'ws'), path.join(appRes, 'node_modules', 'ws'))

const exeFrom = path.join(outDir, 'electron.exe')
const exeTo = path.join(outDir, 'ACMUSIC桌面歌词.exe')
if (fs.existsSync(exeTo)) fs.rmSync(exeTo, { force: true })
fs.renameSync(exeFrom, exeTo)

console.log(`\n[package] 完成 → ${path.relative(process.cwd(), outDir) || outDir}`)
console.log(`[package] 体积 ${sizeMB(outDir)} MB，双击「ACMUSIC桌面歌词.exe」运行`)
console.log('[package] 整个文件夹拷走即可，目标机器不需要装 Node\n')
