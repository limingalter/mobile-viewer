"""扫描 MOBILE_ROOT 下的图片/视频，尝试从文件名和 EXIF 还原真实时间。

默认 dry-run 只统计；加 --apply 才会写回文件的 mtime。
MOBILE_ROOT 默认 ~/mobile，MOBILE_DATA_DIR 默认 <项目>/data。
"""
import os
import re
import sys
from datetime import datetime

from PIL import Image

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.environ.get("MOBILE_ROOT") or os.path.join(os.path.expanduser("~"), "mobile"))
DATA_DIR = os.path.abspath(os.environ.get("MOBILE_DATA_DIR") or os.path.join(PROJECT_ROOT, "data"))
TARGET_DIRS = ["picture", "video"]
IMG_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif",
           ".tif", ".tiff", ".avif", ".jfif"}
VID_EXT = {".mp4", ".mov", ".mkv", ".avi", ".3gp", ".3g2", ".webm", ".m4v",
           ".flv", ".wmv", ".mpg", ".mpeg", ".m2ts"}
SKIP_DIRS = {".thumbnails", ".trash"}

MS_RANGE = (1_000_000_000_000, 2_100_000_000_000)
S_RANGE = (1_400_000_000, 2_100_000_000)


def _mk(y, mo, d, h, mi, s):
    try:
        dt = datetime(y, mo, d, h, mi, s)
        if 1990 <= y <= 2036:
            return dt
    except ValueError:
        pass
    return None


def parse_name(name):
    stem = name.rsplit(".", 1)[0]

    # 1) Screenshot_2025-07-15-15-12-02-802 / Screenrecorder-2026-02-01-16-10-09-950
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})", stem)
    if m:
        dt = _mk(*[int(x) for x in m.groups()])
        if dt:
            return dt, "name-full"

    # 2) IMG_20220610_151146 / VID_20250303_023650 / PXL_20240101_120000
    m = re.search(r"(?:IMG|VID|PXL)[-_]?(\d{4})(\d{2})(\d{2})[-_](\d{2})(\d{2})(\d{2})", stem, re.I)
    if m:
        dt = _mk(*[int(x) for x in m.groups()])
        if dt:
            return dt, "name-img"

    # 3) 连写 YYYYMMDD_HHMMSS / YYYYMMDD-HHMMSS
    m = re.search(r"(?<!\d)(\d{4})(\d{2})(\d{2})[-_](\d{2})(\d{2})(\d{2})(?!\d)", stem)
    if m:
        dt = _mk(*[int(x) for x in m.groups()])
        if dt:
            return dt, "name-compact"

    # 4) 13 位毫秒时间戳（内嵌在文件名任意位置）
    for m in re.finditer(r"(?<!\d)(\d{13})(?!\d)", stem):
        v = int(m.group(1))
        if MS_RANGE[0] <= v <= MS_RANGE[1]:
            return datetime.fromtimestamp(v / 1000), "name-ms"

    # 注意：不识别 10 位秒时间戳 —— 手机文件名里几乎不用，且容易把
    # bless2022122201.png 这类编号误判成 2034 年。

    return None, None


def parse_exif(path):
    try:
        with Image.open(path) as im:
            exif = im.getexif()
            if not exif:
                return None
            raw = exif.get(36867) or exif.get(306)  # DateTimeOriginal / DateTime
            if raw:
                return datetime.strptime(str(raw).strip(), "%Y:%m:%d %H:%M:%S")
    except Exception:
        pass
    return None


def walk():
    for d in TARGET_DIRS:
        base = os.path.join(ROOT, d)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [x for x in dirnames if not x.startswith(".") and x not in SKIP_DIRS]
            for fn in filenames:
                ext = os.path.splitext(fn)[1].lower()
                if ext in IMG_EXT or ext in VID_EXT:
                    yield os.path.join(dirpath, fn), fn, ext


def main():
    apply = "--apply" in sys.argv
    stats = {"name-full": 0, "name-img": 0, "name-compact": 0, "name-ms": 0, "name-s": 0,
             "exif": 0, "mtime": 0}
    samples = {}
    total = 0
    changed = 0
    undated = []
    for path, fn, ext in walk():
        total += 1
        dt, src = parse_name(fn)
        if dt is None and ext in IMG_EXT:
            dt = parse_exif(path)
            if dt:
                src = "exif"
        if dt is None:
            stats["mtime"] += 1
            rel = "/" + os.path.relpath(path, ROOT).replace("\\", "/")
            undated.append(rel)
            continue
        stats[src] += 1
        samples.setdefault(src, []).append((fn, dt.strftime("%Y-%m-%d %H:%M:%S")))
        if apply:
            ts = dt.timestamp()
            os.utime(path, (ts, ts))
            changed += 1

    # 记录「没有真实时间」的文件，服务端会把它们排到列表末尾
    out = os.path.join(DATA_DIR, "undated.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    import json
    with open(out, "w", encoding="utf-8") as f:
        json.dump(sorted(undated), f, ensure_ascii=False, indent=0)
    print(f"undated list -> {out} ({len(undated)} files)")

    print(f"total={total}  apply={apply}  changed={changed}")
    for k, v in stats.items():
        print(f"  {k:14s} {v}")
    print("\n样例：")
    for k, arr in samples.items():
        print(f"  [{k}]")
        for fn, t in arr[:4]:
            print(f"     {t}  {fn}")


if __name__ == "__main__":
    main()
