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

![样式面板](./preview-settings.png)

> 样式面板是独立窗口，常驻置顶，拖一下控件歌词窗立刻变（它就是预览）。

## 怎么用

### 1. 拿包

`npm run package` 会在 `release/` 下产出两样东西：

- `ACMUSIC-DesktopLyric/` —— 文件夹，直接能跑
- `ACMUSIC-DesktopLyric.zip` —— **发给别人用这个**（96 MB）

把文件夹整体拷到仓库外面（比如 `D:\Apps\ACMUSIC-DesktopLyric\`），双击 `ACMUSIC桌面歌词.exe`。
目标机器不需要 Node，也不需要装 VC++ 运行库。

### 2. 起来之后

- 托盘出现图标，**不占任务栏、不进 Alt+Tab**
- 歌词窗先显示「等待 ACMUSIC 推送…」，默认在屏幕下方居中，可以直接拖
- 托盘右键：显示/隐藏、锁定（鼠标穿透）、样式设置、把歌词窗挪回默认位置、退出

### 3. 让网页连上

1. 打开 music.archai.space（或本地 `yarn serve`），登录
2. 随便播一首，点进全屏播放器
3. 在「歌词 / 歌曲信息 / 相似歌曲 / 相似歌单」那一行最右边，点显示器小图标
4. 第一次 Chrome/Edge 会弹「是否允许 music.archai.space 访问本地网络」→ **允许**
   （Chrome 142+ 的 Local Network Access；拒绝的话按钮会一直转）
5. 图标点亮、歌词浮出来

找不到组件的时候不用翻文档：点那个按钮连不上会自动弹引导窗，**右上角头像菜单 →「桌面歌词」**
也能随时打开它。引导窗会顺手探测本机组件在不在跑（开一个 ws 立刻关掉），
并给一个下载入口（地址在 `src/config.js` 的 `desktopLyric.downloadUrl`）。

### 4. 日常调整

| 想干什么 | 怎么做 |
|---|---|
| 拖位置 / 改大小 | 直接拖窗口，右下角拖大小；位置会记住 |
| 换字号 / 字体 / 行数 / 颜色 / 背景 | 托盘「样式设置…」，或 `Ctrl+Alt+S` |
| 让它不挡鼠标 | `Ctrl+Alt+L`（被占用时自动退到 `Ctrl+Alt+Shift+L`，托盘菜单第二行会显示实际生效的键） |
| 临时看被挡住的东西 | 鼠标移上去，歌词自动淡到 30% |
| 关掉 | 托盘右键 → 退出（点 × 只是隐藏） |

**快捷键是"抢"来的**：`Ctrl+Alt+L` 很容易被输入法 / QQ / 各种 IDE 占用，而
`globalShortcut.register` 失败只返回 `false` 不报错——表现就是"按了没反应"。
所以代码按 `Ctrl+Alt+L → Ctrl+Alt+Shift+L → Ctrl+Shift+L → Ctrl+Alt+K` 依次尝试，
托盘菜单和歌词窗角标都会显示**实际注册上的那个**；全被占用时角标会写"从托盘菜单解锁"。

### 5. 开机自启

把 `ACMUSIC桌面歌词.exe` 的**快捷方式**放进 `shell:startup`（Win+R 输入 `shell:startup` 回车）。

### 起不来 / 连不上

| 现象 | 原因 |
|---|---|
| 双击没反应 | 从**仓库目录**里直接跑可能被路径权限拦住，把文件夹挪到普通目录再试 |
| 报「端口被占用」 | 3721 被占用。设环境变量 `ACDL_PORT` 换端口（网页端 `src/utils/desktopLyric.js` 的 `PORT` 要同步改） |
| 网页点了按钮一直转 | 伴生窗没在跑；或 LNA 权限被拒——地址栏左侧站点设置里把「本地网络访问」改成允许 |
| 歌词窗有、但不跟歌走 | 网页没连上（看托盘「等待网页连接…」），或播的是纯音乐 |

## 跑起来（改代码用）

```bash
cd desktop-lyric
npm install          # electron + ws + @electron/asar
npm start            # 托盘出现「等待网页连接」
```

不想开网页也能看效果：

```bash
node demo-feed.mjs    # 另一个终端，推送《静夜思》演示歌词
```

网页端：进大播放器 → 「歌词 / 歌曲信息 / 相似歌曲 / 相似歌单」这一行最右边那个
显示器小图标。已登录并播放时即可看到歌词浮上来；没装本程序时点它只会提示一次，不影响播放。

调样式：托盘右键 →「样式设置…」，或按 `Ctrl+Alt+S`，或点歌词窗悬浮工具栏里的齿轮。

## 打包（免安装）

```bash
npm run package
# → release/ACMUSIC-DesktopLyric/      （221 MB，解压即用）
# → release/ACMUSIC-DesktopLyric.zip   （96 MB）
```

没引 electron-builder：那要再下一个几十 MB 的工具链，而这个 app 的结构简单到
「Electron 的 dist + 一份 app」本身就是完整包。

**发版**：打一个 `desktop-lyric-v*` 标签推上去，`.github/workflows/desktop-lyric-release.yml`
会在 windows runner 上打包并把 zip 挂到 Release。产物名固定，所以网页端的下载地址
写死成 `releases/latest/download/ACMUSIC-DesktopLyric.zip`，每次发版都不用改代码。

```bash
git tag desktop-lyric-v0.1.0 && git push origin desktop-lyric-v0.1.0
```

| 优化 | 效果 |
|---|---|
| 裁语言包（55 → en-US / zh-CN / zh-TW） | −36.9 MB |
| `resources/app` 打成 `app.asar` | 结构更干净、启动少读几十个文件（体积几乎不变，app 本身才 0.2 MB） |
| zip | 221 MB → **96 MB** |

体积的大头改不动：`electron.exe` 172 MB、`icudtl.dat` 10 MB、`LICENSES.chromium.html` 9 MB。
想再小只能换 Tauri（WebView2 复用系统运行时，个位数 MB），但那是另一套坑。

## 悬停行为

鼠标移到歌词上时，歌词自动淡到 30%、歌词块上方浮出「齿轮 / 锁定 / 关闭」三个按钮，挪开恢复。
判断不靠 CSS `:hover`——锁定成鼠标穿透之后浏览器不再把这个窗口当“被指到”，
所以由主进程每 150ms 问一次 `screen.getCursorScreenPoint()`，进出才发消息（lx-music 同款思路）。

锁定状态下悬停不会出按钮（点了也穿过去），只显示「已锁定 · Ctrl+Alt+L 解锁」角标。

## 样式设置

面板里每一项都即时生效、即时落盘（`userData/settings.json`）：

| 分组 | 选项 | 说明 |
|---|---|---|
| 排版 | 字号 0.7–1.6× | 滑块，步子 0.05 |
| | 字体 | **系统已装字体**下拉（本机 311 个），可搜索可手输；没装的字体会回落到默认黑体 |
| | 显示行数 | 单行 / 双行（当前+下一句）/ 三行（上一句+当前+下一句） |
| | 文字排布 | 横排 / 旋转；旋转时可再勾「中文竖排」，汉字保持直立、自上而下成列 |
| | 对齐 | 居中 / 左对齐 |
| | 风格 | 经典 / 描边 / 柔焦 / 极简（见下） |
| | 显示翻译 | 开关 |
| 外观 | 背景 | 无（纯透明）/ 淡黑 / 卡片（带描边） |
| | 背景浓度 | 0.15–0.95，只对淡黑/卡片生效 |
| | 主色 | 跟随网页主题色，或从 6 个固定色里挑 |
| | 文字颜色 | 取色器 + 「默认白」；只有唱到的字用主色，其余用这个颜色 |
| | 文字投影 | 0.4–2 倍，只放大模糊半径（透明窗上不能用半透明色，见「坑」） |
| 窗口 | 置顶 | 普通 / 置顶 / 盖住任务栏（三档，见下表） |
| | 宽度 | 跟随歌词 / 固定宽度（旋转=沿文字方向的长度；中文竖排=每列长度） |
| | 开机自启 | 写 `HKCU…\Run`；只在打包后的 exe 里可用 |
| 同步 | 歌词偏移 | −1000 ~ +1000 ms，步进 50ms；正值 = 歌词延后。**桌面窗和网页歌词面板一起移** |

行数或字号调大后窗口装不下时，会**自动往上长高**（只长不缩，保留用户拖过的尺寸）。

歌词偏移存在 `settings.json` 顶层的 `lyricOffset`（不是 style 里——它是同步参数不是外观），
渲染层的算法就一句：`渲染时间 = 当前播放时间 − 偏移`。这个值会顺着 ws 回传给网页
（`{type:'offset', ms}`，连上时一次、改动时一次），大播放器里的歌词面板用同一套时间轴，
两边不会差半拍。

## 没装组件时的兜底（浏览器置顶窗）

网页端引导弹窗左下角有一个「不想装？用浏览器置顶窗」，走 Document Picture-in-Picture
（`src/utils/pipLyric.js`）：浏览器给一个系统级置顶的独立窗，里面自己画歌词，支持逐字高亮和翻译。

| | 伴生窗（Electron） | 置顶窗（Document PiP） |
|---|---|---|
| 系统级置顶 | ✅ | ✅ |
| 窗口透明 | ✅ | ❌（有底色） |
| 鼠标穿透 | ✅ | ❌ |
| 可锁定 / 无边框 | ✅ | ❌（浏览器自绘顶栏） |
| 需要安装 | 是 | 否 |
| 浏览器 | 任意 | Chrome / Edge 116+（Firefox 151+） |

两个后端共用同一份歌词和进度：`PlayerCore` 往两边各推一次，不重复取数据。
浏览器不允许后台标签页开 PiP（`visibilityState === 'hidden'` 时直接卡住），代码里先拦了一道。

## 布局（可随时切换，无背景）

![四种布局对比](./design-mockups/layouts-compare.png)

| 布局 | 内容 | 需要的数据 |
|---|---|---|
| 纯文字 | 只有歌词（默认） | — |
| 封面 | 专辑封面 + 歌词 + 进度条 + 两端时间 | `track.cover`、`track.duration` |
| 能量条 | 单行歌词 + 一排"能量条"（左边按进度点亮）+ 进度线 | `track.duration` |
| 唱片 | 圆形封面 + 进度环 + 歌词 | `track.cover`、`track.duration` |

三套额外布局都是**透明底**，不画卡片/胶囊，所以不会挡住桌面内容。
能量条的律动是"假"的：音频在网页端，桌面窗拿不到音频流，做不了真频谱。

## 风格预设

![五种风格对比](./styles-compare.png)

| 风格 | 做法 | 适合 |
|---|---|---|
| 经典 | 白字 + 暗投影，唱到的字用主色 | 深色壁纸、视频背景 |
| 描边 | 字填透明、只留 `-webkit-text-stroke`（唱到的字描边换主色） | 照片/浅色壁纸，怎么都不糊 |
| 柔焦 | 当前行放大 1.04，前后句缩一点、更淡 | 想要层次感、接近 AMLL 的克制版 |
| 极简 | 去掉全部投影，只靠亮度区分 | 配「卡片」背景 |

「逐字填充」是**独立开关（默认开）**，不是风格的一种：当前行铺一条渐变当进度，`--p` 随播放推进。
它可以和上面任意一种风格叠加（填充 + 描边、填充 + 柔焦都能用）。

对比图是在同一句歌词、同一字号下用 CDP 抓透明渲染层再合成到底色上的；
实际效果受壁纸影响，浅色壁纸下「描边 / 极简」的优势会更明显。

## 宽度：跟随歌词 / 固定宽度

横排（以及能量条布局）：窗口宽度 = **当前行 / 下一句 / 翻译里最宽的那个** + 内边距
（有封面时再加封面列和时间列）。固定宽度时窗口宽度就是面板里的值，超长句按窗口裁（省略号）。

**纯文字 + 旋转**不再给窗口套一个大正方形。以前用 `hypot(文字长, 文字厚)` 当窗口边长
（外接圆的直径），文字缩在正中、按钮贴在窗口四角，所以固定尺寸越大，按钮离歌词越远，
窗口还能长到屏幕外。现在：

- 窗口 = 歌词块旋转后的**真实包围盒**（`getBoundingClientRect()` 已经算好角度），
  四周留 12px 投影余量，顶部单独留 42px 给工具栏；
- 「固定宽度」直接作用在歌词块本身（`.row` 的宽度），也就是**沿文字方向的长度**
  （转到 90° 时正好是视觉高度），超长句按这个长度裁；
- 宽高由渲染层一次算完、主进程一次 `setBounds` 摆好（中心不动），不会先改宽再改高把歌词挪走。

**中文竖排**（只出现在「旋转」下面）是给汉字用的排法：开启后歌词用
`writing-mode: vertical-rl`，汉字保持直立、自上而下成列，列从右往左排
（当前句在最右，翻译和下一句依次往左），整块仍然跟着「旋转角度」转。
- 角度 0° 就是正竖排；-65° 之类就是斜着的竖排。
- 固定宽度在这种模式下表示**每列长度**（视觉上就是列的高度），超长句在列尾用省略号裁；
  跟随歌词时列长由内容决定。
- 翻译列是竖排里的单独一列，英文字母按竖排惯例侧躺；不想要就关「显示翻译」。
- **文字对齐在竖排里的轴是纵向**：居中 = 短列/短句在块高里居中，左对齐（竖排时面板显示为
  「顶部对齐」）= 每列从顶部起排；固定尺寸下就是字在列内居中还是靠上。横排仍然是原来的左右对齐。
- 窗口仍然按整块旋转后的包围盒收，工具栏在歌词块上方。

这样固定尺寸 200 → 歌词块就是 200 长、窗口约 160×260；固定尺寸 560 → 歌词块 560 长、
窗口约 312×587；三个按钮始终在歌词块上方 42px，不会再跑到屏幕角落。

为什么不是"整首最长那句"：一首歌里只要有一句长歌词，窗口就永远那么宽，大部分时间右边空一大块。
为什么不是"只算当前行"：下一句长的时候，切过去那一瞬间会被裁一下。取两者的最大值有预测余量，又不会常驻过宽。

改宽度时**按对齐方式选锚点**：居中保持水平中心，左对齐保持左边不动——否则左对齐下窗口左边缘跟着移，文字会左右跳。

实测（字号 0.85、双行）：11 字的长句窗口约 394px，14 字约 452px，之前按整首算要 476px 起步。

## 窗口能力

| 能力 | 实现 |
|---|---|
| 透明 | `transparent: true` + `backgroundColor: '#00000000'`，页面 `html/body` 必须全透明 |
| 无边框 | `frame: false`，整块歌词区 `-webkit-app-region: drag` 拖动 |
| 置顶 | `setAlwaysOnTop(true, level)` **+ 每 1s 重设一次**（Windows 上 topmost 之间仍然比谁更后，别的 topmost 窗口/无边框全屏会压上来） |
| 不占任务栏 / Alt+Tab | `skipTaskbar: true` 只删任务栏图标；再叠一个 `type: 'toolbar'`，Windows 上会带 `WS_EX_TOOLWINDOW`（实测 exstyle `0x88`），Alt+Tab 里也看不见了 |
| 鼠标穿透 | `setIgnoreMouseEvents(true, { forward: true })`，实测 exstyle 变成 `0x80028`（TOPMOST｜TRANSPARENT｜LAYERED），点击落到桌面 |
| 锁定开关 | 托盘菜单 / `Ctrl+Alt+L` / 悬浮工具栏的锁按钮 |
| 样式面板 | 独立窗口（380×680，`alwaysOnTop`），托盘 / `Ctrl+Alt+S` / 悬浮齿轮打开 |
| 悬停 | 主进程 150ms 轮询光标，进入时歌词淡出 30% + 工具栏浮出（锁定状态下只显示解锁提示） |
| 位置记忆 | `userData/settings.json`，按「窗口中心落在哪块屏」夹回工作区，换显示器后自动挪回 |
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
{ "type": "offset", "ms": 300 }        // 歌词偏移，连上时一次 + 每次改动一次
```

