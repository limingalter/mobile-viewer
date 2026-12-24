from PIL import Image
import os

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(HERE)
SRC = os.path.join(PROJECT_ROOT, "public", "icon-512.png")
BASE = os.path.join(HERE, "res")
SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

img = Image.open(SRC).convert("RGBA")
for folder, px in SIZES.items():
    d = os.path.join(BASE, folder)
    os.makedirs(d, exist_ok=True)
    out = os.path.join(d, "ic_launcher.png")
    img.resize((px, px), Image.LANCZOS).save(out, "PNG", optimize=True)
    print("saved", out, px)
