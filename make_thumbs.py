"""生成手机端缩略图：扫描 <MOBILE_ROOT>/picture，输出到 <MOBILE_DATA_DIR>/thumbs。

与 server.js 的 thumbName() 保持一致：md5(relPath)，不含时间——
这样调整文件的 mtime 不会让缩略图缓存失效。
MOBILE_ROOT 默认 ~/mobile，MOBILE_DATA_DIR 默认 <项目>/data。
"""
import os
import sys
import hashlib
from multiprocessing import Pool

from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener()

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.environ.get("MOBILE_ROOT") or os.path.join(os.path.expanduser("~"), "mobile"))
PICTURE_DIR = os.path.join(ROOT, "picture")
DATA_DIR = os.path.abspath(os.environ.get("MOBILE_DATA_DIR") or os.path.join(PROJECT_ROOT, "data"))
OUT_DIR = os.path.join(DATA_DIR, "thumbs")
MAX_SIZE = 480
EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif",
        ".tif", ".tiff", ".avif", ".jfif"}
SKIP_DIRS = {".thumbnails", ".trash"}


def rel_path(abs_path):
    rel = os.path.relpath(abs_path, ROOT).replace("\\", "/")
    return "/" + rel


def thumb_name(rel):
    h = hashlib.md5(rel.encode("utf-8")).hexdigest()
    return h + ".jpg"


def collect():
    items = []
    for dirpath, dirnames, filenames in os.walk(PICTURE_DIR):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in SKIP_DIRS]
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in EXTS:
                continue
            full = os.path.join(dirpath, fn)
            try:
                mtime_s = int(os.path.getmtime(full))
            except OSError:
                continue
            rel = rel_path(full)
            items.append((full, rel, mtime_s, thumb_name(rel)))
    return items


def make_one(job):
    full, rel, mtime_s, tname = job
    out = os.path.join(OUT_DIR, tname)
    if os.path.exists(out):
        return ("skip", rel)
    try:
        with Image.open(full) as im:
            im = ImageOps.exif_transpose(im)
            im.thumbnail((MAX_SIZE, MAX_SIZE), Image.LANCZOS)
            if im.mode in ("RGBA", "LA", "P"):
                bg = Image.new("RGB", im.size, (20, 23, 30))
                im = im.convert("RGBA")
                bg.paste(im, mask=im.split()[-1])
                im = bg
            else:
                im = im.convert("RGB")
            im.save(out, "JPEG", quality=82, optimize=True)
        return ("ok", rel)
    except Exception as e:  # noqa
        return ("fail", f"{rel} :: {type(e).__name__}: {e}")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    items = collect()
    print(f"found {len(items)} images", flush=True)
    ok = skip = fail = 0
    failures = []
    workers = min(8, os.cpu_count() or 4)
    with Pool(workers) as pool:
        for i, (status, msg) in enumerate(pool.imap_unordered(make_one, items, chunksize=8), 1):
            if status == "ok":
                ok += 1
            elif status == "skip":
                skip += 1
            else:
                fail += 1
                failures.append(msg)
            if i % 200 == 0:
                print(f"  {i}/{len(items)}  ok={ok} skip={skip} fail={fail}", flush=True)
    print(f"done: ok={ok} skip={skip} fail={fail}", flush=True)
    for f in failures[:20]:
        print("  FAIL", f, flush=True)
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
