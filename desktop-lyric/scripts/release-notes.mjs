import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

/**
 * 发布辅助（在 npm run package && npm run installer 之后跑）
 *
 * 1. 从 desktop-lyric/CHANGELOG.md 抽出当前版本段落，拼上 RELEASE_TEMPLATE.md
 *    → desktop-lyric/release-notes.md（CI 用 body_path 挂到 Release）
 * 2. 给 release/ 里的 zip 和 Setup.exe 生成 SHA256SUMS.txt（更新器校验用）
 *
 * 任何一步缺东西都 exit 1，不允许「空附件 + 空日志」发出去。
 */
const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
const version = String(pkg.version || '')
const changelogPath = path.join(appDir, 'CHANGELOG.md')
const templatePath = path.join(appDir, 'RELEASE_TEMPLATE.md')

function fail(msg) {
  console.error('\n[notes] ' + msg + '\n')
  process.exit(1)
}

if (!fs.existsSync(changelogPath)) fail('缺少 desktop-lyric/CHANGELOG.md')
if (!fs.existsSync(templatePath)) fail('缺少 desktop-lyric/RELEASE_TEMPLATE.md')

const changelog = fs.readFileSync(changelogPath, 'utf8').replace(/^\uFEFF/, '')
const headingRe = new RegExp(`^##\\s+${version.replace(/\./g, '\\.')}\\b.*$`, 'm')
const m = headingRe.exec(changelog)
if (!m) fail(`CHANGELOG.md 里没有 ${version} 的段落（发版前先补 ## ${version} — YYYY-MM-DD）`)

const rest = changelog.slice(m.index)
const next = /\n##\s+/.exec(rest.slice(1))
const section = (next ? rest.slice(0, next.index + 1) : rest).trim()

const template = fs.readFileSync(templatePath, 'utf8').replace(/^\uFEFF/, '').trim()
const notes = `# ACMUSIC 桌面歌词 v${version}\n\n${section}\n\n---\n\n${template}\n`
fs.writeFileSync(path.join(appDir, 'release-notes.md'), notes)

// 增量更新产物：把 app.asar 单独拷出来，并记录它兼容的 Electron 版本。
// updater 只有在运行时 Electron 版本一致时才走增量，否则回落完整 Setup。
const appAsarName = 'ACMUSIC-DesktopLyric-app.asar'
const appMetaName = 'ACMUSIC-DesktopLyric-app.json'
const appAsarSrc = path.join(appDir, 'release', 'ACMUSIC-DesktopLyric', 'resources', 'app.asar')
if (!fs.existsSync(appAsarSrc)) fail('缺少 release/ACMUSIC-DesktopLyric/resources/app.asar（先跑 package）')
const appAsarPath = path.join(appDir, 'release', appAsarName)
fs.copyFileSync(appAsarSrc, appAsarPath)
if (!fs.statSync(appAsarPath).size) fail('增量 app.asar 是 0 字节')

const electronPkgPath = path.join(appDir, 'node_modules', 'electron', 'package.json')
if (!fs.existsSync(electronPkgPath)) fail('缺少 node_modules/electron/package.json')
const electronVersion = String(JSON.parse(fs.readFileSync(electronPkgPath, 'utf8')).version || '')
if (!/^\d+\.\d+\.\d+/.test(electronVersion)) fail('拿不到 Electron 版本')
const appHash = crypto.createHash('sha256').update(fs.readFileSync(appAsarPath)).digest('hex')
const appMeta = {
  version,
  electron: electronVersion,
  asar: appAsarName,
  sha256: appHash,
  size: fs.statSync(appAsarPath).size,
}
fs.writeFileSync(path.join(appDir, 'release', appMetaName), JSON.stringify(appMeta, null, 2) + '\n')

// SHA-256 清单：zip 是网页下载口，Setup.exe 是自动更新口，app.asar 是增量更新口
const files = ['ACMUSIC-DesktopLyric.zip', 'ACMUSIC-DesktopLyric-Setup.exe', appAsarName]
const lines = []
for (const name of files) {
  const p = path.join(appDir, 'release', name)
  if (!fs.existsSync(p)) fail('缺少 release/' + name + '（先跑 package 和 installer）')
  const stat = fs.statSync(p)
  if (!stat.size) fail('release/' + name + ' 是 0 字节')
  const hash = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
  lines.push(`${hash}  ${name}`)
}
fs.writeFileSync(path.join(appDir, 'release', 'SHA256SUMS.txt'), lines.join('\n') + '\n')

console.log('[notes] release-notes.md')
console.log(`[notes] release/${appAsarName}（${(appMeta.size / 1024).toFixed(0)} KB，Electron ${electronVersion}）`)
console.log('[notes] release/SHA256SUMS.txt')
