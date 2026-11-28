# ACMUSIC 桌面歌词 · Tauri 对照实现

这是一个**对照实验**：把 Electron 版（`../desktop-lyric/`）的同一个功能用 Tauri v2 重写一遍，
用来比较包体、内存、启动和开发成本。**功能是阉割版**，只覆盖窗口 + 桥 + 渲染三件事。

> 状态：源码已写好，但**没有在本机编译过**——这台机器没有 Rust / MSVC / Windows SDK，
> 装齐要 4GB 以上。下面的命令在有工具链的机器上可以直接跑。

## 目录

```
desktop-lyric-tauri/
├── src-tauri/
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json     # 透明/无边框/置顶/不占任务栏 都在这里
│   └── src/main.rs         # WS 桥 + 鼠标穿透/置顶命令
└── ui/                     # 静态前端（同 Electron 版的视觉）
    ├── index.html
    ├── style.css
    └── main.js             # 监听 tauri emit("bridge")，插值/逐字高亮
```

## 怎么编译

```bash
# 1. 工具链（一次性）
winget install Rustlang.Rustup
winget install Microsoft.VisualStudio.2022.BuildTools   # 勾选「使用 C++ 的桌面开发」
# 2. 编译
cd desktop-lyric-tauri/src-tauri
cargo build --release        # 产物：target/release/acmusic-lyric.exe
# 3. 打包安装器（可选）
cargo install tauri-cli --version "^2"
cd .. && cargo tauri build   # 产物：src-tauri/target/release/bundle/nsis/*.exe
```

跑之前把网页端指向它即可（同一个 `ws://127.0.0.1:3721` 协议，`src/utils/desktopLyric.js` 不用改）。

## 已移植 / 未移植

| 能力 | Electron 版 | Tauri 版 |
|---|---|---|
| 透明 / 无边框 / 置顶 / 不占任务栏 | ✅ | ✅（配置项） |
| 鼠标穿透（锁定） | ✅ | ✅ `set_ignore_cursor_events` |
| WS 桥（track / lyric / position / offset） | ✅ | ✅ |
| 逐字高亮 / 三行 / 翻译 | ✅ | ✅ |
| **盖住任务栏**那档置顶 | ✅ `screen-saver` | ❌ 需要自己 SetWindowPos |
| 托盘菜单 | ✅ | ❌ 未做（`tray-icon` feature + 菜单） |
| 全局快捷键 | ✅（带候选降级） | ❌ 未做（`tauri-plugin-global-shortcut`） |
| 样式面板 / 字体枚举 / 开机自启 | ✅ | ❌ 未做 |
| 窗口宽度自适应 / 悬停淡出 | ✅ | ❌ 未做 |

也就是说：**渲染层可以原样搬（HTML/CSS/JS），窗口周边那一圈（托盘、快捷键、面板、置顶层级）要重写。**

## 已知差异（实测或文档）

- **置顶层级**：Electron 的 `setAlwaysOnTop(true, 'screen-saver')` 能盖住任务栏；Tauri 只有布尔
  `always_on_top`，要等价效果得自己调 Win32：
  ```rust
  SetWindowPos(hwnd, HWND_TOPMOST, 0,0,0,0, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);
  ```
- **透明窗**：Windows 上 Tauri 的透明实现依赖 WebView2 + DWM，社区有已知问题
  （拖动时出现鬼影标题栏、resize 出现黑白条），本实验没有验证。
- **WebView2 依赖**：Tauri 不打包浏览器，靠系统运行时。目标机器没有时会由安装器联网装
  （bootstrapper ~1.8MB）或需要离线包（~127MB）。
