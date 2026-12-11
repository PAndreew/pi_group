"""Turns the frames of extension/test/demo.mjs into a GIF (needs Pillow).

python extension/test/make-gif.py <frames-dir> docs/screenshots/extension-demo.gif
"""
import json
import sys
from pathlib import Path

from PIL import Image

src, dest = Path(sys.argv[1]), Path(sys.argv[2])
frames = json.loads((src / "frames.json").read_text())
images, durations = [], []
for i, frame in enumerate(frames):
    end = frames[i + 1]["at"] if i + 1 < len(frames) else frame["at"] + 2500
    image = Image.open(src / frame["file"]).convert("RGB")
    if frame.get("panel"):
        # Beezy's side panel to the right of the page, as the browser shows it.
        side = Image.open(src / frame["panel"]).convert("RGB")
        both = Image.new("RGB", (image.width + 1 + side.width, max(image.height, side.height)), "#d4d4d4")
        both.paste(image, (0, 0))
        both.paste(side, (image.width + 1, 0))
        image = both
    # Identical frames merge into one longer frame.
    if images and image.tobytes() == images[-1].tobytes():
        durations[-1] += end - frame["at"]
        continue
    images.append(image)
    durations.append(max(20, end - frame["at"]))
# One palette for every frame, from a sample of them all (the page changes colour along the way).
sample = images[:: max(1, len(images) // 12)]
w, h = sample[0].size
mosaic = Image.new("RGB", (w, h * len(sample)))
for n, im in enumerate(sample):
    mosaic.paste(im, (0, h * n))
palette = mosaic.quantize(colors=255, method=Image.Quantize.MEDIANCUT)
quantized = [im.quantize(palette=palette, dither=Image.Dither.NONE) for im in images]
quantized[0].save(dest, save_all=True, append_images=quantized[1:], duration=durations, loop=0, optimize=True, disposal=1)
print(f"{len(quantized)} frames, {sum(durations) / 1000:.1f} s -> {dest} ({dest.stat().st_size // 1024} KB)")
