import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * 打 Inno Setup 安装器（在 npm run package 之后跑）
 *
 *   npm run installer
 *   → release/ACMUSIC-DesktopLyric-Setup.exe
 *
 * 找不到 ISCC（Inno Setup 6）时直接退出 1：
 *   - 本地：装 Inno Setup 6，或设 ISCC_PATH；
 *   - CI：choco install innosetup --no-progress -y
 */
const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
const version = String(pkg.version || '')
const releaseDir = path.join(appDir, 'release')
const srcDir = path.join(releaseDir, 'ACMUSIC-DesktopLyric')
const setupPath = path.join(releaseDir, 'ACMUSIC-DesktopLyric-Setup.exe')

function fail(msg) {
  console.error('\n[installer] ' + msg + '\n')
  process.exit(1)
}

if (!/^\d+\.\d+\.\d+$/.test(version)) fail('package.json 的 version 不是 x.y.z：' + version)
if (!fs.existsSync(path.join(srcDir, 'ACMUSIC桌面歌词.exe'))) {
  fail('找不到 release/ACMUSIC-DesktopLyric，先跑 npm run package')
}

const candidates = [
  process.env.ISCC_PATH,
  // winget 未提权安装时落在用户目录（Inno 6.7 实测路径）
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe')
    : '',
  'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
  'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
].filter(Boolean)

function findIscc() {
  for (const p of candidates) if (fs.existsSync(p)) return p
  // 最后兜底：PATH 里有 ISCC（官方安装器会加，winget 用户安装不一定）
  const probe = spawnSync('where.exe', ['ISCC.exe'], { encoding: 'utf8' })
  if (probe.status === 0) {
    const first = String(probe.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean)
    if (first && fs.existsSync(first)) return first
  }
  return ''
}

const iscc = findIscc()
if (!iscc) {
  fail('找不到 ISCC.exe（Inno Setup 6）。本地装 Inno Setup 6（winget 可能装到 %LOCALAPPDATA%\\Programs\\Inno Setup 6）或设 ISCC_PATH；CI 用 choco install innosetup')
}

fs.mkdirSync(releaseDir, { recursive: true })
console.log('[installer] ISCC ' + version)
const r = spawnSync(iscc, [
  '/Qp',
  `/DMyVersion=${version}`,
  path.join(appDir, 'installer', 'ACMusicDesktopLyric.iss'),
], { stdio: 'inherit' })
if (r.error) fail('启动 ISCC 失败：' + r.error.message)
if (r.status !== 0) fail('ISCC 退出码 ' + r.status)

if (!fs.existsSync(setupPath)) fail('没有生成 ' + path.basename(setupPath))
const size = fs.statSync(setupPath).size
if (!size) fail('安装器是 0 字节')
const fd = fs.openSync(setupPath, 'r')
const head = Buffer.alloc(2)
fs.readSync(fd, head, 0, 2, 0)
fs.closeSync(fd)
if (head.toString('ascii') !== 'MZ') fail('产物不是可执行文件（缺 MZ 头）')

console.log(`[installer] ${path.basename(setupPath)}  ${(size / 1024 / 1024).toFixed(1)} MB`)
