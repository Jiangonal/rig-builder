"""Measure each product photo in data/images.json: natural size + the box around the product
(non-white / non-transparent pixels), stored as fractions so the UI can crop out the white margin.
Images are downloaded to a temp dir only - never into the repo.
Usage: python scripts/trim-images.py [--refresh]      (needs Pillow)"""
import io, json, sys, tempfile, time, urllib.request
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parent.parent
path = root / "data" / "images.json"
data = json.loads(path.read_text(encoding="utf8"))
refresh = "--refresh" in sys.argv
cache = Path(tempfile.gettempdir()) / "rig-builder-img-cache"
cache.mkdir(exist_ok=True)

def fetch(url, key):
    f = cache / (key + ".bin")
    if not f.exists():
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (rig-builder image measure)"})
        f.write_bytes(urllib.request.urlopen(req, timeout=30).read())
        time.sleep(0.4)
    return f.read_bytes()

def trim_box(im):
    im = im.convert("RGBA")
    w, h = im.size
    small = im.copy(); small.thumbnail((400, 400))
    sw, sh = small.size
    px = small.load()
    xs, ys = [], []
    for y in range(sh):
        for x in range(sw):
            r, g, b, a = px[x, y]
            if a > 40 and min(r, g, b) < 235:
                xs.append(x); ys.append(y)
    if not xs:
        return [0, 0, 1, 1]
    pad = 0.01
    x0, x1 = max(0, min(xs) / sw - pad), min(1, (max(xs) + 1) / sw + pad)
    y0, y1 = max(0, min(ys) / sh - pad), min(1, (max(ys) + 1) / sh + pad)
    return [round(x0, 4), round(y0, 4), round(x1 - x0, 4), round(y1 - y0, 4)]

for key, e in data.items():
    if not e.get("url") or (e.get("trim") and not refresh):
        continue
    try:
        im = Image.open(io.BytesIO(fetch(e["url"], key)))
        e["size"] = list(im.size)
        e["trim"] = trim_box(im)
        print("ok ", key, e["size"], e["trim"])
    except Exception as ex:
        print("-- ", key, ex)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf8")
print("cache:", cache)
