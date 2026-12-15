"""Rebuild articulated arms and gentle chewing expressions from the idle masters."""
import hashlib
import io
import json
import runpy
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[1] / "public/world/assets"
builder = runpy.run_path(str(Path(__file__).with_name("build-world-2d-rigs.py")))
FEMALE_ARMS = {
    "arm_l": ((389, 575), (364, 651)),
    "arm_r": ((632, 574), (669, 654)),
}
# Landmarks traced on 120 by 166 previews of each existing arm crop.
# elbow x/y, palm x/y, shoulder radius, elbow radius, sleeve RGB
TRACES = {
    "xiaofeiyu": [(74,77,21,148,25,23,"252a4b"),(46,77,99,148,27,23,"252a4b")],
    "protagonist": [(66,68,27,146,23,23,"323c55"),(54,68,91,145,23,24,"323c55")],
    "claude": [(71,78,20,145,22,18,"f1e5ce"),(49,78,88,146,22,20,"f1e5ce")],
    "gpt": [(74,74,26,139,22,16,"ada7c3"),(46,74,91,139,22,16,"ada7c3")],
    "gemini": [(74,68,29,142,19,23,"6a638c"),(46,68,89,142,20,24,"6a638c")],
    "kimi": [(80,71,30,139,22,22,"f2f1f8"),(40,71,90,140,23,22,"f2f1f8")],
    "glm": [(76,72,25,140,22,18,"f0eef5"),(44,72,91,136,21,17,"f0eef5")],
    "qwen": [(75,34,29,61,13,13,"454567"),(45,34,83,65,14,13,"454567")],
    "grok": [(78,70,23,142,19,19,"302b39"),(42,70,94,141,19,20,"302b39")],
    "hunyuan": [(70,83,29,147,23,18,"c9e5ba"),(50,83,90,146,23,18,"c9e5ba")],
    "minimax": [(76,65,21,148,20,20,"f4e6dd"),(44,65,85,111,13,20,"f4e6dd")],
}


def quality(image):
    arr = np.asarray(image)
    alpha = arr[:, :, 3]
    labels, _ = ndimage.label(alpha > 0, np.ones((3, 3)))
    noise = int((np.bincount(labels.ravel())[1:] <= 24).sum())
    fringe = int(((alpha > 0) & (alpha < 253) & (arr[:, :, :3].min(2) >= 225)).sum())
    assert noise == fringe == 0, (noise, fringe)
    return dict(whiteFringePixels=fringe, isolatedNoiseComponents=noise, passed=True)


def clean(image):
    arr = np.array(image)
    a = arr[:, :, 3]
    labels, _ = ndimage.label(a > 0, np.ones((3, 3)))
    arr[np.isin(labels, np.flatnonzero(np.bincount(labels.ravel()) <= 24))] = 0
    edge = (a > 0) & (a < 253) & (arr[:, :, :3].min(2) >= 225)
    arr[edge, :3] = np.minimum(arr[edge, :3], 224)
    return Image.fromarray(arr)


def sleeve_half_width(image, elbow, palm):
    # Measure the connected sleeve across the cut perpendicular to the forearm.
    alpha = image.getchannel("A")
    axis = np.subtract(palm, elbow)
    normal = np.array([-axis[1], axis[0]]) / np.linalg.norm(axis)
    half_width = 0
    for side in (-1, 1):
        for distance in range(1, max(image.size) + 1):
            x, y = np.rint(elbow + side * distance * normal).astype(int)
            if not (0 <= x < image.width and 0 <= y < image.height) or alpha.getpixel((x, y)) < 64:
                break
            half_width = max(half_width, distance)
    return half_width


