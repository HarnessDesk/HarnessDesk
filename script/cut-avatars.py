# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pillow==13.0.0", "scipy==1.18.1"]
# ///
"""Cut shipped portrait PNGs from the transparent character sheets."""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ASSETS = Path(__file__).resolve().parents[1] / "assets"
AVATARS = ASSETS / "avatars"
SHEETS = (
    ("heritage-1", 4, 3, "black blue violet reviewer guardian builder scout lead astronaut ninja sprout party"),
    ("heritage-2", 4, 3, "wizard samurai winter dj chef scientist pilot shinobi cowboy alien knight beach"),
    ("whale-white", 1, 1, "white"),
    ("roles", 2, 2, "code-reviewer release-checker implementer security-reviewer"),
    ("woodland", 3, 3, "red-panda hedgehog rabbit corgi badger koala fox capybara frog"),
    ("ocean", 3, 3, "octopus manta-ray anglerfish seal boxfish axolotl penguin narwhal hermit-crab"),
    ("workshop", 3, 3, "desk-lamp keycap radio camera spool espresso clock sharpener toolbox"),
    ("greenhouse", 3, 3, "mushroom cactus acorn pea sunflower snowdrop saturn moon raincloud"),
    ("leads", 5, 2, "dex-neutral dex-working dex-done dex-alert dex-sleeping lex-neutral lex-working lex-done lex-alert lex-sleeping"),
)


def gutters(counts, divisions):
    """Find the emptiest row/column near each nominal divider."""
    extent = len(counts)
    boundaries = [0]
    step = extent / divisions
    for index in range(1, divisions):
        center = index * step
        radius = step * 0.34
        region = np.arange(round(center - radius), round(center + radius))
        candidates = region[counts[region] == counts[region].min()]
        boundaries.append(int(candidates[np.argmin(abs(candidates - center))]))
    return boundaries + [extent]


def cut_cell(tile):
    """Discard stray pieces from adjacent cells before centering a face."""
    alpha = np.array(tile.getchannel("A"))
    components, _ = ndimage.label(alpha > 20)
    areas = np.bincount(components.ravel())
    areas[0] = 0
    significant = areas >= max(28, areas.max() * 0.005)
    keep = ndimage.binary_dilation(significant[components], iterations=3)
    alpha[~keep] = 0
    tile.putalpha(Image.fromarray(alpha))
    return tile.crop(tile.getbbox())


def write_face(tile, folder, name, size):
    face = tile.copy()
    side = round(size * 0.91)
    face.thumbnail((side, side), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (size, size))
    canvas.paste(face, ((size - face.width) // 2, (size - face.height) // 2))
    output = folder / str(size) / f"{name}.png"
    output.parent.mkdir(exist_ok=True, parents=True)
    canvas.save(output, optimize=True)


def main():
    portraits = []
    for sheet, columns, rows, names in SHEETS:
        with Image.open(AVATARS / "source" / f"{sheet}.png") as source:
            image = source.convert("RGBA")
        opaque = np.array(image.getchannel("A")) > 64
        y_edges = gutters(opaque.sum(axis=1), rows)
        ids = iter(names.split())
        for top, bottom in zip(y_edges, y_edges[1:]):
            x_edges = gutters(opaque[top:bottom].sum(axis=0), columns)
            for left, right in zip(x_edges, x_edges[1:]):
                name = next(ids)
                face = cut_cell(image.crop((left, top, right, bottom)))
                if sheet == "leads":
                    write_face(face, ASSETS / "lead", name, 112)
                    if name.endswith("-neutral"):
                        write_face(face, ASSETS / "lead", name, 48)
                else:
                    portraits.append(name)
                    if name in {"blue", "black", "white"}:
                        masters = ASSETS / "brand" / "mascots"
                        masters.mkdir(parents=True, exist_ok=True)
                        face.save(masters / f"{name}.png", optimize=True)
                    for size in (64, 128, 384):
                        write_face(face, AVATARS, name, size)
        if next(ids, None) is not None:
            raise ValueError(f"Extra portrait names in {sheet}")

    columns = 10
    preview = Image.new("RGB", (columns * 64, ((len(portraits) + columns - 1) // columns) * 64), "#edf0f5")
    for index, name in enumerate(portraits):
        with Image.open(AVATARS / "64" / f"{name}.png") as face:
            preview.paste(face, (index % columns * 64, index // columns * 64), face)
    preview.save(AVATARS / "preview.png", optimize=True)


if __name__ == "__main__":
    main()
