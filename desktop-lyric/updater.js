'use strict'
/**
 * 自动更新（桌面歌词专用）
 *
 * 链路：GitHub Releases（只认 desktop-lyric-v*）→ 找比当前版本新的 release
 *      → 下载 ACMUSIC-DesktopLyric-Setup.exe → SHA-256 校验
 *      → 静默安装 → Inno Setup 的 [Run] 自动拉起新版本。
 *
 * 为什么不引 electron-updater / electron-builder：
 *   本项目打包是自建的（scripts/package-win.mjs），没有 latest.yml 产线；
 *   更新逻辑拢共三百行，自己写不用多一套工具链，也不会和现有 zip 产线打架。
 *
 * 本文件不 require('electron')：版本号、安装判定都由调用方传入/环境决定，
 * 这样 scripts/test-updater.mjs 可以纯 node 跑核心逻辑。
 */
const https = require('https')
const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')

const REPO = process.env.ACDL_UPDATE_REPO || 'Fintinger/ACMUSIC'
// 测试时可用 ACDL_RELEASES_URL 指向 scripts/mock-release-server.mjs
const RELEASES_URL = process.env.ACDL_RELEASES_URL ||
  `https://api.github.com/repos/${REPO}/releases?per_page=20`
const TAG_RE = /^desktop-lyric-v(\d+)\.(\d+)\.(\d+)$/
const SETUP_NAME = 'ACMUSIC-DesktopLyric-Setup.exe'
const APP_ASAR_NAME = 'ACMUSIC-DesktopLyric-app.asar'
const APP_META_NAME = 'ACMUSIC-DesktopLyric-app.json'
const SUMS_NAME = 'SHA256SUMS.txt'
const UA = 'acmusic-desktop-lyric-updater'
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const REQUEST_TIMEOUT = 12 * 1000

/** 只允许这些 HTTPS 主机，防止 API 响应被篡改后把安装器指向任意域名 */
const HTTPS_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

/* ------------------------------------------------------------------ 纯函数 */

function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text || '').trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** 数值三段比较：<0 / 0 / >0 */
function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

function isLocalHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

/** 只放行 GitHub 系 HTTPS 与本机 HTTP（mock 测试用） */
function allowedUrl(raw) {
  let u
  try { u = new URL(String(raw)) } catch (e) { return false }
  if (u.protocol === 'https:') return HTTPS_HOSTS.has(u.hostname)
  return u.protocol === 'http:' && isLocalHost(u.hostname)
}

/** 从 SHA256SUMS.txt 里取指定文件的哈希；格式：<64 hex>  <文件名> */
function expectedHash(text, fileName) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+(.+)$/i.exec(line.trim())
    if (m && m[2].trim() === fileName) return m[1].toLowerCase()
  }
  return ''
}

/**
 * 从 releases 列表里挑「比当前版本新的最高版本」。
 * 只认 desktop-lyric-vX.Y.Z、非 draft/非 prerelease、且带安装器附件的 release。
 */