# Visible contours on the right sleeve in the idle master. A small search band
# snaps the traced edge to the line art at the original resolution.
RIGHT = {
 "xiaofeiyu": (51, [
     (28, 12), (25, 14), (26, 17), (25, 18), (23, 16), (19, 18), (19, 22), (23, 25), (21, 31),
     (17, 34), (18, 35), (18, 39), (13, 48), (11, 55), (9, 56), (9, 59), (11, 60), (9, 61),
     (9, 62), (14, 68), (13, 71), (14, 73), (16, 72), (18, 73), (19, 78), (18, 82), (21, 85),
     (21, 89), (23, 91), (24, 94), (23, 98), (27, 103), (27, 109), (24, 113), (29, 114), (33, 120),
     (38, 123), (45, 126), (50, 127), (59, 137), (65, 142), (68, 142), (72, 145), (79, 159),
     (82, 158), (83, 152), (87, 149), (102, 163), (109, 163), (112, 160), (114, 154), (114, 147),
     (116, 146), (115, 142), (112, 137), (102, 128), (102, 125), (99, 122), (99, 120), (91, 110),
     (92, 98), (90, 93), (78, 84), (70, 77), (64, 61), (64, 59), (70, 53), (75, 45), (74, 38),
     (71, 35), (60, 25), (58, 22), (60, 21), (54, 18), (46, 11), (42, 11), (40, 14), (34, 14),
     (32, 15)]),
 "protagonist": (32,[(40,9),(55,20),(67,48),(85,77),(101,98),(105,100),(117,122),(111,128),(118,145),(111,156),(102,161),(94,161),(82,151),(77,146),(73,155),(68,151),(65,138),(59,137),(51,126),(44,108),(40,103),(24,62),(22,40)]),
 "claude": (63,[(31,20),(43,36),(58,59),(72,75),(92,89),(97,99),(96,111),(91,119),(98,128),(104,131),(115,148),(111,159),(101,161),(87,150),(79,143),(78,155),(72,156),(67,139),(63,132),(45,126),(34,119),(29,103),(18,70),(29,79),(46,78),(31,70),(26,58),(24,40)]),
 "gpt": (86,[(46,77),(60,84),(76,96),(91,106),(83,118),(101,128),(111,140),(110,150),(101,153),(82,146),(78,154),(72,160),(67,157),(60,144),(54,142),(46,145),(37,132),(29,117),(29,105)]),
 "qwen": (38,[(25,16),(38,22),(48,34),(64,43),(77,49),(87,58),(91,65),(88,72),(81,68),(78,67),(76,71),(72,67),(63,62),(54,89),(47,101),(37,99),(29,91),(26,74),(22,58),(20,36)]),
 "gemini": (68,[(24,70),(47,65),(57,60),(76,69),(88,82),(88,97),(84,110),(89,119),(105,130),(112,145),(113,155),(107,160),(97,159),(82,149),(78,159),(71,162),(66,153),(60,139),(55,133),(49,125),(33,124),(27,119),(23,108),(17,87)]),
 "kimi": (74,[(12,52),(49,57),(76,75),(87,89),(89,100),(82,110),(100,114),(96,125),(91,129),(99,135),(104,147),(101,157),(95,161),(86,158),(73,146),(68,155),(62,152),(58,141),(53,138),(42,141),(40,134),(43,123),(27,121),(18,108)]),
 "glm": (82,[(30,66),(46,72),(70,85),(76,93),(75,106),(70,111),(80,115),(89,121),(83,129),(94,137),(100,145),(101,153),(97,156),(88,151),(73,138),(65,129),(60,125),(53,116),(39,103),(31,87)]),
 "grok": (59,[(36,48),(51,51),(61,72),(89,96),(96,101),(108,103),(105,116),(101,121),(113,133),(119,147),(114,151),(96,147),(89,142),(90,153),(85,159),(78,154),(69,141),(62,148),(48,153),(43,147),(42,133),(36,122),(29,95),(21,68)]),
 "hunyuan": (41,[(22,1),(38,9),(48,36),(59,55),(70,75),(83,87),(87,100),(86,110),(92,119),(90,125),(107,136),(115,148),(113,158),(105,161),(86,153),(81,148),(80,158),(74,161),(65,151),(63,140),(56,137),(51,129),(37,123),(32,115),(28,95),(14,63),(10,39)]),
}


