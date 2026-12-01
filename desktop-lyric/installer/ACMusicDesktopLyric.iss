; ACMUSIC 桌面歌词 · Inno Setup 6 安装脚本
;
; 构建：node scripts/build-installer.mjs
;   ISCC 会传入 /DMyVersion=<package.json version>
; 产物：release\ACMUSIC-DesktopLyric-Setup.exe
;
; 说明：
; - per-user 安装（PrivilegesRequired=lowest → {autopf} 落到 %LOCALAPPDATA%\Programs），不弹 UAC；
; - CloseApplications=force：自动更新时旧进程由主进程先退出，这里兜底强制关闭；
; - [Run] 不带 skipifsilent：静默升级完成后自动拉起新版本。

#ifndef MyVersion
  #define MyVersion "0.0.0"
#endif

[Setup]
AppId={{6E3B2F0A-7C4D-4E4B-9D7E-2A1F5C8B9D10}
AppName=ACMUSIC 桌面歌词
AppVersion={#MyVersion}
AppVerName=ACMUSIC 桌面歌词 {#MyVersion}
AppPublisher=archai
AppPublisherURL=https://music.archai.space
DefaultDirName={autopf}\ACMUSIC Desktop Lyric
DefaultGroupName=ACMUSIC 桌面歌词
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\release
OutputBaseFilename=ACMUSIC-DesktopLyric-Setup
SetupIconFile=..\assets\tray.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no
UninstallDisplayIcon={app}\ACMUSIC桌面歌词.exe

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加快捷方式:"

[Files]
Source: "..\release\ACMUSIC-DesktopLyric\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\ACMUSIC 桌面歌词"; Filename: "{app}\ACMUSIC桌面歌词.exe"
Name: "{group}\卸载 ACMUSIC 桌面歌词"; Filename: "{uninstallexe}"
Name: "{autodesktop}\ACMUSIC 桌面歌词"; Filename: "{app}\ACMUSIC桌面歌词.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\ACMUSIC桌面歌词.exe"; Description: "启动 ACMUSIC 桌面歌词"; Flags: nowait postinstall runasoriginaluser
