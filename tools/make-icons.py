"""Generate PWA icons from the rooster logo area of the ORIGINAL poster.
Usage: python -I tools/make-icons.py <pwa_dir>    (needs Pillow)"""
import sys, os
from PIL import Image, ImageDraw

pwa = sys.argv[1]
poster = Image.open(os.path.join(pwa, "assets", "poster-original.jpg")).convert("RGB")
logo = poster.crop((128, 40, 312, 212))          # rooster mark only
out_dir = os.path.join(pwa, "icons"); os.makedirs(out_dir, exist_ok=True)

def make(size, content_ratio, rounded, name):
    bg = Image.new("RGB", (size, size), "#ffffff")
    inner = int(size * content_ratio)
    scale = min(inner / logo.width, inner / logo.height)
    l = logo.resize((int(logo.width * scale), int(logo.height * scale)), Image.LANCZOS)
    bg.paste(l, ((size - l.width) // 2, (size - l.height) // 2))
    if rounded:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=int(size * 0.2), fill=255)
        rgba = bg.convert("RGBA"); rgba.putalpha(mask); rgba.save(os.path.join(out_dir, name))
    else:
        bg.save(os.path.join(out_dir, name))

make(192, 0.84, True, "icon-192.png")
make(512, 0.84, True, "icon-512.png")
make(512, 0.58, False, "icon-maskable-512.png")   # content inside the 80% safe zone, full-bleed
make(180, 0.84, False, "apple-touch-icon.png")      # iOS applies its own rounding
print("icons written to", out_dir)