def traced_arm(name, master, original, right):
    import cv2
    _,_,rw,rh=original.getbbox()
    x,y=right["cropOffset"]
    size=(rw+4-x,rh+4-y)
    box=(x,y,x+size[0],y+size[1])
    rgba=np.asarray(master.crop(box))
    scale=np.array(size)/[120,166]
    _,trace=RIGHT[name]
    rough=np.zeros(rgba.shape[:2],np.uint8)
    cv2.fillPoly(rough,[np.rint(np.array(trace)*scale).astype(np.int32)],1)
    mask=np.where(ndimage.binary_dilation(rough,iterations=4),cv2.GC_PR_BGD,cv2.GC_BGD).astype(np.uint8)
    mask[rough>0]=cv2.GC_PR_FGD
    mask[ndimage.binary_erosion(rough,iterations=5)]=cv2.GC_FGD
    mask[rgba[:,:,3]==0]=cv2.GC_BGD
    cv2.setRNGSeed(7)
    cv2.grabCut(np.ascontiguousarray(rgba[:,:,:3]),mask,None,np.zeros((1,65)),np.zeros((1,65)),3,cv2.GC_INIT_WITH_MASK)
    fg=(mask%2).astype(float)
    aa=ndimage.gaussian_filter(fg,.63)
    arr=rgba.copy()
    arr[:,:,3]=rgba[:,:,3]*aa
    if name == "xiaofeiyu":
        # Remove tiny matte flecks left by the hair behind the navy sleeve.
        # Stop before the lace, preserving its scalloped edge and the hand.
        upper = np.arange(size[1])[:,None] < 105*scale[1]
        matte = ndimage.gaussian_filter(arr[:,:,3]/255., 1.7*scale[0])
        refined = np.clip((matte-.5)*4+.5,0,1)
        fabric = (arr[:,:,3]>230) & (arr[:,:,:3].max(2)<158)
        nearest = ndimage.distance_transform_edt(~fabric,return_distances=False,return_indices=True)
        fringe = upper & (refined>0) & (~fabric)
        arr[fringe,:3] = arr[tuple(nearest)][fringe,:3]
        arr[:,:,3] = np.where(upper,255*refined,arr[:,:,3])
    under=Image.fromarray(arr)
    if name=="protagonist":
        # Open the leading palm. The sleeve cuff and its original ink stay above the wrist.
        hand=Image.new("RGBA",(360,498))
        path=[(204,396)]
        for curve in [(80,134,93,128,104,124),(106,130,110,134,114,139),
                      (120,147,116,151,112,147),(108,143,104,140,102,140),
                      (105,145,112,150,114,154),(116,161,111,162,107,157),
                      (102,153,97,148,95,147),(98,153,103,157,104,161),
                      (104,166,99,165,96,162),(90,157,87,153,85,151),
                      (87,156,89,160,88,162),(85,165,80,160,77,156),
                      (74,150,73,147,72,146),(70,147,70,153,66,154),
                      (60,155,62,149,63,145),(64,140,65,136,68,132)]:
            a=np.array(path[-1])
            b,c,d=np.reshape(curve,(3,2))*3
            for t in np.linspace(0,1,12)[1:]:
                path.append(tuple((1-t)**3*a+3*(1-t)**2*t*b+3*(1-t)*t*t*c+t**3*d))
        draw=ImageDraw.Draw(hand)
        draw.polygon(path,fill="#f9e2cf")
        draw.line(path+[path[0]],fill="#48383c",width=5,joint="curve")
        hand=hand.resize(size,Image.Resampling.LANCZOS)
        arm=np.array(under)
        ys,xs=np.indices(arm.shape[:2])
        # Lower edge of the tilted white cuff in the reference crop.
        cut=140-((xs/scale[0])-64)*.28
        arm[ys/scale[1]>cut]=0
        hand.alpha_composite(Image.fromarray(arm))
        under=hand
    return clean(under)


# Points inside the first clean fabric cross section, in the right-hand
# 120 x 166 trace. The cuff and sleeve below this section keep their outline.
SLEEVE_JOIN = {
    "xiaofeiyu": (38, 69), "protagonist": (52, 60), "claude": (49, 88),
    "gpt": (49, 100), "gemini": (50, 82), "kimi": (46, 76),
    "glm": (48, 85), "qwen": (38, 41), "grok": (45, 78),
    "hunyuan": (43, 65), "minimax": (44, 83),
}


