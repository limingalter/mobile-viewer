import os
from PIL import Image, ImageDraw

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))

def make(size, path):
    img = Image.new("RGB", (size, size), (11, 13, 18))
    d = ImageDraw.Draw(img)
    s = size / 512.0
    def box(vals):
        return [int(v * s) for v in vals]
    # 圆角底板
    d.rounded_rectangle(box([36, 36, 476, 476]), radius=int(100 * s), fill=(22, 27, 38))
    # 相框
    d.rounded_rectangle(box([112, 148, 400, 364]), radius=int(26 * s), outline=(79, 140, 255), width=max(2, int(18 * s)))
    # 山
    d.polygon([(int(x * s), int(y * s)) for x, y in [(150, 342), (232, 238), (288, 296), (330, 252), (382, 342)]], fill=(79, 140, 255))
    # 太阳
    d.ellipse(box([296, 178, 350, 232]), fill=(255, 209, 102))
    img.save(path, "PNG", optimize=True)
    print("saved", path, size)

make(192, os.path.join(PROJECT_ROOT, "public", "icon-192.png"))
make(512, os.path.join(PROJECT_ROOT, "public", "icon-512.png"))
