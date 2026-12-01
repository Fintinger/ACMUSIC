'use strict'
/**
 * updater.js 里纯逻辑的自检（不启动 Electron）：
 *   npm run test:updater
 *
 * 覆盖：版本解析/比较、release 过滤（主站 tag、draft、prerelease、缺安装器）、
 * SHA256SUMS 解析、下载地址白名单。
 */
import assert from 'node:assert'
import updater from '../updater.js'

const { parseVersion, cmpVersion, pickRelease, expectedHash, allowedUrl } = updater._internal

assert.deepStrictEqual(parseVersion('0.2.0'), [0, 2, 0])
assert.deepStrictEqual(parseVersion('v1.10.3'), [1, 10, 3])
assert.strictEqual(parseVersion('x'), null)

assert.ok(cmpVersion([0, 2, 0], [0, 1, 9]) > 0)
assert.strictEqual(cmpVersion([0, 2, 0], [0, 2, 0]), 0)
assert.ok(cmpVersion([1, 0, 0], [0, 99, 99]) > 0)

function mk(tag, extra) {
  return Object.assign({
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: 'notes',
    published_at: '2026-12-01T00:00:00Z',
    assets: [{
      name: 'ACMUSIC-DesktopLyric-Setup.exe',
      size: 10,
      browser_download_url: 'https://github.com/x/y/releases/download/t/ACMUSIC-DesktopLyric-Setup.exe',
      digest: '',
    }],
  }, extra || {})
}

const releases = [
  mk('v1.11.1'),                                    // 主站 tag：必须忽略
  mk('desktop-lyric-v0.1.0'),                       // 不比当前新
  mk('desktop-lyric-v0.3.0', { draft: true }),      // draft：忽略
  mk('desktop-lyric-v0.4.0', { prerelease: true }), // prerelease：忽略
  mk('desktop-lyric-v0.2.0'),
  mk('desktop-lyric-v0.2.0', { assets: [{ name: 'README', browser_download_url: 'https://github.com/x' }] }),
]

const latest = pickRelease(releases, '0.1.0')
assert.strictEqual(latest.versionText, '0.2.0')
assert.strictEqual(latest.tag, 'desktop-lyric-v0.2.0')
assert.ok(latest.releaseUrl.endsWith('/desktop-lyric-v0.2.0'))
assert.strictEqual(pickRelease(releases, '0.2.0'), null)

// 只有绿色包的版本也要能被识别（setup=null，界面降级成「打开发布页」）
const zipOnly = pickRelease([mk('desktop-lyric-v0.5.0', { assets: [] })], '0.2.0')
assert.strictEqual(zipOnly.versionText, '0.5.0')
assert.strictEqual(zipOnly.setup, null)

// 增量更新资产：app.asar + meta 能被 pickRelease 识别
const appInfo = pickRelease([mk('desktop-lyric-v0.5.1', {
  assets: [
    { name: 'ACMUSIC-DesktopLyric-Setup.exe', size: 10, browser_download_url: 'https://github.com/x/y/releases/download/t/ACMUSIC-DesktopLyric-Setup.exe' },
    { name: 'ACMUSIC-DesktopLyric-app.asar', size: 123, browser_download_url: 'https://github.com/x/y/releases/download/t/ACMUSIC-DesktopLyric-app.asar' },
    { name: 'ACMUSIC-DesktopLyric-app.json', size: 45, browser_download_url: 'https://github.com/x/y/releases/download/t/ACMUSIC-DesktopLyric-app.json' },
  ],
})], '0.2.0')
assert.strictEqual(appInfo.versionText, '0.5.1')
assert.strictEqual(appInfo.app.size, 123)
assert.ok(appInfo.appMeta.url.endsWith('/ACMUSIC-DesktopLyric-app.json'))

const hash = 'a'.repeat(64)
assert.strictEqual(
  expectedHash('junk\n' + hash + '  ACMUSIC-DesktopLyric-Setup.exe\n', 'ACMUSIC-DesktopLyric-Setup.exe'),
  hash
)
assert.strictEqual(expectedHash('deadbeef  other.exe\n', 'ACMUSIC-DesktopLyric-Setup.exe'), '')

assert.ok(allowedUrl('https://github.com/Fintinger/ACMUSIC/releases/download/x/y.exe'))
assert.ok(allowedUrl('https://release-assets.githubusercontent.com/a/b'))
assert.ok(allowedUrl('http://127.0.0.1:3722/assets/ACMUSIC-DesktopLyric-Setup.exe'))
assert.ok(!allowedUrl('http://evil.example.com/a.exe'))
assert.ok(!allowedUrl('https://evil.example.com/a.exe'))
assert.ok(!allowedUrl('file:///C:/setup.exe'))

console.log('[test] updater 核心逻辑通过')
