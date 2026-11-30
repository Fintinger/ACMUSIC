// ACMUSIC 桌面歌词 · Tauri 对照实现
//
// 与 Electron 版对齐的三件事：
//   1. 透明 / 无边框 / 置顶 / 不占任务栏 的窗口（tauri.conf.json 里配）
//   2. ws://127.0.0.1:3721 收网页推来的 track / lyric / position
//   3. 鼠标穿透（锁定）由前端调 invoke 切换
//
// 没对齐的：Electron 的 `setAlwaysOnTop(true,'screen-saver')` 这档「盖住任务栏」
// Tauri 没有等价 API，只能自己 SetWindowPos(HWND_TOPMOST)；本文件先按布尔置顶实现。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use futures_util::{SinkExt, StreamExt};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

/// 锁定：让窗口忽略鼠标（点穿到桌面）
#[tauri::command]
fn set_click_through(window: WebviewWindow, on: bool) -> Result<(), String> {
    window.set_ignore_cursor_events(on).map_err(|e| e.to_string())
}

/// 置顶开 / 关
#[tauri::command]
fn set_on_top(window: WebviewWindow, on: bool) -> Result<(), String> {
    window.set_always_on_top(on).map_err(|e| e.to_string())
}

/// 本地 WebSocket 桥：把网页发来的 JSON 原样 emit 给前端
fn spawn_bridge(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::bind("127.0.0.1:3721").await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[bridge] 端口占用：{e}");
                return;
            }
        };
        eprintln!("[bridge] listening on ws://127.0.0.1:3721");

        while let Ok((stream, _)) = listener.accept().await {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let ws = match tokio_tungstenite::accept_async(stream).await {
                    Ok(ws) => ws,
                    Err(_) => return,
                };
                let (mut out, mut input) = ws.split();
                // 网页刚连上时回一条 ready，和 Electron 版协议一致
                let ready = serde_json::json!({ "type": "ready", "overlay": true, "locked": false, "port": 3721 });
                let _ = out.send(tokio_tungstenite::tungstenite::Message::Text(ready.to_string())).await;

                while let Some(Ok(msg)) = input.next().await {
                    if let Ok(text) = msg.to_text() {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
                            let _ = app.emit("bridge", value);
                        }
                    }
                }
            });
        }
    });
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![set_click_through, set_on_top])
        .setup(|app| {
            // 窗口由 tauri.conf.json 创建，这里只把桥拉起来
            let _ = app.get_webview_window("lyric");
            spawn_bridge(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
