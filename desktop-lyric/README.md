# ACMUSIC 桌面歌词 · 伴生小窗（研究分支）

网页端负责「有什么歌、唱到哪」，这个小进程负责「怎么浮在桌面上」。
网页仍然是播放器本体（登录态、队列、歌词解析都在网页里），这里只做窗口。

```
Chrome/Edge（music.archai.space）
        │  ws://127.0.0.1:3721   JSON
        ▼
desktop-lyric（Electron 主进程）
        │  IPC
        ▼
透明 / 无边框 / 置顶 / 可点透的歌词窗
```

## 效果

![桌面歌词浮在 ACMUSIC 网页之上](./preview.png)

> 上面这张是真实截图（本机 2560×1440 / 125% 缩放）：歌词窗叠在浏览器上，
> 背景是完全透过去的——除了字和它的一圈暗投影，没有窗口底色。

## 跑起来

```bash
cd desktop-lyric
npm install          # electron + ws
npm start            # 托盘出现「等待网页连接」
```

不想开网页也能看效果：

```bash
node demo-feed.mjs    # 另一个终端，推送《静夜思》演示歌词
```

网页端：进大播放器 → 「歌词 / 歌曲信息 / 相似歌曲 / 相似歌单」这一行最右边那个
显示器小图标。已登录并播放时即可看到歌词浮上来；没装本程序时点它只会提示一次，不影响播放。

## 窗口能力

| 能力 | 实现 |
|---|---|
| 透明 | `transparent: true` + `backgroundColor: '#00000000'`，页面 `html/body` 必须全透明 |
| 无边框 | `frame: false`，整块歌词区 `-webkit-app-region: drag` 拖动 |
| 置顶 | `setAlwaysOnTop(true, 'screen-saver')` **+ 每 1s 重设一次**（Windows 上 topmost 之间仍然比谁更后，别的 topmost 窗口/无边框全屏会压上来） |
| 不占任务栏 | `skipTaskbar: true`（Alt+Tab 里仍会出现，要彻底隐藏得再加 `WS_EX_TOOLWINDOW`，本分支没做） |
| 鼠标穿透 | `setIgnoreMouseEvents(true, { forward: true })`，实测 exstyle 变成 `0x80028`（TOPMOST｜TRANSPARENT｜LAYERED），点击落到桌面 |
| 锁定开关 | 托盘菜单 / `Ctrl+Alt+L` / 悬浮工具栏的锁按钮 |
| 位置记忆 | `userData/settings.json`，换显示器后自动夹回可见区域 |
| 不抢焦点 | `showInactive()`，唤起歌词窗不会把你正在打字的窗口切走 |

## 协议（`ws://127.0.0.1:3721`）

网页 → 程序：

```jsonc
{ "type": "hello", "client": "web", "version": 1 }

{ "type": "track",
  "track": { "id": 123, "name": "晴天", "artists": "周杰伦", "album": "叶惠美",
             "cover": "https://...", "duration": 269 },
  "accent": "134, 133, 239" }        // CSS 变量 --theme-accent-rgb 的裸值

{ "type": "lyric",
  "lines": [
    { "t": 12.34, "text": "故事的小黄花", "tr": "…", "words": [[12.34, "故"], [12.84, "事"]] }
  ] }

{ "type": "position", "time": 12.34, "playing": true, "rate": 1 }
```

程序 → 网页（只有命令，播放器始终归网页管）：

```jsonc
{ "type": "command", "action": "playpause" | "next" | "prev" | "seek", "value": 42.0 }
{ "type": "ready", "overlay": true, "locked": false, "port": 3721 }
```

网页刚连上时，程序会把断线前最后一次 `track` / `lyric` / `position` 重放一遍，
避免「连上了但歌词要等下一首才出现」；渲染层重载/崩溃恢复后也会自动补一次。

## 网页端改了哪几处