def shoulder_underlay(image, pivot, anchor, color, rest, covered, elbow, original_ink):
    """Fit one concentric cap to the sleeve across its local bone axis."""
    rgba = np.asarray(image)
    alpha = rgba[:, :, 3]
    center = np.array(anchor, dtype=float)
    # Fit the centre and width from the connected fabric, perpendicular to
    # the bone. Ignore detached ornaments and neighbouring strands of hair.
    def section(center, normal):
        widths = []
        for sign in (-1, 1):
            ray = center[:, None] + sign * normal[:, None] * np.arange(max(image.size))
            samples = ndimage.map_coordinates(alpha, ray[::-1], order=1, mode="constant")
            widths.append(np.flatnonzero(samples < 128)[0])
        return np.array(widths)

    for _ in range(3):
        axis = center - pivot
        length = np.linalg.norm(axis)
        axis /= length
        normal = np.array([-axis[1], axis[0]])
        left, right = section(center, normal)
        radius = (left+right) / 2
        assert radius > 3, (pivot, anchor, left, right)
        center += normal * (right-left) / 2

    y, x = np.indices(alpha.shape)
    along = (x-pivot[0])*axis[0] + (y-pivot[1])*axis[1]
    across = (x-pivot[0])*normal[0] + (y-pivot[1])*normal[1]
    # Keep the full round cap in the joint's crop. Flare gently on the way
    # into wider puffed sleeves, matching the measured fabric width at entry.
    rim = min(radius, pivot[0], image.width-1-pivot[0], pivot[1])
    t = np.clip(along / length, 0, 1)
    ease = t*t*(3-2*t)
    width = rim + (radius-rim)*ease
    # Match the tangent of each cloth edge at the attachment. This matters
    # when a mirrored upper arm approaches the cuff at an oblique angle.
    step = min(radius*.25, length*.12)
    slopes = (section(center+step*axis, normal)-section(center-step*axis, normal))/(2*step)
    delta = length * t*t*(t-1)
    tangent = np.clip(slopes, -.8, .8)
    left, right = width + tangent[0]*delta, width + tangent[1]*delta
    cap = np.minimum(left+across,right-across)
    cap = np.where(along<0,rim-np.hypot(across,along),cap)
    solid = alpha >= 128
    cloth = ndimage.distance_transform_edt(solid) - ndimage.distance_transform_edt(~solid)
    # Join silhouettes in distance space, avoiding the translucent double
    # edges of an alpha crossfade. Preserve the entire distal traced image.
    seam = min(length*.13,radius*.35)
    mix = np.clip((along-length+seam)/(2*seam),0,1)
    mix = mix*mix*(3-2*mix)
    edge = cap*(1-mix) + cloth*mix
    fabric = np.array(tuple(bytes.fromhex(color)))
    sample = (np.abs(along-length)<4) & (np.abs(across)<radius*.55) & solid
    if sample.any():
        fabric = np.median(rgba[sample, :3], axis=0)
    ink = fabric * (.80 if np.mean(fabric)>150 else .66)
    inside = np.clip((edge-.5)/max(2,rim*.15),0,1)[:, :, None]
    shade = .97 + .04*np.clip(edge/width,0,1)
    cap_rgb = ink*(1-inside) + fabric*shade[:,:,None]*inside
    # Carry the material at the seam back over the cap, sampling across
    # the actual sleeve. Pulling RGB from the nearest outline would drag
    # stripes of ink into sleeves whose upper half is covered in the master.
    u = np.clip((across+left)/(left+right), .03, .97)
    offset = (2*u-1)*radius
    coords = center[:,None,None]+normal[:,None,None]*offset
    profile = np.stack([ndimage.map_coordinates(rgba[:,:,c],coords[::-1],order=1)
                        for c in range(3)],axis=2)
    reveal = (t**4 * np.clip(np.abs(2*u-1),0,1)**2)[:,:,None]
    cap_rgb = cap_rgb*(1-reveal) + profile*reveal
    color_mix = np.clip((along-.74*length)/(.26*length+seam),0,1)
    color_mix = (color_mix**2*(3-2*color_mix)*alpha/255)[:,:,None]
    result = np.array(rgba)
    proximal = along < length+seam
    result[proximal, :3] = np.clip(cap_rgb*(1-color_mix)+rgba[:,:,:3]*color_mix,0,255)[proximal]
    result[proximal, 3] = np.round(255*np.clip(edge+.5,0,1))[proximal]
    if rest is None:
        # The replacement sleeve has its own pose and a complete shoulder.
        result[result[:,:,3]==0] = 0
        return Image.fromarray(result)
    # Fit the cap inside the visible idle silhouette. Hair/torso coverage
    # permits a full socket on the hidden side. Use signed distances so the
    # exposed edge keeps its ink even where the new contour cuts the cap.
    rest_rgba = np.asarray(rest)
    allowed = covered | (rest_rgba[:, :, 3] >= 128)
    distance = ndimage.distance_transform_edt(allowed) - ndimage.distance_transform_edt(~allowed)
    limit = np.minimum(distance, ndimage.gaussian_filter(distance, 2))
    end = max(length, np.dot(elbow - pivot, axis))
    limit += np.maximum(0, along-end)**2 / max(1, radius)
    # Round off thin tips where an oblique occlusion meets the circular cap.
    intersection = np.minimum(edge, limit)
    rounding = max(3, rim*.34)
    core = intersection >= rounding
    if core.any():
        rounded = rounding - ndimage.distance_transform_edt(~core)
        limit = np.minimum(limit, rounded + np.maximum(0, along-length)*.6)
    trimmed = np.minimum(edge, limit)
    affected = (along < end+2*radius) & (limit < edge)
    cut = np.clip(trimmed + .5, 0, 1)
    result[affected, 3] = np.minimum(result[affected, 3], np.rint(255*cut[affected]))
    stroke = np.clip(trimmed / max(2, rim*.12), 0, 1)[:, :, None]
    lined = ink*(1-stroke) + result[:, :, :3]*stroke
    result[affected, :3] = lined[affected]
    if original_ink:
        # Restore the navigator's hand-drawn dark seam on the exposed side.
        seam = (along < end) & ~covered & (rest_rgba[:, :, 3] >= 128) & (distance < 5)
        result[seam, :3] = rest_rgba[seam, :3]
    result[result[:,:,3]==0] = 0
    return Image.fromarray(result)


