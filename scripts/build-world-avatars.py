"""Rebuild the built-in PNG avatars from the Little Planet sprites with Pillow 12.1.1."""

import json
from math import ceil, cos, floor, radians, sin
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter


SCRIPT = Path(__file__).resolve()
WORLD = SCRIPT.parent.parent / "public" / "world"
SIZE = 256
RESAMPLE = Image.Resampling.LANCZOS


def corner_mask():
    # Trim the extreme corners outside the circular display area, including
    # corners where the square crop intersects the character's clothes.
    scale = 4
    mask = Image.new("L", (SIZE * scale, SIZE * scale))
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, SIZE * scale - 1, SIZE * scale - 1), radius=10 * scale, fill=255
    )
    return mask.resize((SIZE, SIZE), RESAMPLE)


def reflection(x, y, angle):
    u, v = cos(angle), sin(angle)
    a, b, d = 1 - 2 * u * u, -2 * u * v, 1 - 2 * v * v
    return a, b, x - a * x - b * y, b, d, y - b * x - d * y


def restore_pigment(art, spec):
    """Reverse the colored mark on the hat while leaving its seams in place."""
    left, top, right, bottom = spec["box"]
    patch = art.crop((left, top, right, bottom))
    allowed = Image.new("1", patch.size)
    ImageDraw.Draw(allowed).polygon(
        [(x - left, y - top) for x, y in spec["pigment_polygon"]], fill=1
    )
    pixels = list(patch.get_flattened_data())
    seeds = Image.new("L", patch.size)
    seeds.putdata([
        255 if region and r - g >= spec["red_green_threshold"] else 0
        for region, (r, g, _, _) in zip(allowed.get_flattened_data(), pixels)
    ])
    # Include the antialiased pixels around each stroke.
    pigment = list(seeds.filter(ImageFilter.MaxFilter(5)).get_flattened_data())
    cx, cy = spec["center"]
    affine = reflection(cx - left, cy - top, radians(spec["angle_deg"]))
    corrected = []
    for index, channel in enumerate(spec["fabric_rgb"]):
        residual = [p[index] - channel if mask else 0 for p, mask in zip(pixels, pigment)]
        layer = Image.new("F", patch.size)
        layer.putdata(residual)
        mirrored = layer.transform(
            patch.size, Image.Transform.AFFINE, affine, Image.Resampling.BICUBIC
        )
        corrected.append([
            min(255, max(0, round(p[index] - old + new)))
            for p, old, new in zip(pixels, residual, mirrored.get_flattened_data())
        ])
    patch.putdata(list(zip(*corrected, patch.getchannel("A").get_flattened_data())))
    art.paste(patch, (left, top))


def restore_logo(art, spec):
    """Reflect the mark across its local vertical axis and softly blend the edges."""
    if spec["method"] == "pigment":
        restore_pigment(art, spec)
        return
    cx, cy = spec["center"]
    width, height = spec["half_extent"]
    feather = spec["feather"]
    angle = radians(spec["angle_deg"])
    u, v = cos(angle), sin(angle)
    reach_x = abs(u) * width + abs(v) * height
    reach_y = abs(v) * width + abs(u) * height
    left, top = floor(cx - reach_x), floor(cy - reach_y)
    right, bottom = ceil(cx + reach_x), ceil(cy + reach_y)

    # Reflection matrix I - 2*n*n^T, where n is the tilted horizontal axis.
    a, b, c, _, d, f = reflection(cx, cy, angle)
    patch = art.transform(
        (right - left, bottom - top), Image.Transform.AFFINE,
        (a, b, c + a * left + b * top, b, d, f + b * left + d * top),
        Image.Resampling.BICUBIC,
    )
    mask = Image.new("L", patch.size)
    for y in range(mask.height):
        for x in range(mask.width):
            dx, dy = x + left + 0.5 - cx, y + top + 0.5 - cy
            edge = min(width - abs(u * dx + v * dy), height - abs(-v * dx + u * dy))
            blend = min(1.0, max(0.0, edge / feather))
            mask.putpixel((x, y), round(255 * blend**2 * (3 - 2 * blend)))
    art.paste(patch, (left, top), mask)


def crop_bounds(spec):
    # Retain the original Pillow crop's geometric center when size parity changes.
    half = spec["size"] / 2
    offset = spec["center_offset"]
    x, y = spec["cx"] + offset, spec["cy"] + offset
    return x - half, y - half, x + half, y + half


def build_avatar(spec, corners):
    with Image.open(WORLD / "assets" / spec["source"]) as sprite:
        art = sprite.convert("RGBA")
    if spec["flip_x"]:
        art = art.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    if spec.get("logo"):
        restore_logo(art, spec["logo"])
    drawing = ImageDraw.Draw(art)
    for polygon in spec["exclude"]:
        drawing.polygon([tuple(point) for point in polygon], fill=(0, 0, 0, 0))

    left, top, right, bottom = crop_bounds(spec)
    origin_x, origin_y = floor(left), floor(top)
    # Pillow pads an out-of-bounds RGBA crop with transparent pixels.
    crop = art.crop((origin_x, origin_y, ceil(right), ceil(bottom)))
    avatar = crop.resize(
        (SIZE, SIZE), RESAMPLE,
        box=(left - origin_x, top - origin_y, right - origin_x, bottom - origin_y),
    )
    avatar.putalpha(ImageChops.multiply(avatar.getchannel("A"), corners))
    avatar.save(WORLD / spec["directory"] / (spec["id"] + ".png"))


if __name__ == "__main__":
    spec = json.loads(SCRIPT.with_suffix(".json").read_text(encoding="utf-8"))
    corners = corner_mask()
    for entry in spec:
        build_avatar(entry, corners)
