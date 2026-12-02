"""生成介绍页的 og:image（1200×630）——分享到群里/社交平台时的预览图。

和页面同一套语言：纯色面 + 发丝线 + 主色字，**不用渐变**。
只在素材变了之后手动跑一次，不是构建步骤。

输入：intro/desktop-lyric/assets/mode-text.webp
输出：intro/desktop-lyric/assets/og.png
"""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "..", "intro", "desktop-lyric", "assets")
W, H = 1200, 630

BG = (26, 26, 26)      # 与页面 --bg 一致的深中性灰
PLATE = (15, 15, 15)   # 与页面 --plate 一致（动图也是合成到这个色上的）
LINE = (255, 255, 255, 26)
ACCENT = (134, 133, 239)
WHITE = (242, 243, 246)
DIM = (155, 160, 171)
FAINT = (107, 112, 120)

im = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(im)

FONT_B = "C:\\Windows\\Fonts\\msyhbd.ttc"
FONT_R = "C:\\Windows\\Fonts\\msyh.ttc"
try:
    f_title = ImageFont.truetype(FONT_B, 74)
    f_sub = ImageFont.truetype(FONT_R, 24)
    f_tag = ImageFont.truetype(FONT_R, 19)
except OSError:
    f_title = f_sub = f_tag = ImageFont.load_default()

M = 80
d.text((M, 58), "ACMUSIC  ·  桌面歌词", font=f_tag, fill=FAINT)
d.text((M, 122), "歌词浮在", font=f_title, fill=WHITE)
d.text((M, 214), "桌面上。", font=f_title, fill=ACCENT)
d.text((M + 3, 330), "透明置顶 · 逐字高亮 · 四套布局 · Windows 安装版", font=f_sub, fill=DIM)

# 承载截图的那块“屏幕”：纯色 + 1px 描边，和页面里的 .screen 一致
top, bottom = 402, 574
d.rounded_rectangle((M, top, W - M, bottom), radius=12, fill=PLATE, outline=LINE, width=1)

shot = Image.open(os.path.join(ASSETS, "mode-text.webp")).convert("RGBA")
target_w = 820
shot = shot.resize((target_w, round(shot.height * target_w / shot.width)), Image.LANCZOS)
sx = (W - shot.width) // 2
sy = top + (bottom - top - shot.height) // 2 - 6
im.paste(shot, (sx, sy), shot)

# 底边那条极细的播放进度
d.rectangle((M + 1, bottom - 3, W - M - 1, bottom - 1), fill=(28, 29, 36))
d.rectangle((M + 1, bottom - 3, M + 1 + int((W - 2 * M - 2) * 0.42), bottom - 1), fill=ACCENT)

out = os.path.join(ASSETS, "og.png")
im.save(out, "PNG", optimize=True)
print("saved", out, os.path.getsize(out) // 1024, "KB")