网页刚连上时，程序会把断线前最后一次 `track` / `lyric` / `position` 重放一遍，
避免「连上了但歌词要等下一首才出现」；渲染层重载/崩溃恢复后也会自动补一次。

样式不走 WS：它是**本机偏好**，由主进程经 IPC 下发给两个渲染层（歌词窗 + 样式面板），
网页端不需要知道用户选了楷体还是卡片背景。

## 样式是怎么落地的

主进程是唯一状态源，`settings.style` 一份对象：

```js
{ fontSize: 1, fontFamily: 'system', lines: 2, align: 'center', showTranslation: true,
  background: 'none', bgOpacity: 0.55, accentMode: 'theme', accentColor: '#8a7ef2', shadow: 1 }
```

面板只发 patch（`update-style`），主进程 `normalizeStyle()` 收敛数值 → 落盘 → `pushStyle()`
广播给两个窗口；歌词窗收到后只做两件事：改 CSS 变量（`--fs/--font/--accent/--bg-alpha/--shadow-k`）
和改 `body[data-bg|data-align|data-lines|data-tr]`。没有一个字体大小是靠改 DOM 实现的。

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
7. **样式面板得自己置顶**：它是个普通窗口，不设 `alwaysOnTop` 的话，你点回浏览器调歌
   面板就藏到后面去了，只能靠 Alt+Tab 找回来。
