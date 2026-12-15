"""Cutout annotations and matte processing for production room art."""

import numpy as np
from PIL import Image, ImageOps
from scipy import ndimage

PADDING = 10
LONG_SIDE = 960

# These are art-review annotations on the 1024px masters. New art needs its own
# reviewed seeds and preservation samples. A near-white component alone cannot
# distinguish a cutout opening from a headband, sock, eye highlight or cushion.
SPRITES = {
    "xiaofeiyu_idle": ("小肥鱼 · 站立", "character", 132, (495, 1004),
                       [(766, 485), (290, 508), (813, 598), (233, 604), (762, 710), (748, 772)],
                       [(448, 85), (468, 659), (435, 923), (530, 323), (796, 402)]),
    "xiaofeiyu_happy": ("小肥鱼 · 摸头开心", "character", 132, (518, 999),
                        [(259, 506), (816, 505), (848, 605), (762, 773)],
                        [(461, 92), (494, 674), (465, 883), (584, 955), (796, 402)]),
    "xiaofeiyu_sit": ("小肥鱼 · 坐姿", "character", 126, (412, 822),
                      [(799, 498), (295, 503), (773, 576), (232, 609), (852, 621), (788, 752), (537, 808)],
                      [(473, 96), (490, 695), (342, 861), (431, 347), (748, 401)]),
    "desk_scholar": ("学术书案", "furniture", 224, (512, 946),
                     [(425, 648), (599, 648)], [(782, 443), (857, 374), (298, 146)]),
    "lounge_sofa": ("奶白双人沙发", "furniture", 180, (512, 822),
                     [], [(395, 299), (624, 299), (350, 584), (668, 584), (311, 469)]),
    "music_speaker": ("星韵留声音响", "furniture", 151, (512, 899),
                      [], [(731, 122)]),
}
def cutout(source, anchor, holes, preserve):
    if source.size != (1024, 1024):
        raise ValueError("Review the cutout annotations for this source resolution")
    rgb = np.asarray(source, dtype=np.float32)
    near_white = (rgb.min(axis=2) >= 229) & (np.ptp(rgb, axis=2) <= 23)
    labels, _ = ndimage.label(near_white)
    border_labels = np.unique(np.concatenate((labels[0], labels[-1], labels[:, 0], labels[:, -1])))
    exterior = np.isin(labels, border_labels[border_labels != 0])
    removed = exterior.copy()
    for x, y in holes:
        component = labels == labels[y, x]
        if not near_white[y, x] or removed[y, x] or not 8 <= component.sum() <= 12000:
            raise ValueError(f"Background opening at {(x, y)} no longer matches its annotation")
        if np.median(rgb[component].min(axis=1)) < 246:
            raise ValueError(f"Background opening at {(x, y)} is no longer neutral white")
        removed |= component

    if not exterior[0, 0] or any(removed[y, x] for x, y in preserve):
        raise ValueError("Invalid exterior mask or protected white detail")

    # The annotated background is almost white. Use the local dark stroke as
    # the foreground reference, only along the narrow matte transition.
    background = np.median(rgb[exterior], axis=0)
    distance = ndimage.distance_transform_edt(~removed)
    blend = (distance > 0) & (distance <= 3)
    ink = ndimage.minimum_filter(rgb.min(axis=2), size=5)[blend]
    pixels = rgb[blend]
    coverage = np.clip(
        (background - pixels).max(axis=1) / np.maximum(30, background.min() - ink),
        0, 1,
    )
    coverage[coverage < 0.12] = 0
    coverage[coverage > 0.94] = 1
    alpha = np.where(removed, 0.0, 1.0)
    alpha[blend] = coverage
    corrected = rgb.copy()
    corrected[blend] = background + (pixels - background) / np.maximum(coverage[:, None], 0.01)

    # Remove detached JPEG flecks without deleting intentional large components.
    islands, _ = ndimage.label(alpha > 0, structure=np.ones((3, 3)))
    sizes = np.bincount(islands.ravel())
    flecks = (sizes <= 24) & (np.arange(len(sizes)) != 0)
    alpha[flecks[islands]] = 0
    corrected[alpha == 0] = 0
    if any(alpha[y, x] != 1 for x, y in preserve):
        raise ValueError("A protected material is no longer fully opaque")
    rgba = Image.fromarray(np.dstack((corrected, alpha * 255)).clip(0, 255).round().astype("uint8"))
    box = rgba.getbbox()
    cropped = rgba.crop(box)
    original_size = cropped.size
    scale = (LONG_SIDE - PADDING * 2) / max(cropped.size)
    # Bilinear sampling uses premultiplied alpha and avoids ringing outside
    # the silhouette. Keep the untouched ten-pixel gutter after resizing.
    cropped = cropped.resize(tuple(round(size * scale) for size in cropped.size), Image.Resampling.BILINEAR)
    output = ImageOps.expand(cropped, border=PADDING, fill=(0, 0, 0, 0))
    anchors = [
        (PADDING + (value - offset) * new_size / old_size) / output_size
        for value, offset, new_size, old_size, output_size in
        zip(anchor, box, cropped.size, original_size, output.size)
    ]

    data = np.array(output)
    opacity = data[:, :, 3]
    matte_edge = (opacity > 0) & (opacity < 253)
    # A few subpixel mixtures can be made white again by the resize kernel.
    residual = matte_edge & (data[:, :, :3].min(axis=2) >= 225)
    if residual.any():
        neighbors = ndimage.distance_transform_edt(
            ~(data[:, :, :3].min(axis=2) < 210) | (opacity == 0),
            return_distances=False, return_indices=True,
        )
        data[residual, :3] = data[tuple(neighbors[:, residual])][:, :3]
        output = Image.fromarray(data)
    labels, _ = ndimage.label(opacity > 0, structure=np.ones((3, 3)))
    counts = np.bincount(labels.ravel())[1:]
    noise = int((counts <= 24).sum())
    white_fringe = int(np.count_nonzero(matte_edge & (data[:, :, :3].min(axis=2) >= 225)))
    protected = all(
        opacity[round(PADDING + (y - box[1]) * scale), round(PADDING + (x - box[0]) * scale)] == 255
        for x, y in preserve
    )
    clean_holes = True
    for x, y in holes:
        out_x = round(PADDING + (x - box[0] + 0.5) * cropped.width / original_size[0] - 0.5)
        out_y = round(PADDING + (y - box[1] + 0.5) * cropped.height / original_size[1] - 0.5)
        clean_holes &= bool((opacity[out_y - 1:out_y + 2, out_x - 1:out_x + 2] == 0).any())
    qc = {
        "transparentRatio": round(float((opacity == 0).mean()), 4),
        "isolatedNoiseComponents": noise,
        "removedNoiseComponents": int(flecks.sum()),
        "whiteFringePixels": white_fringe,
        "backgroundOpenings": len(holes),
        "protectedSamples": len(preserve),
        "passed": bool(noise == 0 and white_fringe == 0 and protected and clean_holes
                       and all(0 <= value <= 1 for value in anchors)),
    }
    return output, anchors, qc