function pickRelease(releases, currentVersion) {
  const current = parseVersion(currentVersion) || [0, 0, 0]
  let best = null
  for (const r of releases || []) {
    if (!r || r.draft || r.prerelease) continue
    const m = TAG_RE.exec(String(r.tag_name || ''))
    if (!m) continue
    const v = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (cmpVersion(v, current) <= 0) continue
    if (best && cmpVersion(v, best.version) <= 0) continue
    const assets = Array.isArray(r.assets) ? r.assets : []
    const setup = assets.find((a) => a && a.name === SETUP_NAME && a.browser_download_url)
    const sums = assets.find((a) => a && a.name === SUMS_NAME && a.browser_download_url)
    const appAsar = assets.find((a) => a && a.name === APP_ASAR_NAME && a.browser_download_url)
    const appMeta = assets.find((a) => a && a.name === APP_META_NAME && a.browser_download_url)
    best = {
      version: v,
      versionText: `${v[0]}.${v[1]}.${v[2]}`,
      tag: r.tag_name,
      notes: String(r.body || ''),
      publishedAt: r.published_at || '',
      releaseUrl: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(r.tag_name)}`,
      // 理论上每个版本都有安装器；万一只有绿色包，setup 为 null，桌面端降级为「打开发布页」
      setup: setup ? {
        url: setup.browser_download_url,
        size: Number(setup.size) || 0,
        // GitHub 新版会给 assets[].digest（sha256:...），没有 SUMS 时兜底
        digest: String(setup.digest || ''),
      } : null,
      // 增量更新只替换 resources/app.asar；meta 里带 Electron 版本，运行时不一致就回落完整包
      app: appAsar ? {
        url: appAsar.browser_download_url,
        size: Number(appAsar.size) || 0,
        digest: String(appAsar.digest || ''),
      } : null,
      appMeta: appMeta ? { url: appMeta.browser_download_url } : null,
      sums: sums ? { url: sums.browser_download_url } : null,
    }
  }
  return best
}

/* ------------------------------------------------------------------ HTTP */

function httpGet(url, { headers = {}, timeout = REQUEST_TIMEOUT, maxRedirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    if (!allowedUrl(url)) { reject(new Error('blocked-url')); return }
    let redirects = 0
    const go = (target) => {
      let u
      try { u = new URL(target) } catch (e) { reject(new Error('bad-url')); return }
      const mod = u.protocol === 'https:' ? https : http
      const req = mod.get(u, { headers: { 'User-Agent': UA, ...headers } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          if (++redirects > maxRedirects) { reject(new Error('too-many-redirects')); return }
          go(new URL(res.headers.location, u).toString())
          return
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }))
        res.on('error', reject)
      })
      req.on('error', reject)
      req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
    }
    go(url)
  })
}

/** 流式下载到文件，顺便算 sha256；返回 { sha256, size } */
function downloadToFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    if (!allowedUrl(url)) { reject(new Error('blocked-url')); return }
    const hash = crypto.createHash('sha256')
    let redirects = 0
    const go = (target) => {
      let u
      try { u = new URL(target) } catch (e) { reject(new Error('bad-url')); return }
      const mod = u.protocol === 'https:' ? https : http
      const req = mod.get(u, { headers: { 'User-Agent': UA } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          if (++redirects > 5) { reject(new Error('too-many-redirects')); return }
          go(new URL(res.headers.location, u).toString())
          return
        }
        if (res.statusCode !== 200) { res.resume(); reject(new Error('http-' + res.statusCode)); return }
        const total = Number(res.headers['content-length']) || 0
        let received = 0
        const out = fs.createWriteStream(dest)
        res.on('data', (chunk) => {
          hash.update(chunk)
          received += chunk.length
          if (onProgress) onProgress(received, total)
        })
        res.pipe(out)
        out.on('finish', () => out.close(() => resolve({ sha256: hash.digest('hex'), size: received })))
        out.on('error', reject)
        res.on('error', reject)
      })
      req.on('error', reject)
      // 安装包 ~100MB，给低带宽留足时间，但别无限挂着
      req.setTimeout(60 * 1000, () => req.destroy(new Error('timeout')))
    }
    go(url)
  })
}

function humanError(e, manual) {
  const msg = String((e && e.message) || e || '')
  if (msg === 'blocked-url') return '更新地址不受信任'
  if (msg === 'too-many-redirects') return '重定向异常'
  if (msg === 'timeout') return '网络超时'
  if (msg === 'http-403' || msg === 'http-429' || msg === 'github-rate-limit') return 'GitHub 接口限流，稍后再试'
  if (msg === 'checksum') return '安装包校验失败，已删除'
  if (msg === 'empty-download') return '下载为空'
  if (msg === 'not-installed') return '绿色版不支持自动安装'
  if (msg === 'unsupported') return '当前系统不支持自动更新'
  if (msg.indexOf('http-') === 0) return '下载失败（' + msg.slice(5) + '）'
  if (manual) return '检查失败：网络不可达'
  return '网络不可达'
}

/* ------------------------------------------------------------------ 更新器 */

function createUpdater(opts = {}) {
  const currentVersion = opts.currentVersion || '0.0.0'
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const runtimeVersion = String(opts.runtimeVersion || process.versions.electron || '')
  const resourcesPath = opts.resourcesPath || path.join(path.dirname(process.execPath), 'resources')
  const execPath = opts.execPath || process.execPath
  const state = {
    status: 'idle',        // idle | checking | uptodate | available | downloading | ready | installing | error
    currentVersion,
    latest: null,          // pickRelease() 的结果
    progress: null,        // { received, total, percent }
    error: '',
    checkedAt: 0,
    setupPath: '',         // 下载完成的安装器路径
    appPath: '',           // 下载完成的 app.asar 路径
    appSha: '',
    updateMode: '',        // '' | app | full
    portable: true,
    supported: process.platform === 'win32',
  }
  let timer = null
  let etag = ''
  let notified = ''

  function snapshot() {
    state.portable = !isInstalled()
    return JSON.parse(JSON.stringify(state))
  }

  function emit() {
    if (typeof opts.onState !== 'function') return
    try { opts.onState(snapshot()) } catch (e) { log('update state cb', (e && e.message) || String(e)) }
  }

  function isInstalled() {
    // Inno Setup 默认在安装目录留 unins000.exe；没有 → 绿色版/开发模式
    try { return fs.existsSync(path.join(path.dirname(process.execPath), 'unins000.exe')) } catch (e) { return false }
  }

  async function check(manual) {
    if (['checking', 'downloading', 'installing'].indexOf(state.status) >= 0) return snapshot()
    state.error = ''
    state.status = 'checking'
    emit()
    try {
      const headers = {}
      // 手动检查不走 ETag：用户点「检查更新」就该拿一次完整列表，不能被 304 缓存糊弄
      if (etag && !manual) headers['If-None-Match'] = etag
      const res = await httpGet(RELEASES_URL, { headers })
      state.checkedAt = Date.now()
      if (res.status === 304) {
        // 304 只代表列表没变，不代表没有新版本；沿用上次识别到的 latest
        state.status = state.latest ? 'available' : 'uptodate'
        emit()
        return snapshot()
      }
      if (res.status === 403 || res.status === 429) throw new Error('github-rate-limit')
      if (res.status === 404) throw new Error('github-404')
      if (res.status !== 200) throw new Error('github-' + res.status)
      etag = res.headers.etag || ''
      let releases
      try { releases = JSON.parse(res.body.toString('utf8')) } catch (e) { throw new Error('bad-json') }
      const latest = pickRelease(Array.isArray(releases) ? releases : [], currentVersion)
      if (latest) {
        if (!state.latest || state.latest.versionText !== latest.versionText) {
          state.latest = latest
          state.setupPath = ''
          state.appPath = ''
          state.appSha = ''
          state.updateMode = ''
        } else {
          state.latest = latest
        }
        state.status = 'available'
        emit()
        // 每个版本只提醒一次；由调用方决定气泡/托盘
        if (notified !== latest.versionText) {
          notified = latest.versionText
          if (typeof opts.onAvailable === 'function') {
            try { opts.onAvailable(latest) } catch (e) { log('update available cb', (e && e.message) || String(e)) }
          }
        }
      } else {
        state.latest = null
        state.status = 'uptodate'
        emit()
      }
    } catch (e) {
      state.status = 'error'
      state.error = humanError(e, !!manual)
      log('update check failed', (e && e.message) || String(e))
      emit()
    }
    return snapshot()
  }

  async function download() {
    if (state.status === 'downloading') return snapshot()
    if (!state.latest) return { ...snapshot(), error: '没有可用更新' }
    if (!state.supported) { state.status = 'error'; state.error = humanError(new Error('unsupported'), true); emit(); return snapshot() }
    if (!isInstalled()) { state.status = 'error'; state.error = humanError(new Error('not-installed'), true); emit(); return snapshot() }
    const latest = state.latest
    if (!latest.setup && !latest.app) { state.status = 'error'; state.error = '该版本没有安装包'; emit(); return snapshot() }

    state.error = ''
    state.status = 'downloading'
    state.progress = { received: 0, total: 0, percent: 0 }
    state.setupPath = ''
    state.appPath = ''
    state.appSha = ''
    state.updateMode = ''
    emit()

    let lastProgressAt = 0
    const onProgress = (received, total, fallbackSize) => {
      // app.asar 只有 0.5MB，进度事件很少；完整包按 150ms 节流
      const size = total || fallbackSize || 0
      const now = Date.now()
      if (now - lastProgressAt < 150 && received < size) return
      lastProgressAt = now
      state.progress = {
        received,
        total: size,
        percent: size ? Math.min(100, Math.round((received * 100) / size)) : 0,
      }
      emit()
    }

    // 先拿一次 SHA-256 清单，增量包和完整包共用
    let sumsText = ''
    if (latest.sums) {
      try {
        const sumsRes = await httpGet(latest.sums.url)
        if (sumsRes.status === 200) sumsText = sumsRes.body.toString('utf8')
      } catch (e) { log('update sums fetch failed', (e && e.message) || String(e)) }
    }

    // 1) 优先 app.asar 增量：只替换 resources/app.asar，约 0.5MB
    if (latest.app && latest.appMeta) {
      let appDest = ''
      try {
        const metaRes = await httpGet(latest.appMeta.url)
        if (metaRes.status !== 200) throw new Error('app-meta-http-' + metaRes.status)
        let meta
        try { meta = JSON.parse(metaRes.body.toString('utf8')) } catch (e) { throw new Error('app-meta-json') }
        if (!meta || String(meta.version || '') !== latest.versionText) throw new Error('app-version-mismatch')
        if (!runtimeVersion || String(meta.electron || '') !== runtimeVersion) throw new Error('app-runtime-mismatch')

        let expected = expectedHash(sumsText, APP_ASAR_NAME)
        if (!expected && /^[a-f0-9]{64}$/i.test(String(meta.sha256 || ''))) expected = String(meta.sha256).toLowerCase()
        if (!expected && /^sha256:([a-f0-9]{64})$/i.test(String(latest.app.digest || ''))) {
          expected = /^sha256:([a-f0-9]{64})$/i.exec(latest.app.digest)[1].toLowerCase()
        }
        if (!expected) throw new Error('app-hash-missing')

        appDest = path.join(os.tmpdir(), `acdl-app-${latest.versionText}.download`)
        state.updateMode = 'app'
        state.progress = { received: 0, total: Number(latest.app.size) || Number(meta.size) || 0, percent: 0 }
        emit()
        const got = await downloadToFile(latest.app.url, appDest, (received, total) => {
          onProgress(received, total, Number(latest.app.size) || Number(meta.size) || 0)
        })
        if (!got.size) throw new Error('empty-download')
        if (got.sha256.toLowerCase() !== expected) {
          try { fs.rmSync(appDest, { force: true }) } catch (e) { /* ignore */ }
          throw new Error('checksum')
        }
        state.appPath = appDest
        state.appSha = expected
        state.progress = { received: got.size, total: got.size, percent: 100 }
        state.status = 'ready'
        emit()
        return snapshot()
      } catch (e) {
        if (appDest) { try { fs.rmSync(appDest, { force: true }) } catch (_) { /* ignore */ } }
        state.updateMode = ''
        state.progress = { received: 0, total: 0, percent: 0 }
        log('app-only update skipped, fallback to Setup', (e && e.message) || String(e))
        emit()
      }
    }

    // 2) 增量不可用/失败时回落完整 Setup
    const setup = latest.setup
    if (!setup || !setup.url) {
      state.status = 'error'
      state.error = '该版本没有安装包'
      state.progress = null
      emit()
      return snapshot()
    }
    state.updateMode = 'full'
    state.progress = { received: 0, total: setup.size || 0, percent: 0 }
    emit()

    const dest = path.join(os.tmpdir(), `${SETUP_NAME.replace(/\.exe$/, '')}-${latest.versionText}.exe`)
    try {
      let expected = expectedHash(sumsText, SETUP_NAME)
      if (!expected) {
        const m = /^sha256:([a-f0-9]{64})$/i.exec(String(setup.digest || ''))
        if (m) expected = m[1].toLowerCase()
      }

      const got = await downloadToFile(setup.url, dest, (received, total) => {
        onProgress(received, total, setup.size)
      })
      if (!got.size) throw new Error('empty-download')
      if (expected && got.sha256.toLowerCase() !== expected) {
        try { fs.rmSync(dest, { force: true }) } catch (e) { /* ignore */ }
        throw new Error('checksum')
      }
      state.setupPath = dest
      state.progress = { received: got.size, total: got.size, percent: 100 }
      state.status = 'ready'
      emit()
    } catch (e) {
      try { fs.rmSync(dest, { force: true }) } catch (_) { /* ignore */ }
      state.status = 'error'
      state.error = humanError(e, true)
      state.progress = null
      log('update download failed', (e && e.message) || String(e))
      emit()
    }
    return snapshot()
  }

  function installAppUpdate() {
    const target = path.join(resourcesPath, 'app.asar')
    if (!fs.existsSync(target)) {
      state.status = 'error'
      state.error = '找不到 app.asar，请用完整安装包更新'
      emit()
      return { ok: false, error: 'missing-target' }
    }

    // 应用退出后才能替换 resources/app.asar。直接 spawn 的 PowerShell 会被
    // Electron 的 Windows Job 一起清理，所以交给 WMI 在 Job 外创建 helper。
    const ps = `param([string]$Config)
$cfg = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
$WaitPid = [int]$cfg.waitPid
$Target = [string]$cfg.target
$NewFile = [string]$cfg.newFile
$ExpectedHash = [string]$cfg.expectedHash
$ExePath = [string]$cfg.exePath
$marker = $Target + '.update.log'
Add-Content -LiteralPath $marker -Value ('start ' + (Get-Date -Format o) + ' pid=' + $WaitPid) -ErrorAction SilentlyContinue
$ErrorActionPreference = 'SilentlyContinue'
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) {
  Start-Sleep -Milliseconds 300
}
Start-Sleep -Milliseconds 600
$backup = $Target + '.bak'
try {
  if (Test-Path -LiteralPath $Target) { Copy-Item -LiteralPath $Target -Destination $backup -Force }
  Copy-Item -LiteralPath $NewFile -Destination $Target -Force
  if ($ExpectedHash) {
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Target).Hash.ToLower()
    if ($actual -ne $ExpectedHash.ToLower()) { throw 'hash mismatch' }
  }
} catch {
  if (Test-Path -LiteralPath $backup) { Copy-Item -LiteralPath $backup -Destination $Target -Force }
}
Remove-Item -LiteralPath $NewFile -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $Config -Force -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath $ExePath) {
  Start-Process -FilePath $ExePath -WorkingDirectory (Split-Path -Parent $ExePath)
}
Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
`
    const stamp = Date.now()
    const scriptPath = path.join(os.tmpdir(), `acdl-apply-${stamp}.ps1`)
    const configPath = path.join(os.tmpdir(), `acdl-apply-${stamp}.json`)
    const vbsPath = path.join(os.tmpdir(), `acdl-apply-${stamp}.vbs`)
    const markerPath = target + '.update.log'
    try {
      fs.writeFileSync(scriptPath, ps, 'utf8')
      fs.writeFileSync(configPath, JSON.stringify({
        waitPid: process.pid,
        target,
        newFile: state.appPath,
        expectedHash: state.appSha || '',
        exePath: execPath,
      }), 'utf8')
      const vbs = [
        'Set sh = CreateObject("WScript.Shell")',
        `sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""${scriptPath}"" -Config ""${configPath}""", 0, False`,
      ].join('\r\n')
      fs.writeFileSync(vbsPath, vbs, 'ascii')
      try { fs.rmSync(markerPath, { force: true }) } catch (e) { /* ignore */ }
    } catch (e) {
      state.status = 'error'
      state.error = '无法写入更新脚本'
      emit()
      return { ok: false, error: 'script' }
    }

    state.status = 'installing'
    emit()
    let child
    try {
      // 通过 Explorer 执行 VBS：Explorer 已在独立进程里，helper 不会被 Electron 的 Job 清掉。
      // VBS 再以隐藏窗口启动 PowerShell，helper 写 marker 后等本进程退出再替换 app.asar。
      child = spawn('explorer.exe', [vbsPath], { detached: true, stdio: 'ignore' })
    } catch (e) {
      state.status = 'error'
      state.error = '无法启动更新脚本'
      log('app-only install spawn failed', (e && e.message) || String(e))
      emit()
      return { ok: false, error: 'spawn' }
    }
    child.unref()

    let settled = false
    let poll = null
    const finish = (ok, message) => {
      if (settled) return
      settled = true
      if (poll) clearInterval(poll)
      if (!ok) {
        state.status = 'error'
        state.error = message || '无法启动更新 helper'
        emit()
        log('app-only install failed', state.error)
        return
      }
      // helper 已经启动并在等 PID；现在安排主进程退出。
      if (typeof opts.onBeforeInstall === 'function') {
        try { opts.onBeforeInstall(state.appPath) } catch (e) { log('before-install cb', (e && e.message) || String(e)) }
      }
    }
    const startedAt = Date.now()
    poll = setInterval(() => {
      if (fs.existsSync(markerPath)) {
        finish(true)
      } else if (Date.now() - startedAt > 6000) {
        finish(false, '无法启动更新 helper')
      }
    }, 200)
    child.on('error', (e) => {
      log('app-only install spawn failed', (e && e.message) || String(e))
      finish(false, '无法启动更新脚本')
    })
    return { ok: true }
  }

  function install() {
    const appMode = state.updateMode === 'app' && !!state.appPath
    const targetPath = appMode ? state.appPath : state.setupPath
    if (state.status !== 'ready' || !targetPath) return { ok: false, error: 'not-ready' }
    if (!isInstalled()) return { ok: false, error: 'not-installed' }
    if (!fs.existsSync(targetPath)) {
      state.status = 'error'
      state.error = '安装包已被删除，请重新下载'
      emit()
      return { ok: false, error: 'missing' }
    }
    if (appMode) return installAppUpdate()

    state.status = 'installing'
    emit()
    let child
    try {
      // 静默安装：不显示向导、不弹错误框、不自动重启（[Run] 会拉起新版本）
      child = spawn(state.setupPath, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS'], {
        detached: true,
        stdio: 'ignore',
      })
    } catch (e) {
      state.status = 'error'
      state.error = '无法启动安装程序'
      log('update install spawn failed', (e && e.message) || String(e))
      emit()
      return { ok: false, error: 'spawn' }
    }
    child.on('error', (e) => {
      state.status = 'error'
      state.error = '无法启动安装程序'
      log('update install spawn failed', (e && e.message) || String(e))
      emit()
    })
    child.unref()
    // 安装器已经拉起来了才收尾；spawn 失败时应用继续跑，状态回到 error
    if (typeof opts.onBeforeInstall === 'function') {
      try { opts.onBeforeInstall(state.setupPath) } catch (e) { log('before-install cb', (e && e.message) || String(e)) }
    }
    return { ok: true }
  }

  function start() {
    state.portable = !isInstalled()
    emit()
    setTimeout(() => check(false), Math.max(0, Number(opts.startupDelay) || 10 * 1000))
    timer = setInterval(() => check(false), CHECK_INTERVAL_MS)
    if (timer.unref) timer.unref()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  function isDue(ms) {
    return !state.checkedAt || Date.now() - state.checkedAt > (ms || CHECK_INTERVAL_MS)
  }

  return { check, download, install, start, stop, isDue, getState: snapshot }
}

module.exports = {
  createUpdater,
  // 供 scripts/test-updater.mjs 使用；也方便以后单人排查
  _internal: { parseVersion, cmpVersion, pickRelease, expectedHash, allowedUrl },
}
