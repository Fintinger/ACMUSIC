/**
 * 打包成免安装的 Windows 目录（+ zip）
 *
 *   npm run package
 *   → desktop-lyric/release/ACMUSIC-DesktopLyric/        （文件夹，可直接双击运行）
 *   → desktop-lyric/release/ACMUSIC-DesktopLyric.zip     （发给人用这个）
 *
 * 不引 electron-builder：它要额外下一个几十 MB 的工具链，而这个 app 的结构简单到
 * 「Electron 的 dist + 一份 app」就是完整的绿色包。
 *
 * 体积构成（Electron 31，未压缩）：
 *   electron.exe 172MB · locales 38MB · icudtl.dat 10MB · LICENSES 9MB · 其余 DLL/pak ~28MB
 * 所以压体积只有两招：① 裁 locales（55 个语言包只留中英，省 36MB）
 * ② 打 asar（app 本身才 0.2MB，主要是结构更干净、启动少读几十个文件）
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const electronDist = path.join(appDir, 'node_modules', 'electron', 'dist')
const releaseRoot = path.join(appDir, 'release')
const outDir = path.join(releaseRoot, 'ACMUSIC-DesktopLyric')
const stageDir = path.join(outDir, 'resources', '.app-stage')
const zipPath = outDir + '.zip'

/** 运行时真正需要的文件（README 顺手带一份，方便拿到包的人看） */
const APP_FILES = [
  'main.js', 'preload.js', 'updater.js', 'layout-defaults.json',
  'overlay.html', 'overlay.css', 'overlay.js',
  'settings.html', 'settings.css', 'settings.js',
  'package.json', 'README.md',
]

/** 只留这三个语言；en-US 是 Electron 的兜底，删了整个 UI 会回退得很怪 */
const KEEP_LOCALES = ['en-US', 'zh-CN', 'zh-TW']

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

function dirMB(dir) {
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

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1)
}

/* ------------------------------------------------------------------ 1. 运行时 */

if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  fail('找不到 node_modules/electron/dist，先跑一次 npm install')
}

console.log('[package] 清理 release/ …')
fs.rmSync(outDir, { recursive: true, force: true })
fs.rmSync(zipPath, { force: true })
fs.mkdirSync(outDir, { recursive: true })

console.log('[package] 复制 Electron 运行时 …')
copyDir(electronDist, outDir)

// default_app.asar 是「没带 app 时显示的欢迎页」，留着反而会干扰
fs.rmSync(path.join(outDir, 'resources', 'default_app.asar'), { force: true })

/* ------------------------------------------------------------------ 2. 裁语言包 */

const localesDir = path.join(outDir, 'locales')
let trimmedBytes = 0
if (fs.existsSync(localesDir)) {
  for (const file of fs.readdirSync(localesDir)) {
    const lang = path.basename(file, '.pak')
    if (KEEP_LOCALES.indexOf(lang) >= 0) continue
    const full = path.join(localesDir, file)
    trimmedBytes += fs.statSync(full).size
    fs.rmSync(full, { force: true })
  }
  console.log(`[package] 裁掉 ${(localesDir && trimmedBytes / 1024 / 1024).toFixed(1)} MB 语言包，只留 ${KEEP_LOCALES.join(' / ')}`)
} else {
  console.warn('[package] 没有 locales 目录，跳过裁剪（非官方 dist？）')
}

/* ------------------------------------------------------------------ 3. app（asar 优先） */

console.log('[package] 写入 app …')
fs.mkdirSync(stageDir, { recursive: true })
for (const file of APP_FILES) {
  const src = path.join(appDir, file)
  if (!fs.existsSync(src)) fail(`缺少 ${file}`)
  fs.copyFileSync(src, path.join(stageDir, file))
}
copyDir(path.join(appDir, 'assets'), path.join(stageDir, 'assets'))
// ws 是唯一运行时依赖，且它自己零依赖
copyDir(path.join(appDir, 'node_modules', 'ws'), path.join(stageDir, 'node_modules', 'ws'))

let asarUsed = false
try {
  const { createPackage } = await import('@electron/asar')
  await createPackage(stageDir, path.join(outDir, 'resources', 'app.asar'))
  fs.rmSync(stageDir, { recursive: true, force: true })
  asarUsed = true
  console.log('[package] resources/app.asar（asar 打包）')
} catch (e) {
  // 没装 @electron/asar 也不该挡住打包：退回目录形式，功能完全一样
  const appRes = path.join(outDir, 'resources', 'app')
  fs.rmSync(appRes, { recursive: true, force: true })
  fs.renameSync(stageDir, appRes)
  asarUsed = false
  console.warn('[package] 没装 @electron/asar，退回 resources/app 目录形式（体积只差几百 KB）')
}

/* ------------------------------------------------------------------ 4. 改名 */

const exeFrom = path.join(outDir, 'electron.exe')
const exeTo = path.join(outDir, 'ACMUSIC桌面歌词.exe')
if (fs.existsSync(exeTo)) fs.rmSync(exeTo, { force: true })
fs.renameSync(exeFrom, exeTo)