| 文件 | 改动 |
|---|---|
| `src/utils/desktopLyric.js` | 新增，约 260 行：连接/重连、状态缓存、歌词瘦身、命令回调 |
| `src/components/musicPlayer/MusicPlayer.vue` | 歌词 tab 行末尾加开关按钮；歌词解析完顺手推一份；桌面窗的命令转给播放器 |
| `src/components/musicPlayer/PlayerCore.vue` | `timeNow` / `isPlay` 两个 watcher 各加一行，把进度推给伴生窗（播放器收起来时 `tUpdate` 不发，但桌面窗照样要跟） |
| `src/config/icon.js` | 新增 `desktopLyric` 图标 |

## 坑（都是这次踩出来的）

1. **透明窗上的 `rgba()` 文字投影会渲染成一圈白光**。同一个 `text-shadow: 0 2px 8px #000`
   是干净的，换成 `rgba(0,0,0,.9)` 就会出现明显亮边——透明窗口 + DWM 合成的老问题。
   所以本项目的投影一律用不透明颜色。
2. **进度插值必须放在渲染层**。网页 `timeupdate` 只有约 4Hz，直接拿它驱动逐字高亮会一跳一跳；
   渲染层用 rAF 自己往后推时间，网页断流 1.5s 后自动停在最后一帧。
3. **暂停时 `timeNow` 不再变化**，所以光在 `timeNow` watcher 里推送会导致暂停后桌面窗多跑一段；
   要在 `isPlay` 变化时补发一条。
4. **Electron 44 在本机会直接崩**（`0xc0000005`，连 `--version` 都崩），31.7.7 正常，
   所以 `package.json` 钉在 `^31.7.7`。换机器值得再验证一次。
5. **受限环境（CI / 沙箱 shell / 部分远程会话）里**：启动会报
   `Lock file can not be created! Error code: 5` 或者 `0x80000003` 直接崩，
   用 `npm run start:no-sandbox`（带上 `--no-sandbox`）通常就正常了。
   正常桌面上 `npm start` 即可，不要长期用 `--no-sandbox`。
6. **置顶不是一劳永逸**：单次 `setAlwaysOnTop` 会被后激活的 topmost 窗口顶掉，必须轮询重设。

## 已知限制

1. **网页连 loopback 要过权限**：Chrome 142+ 的 Local Network Access，公共源
   （`https://music.archai.space`）首次连 `ws://127.0.0.1` 会弹授权；本地开发
   （`http://localhost:8080`）属于同区，不弹。
2. **端口固定 3721**：被占用时启动会报错，可用 `ACDL_PORT` 改（网页端要同步）。
3. **Alt+Tab 里能看到歌词窗**：`skipTaskbar` 只删任务栏图标。
4. **独占全屏游戏之上盖不住**：真独占全屏绕过 DWM，任何 overlay 都画不上去；无边框全屏可以。
5. 只有 Windows 验证过；macOS/Linux 的透明窗行为不同，没测。
6. 网页端断线后每 8 秒重连一次，没有上限（方便先开网页后开程序）；如果长期不用，
   建议顺手把开关关掉。

## 验证记录（本机实测）

- `yarn lint` → No lint errors found
- `vue-cli-service build` → Build complete
- 透明窗渲染：透过窗口能看到下层浏览器内容（截图见上）
- 逐字高亮：`床前明月光` 四个字按 0.5s/字依次点亮
- 鼠标穿透：点「锁定」后 exstyle 由 `0x8` → `0x80028`，`WS_EX_TRANSPARENT` 置位
- 置顶：歌词窗压在被激活的浏览器窗口之上

## 参考

- 窗口参数与置顶补偿循环：`lyswhut/lx-music-desktop` → `src/main/modules/winLyric/main.ts`
- 置顶层级在 Windows 上的语义：Electron `win.setAlwaysOnTop(flag, level)` 文档
- 点透机制：`WS_EX_LAYERED` + `WS_EX_TRANSPARENT`
- 同类产品：`wmz46/crx-lrc`（扩展 + `ws://127.0.0.1:15577` 本地程序）