8. **行数变了才重建歌词 DOM**：只改字号/颜色时纯改 CSS 变量，不碰 DOM——否则拖滑块
   每秒重建十几次 `<span>`，逐字高亮会闪。
9. **`globalShortcut` 注册失败是静默的**：`register()` 只返回 `false`，不抛错。
   本机实测 `Ctrl+Alt+L` 被别的软件占用，落到 `Ctrl+Alt+Shift+L` 才成功——
   用户会以为"按了没反应"。现在按候选表依次尝试，实际生效的键显示在托盘和角标上。
10. **Document PiP 的 window 不一定有 `requestAnimationFrame`**：直接写
    `pipWindow.requestAnimationFrame(...)` 在部分版本上抛错，渲染循环只跑一帧就死，
    表现是置顶窗永远停在 ♪ 占位符上（就是这轮用户报的"PiP 不显示歌词"）。
    改成 rAF → PiP 的 setTimeout → 主窗口 setTimeout 逐级降级。

## 窗口层级三档

| 档位 | 传什么 | 效果 |
|---|---|---|
| 普通 | `setAlwaysOnTop(false)` | 会被其他窗口盖住，适合当"摆件" |
| 置顶 | `setAlwaysOnTop(true, 'floating')` | 置顶，但**在任务栏之下** |
| 盖住任务栏 | `setAlwaysOnTop(true, 'screen-saver')` | 置顶且在任务栏之上（默认），适合贴屏幕底部 |

