import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * 本地假的 Releases API，只用于验证自动更新流程（不会被打进应用）。
 *
 *   node scripts/mock-release-server.mjs --version 0.3.0 \
 *        --setup release/ACMUSIC-DesktopLyric-Setup.exe --port 3722
 *
 * 可选 --bad-hash：故意下发错误的 SHA-256，用来验证「校验失败、拒绝安装」。
 *
 * 另开终端：
 *   $env:ACDL_RELEASES_URL = "http://127.0.0.1:3722/releases"
 *   npm start
 *
 * 桌面端会把它当成「GitHub 上有 0.3.0」：
 *   - 检查 → 托盘气泡 / 托盘菜单 / 设置·关于
 *   - 下载 → 从本服务拿 Setup.exe，并校验 SHA256SUMS.txt
 *   - 安装 → 静默跑本地的安装器（会真的覆盖安装，建议先装 0.1.0/0.2.0）
 */
const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const version = arg('version', '9.9.9')
const setupFile = path.resolve(arg('setup', path.join('release', 'ACMUSIC-DesktopLyric-Setup.exe')))
const port = Number(arg('port', '3722'))
const badHash = args.indexOf('--bad-hash') >= 0

if (!fs.existsSync(setupFile)) {
  console.error('[mock] 找不到安装包：' + setupFile)
  console.error('[mock] 先本地 npm run package && npm run installer（或把 --setup 指到已有安装器）')
  process.exit(1)
}

const setupBuf = fs.readFileSync(setupFile)
const realSha = crypto.createHash('sha256').update(setupBuf).digest('hex')
// --bad-hash 时故意给错，用来验证下载后的校验分支
const sha = badHash ? '0'.repeat(64) : realSha
const sums = `${sha}  ACMUSIC-DesktopLyric-Setup.exe\n`
const base = `http://127.0.0.1:${port}`
const notes = `## ${version}\n\n### 新增\n\n- 这是 mock 服务器返回的更新日志，用于验证「关于」页展示\n- 下载与校验走的也是本地假附件\n`
const releases = [{
  tag_name: `desktop-lyric-v${version}`,
  name: `desktop-lyric-v${version}`,
  draft: false,
  prerelease: false,
  body: notes,
  published_at: new Date().toISOString(),
  assets: [
    {
      name: 'ACMUSIC-DesktopLyric-Setup.exe',
      size: setupBuf.length,
      browser_download_url: `${base}/assets/ACMUSIC-DesktopLyric-Setup.exe`,
      digest: `sha256:${sha}`,
    },
    {
      name: 'SHA256SUMS.txt',
      size: sums.length,
      browser_download_url: `${base}/assets/SHA256SUMS.txt`,
      digest: '',
    },
  ],
}]

http.createServer((req, res) => {
  if (req.url.indexOf('/releases') === 0) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(releases))
    return
  }
  if (req.url === '/assets/ACMUSIC-DesktopLyric-Setup.exe') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': setupBuf.length,
    })
    res.end(setupBuf)
    return
  }
  if (req.url === '/assets/SHA256SUMS.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(sums)
    return
  }
  res.writeHead(404)
  res.end('not found')
}).listen(port, '127.0.0.1', () => {
  console.log(`[mock] http://127.0.0.1:${port}/releases  (v${version})`)
  console.log('[mock] 启动应用时设置：ACDL_RELEASES_URL=' + base + '/releases')
})