def happy_head(im):
    # The polygons follow the fringe, leaving its dark tapered tips intact.
    arr=np.array(im)
    mask=Image.new("L",im.size)
    draw=ImageDraw.Draw(mask)
    draw.polygon([(83,272),(92,253),(109,241),(132,241),(149,250),(159,267),(160,306),(148,318),(105,319),(88,302)],fill=255)
    draw.polygon([(227,265),(237,247),(259,239),(280,239),(306,251),(320,265),(313,290),(297,315),(247,315),(229,301)],fill=255)
    a=np.asarray(mask.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.8)))/255
    rgb=arr[:,:,:3].astype(float)
    valid=(arr[:,:,3]==255)&(rgb[:,:,0]>228)&(rgb[:,:,1]>180)&(rgb[:,:,0]-rgb[:,:,2]>18)
    valid &= ~ndimage.binary_dilation(np.asarray(mask)>0,iterations=7)
    weight=ndimage.gaussian_filter(valid.astype(float),17)
    skin=ndimage.gaussian_filter(rgb*valid[:,:,None],(17,17,0))/np.maximum(.0001,weight[:,:,None])
    arr[:,:,:3]=rgb*(1-a[:,:,None])+skin*a[:,:,None]
    out=Image.fromarray(arr)
    # Supersample the tapered strokes, then composite onto the untouched head.
    ink=Image.new("RGBA",(im.width*3,im.height*3))
    d=ImageDraw.Draw(ink)
    for x,y,w,h in [(89,286,62,18),(232,281,78,20)]:
        t=np.linspace(0,1,80)
        arc=y-h*np.sin(t*np.pi)
        width=1+7*np.sin(t*np.pi)**.65
        coords=list(zip((x+w*t)*3,(arc-width/2)*3))+list(zip(((x+w*t)*3)[::-1],((arc+width/2)*3)[::-1]))
        d.polygon(coords,fill="#4b3439")
    out.alpha_composite(ink.resize(im.size,Image.Resampling.LANCZOS))
    return out


# Bounds of the closed-eye strokes in normalized 200 x 200 head coordinates.
EYES = {
    "protagonist_female": [(34, 90, 72, 117), (104, 88, 145, 116)],
    "claude": [(40, 87, 72, 115), (101, 85, 140, 114)],
    "gemini": [(40, 111, 69, 136), (97, 110, 134, 137)],
    "glm": [(59, 94, 98, 118), (126, 94, 151, 118)],
    "gpt": [(48, 106, 76, 129), (99, 104, 136, 129)],
    "grok": [(20, 111, 64, 133), (98, 107, 148, 132)],
    "hunyuan": [(41, 109, 72, 137), (100, 108, 137, 137)],
    "kimi": [(35, 93, 68, 120), (99, 92, 139, 119)],
    "minimax": [(67, 110, 100, 142), (130, 110, 159, 141)],
    "qwen": [(45, 84, 79, 106), (107, 83, 146, 106)],
    "xiaofeiyu": [(47, 117, 71, 145), (95, 116, 126, 145)],
}