Electron 的 level 在 Windows 上只区分"任务栏之前/之后"两种，其余名字等价。
置顶守护定时器会按当前档位重设，切到普通就整个停掉。

## 字体是枚举出来的，不是写死的

面板里的候选来自注册表 `HKLM/HKCU\…\CurrentVersion\Fonts`，本机 311 个。
**必须走 PowerShell 而不是 `reg query`**：`reg` 的输出是控制台代码页（中文 Windows 是 GBK），
Node 按 UTF-8 解会得到乱码字体名；PowerShell 从注册表 API 拿到的是正确 Unicode，
只要先把 `[Console]::OutputEncoding` 设成 UTF-8。枚举结果在内存里缓存，面板每次打开不重复起进程。
拿不到就退回内置的 5 个常见字体。

用户选的族名直接拼进 `font-family: "名字", <默认黑体栈>`——没装的字体自动回落，不会变方块。

## 已知限制

1. **网页连 loopback 要过权限**：Chrome 142+ 的 Local Network Access，公共源
   （`https://music.archai.space`）首次连 `ws://127.0.0.1` 会弹授权；本地开发
   （`http://localhost:8080`）属于同区，不弹。
2. **端口固定 3721**：被占用时启动会报错，可用 `ACDL_PORT` 改（网页端要同步）。
3. **独占全屏游戏之上盖不住**：真独占全屏绕过 DWM，任何 overlay 都画不上去；无边框全屏可以。
4. 只有 Windows 验证过；macOS/Linux 的透明窗行为不同，没测。
5. 网页端断线后每 8 秒重连一次，没有上限（方便先开网页后开程序）；如果长期不用，
   建议顺手把开关关掉。

