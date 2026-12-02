"""生成演示用占位封面（无版权素材）：深紫→青绿的柔和渐变 + 同心环。

输出：intro/desktop-lyric/assets/demo-cover.png（512×512）
只在需要重拍桌面歌词截图时手动跑一次，不是构建步骤。
"""
import os
from PIL import Image, ImageDraw

W = H = 512
A = (134, 133, 239)   # 站点主色 #8685EF
B = (94, 234, 212)    # teal

im = Image.new("RGB", (W, H), A)
px = im.load()
for y in range(H):
    for x in range(W):
        # 对角渐变 + 一点径向提亮，避免死板的线性
        t = (x / W * 0.45 + y / H * 0.55)
        dx, dy = (x - W * 0.32) / W, (y - H * 0.28) / H
        glow = max(0.0, 1.0 - (dx * dx + dy * dy) * 2.2) * 0.35
        t = min(1.0, t + glow)
        px[x, y] = (
            int(A[0] + (B[0] - A[0]) * t),
            int(A[1] + (B[1] - A[1]) * t),
            int(A[2] + (B[2] - A[2]) * t),
        )

d = ImageDraw.Draw(im, "RGBA")
# 同心环：像唱片纹路，也和「黑胶」预设呼应
for i, r in enumerate(range(60, 470, 46)):
    d.ellipse((W / 2 - r, H / 2 - r, W / 2 + r, H / 2 + r), outline=(255, 255, 255, 26), width=2)
# 中心小圆点
d.ellipse((W / 2 - 16, H / 2 - 16, W / 2 + 16, H / 2 + 16), fill=(255, 255, 255, 70))

out = os.path.join(os.path.dirname(__file__), "..", "intro", "desktop-lyric", "demo-cover.png")
out = os.path.abspath(out)
os.makedirs(os.path.dirname(out), exist_ok=True)
im.save(out)
print("saved", out, os.path.getsize(out), "bytes")