# Independently traced eye silhouettes preserve eyebrows, temples and bangs.
EYE_MASKS = {
    "protagonist_female": [
        [(33,98),(39,94),(43,91),(51,88),(59,89),(65,92),(70,96),(73,103),
         (74,111),(70,118),(63,121),(50,121),(42,117),(37,110)],
        [(103,96),(110,90),(119,87),(127,86),(135,89),(139,93),(146,95),
         (144,104),(142,111),(138,117),(131,121),(117,121),(109,116),(103,107)],
    ],
    "claude": [
        [(39,101.5),(42,94),(46,94),(49.5,88.5),(53,90),(60.5,90),(66.5,92.5),(71,96.5),(72.5,104),(71.5,113.5),(65.5,115.5),(54,114.5),(47,112.5),(43,108.5)],
        [(101,97),(103,92),(110.5,87.5),(120.5,87),(125,88),(128.5,86),(132,89.5),(137.5,91.5),(137.5,94),(140.5,96.5),(138.5,104),(131,111),(123.5,113.5),(110,113),(105,110),(102,106)],
    ],
    "gemini": [
        [(40.5,120.5),(44,115.5),(47.5,112.5),(54.5,110),(61.5,111.5),(67,115),(70,120),(69,130.5),(67,134.5),(53,136),(45.5,132),(43,128.5)],
        [(98.5,120.5),(101.5,114.5),(105.5,112.5),(117,111),(120,112),(120.5,110),(125.5,113.5),(132.5,115.5),(132.5,118.5),(136,120),(133.5,126.5),(125.5,134),(119.5,136.5),(107,136.5),(101,132)],
    ],
    "glm": [
        [(60,102.5),(63.5,98.5),(69.5,96.5),(75,93),(78,94),(86,94.5),(91.5,96.5),(98.5,101),(100,106),(96,118.5),(74,119),(65.5,115)],
        [(128,103),(130.5,97.5),(139,94),(145,94),(149,92.5),(153.5,96),(156,97),(156,109),(150,117.5),(133,119),(128.5,115)],
    ],
    "gpt": [
        [(49,114.5),(50,109),(55,108),(57.5,105.5),(60.5,107),(67,107),(72.5,109.5),(75,115),(75.5,124),(73,128),(63,129),(53.5,125)],
        [(98.5,115),(101.5,109),(108,106),(118.5,106),(122.5,104),(125.5,106.5),(130.5,109),(130.5,111),(134.5,113.5),(132,119.5),(124.5,126.5),(118.5,129),(104.5,128.5),(100,124.5)],
    ],
    "grok": [
        [(21.5,117),(26,115),(31.5,112),(34.5,109),(38.5,111.5),(50,111.5),(59,114.5),(63,118.5),(64,129),(61,132.5),(45,133.5),(32.5,131.5),(26.5,128)],
        [(98,117.5),(104,112),(115.5,109),(126.5,108),(131.5,105.5),(133,108),(141,110),(148.5,111.5),(147,117.5),(142.5,125),(134.5,130.5),(111.5,131),(104,128.5)],
    ],
    "hunyuan": [
        [(42.5,123),(44.5,117),(49.5,114.5),(52,109.5),(55.5,111.5),(62,111.5),(68.5,115),(72,120.5),(72.5,131),(70.5,136.5),(55,137.5),(47.5,133.5)],
        [(99.5,119.5),(104,113),(106.5,111.5),(105.5,109),(116.5,109.5),(124.5,111.5),(129.5,114.5),(135,117),(137,120),(134,129),(127.5,135.5),(110,137.5),(104,133.5)],
    ],
    "kimi": [
        [(35.5,105),(38,99.5),(42,97),(44.5,94),(47.5,95),(55.5,95),(62,97),(67.5,101),(68.5,112.5),(66,119.5),(51,120.5),(42.5,115.5),(38,111.5)],
        [(99,102),(103,96),(110,93.5),(121,93.5),(126.5,94.5),(128,92.5),(132.5,96.5),(139.5,100),(137.5,107.5),(131.5,115),(123.5,119.5),(106.5,119.5),(100,113.5)],
    ],
    "minimax": [
        [(67.5,128),(70.5,119.5),(76,117),(81,110),(84.5,111.5),(92,111),(99,114.5),(102.5,119),(101.5,135.5),(96,141.5),(79.5,142.5),(73,139)],
        [(129.5,122),(132,114),(139,111),(143.5,109),(147.5,108.5),(149,111),(154.5,114.5),(156,123),(153.5,134),(147.5,141.5),(134,141),(129,134.5)],
    ],
    "qwen": [
        [(46,94.5),(49,88),(54,87),(56.5,84),(60,85),(68.5,85),(75,88),(78.5,93),(77.5,102),(74,106),(57.5,106),(50.5,102.5)],
        [(106.5,93.5),(109.5,87),(116,84),(127.5,83.5),(135,85.5),(137.5,84.5),(140.5,87),(145.5,89),(144,96),(138.5,102),(132,105.5),(115.5,105.5),(109,102)],
    ],
    "xiaofeiyu": [
        [(48,132),(49.5,123),(52.5,121),(55,117),(58.5,118),(63.5,118),(69.5,122.5),(72,130),(71.5,141.5),(69,146),(58.5,146),(52,141.5)],
        [(95,128),(98,120),(104,116),(111.5,116.5),(116,118.5),(118,117.5),(121,121),(126,124.5),(125,132.5),(121,140),(115.5,145),(102.5,145.5),(97,141)],
    ],
}


def companion_happy_head(im, name):
    pixels = np.asarray(im)
    rgb = pixels[:, :, :3].astype(float)
    sx, sy = im.width / 200, im.height / 200
    result = rgb.copy()
    ink = Image.new("RGBA", (im.width * 3, im.height * 3))
    pen = ImageDraw.Draw(ink)
    for side, (left, top, right, bottom) in enumerate(EYES[name]):
        w, h = right-left, bottom-top
        mask = Image.new("L",im.size)
        polygon = [(x*sx,y*sy) for x,y in EYE_MASKS[name][side]]
        ImageDraw.Draw(mask).polygon(polygon,fill=255)
        area = np.asarray(mask)>0
        r,g,b = rgb.transpose(2,0,1)
        valid = (r>225)&(g>174)&(r-b>10)&(r-g>6)&(pixels[:,:,3]==255)
        valid &= ~ndimage.binary_dilation(area,iterations=round(2*sx))
        sigma = 8*sx
        weight = ndimage.gaussian_filter(valid.astype(float),sigma)
        skin = ndimage.gaussian_filter(rgb*valid[:,:,None],(sigma,sigma,0))/np.maximum(weight[:,:,None],1e-9)
        feather = 1.0 if name == "protagonist_female" else .43
        blend = np.asarray(mask.filter(ImageFilter.GaussianBlur(feather*sx)))[:,:,None]/255
        result = result*(1-blend)+skin*blend
        t = np.linspace(0,1,90)
        x = (left+w*(.07+.86*t))*sx*3
        y = (top+h*(.63-.24*np.sin(np.pi*t)))*sy*3
        radius = h*sy*3*.067*np.sin(np.pi*t)**.66
        dark = rgb[area & (r<110)]
        color = tuple(np.quantile(dark,.20,axis=0).astype(int)) if len(dark) else (67,48,54)
        pen.polygon(list(zip(x,y-radius))+list(zip(x[::-1],(y+radius)[::-1])),fill=color+(255,))
    out = Image.fromarray(np.dstack((np.clip(result,0,255).astype(np.uint8),pixels[:,:,3])))
    out.alpha_composite(ink.resize(im.size,Image.Resampling.LANCZOS))
    assert np.array_equal(np.asarray(out)[:,:,3],pixels[:,:,3])
    return out