## 验证记录（本机实测）

- `yarn lint` → No lint errors found
- `vue-cli-service build` → Build complete
- 透明窗渲染：透过窗口能看到下层浏览器内容（截图见上）
- 逐字高亮：`床前明月光` 四个字按 0.5s/字依次点亮
- 鼠标穿透：点「锁定」后 exstyle 由 `0x8` → `0x80028`，`WS_EX_TRANSPARENT` 置位
- 置顶：歌词窗压在被激活的浏览器窗口之上
- 样式联动：面板点「三行 / 卡片 / 楷体 / 1.25× / 青色 / 投影 140%」后，歌词窗
  计算样式为 `background rgba(10,12,18,.55)`、`font-family KaiTi`、`--accent #5eead4`、
  `data-lines=3`，窗口自动长高；点「恢复默认」全部回落到初始值
- 悬停：光标移入 → `data-hover=1`、工具栏 `opacity 1`、歌词 `opacity 0.3`；移出全部复原
- 旋转 + 固定宽度（0.85×、单行、-65°）：固定 200 → 窗口 160×260、歌词块 200 长；
  固定 560 → 窗口 312×587、歌词块 560 长；工具栏始终在歌词块上方 42px
  （用真实 overlay + preload 渲染，量 `getBoundingClientRect()` 并截图核对）