/* ------------------------------------------------------- 4.5 写入网站 LOGO 图标 */
// electron.exe 自带的资源图标组是 1 / en-US；用纯 JS 的 resedit 直接改 PE 资源，
// 不依赖 rcedit 二进制，CI 的 npm ci 装完即可用
const iconPath = path.join(appDir, 'assets', 'app.ico')
if (!fs.existsSync(iconPath)) fail('缺少 assets/app.ico（网站 LOGO 多尺寸图标）')
try {
  const ResEdit = await import('resedit')
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exeTo))
  const res = ResEdit.NtExecutableResource.from(exe)
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath))
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)
  if (!groups.length) throw new Error('electron.exe 里找不到图标资源组')
  for (const group of groups) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries, group.id, group.lang, iconFile.icons.map((item) => item.data)
    )
  }
  res.outputResource(exe)
  fs.writeFileSync(exeTo, Buffer.from(exe.generate()))
  console.log(`[package] exe 图标：assets/app.ico（${iconFile.icons.length} 个尺寸）`)
} catch (e) {
  fail(`写入 exe 图标失败：${e.message}`)
}

/* ------------------------------------------------------------------ 5. zip */

// 以前用 tar -a 生成 zip：CI 的 windows-latest 上会「成功退出但产出 0 字节 zip」，
// 而且失败只 warn 不 fail，空文件一路漏到 gh-release 才被拒收。
// 现在：Windows 用系统自带压缩（Compress-Archive 底层 .NET，稳定），其他平台用
// zip CLI / tar -a 兜底；无论哪条路，都校验「文件存在、非 0 字节、PK 头正确」，
// 不合格直接 exit 1，绝不再放空 zip 过去。
function validZip(p) {
  if (!fs.existsSync(p)) return '文件不存在'
  const size = fs.statSync(p).size
  if (size === 0) return '0 字节'
  const fd = fs.openSync(p, 'r')
  const head = Buffer.alloc(4)
  fs.readSync(fd, head, 0, 4, 0)
  fs.closeSync(fd)
  // zip 本地文件头 PK\x03\x04；空目录归档以 PK\x05\x06 结尾但不会只有它
  if (head[0] !== 0x50 || head[1] !== 0x4b) return `不是 zip（头 ${head.toString('hex')}）`
  return null
}

function psQuote(s) {
  return "'" + s.replace(/'/g, "''") + "'"
}

function makeZipWithCompressArchive() {
  const ps = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory(${psQuote(outDir)}, ${psQuote(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
  ].join(' ')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    stdio: 'inherit',
  })
  if (r.status !== 0) throw new Error(`powershell 退出码 ${r.status}`)
}

function makeZipWithTar() {
  const r = spawnSync('tar', ['-a', '-c', '-f', zipPath, '-C', releaseRoot, 'ACMUSIC-DesktopLyric'], {
    stdio: 'inherit',
  })
  if (r.status !== 0) throw new Error(`tar 退出码 ${r.status}`)
}

function makeZipWithZipCli() {
  const r = spawnSync('zip', ['-r', '-q', zipPath, 'ACMUSIC-DesktopLyric'], {
    cwd: releaseRoot,
    stdio: 'inherit',
  })
  if (r.status !== 0) throw new Error(`zip 退出码 ${r.status}`)
}

const zipCandidates =
  process.platform === 'win32'
    ? [makeZipWithCompressArchive, makeZipWithTar]
    : [makeZipWithZipCli, makeZipWithTar]

let zipped = false
for (const makeZip of zipCandidates) {
  try {
    fs.rmSync(zipPath, { force: true })
    makeZip()
  } catch (e) {
    console.warn(`[package] ${makeZip.name} 失败：${e.message}`)
    continue
  }
  const bad = validZip(zipPath)
  if (!bad) {
    zipped = true
    break
  }
  console.warn(`[package] ${makeZip.name} 产物校验失败：${bad}`)
  fs.rmSync(zipPath, { force: true })
}

if (!zipped) {
  fail('zip 生成失败（Compress-Archive / tar 都不可用，或产物为空）——Release 需要真实 zip，不能带空文件发布')
}

/* ------------------------------------------------------------------ 6. 汇报 */

console.log(`\n[package] 完成 → ${path.relative(process.cwd(), outDir) || outDir}`)
console.log(`[package]   ${asarUsed ? 'app.asar' : 'resources/app 目录'} · 语言包 ${KEEP_LOCALES.join('/')}`)
console.log(`[package]   文件夹 ${dirMB(outDir)} MB`)
if (zipped) console.log(`[package]   zip    ${mb(fs.statSync(zipPath).size)} MB → ${path.basename(zipPath)}`)
console.log('[package] 双击「ACMUSIC桌面歌词.exe」运行；目标机器不需要装 Node')

// .agents 这类 agent 工作区目录下，打包产物双击会静默不启动（同 exe 复制到桌面就正常，
// 进程在 Chromium 初始化前就退出了，连日志都没有）。提醒一下，别在这上面浪费时间。
if (/[\\/]\.agents[\\/]/i.test(outDir)) {
  console.log('')
  console.log('[package] ⚠ 产物在 agent 工作区（.agents）里，双击可能直接闪退且没有任何提示。')
  console.log('[package]   复制到工作区外再运行，例如：')
  console.log(`[package]   robocopy "${outDir}" "%USERPROFILE%\\Desktop\\ACMUSIC桌面歌词" /E`)
}
console.log('')