def main(only=None, heads_only=False, output=ROOT):
    manifest=output/"manifest.json"
    initial=manifest.read_bytes()
    data=json.loads(initial)
    entries={v["id"]:v for v in data["assets"]}
    pending={}
    def publish(key,image,template):
        qc=quality(image)
        entry=entries.get(key)
        if entry is None:
            entry=dict(template,id=key,name=key.split("_part_")[-1],file=key+".png",webp=key+".webp")
            entries[key]=entry
            data["assets"].append(entry)
        entry.update(width=image.width,height=image.height,qc=qc)
        for fmt in ("png","webp"):
            buf=io.BytesIO()
            image.save(buf,format=fmt,**({"lossless":True,"method":4,"exact":True} if fmt=="webp" else {}))
            raw=buf.getvalue()
            if fmt=="webp":
                decoded=Image.open(io.BytesIO(raw)).convert("RGBA")
                assert quality(decoded)==qc and decoded.size==image.size
                assert np.array_equal(np.asarray(decoded),np.asarray(image))
            entry[fmt+"Version"]=hashlib.sha256(raw).hexdigest()[:16]
            pending[output/(key+"."+fmt)]=raw

    for base,rig in data["rigs"].items():
        if only and base != only:
            continue
        name=base.removesuffix("_idle")
        if heads_only:
            key = base + "_part_head"
            image = Image.open(output/(key+".png")).convert("RGBA")
            rig["happyHead"] = key+"_happy"
            publish(rig["happyHead"], happy_head(image) if name=="protagonist" else companion_happy_head(image,name), entries[key])
            continue
        master=Image.open(output/(base+".png")).convert("RGBA")
        spec=builder["RIGS"][base]
        cloth=builder["CLOTHING"].get(base)
        original=builder["partition"](master,spec,builder["polygon"](master.size,cloth) if cloth else False)
        composed=Image.new("RGBA",master.size)
        for index,part in enumerate(rig["parts"]):
            key=part["assetId"]
            offset=part["cropOffset"]
            image=Image.open(output/(key+".png")).convert("RGBA")
            if name == "protagonist_female":
                # The base partition already continues the ivory sleeve
                # under the capelet and includes both complete hands.
                if part["id"] in FEMALE_ARMS:
                    elbow, palm = [np.subtract(builder["female_point"](point), offset)
                                   for point in FEMALE_ARMS[part["id"]]]
                    forearm = np.linalg.norm(palm - elbow)
                    radius = min(sleeve_half_width(image, elbow, palm) + 1, int(.35 * forearm))
                    part.update(elbow=elbow.tolist(), palm=palm.tolist(), elbowRadius=radius,
                                bentAssetId=key + "_bent")
                    publish(part["bentAssetId"], image, entries[key])
                if part["id"] == "head":
                    rig["happyHead"] = key + "_happy"
                    publish(rig["happyHead"], companion_happy_head(image, name), entries[key])
                composed.alpha_composite(image, tuple(offset))
                continue
            # The separated arms reveal the old arm-shaped holes in long back hair.
            # Continue its colour only behind pixels fully covered in the idle master.
            if part["id"] in ("hair_back","hair_l","hair_r"):
                matte=np.asarray(original[part["id"]])
                # Preserve the outer hair silhouette, and bridge the masked-out
                # interior right up to the torso. This also covers antialiased
                # pixels at the old arm boundary when the head tilts.
                import cv2
                visible=Image.new("RGBA",master.size)
                for higher in rig["parts"][index+1:]:
                    visible.alpha_composite(original[higher["id"]])
                covered=np.asarray(visible)[:,:,3]==255
                source=(matte[:,:,3]==255)&~covered
                source &= np.abs(matte[:,:,:3].astype(int)-np.asarray(master)[:,:,:3]).sum(2)<6
                source=ndimage.binary_erosion(source,iterations=4)
                tones={"claude":[174,92,59],"xiaofeiyu":[90,130,182],"gpt":[182,176,202]}
                if name in tones:
                    source &= np.linalg.norm(matte[:,:,:3].astype(float)-tones[name],axis=2)<75
                near,indices=ndimage.distance_transform_edt(~source,return_indices=True)
                hull=np.zeros(matte.shape[:2],np.uint8)
                cv2.fillConvexPoly(hull,cv2.convexHull(cv2.findNonZero((matte[:,:,3]>127).astype(np.uint8))),1)
                hidden=covered&(hull>0)&(near<265)
                layer=matte.copy()
                colours=ndimage.gaussian_filter(matte[tuple(indices)][:,:,:3].astype(float),(6,6,0))
                layer[hidden,:3]=np.clip(colours[hidden]*.96,0,255)
                layer[hidden,3]=255
                cover=Image.fromarray(layer).crop((*offset,*(np.array(offset)+image.size)))
                # Isolated hidden islands can be omitted without altering the static pose.
                image=clean(cover)
                publish(key,image,entries[key])
            if part["id"].startswith("arm_"):
                j=int(part["id"]=="arm_r")
                p=np.subtract(part["pivot"],offset)
                scale=np.array(image.size)/[120,166]
                ex,ey,hx,hy,r1,r2,color=TRACES[name][j]
                e=np.round(scale*[ex,ey]).astype(int)
                palm=np.round(scale*[hx,hy]).astype(int)
                part.update(elbow=e.tolist(),palm=palm.tolist())
                box=(*offset,*(np.array(offset)+image.size))
                old=original[part["id"]].crop(box)
                # The second hand in the master's asymmetric pose supplies a complete
                # cuff and open palm for the heavily occluded leading arm.
                if name in RIGHT:
                    right=next(a for a in rig["parts"] if a["id"]=="arm_r")
                    full=traced_arm(name,master,original["arm_r"],right)
                    if not j:
                        full=full.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
                    full=full.resize(image.size,Image.Resampling.LANCZOS)
                    rex,rey,rhx,rhy,*_=TRACES[name][1]
                    part["elbow"]=np.round(scale*[rex if j else 120-rex,rey]).astype(int).tolist()
                    part["palm"]=np.round(scale*[rhx if j else 120-rhx,rhy]).astype(int).tolist()
                else:
                    # Minimax's right hand holds bread. Both gesture hands use
                    # the free sleeve, while the idle arm keeps the bread.
                    full=old
                    if j:
                        left=original["arm_l"]
                        l,t,r,b=left.getbbox()
                        full=left.crop((l-4,t-4,r+4,b+4)).transpose(Image.Transpose.FLIP_LEFT_RIGHT)
                        full=full.resize(image.size,Image.Resampling.LANCZOS)
                        ex,ey,hx,hy,*_=TRACES[name][0]
                        part["elbow"]=np.round(scale*[120-ex,ey]).astype(int).tolist()
                        part["palm"]=np.round(scale*[120-hx,hy]).astype(int).tolist()
                ax,ay=SLEEVE_JOIN[name]
                anchor=scale*[ax if j else 120-ax,ay]
                cover=Image.new("RGBA",master.size)
                for layer in rig["parts"][index+1:]:
                    cover.alpha_composite(original[layer["id"]])
                hidden=np.asarray(cover.crop(box))[:,:,3]==255
                # MiniMax holds bread in the idle right hand. The waving sleeve
                # comes from the free left arm, which hangs at a different angle.
                shoulder_reference = None if name == "minimax" and j == 1 else old
                full=clean(shoulder_underlay(full,p,anchor,color,shoulder_reference,hidden,np.array(part["elbow"]),name=="protagonist"))
                half_width=sleeve_half_width(full,part["elbow"],part["palm"])
                forearm_length=np.linalg.norm(np.subtract(part["palm"],part["elbow"]))
                part["elbowRadius"]=min(half_width+1,int(.35*forearm_length))
                rest=np.array(old)
                hidden &= np.asarray(full)[:,:,3]>0
                rest[hidden]=np.asarray(full)[hidden]
                image=clean(Image.fromarray(rest))
                publish(key,image,entries[key])
                # Keep the rest outline exact where newly revealed fingers extend past it.
                part["bentAssetId"]=key+"_bent"
                publish(part["bentAssetId"],full,entries[key])
            composed.alpha_composite(image,tuple(offset))
            if part["id"]=="head":
                rig["happyHead"]=key+"_happy"
                publish(rig["happyHead"],happy_head(image) if name=="protagonist" else companion_happy_head(image,name),entries[key])
        assert np.array_equal(np.asarray(composed),np.asarray(master)),base
        print(base,"idle exact",flush=True)
    if manifest.read_bytes()!=initial:
        raise RuntimeError("Manifest changed during generation. Rerun against the new revision.")
    for path,raw in pending.items():
        if not path.exists() or path.read_bytes()!=raw:
            path.write_bytes(raw)
    encoded=(json.dumps(data,ensure_ascii=False,indent=2)+"\n").encode()
    if encoded!=initial:
        from tempfile import NamedTemporaryFile
        with NamedTemporaryFile(dir=output,delete=False) as temp:
            temp.write(encoded)
        Path(temp.name).replace(manifest)

if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rig", choices=builder["RIGS"])
    parser.add_argument("--heads-only", action="store_true")
    parser.add_argument("--output", type=Path, default=ROOT)
    args=parser.parse_args()
    main(args.rig,args.heads_only,args.output)