- 打包后的 asar 用独立端口 / userData 实测：同一套配置下窗口 160×260、`.row` 宽度 200，
  `settings.json` 带 BOM 也能正常读回（不会静默回落默认值）
- 中文竖排（0.85×、双行、0°、固定 200）：当前 / 翻译 / 下一句三列各 200 长，窗口 146×275；
  跟随歌词时窗口随最长列长到 146×467；-65° + 固定 200 时窗口 276×258，工具栏仍在歌词块上方
- 中文竖排对齐：跟随歌词时「居中」把较短列垂直居中、「顶部对齐」全部从顶部起排；
  固定 500 时「居中」把每列文字在 500 内垂直居中、「顶部对齐」从顶部起排（截图对比过）
- 歌词偏移：固定进度 9.0s 时当前行是「疑是地上霜」；把偏移拉到 +1000ms 后
  当前行变成「床前明月光」（渲染时间 8.0s），拉回 0 又回到「疑是地上霜」，`settings.json`
  里同步出现 `lyricOffset: 1000`
- 网页端引导：`$bus` 广播后弹窗挂载成功，状态栏自动探测到本机组件在跑
  （「已检测到组件在运行」），下载链接指向 `config.desktopLyric.downloadUrl`
- 偏移同步：publisher 连上收到 `offset:0`，面板拉到 +300ms 后又收到 `offset:300`
  （网页端的歌词面板据此对齐时间轴）
- 字体枚举：本机读到 311 个字体（中文名正常，如「华文彩云」「方正舒体」）；
  选「华文彩云」后歌词窗计算字体变成 `华文彩云, <默认栈>`，换回 Consolas 也正常
- 窗口层级：`taskbar` → exstyle `0x88`（TOPMOST|TOOLWIN）；切「普通」→ `0x80`（TOPMOST 清掉）；
  切回置顶恢复 `0x88`，全程窗口保持可见
- 打包：`release/ACMUSIC-DesktopLyric/` 里的 exe 在**没有 Node 的目录**里独立启动、
  WS 桥正常监听 3721、歌词正常渲染（截图对比过）
- 体积：未优化 258.1 MB → 裁语言包 + asar 后 221.1 MB；zip 96.2 MB
- asar 包完整性：`resources/app.asar` 里 `main.js` / `overlay.html` / `assets/tray.ico`
  都能被 Electron 正常读取（窗口、歌词、托盘图标都验证过）

## 参考

- 窗口参数与置顶补偿循环：`lyswhut/lx-music-desktop` → `src/main/modules/winLyric/main.ts`
- 置顶层级在 Windows 上的语义：Electron `win.setAlwaysOnTop(flag, level)` 文档
- 点透机制：`WS_EX_LAYERED` + `WS_EX_TRANSPARENT`
- 同类产品：`wmz46/crx-lrc`（扩展 + `ws://127.0.0.1:15577` 本地程序）
