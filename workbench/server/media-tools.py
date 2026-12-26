#!/usr/bin/env python3
"""
Flora Studio 确定性媒体处理引擎

Subcommands (all print JSON to stdout):
  normalize-cover     标准化 1200x1200 影棚主图 + 600x600 缩略图
  normalize-specimen  标准化 960x960 纯白底单花标本图
  audit-image         单图体检（尺寸/比例/RGB/边缘纯净度/SHA-256，可选 CIELAB 软色差告警）
  audit-batch         批量体检（供 Auto-QA 一次调用）
  compare-color       单花参考图 vs 1K 成品 CIELAB ΔE 软色差检测（仅 warn 非硬拦截）
  render-specimen     Pillow 柔和植物标本渲染（Demo 新花材）
  dominant-color      提取参考图主色（Demo 识花/配色）
"""

import argparse
import colorsys
import hashlib
import io
import json
import math
import os
import random
import re
import sys

from PIL import Image, ImageCms, ImageDraw, ImageFilter, ImageOps

STUDIO_BG = (246, 246, 248)  # #F6F6F8
WHITE = (255, 255, 255)


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def ensure_parent(path):
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def to_srgb_rgb(image, bg=WHITE):
    """EXIF 旋转 + ICC 转 sRGB + 透明底合成 + RGB 化"""
    im = image
    icc = im.info.get("icc_profile") if hasattr(im, "info") else None
    if icc:
        try:
            src_profile = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            dst_profile = ImageCms.createProfile("sRGB")
            converted = ImageCms.profileToProfile(im, src_profile, dst_profile, outputMode="RGB")
            im = converted
        except Exception:
            pass
    has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
    if has_alpha:
        rgba = im.convert("RGBA")
        background = Image.new("RGBA", rgba.size, tuple(bg) + (255,))
        background.alpha_composite(rgba)
        im = background.convert("RGB")
    elif im.mode != "RGB":
        im = im.convert("RGB")
    return im


def load_rgb(path, bg=WHITE):
    with Image.open(path) as raw:
        raw.load()
        im = ImageOps.exif_transpose(raw)
        # 复制后脱离 with 上下文
        if im is raw:
            im = raw.copy()
        else:
            im.load()
    return to_srgb_rgb(im, bg=bg)


def apply_channel_gains(im, gains):
    bands = im.split()
    out_bands = []
    for band, gain in zip(bands, gains):
        if abs(gain - 1.0) < 0.0005:
            out_bands.append(band)
            continue
        lut = [min(255, max(0, int(round(v * gain)))) for v in range(256)]
        out_bands.append(band.point(lut))
    return Image.merge("RGB", out_bands)


def gentle_white_balance(im):
    """只针对高亮低饱和像素做 ±3% 温和白平衡，避免把花色洗灰"""
    small = im.copy()
    small.thumbnail((128, 128), Image.Resampling.BILINEAR)
    pixels = list(small.getdata())
    if not pixels:
        return im
    bright = []
    for r, g, b in pixels:
        mx, mn = max(r, g, b), min(r, g, b)
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        if lum >= 200 and (mx - mn) <= 28:
            bright.append((r, g, b))
    if len(bright) < max(8, len(pixels) * 0.02):
        return im
    avg = [sum(p[i] for p in bright) / len(bright) for i in range(3)]
    target = sum(avg) / 3.0
    if target <= 0:
        return im
    gains = [min(1.03, max(0.97, target / (channel if channel > 1 else 1))) for channel in avg]
    return apply_channel_gains(im, gains)


def sample_corner_bg(im, patch=10):
    w, h = im.size
    pts = []
    for x0, y0 in ((0, 0), (w - patch, 0), (0, h - patch), (w - patch, h - patch)):
        crop = im.crop((max(0, x0), max(0, y0), min(w, x0 + patch), min(h, y0 + patch)))
        pts.extend(list(crop.getdata()))
    if not pts:
        return None
    r = sorted(p[0] for p in pts)[len(pts) // 2]
    g = sorted(p[1] for p in pts)[len(pts) // 2]
    b = sorted(p[2] for p in pts)[len(pts) // 2]
    return (r, g, b)


def white_point_correct(im):
    """如果四角是接近纯白/浅灰的中性背景，将其温和映射到纯白，兼容 multiply 叠底"""
    bg = sample_corner_bg(im)
    if not bg:
        return im
    r, g, b = bg
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    spread = max(r, g, b) - min(r, g, b)
    if lum < 230 or spread > 18:
        return im
    gains = [min(1.12, max(1.0, 255.0 / (c if c > 1 else 1))) for c in (r, g, b)]
    return apply_channel_gains(im, gains)


def fit_contain(im, target_w, target_h, bg=WHITE, padding_ratio=0.05):
    inner_w = max(1, int(round(target_w * (1 - 2 * padding_ratio))))
    inner_h = max(1, int(round(target_h * (1 - 2 * padding_ratio))))
    w, h = im.size
    scale = min(inner_w / w, inner_h / h)
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    resized = im.resize((new_w, new_h), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (target_w, target_h), bg)
    x = (target_w - new_w) // 2
    y = (target_h - new_h) // 2
    canvas.paste(resized, (x, y))
    return canvas


def _median_rgb(pixels, fallback=STUDIO_BG):
    if not pixels:
        return fallback
    rs = sorted(int(p[0]) for p in pixels)
    gs = sorted(int(p[1]) for p in pixels)
    bs = sorted(int(p[2]) for p in pixels)
    mid = len(pixels) // 2
    return (rs[mid], gs[mid], bs[mid])


def _sample_edge_rows(content, strip, side):
    """采样左/右外缘每一行的中位色并平滑，返回 1×h 色带图"""
    w, h = content.size
    strip = max(1, min(int(strip), w))
    x0 = 0 if side == "left" else w - strip
    crop = content.crop((x0, 0, x0 + strip, h))
    pixels = crop.load()
    rows = [_median_rgb([pixels[x, y] for x in range(strip)]) for y in range(h)]
    radius = max(2, h // 120)
    smooth = []
    for y in range(h):
        y0 = max(0, y - radius)
        y1 = min(h, y + radius + 1)
        n = y1 - y0
        smooth.append(
            (
                sum(rows[i][0] for i in range(y0, y1)) // n,
                sum(rows[i][1] for i in range(y0, y1)) // n,
                sum(rows[i][2] for i in range(y0, y1)) // n,
            )
        )
    band = Image.new("RGB", (1, h))
    band.putdata(smooth)
    return band


def _sample_edge_cols(content, strip, side):
    """采样上/下外缘每一列的中位色并平滑，返回 w×1 色带图"""
    w, h = content.size
    strip = max(1, min(int(strip), h))
    y0 = 0 if side == "top" else h - strip
    crop = content.crop((0, y0, w, y0 + strip))
    pixels = crop.load()
    cols = [_median_rgb([pixels[x, y] for y in range(strip)]) for x in range(w)]
    radius = max(2, w // 120)
    smooth = []
    for x in range(w):
        x0 = max(0, x - radius)
        x1 = min(w, x + radius + 1)
        n = x1 - x0
        smooth.append(
            (
                sum(cols[i][0] for i in range(x0, x1)) // n,
                sum(cols[i][1] for i in range(x0, x1)) // n,
                sum(cols[i][2] for i in range(x0, x1)) // n,
            )
        )
    band = Image.new("RGB", (w, 1))
    band.putdata(smooth)
    return band


def _fade_alpha(length, solid_outer_ratio=0.4):
    """外侧保留纯影棚底色，再平滑过渡到临近画面边缘的墙面色调"""
    length = max(0, int(length))
    if length <= 0:
        return []
    cut = min(length - 1, int(round(length * solid_outer_ratio)))
    span = max(1, length - 1 - cut)
    alpha = []
    for i in range(length):
        if i <= cut:
            t = 0.0
        else:
            t = (i - cut) / float(span)
        t = t * t * (3.0 - 2.0 * t)
        alpha.append(int(round(255 * min(1.0, max(0.0, t)))))
    return alpha


def _mask_image(width, height, row_alpha):
    row = Image.new("L", (max(1, int(width)), 1))
    row.putdata(row_alpha)
    return row.resize((max(1, int(width)), max(1, int(height))), Image.Resampling.NEAREST)


def _column_mask_image(width, height, col_alpha):
    column = Image.new("L", (1, max(1, int(height))))
    column.putdata(col_alpha)
    return column.resize((max(1, int(width)), max(1, int(height))), Image.Resampling.NEAREST)


def _feather_alpha(length, feather, side):
    """内容边缘透明羽化：靠近外缘为 0，向内渐显到 255"""
    length = max(0, int(length))
    feather = max(1, min(int(feather), length))
    alpha = [255] * length
    for i in range(feather):
        t = i / float(max(1, feather - 1))
        value = int(round(255 * min(1.0, max(0.0, t * t * (3.0 - 2.0 * t)))))
        if side == "left" or side == "top":
            alpha[i] = value
        else:
            alpha[length - 1 - i] = value
    return alpha


def edge_extend_cover(im, size=1200, padding_ratio=0.05):
    """非裁切边缘延展融合：保留完整花束主体，用外缘影棚墙面色调平滑延展并过渡到舞台底色 #F6F6F8"""
    src_w, src_h = im.size
    inner = max(1, int(round(size * (1 - 2 * padding_ratio))))
    scale = min(inner / float(src_w), inner / float(src_h))
    new_w = max(1, int(round(src_w * scale)))
    new_h = max(1, int(round(src_h * scale)))
    content = im.resize((new_w, new_h), Image.Resampling.LANCZOS)
    feather = max(16, min(48, min(new_w, new_h) // 30))
    strip = max(12, min(32, min(new_w, new_h) // 40))
    x_left = (size - new_w) // 2
    right_bar = size - (x_left + new_w)
    y_top = (size - new_h) // 2
    bottom_bar = size - (y_top + new_h)

    # 1) 横向延展：左右外缘墙面色调 -> 内容画面
    temp = Image.new("RGB", (size, new_h), STUDIO_BG)
    if x_left > 0:
        left_w = x_left + feather
        band = _sample_edge_rows(content, strip, "left").resize(
            (left_w, new_h), Image.Resampling.BILINEAR
        ).filter(ImageFilter.GaussianBlur(max(4, min(16, x_left / 8.0))))
        left_alpha = _fade_alpha(x_left) + [255] * feather
        temp.paste(band, (0, 0), _mask_image(left_w, new_h, left_alpha))
    if right_bar > 0:
        right_w = right_bar + feather
        band = _sample_edge_rows(content, strip, "right").resize(
            (right_w, new_h), Image.Resampling.BILINEAR
        ).filter(ImageFilter.GaussianBlur(max(4, min(16, right_bar / 8.0))))
        right_alpha = [255] * feather + list(reversed(_fade_alpha(right_bar)))
        temp.paste(band, (size - right_w, 0), _mask_image(right_w, new_h, right_alpha))
    content_rgba = content.convert("RGBA")
    if x_left > 0 or right_bar > 0:
        base_alpha = [255] * new_w
        if x_left > 0:
            base_alpha = _feather_alpha(new_w, feather, "left")
        if right_bar > 0:
            right_alpha = _feather_alpha(new_w, feather, "right")
            base_alpha = [min(a, b) for a, b in zip(base_alpha, right_alpha)]
        mask_h = _mask_image(new_w, new_h, base_alpha).convert("L")
        content_rgba.putalpha(mask_h)
    temp.paste(content_rgba, (x_left, 0), content_rgba)

    # 2) 纵向延展：上下外缘墙面色调 -> 已横向延展的画面
    canvas = Image.new("RGB", (size, size), STUDIO_BG)
    if y_top > 0:
        top_h = y_top + feather
        band = _sample_edge_cols(temp, strip, "top").resize(
            (size, top_h), Image.Resampling.BILINEAR
        ).filter(ImageFilter.GaussianBlur(max(4, min(16, y_top / 8.0))))
        top_alpha = _fade_alpha(y_top) + [255] * feather
        canvas.paste(band, (0, 0), _column_mask_image(size, top_h, top_alpha))
    if bottom_bar > 0:
        bottom_h = bottom_bar + feather
        band = _sample_edge_cols(temp, strip, "bottom").resize(
            (size, bottom_h), Image.Resampling.BILINEAR
        ).filter(ImageFilter.GaussianBlur(max(4, min(16, bottom_bar / 8.0))))
        bottom_alpha = [255] * feather + list(reversed(_fade_alpha(bottom_bar)))
        canvas.paste(band, (0, size - bottom_h), _column_mask_image(size, bottom_h, bottom_alpha))
    temp_rgba = temp.convert("RGBA")
    if y_top > 0 or bottom_bar > 0:
        col_alpha = [255] * new_h
        if y_top > 0:
            col_alpha = _feather_alpha(new_h, feather, "top")
        if bottom_bar > 0:
            bottom_col_alpha = _feather_alpha(new_h, feather, "bottom")
            col_alpha = [min(a, b) for a, b in zip(col_alpha, bottom_col_alpha)]
        mask_v = _column_mask_image(size, new_h, col_alpha).convert("L")
        temp_rgba.putalpha(mask_v)
    canvas.paste(temp_rgba, (0, y_top), temp_rgba)
    return canvas


def save_jpeg(im, out_path, quality=92, optimize=True, progressive=True, subsampling=None):
    ensure_parent(out_path)
    kwargs = {
        "format": "JPEG",
        "quality": int(quality),
        "optimize": bool(optimize),
        "progressive": bool(progressive),
    }
    if subsampling is not None:
        kwargs["subsampling"] = int(subsampling)
    im.save(out_path, **kwargs)


def image_meta(path):
    return {
        "path": os.path.abspath(path),
        "width": Image.open(path).size[0],
        "height": Image.open(path).size[1],
        "bytes": os.path.getsize(path),
        "sha256": sha256_file(path),
    }


def cmd_normalize_cover(args):
    im = load_rgb(args.input, bg=STUDIO_BG)
    src_w, src_h = im.size
    ratio = src_w / src_h if src_h else 1.0
    aspect = getattr(args, "aspect", "1:1") or "1:1"
    if aspect == "3:4":
        target_w, target_h = 1200, 1600
        thumb_w, thumb_h = 600, 800
    else:
        aspect = "1:1"
        target_w, target_h = 1200, 1200
        thumb_w, thumb_h = 600, 600
    target_ratio = target_w / float(target_h)
    # 零白边、零羽化缩框、零色彩篡改：匹配画幅直接高质量等比缩放，非标准画幅居中满幅裁切
    if abs(ratio - target_ratio) <= 0.025:
        main = im.resize((target_w, target_h), Image.Resampling.LANCZOS)
        fit_mode = "direct-resize"
    else:
        main = ImageOps.fit(
            im,
            (target_w, target_h),
            method=Image.Resampling.LANCZOS,
            centering=(0.5, 0.5),
        )
        fit_mode = "center-cover"
    thumb = main.resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
    save_jpeg(main, args.out_main, quality=92, optimize=True, progressive=True, subsampling=0)
    save_jpeg(thumb, args.out_thumb, quality=90, optimize=True, progressive=True, subsampling=1)
    main_meta = image_meta(args.out_main)
    thumb_meta = image_meta(args.out_thumb)
    return {
        "ok": True,
        "command": "normalize-cover",
        "input": os.path.abspath(args.input),
        "outMain": main_meta,
        "outThumb": thumb_meta,
        "outputs": {"main": main_meta, "thumb": thumb_meta},
        "aspect": aspect,
        "background": "studio-clean",
        "source": {
            "width": src_w,
            "height": src_h,
            "ratio": round(ratio, 4),
            "paddingRatio": 0.0,
            "mode": fit_mode,
        },
        "width": target_w,
        "height": target_h,
        "thumbWidth": thumb_w,
        "thumbHeight": thumb_h,
        "bytes": main_meta["bytes"],
        "sha256": main_meta["sha256"],
    }


def cmd_normalize_specimen(args):
    im = load_rgb(args.input, bg=WHITE)
    src_w, src_h = im.size
    ratio = src_w / src_h if src_h else 1.0
    corner = sample_corner_bg(im)
    already_pure_square = (
        abs(ratio - 1.0) <= 0.02
        and corner is not None
        and min(corner) >= 245
        and (max(corner) - min(corner)) <= 8
    )
    if already_pure_square:
        out = white_point_correct(im).resize((960, 960), Image.Resampling.LANCZOS)
        fit_mode = "direct-square"
    else:
        adjusted = white_point_correct(gentle_white_balance(im))
        out = fit_contain(adjusted, 960, 960, bg=WHITE, padding_ratio=0.04)
        fit_mode = "contain-white"
    save_jpeg(out, args.out, quality=93, optimize=True, progressive=True, subsampling=0)
    meta = image_meta(args.out)
    return {
        "ok": True,
        "command": "normalize-specimen",
        "input": os.path.abspath(args.input),
        "out": meta["path"],
        "output": meta,
        "width": 960,
        "height": 960,
        "bytes": meta["bytes"],
        "sha256": meta["sha256"],
        "background": "#FFFFFF",
        "mode": fit_mode,
        "source": {"width": src_w, "height": src_h},
    }


# ─────────────────────────────────────────────────────────────
# 单花参考图 vs 1K 成品 CIELAB ΔE 软色差告警（warn，非硬拦截）
# ─────────────────────────────────────────────────────────────

def _srgb_channel_to_linear(c):
    v = c / 255.0
    if v <= 0.04045:
        return v / 12.92
    return ((v + 0.055) / 1.055) ** 2.4


def rgb_to_lab(r, g, b):
    """sRGB (0..255) -> D65 CIELAB (L*, a*, b*)"""
    rl = _srgb_channel_to_linear(r)
    gl = _srgb_channel_to_linear(g)
    bl = _srgb_channel_to_linear(b)
    x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047
    y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000
    z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883

    def f(t):
        return t ** (1.0 / 3.0) if t > 0.008856 else (7.787 * t + 16.0 / 116.0)

    fx, fy, fz = f(x), f(y), f(z)
    l_val = 116.0 * fy - 16.0
    a_val = 500.0 * (fx - fy)
    b_val = 200.0 * (fy - fz)
    return (l_val, a_val, b_val)


def ciede2000(lab1, lab2):
    """标准 CIEDE2000 色差 ΔE00"""
    l1, a1, b1 = lab1
    l2, a2, b2 = lab2
    c1 = math.hypot(a1, b1)
    c2 = math.hypot(a2, b2)
    c_bar = 0.5 * (c1 + c2)
    c_bar7 = c_bar ** 7
    g = 0.5 * (1.0 - math.sqrt(c_bar7 / (c_bar7 + 25.0 ** 7))) if c_bar > 0 else 0.0
    a1p = (1.0 + g) * a1
    a2p = (1.0 + g) * a2
    c1p = math.hypot(a1p, b1)
    c2p = math.hypot(a2p, b2)

    def hue_deg(ap, bp):
        if ap == 0.0 and bp == 0.0:
            return 0.0
        deg = math.degrees(math.atan2(bp, ap))
        return deg + 360.0 if deg < 0 else deg

    h1p = hue_deg(a1p, b1)
    h2p = hue_deg(a2p, b2)
    dlp = l2 - l1
    dcp = c2p - c1p
    if c1p * c2p == 0.0:
        dhp = 0.0
    else:
        diff = h2p - h1p
        if abs(diff) <= 180.0:
            dhp = diff
        elif diff > 180.0:
            dhp = diff - 360.0
        else:
            dhp = diff + 360.0
    d_hp = 2.0 * math.sqrt(c1p * c2p) * math.sin(math.radians(dhp * 0.5))

    lp_bar = 0.5 * (l1 + l2)
    cp_bar = 0.5 * (c1p + c2p)
    if c1p * c2p == 0.0:
        hp_bar = h1p + h2p
    else:
        if abs(h1p - h2p) <= 180.0:
            hp_bar = 0.5 * (h1p + h2p)
        elif (h1p + h2p) < 360.0:
            hp_bar = 0.5 * (h1p + h2p + 360.0)
        else:
            hp_bar = 0.5 * (h1p + h2p - 360.0)

    t = (
        1.0
        - 0.17 * math.cos(math.radians(hp_bar - 30.0))
        + 0.24 * math.cos(math.radians(2.0 * hp_bar))
        + 0.32 * math.cos(math.radians(3.0 * hp_bar + 6.0))
        - 0.20 * math.cos(math.radians(4.0 * hp_bar - 63.0))
    )
    d_theta = 30.0 * math.exp(-(((hp_bar - 275.0) / 25.0) ** 2))
    cp_bar7 = cp_bar ** 7
    rc = 2.0 * math.sqrt(cp_bar7 / (cp_bar7 + 25.0 ** 7)) if cp_bar > 0 else 0.0
    sl_num = (lp_bar - 50.0) ** 2
    sl = 1.0 + (0.015 * sl_num) / math.sqrt(20.0 + sl_num)
    sc = 1.0 + 0.045 * cp_bar
    sh = 1.0 + 0.015 * cp_bar * t
    rt = -math.sin(math.radians(2.0 * d_theta)) * rc
    return math.sqrt(
        (dlp / sl) ** 2
        + (dcp / sc) ** 2
        + (d_hp / sh) ** 2
        + rt * (dcp / sc) * (d_hp / sh)
    )


def _median_float(values, fallback=0.0):
    if not values:
        return fallback
    s = sorted(values)
    mid = len(s) // 2
    if len(s) % 2 == 1:
        return float(s[mid])
    return 0.5 * (float(s[mid - 1]) + float(s[mid]))


def _sample_flower_color_stats(im, is_foliage=False):
    """
    中心 60% 裁切 + 去纯白棚拍底；非叶材剔除叶绿区间 H ∈ [70°, 160°]。
    返回前景像素 CIELAB / 色度 / 杂色统计。
    """
    w, h = im.size
    x0 = int(round(w * 0.20))
    y0 = int(round(h * 0.20))
    x1 = max(x0 + 1, int(round(w * 0.80)))
    y1 = max(y0 + 1, int(round(h * 0.80)))
    crop = im.crop((x0, y0, x1, y1))
    crop.thumbnail((128, 128), Image.Resampling.BILINEAR)
    pixels = list(crop.getdata())

    fg_labs = []
    fg_rgbs = []
    fg_chromas = []
    fg_sats = []
    chromatic_labs = []
    chromatic_rgbs = []
    filtered_leaf_green = 0
    skipped_bg = 0

    for r, g, b in pixels:
        mx, mn = max(r, g, b), min(r, g, b)
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        # 剔除纯白影棚背景与极暗阴影噪点，同时保留白/奶白花瓣像素
        if (mn >= 248 and (mx - mn) <= 4) or lum < 12:
            skipped_bg += 1
            continue
        h_norm, s_val, v_val = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
        h_deg = h_norm * 360.0
        # 非叶材剔除叶绿区间 H ∈ [70°, 160°]（仅针对有明显绿饱和度的叶茎像素）
        if not is_foliage and 70.0 <= h_deg <= 160.0 and s_val >= 0.14 and v_val >= 0.12:
            filtered_leaf_green += 1
            continue
        lab = rgb_to_lab(r, g, b)
        chroma = math.hypot(lab[1], lab[2])
        fg_labs.append(lab)
        fg_rgbs.append((r, g, b))
        fg_chromas.append(chroma)
        fg_sats.append(s_val)
        if chroma >= 10.0:
            chromatic_labs.append(lab)
            chromatic_rgbs.append((r, g, b))

    # 若中心区域几乎全是接近纯白的白花瓣（像素被严格纯白底判空），回退使用中心全部非极暗像素
    if len(fg_labs) < 12:
        for r, g, b in pixels:
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            if lum < 12:
                continue
            h_norm, s_val, v_val = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
            h_deg = h_norm * 360.0
            if not is_foliage and 70.0 <= h_deg <= 160.0 and s_val >= 0.14 and v_val >= 0.12:
                continue
            lab = rgb_to_lab(r, g, b)
            chroma = math.hypot(lab[1], lab[2])
            fg_labs.append(lab)
            fg_rgbs.append((r, g, b))
            fg_chromas.append(chroma)
            fg_sats.append(s_val)

    all_med_lab = (
        _median_float([p[0] for p in fg_labs], 95.0),
        _median_float([p[1] for p in fg_labs], 0.0),
        _median_float([p[2] for p in fg_labs], 0.0),
    )
    med_chroma = _median_float(fg_chromas, 0.0)
    mean_sat = (sum(fg_sats) / len(fg_sats)) if fg_sats else 0.0
    is_white_cream = (not is_foliage) and all_med_lab[0] >= 75.0 and (med_chroma < 14.0 or mean_sat < 0.14)

    # 彩色花且存在足够花瓣彩色像素时，优先以彩色花瓣像素中位 Lab 代表主色，避免白缝/阴影稀释花色
    use_chromatic = (not is_white_cream) and len(chromatic_labs) >= max(16, int(len(fg_labs) * 0.15))
    rep_labs = chromatic_labs if use_chromatic else fg_labs
    rep_rgbs = chromatic_rgbs if use_chromatic else fg_rgbs
    rep_lab = (
        _median_float([p[0] for p in rep_labs], all_med_lab[0]),
        _median_float([p[1] for p in rep_labs], all_med_lab[1]),
        _median_float([p[2] for p in rep_labs], all_med_lab[2]),
    )
    rep_rgb = _median_rgb(rep_rgbs, WHITE)
    contaminated = sum(1 for c in fg_chromas if c >= 20.0)
    contaminated_ratio = (contaminated / len(fg_chromas)) if fg_chromas else 0.0

    return {
        "totalSamples": len(pixels),
        "foregroundSamples": len(fg_labs),
        "skippedBackground": skipped_bg,
        "filteredLeafGreen": filtered_leaf_green,
        "medianLab": [round(rep_lab[0], 2), round(rep_lab[1], 2), round(rep_lab[2], 2)],
        "rawLab": rep_lab,
        "medianChroma": round(med_chroma, 2),
        "meanSaturation": round(mean_sat, 4),
        "contaminatedRatio": round(contaminated_ratio, 4),
        "isWhiteOrCream": is_white_cream,
        "hex": f"#{rep_rgb[0]:02X}{rep_rgb[1]:02X}{rep_rgb[2]:02X}",
    }


def compare_specimen_color(reference_path, output_path, category="cut-flower"):
    """
    单花参考图 vs 1K 成品 CIELAB ΔE 软色差告警（严格仅返回 pass / warn，绝不硬拦截）。
    - 中心 60% 裁切
    - 非叶材剔除叶绿区间 H ∈ [70°, 160°]
    - 低饱和白/奶白花跳过色相比较，改检杂色串染
    """
    is_foliage = str(category or "").strip().lower() == "foliage"
    ref_im = load_rgb(reference_path, bg=WHITE)
    out_im = load_rgb(output_path, bg=WHITE)
    ref_stats = _sample_flower_color_stats(ref_im, is_foliage=is_foliage)
    out_stats = _sample_flower_color_stats(out_im, is_foliage=is_foliage)

    ref_lab = ref_stats["rawLab"]
    out_lab = out_stats["rawLab"]
    de00 = round(ciede2000(ref_lab, out_lab), 2)
    de76 = round(
        math.sqrt(
            (out_lab[0] - ref_lab[0]) ** 2
            + (out_lab[1] - ref_lab[1]) ** 2
            + (out_lab[2] - ref_lab[2]) ** 2
        ),
        2,
    )
    delta_c = round(out_stats["medianChroma"] - ref_stats["medianChroma"], 2)

    if ref_stats["isWhiteOrCream"]:
        mode = "white-cream-contamination"
        warn = (
            (out_stats["medianChroma"] >= 18.0 and delta_c >= 8.0)
            or out_stats["contaminatedRatio"] >= 0.18
            or de00 >= 18.0
        )
        level = "warn" if warn else "pass"
        warning = (
            f"低饱和白/奶白花检测到杂色串染风险（成品色度 C*={out_stats['medianChroma']}，杂色像素占比 {round(out_stats['contaminatedRatio'] * 100, 1)}%，ΔE00={de00}），建议人工目视核对"
            if warn
            else ""
        )
    else:
        mode = "cielab-delta-e"
        warn = de00 >= 16.0
        level = "warn" if warn else "pass"
        warning = (
            f"单花参考图与成品色差偏大（CIELAB ΔE00={de00} ≥ 16，参考 {ref_stats['hex']} vs 成品 {out_stats['hex']}），建议人工核对花色"
            if warn
            else ""
        )

    return {
        "ok": True,
        "advisoryOnly": True,
        "level": level,
        "mode": mode,
        "category": "foliage" if is_foliage else "cut-flower",
        "cropRatio": 0.6,
        "leafGreenFiltered": not is_foliage,
        "deltaE": de00,
        "deltaE2000": de00,
        "deltaE76": de76,
        "deltaC": delta_c,
        "reference": {
            "path": os.path.abspath(reference_path),
            "lab": ref_stats["medianLab"],
            "chroma": ref_stats["medianChroma"],
            "meanSaturation": ref_stats["meanSaturation"],
            "isWhiteOrCream": ref_stats["isWhiteOrCream"],
            "filteredLeafGreen": ref_stats["filteredLeafGreen"],
            "hex": ref_stats["hex"],
        },
        "output": {
            "path": os.path.abspath(output_path),
            "lab": out_stats["medianLab"],
            "chroma": out_stats["medianChroma"],
            "meanSaturation": out_stats["meanSaturation"],
            "contaminatedRatio": out_stats["contaminatedRatio"],
            "filteredLeafGreen": out_stats["filteredLeafGreen"],
            "hex": out_stats["hex"],
        },
        "warning": warning,
    }


def cmd_compare_color(args):
    result = compare_specimen_color(args.reference, args.output, category=args.category)
    return {"command": "compare-color", **result}


# ─────────────────────────────────────────────────────────────
# Pillow 植物标本渲染（Demo 新花材）
# ─────────────────────────────────────────────────────────────

def hex_to_rgb(value, fallback=(180, 180, 190)):
    if not isinstance(value, str):
        return fallback
    m = re.match(r"^#?([0-9a-fA-F]{6})$", value.strip())
    if not m:
        return fallback
    h = m.group(1)
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def mix_rgb(a, b, t):
    return tuple(int(round(a[i] * (1 - t) + b[i] * t)) for i in range(3))


def shade_rgb(c, factor):
    if factor >= 1:
        return mix_rgb(c, (255, 255, 255), min(1.0, factor - 1.0))
    return tuple(min(255, max(0, int(round(v * factor)))) for v in c)


def rotated_ellipse_points(cx, cy, rx, ry, angle_deg, steps=28):
    pts = []
    angle = math.radians(angle_deg)
    ca, sa = math.cos(angle), math.sin(angle)
    for i in range(steps):
        t = 2 * math.pi * i / steps
        x = rx * math.cos(t)
        y = ry * math.sin(t)
        pts.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return pts


def draw_leaf(draw, cx, cy, length, width, angle, color, vein_color=None, alpha=255):
    fill = tuple(color[:3]) + (alpha,)
    pts = rotated_ellipse_points(cx, cy, length / 2, width / 2, angle)
    draw.polygon(pts, fill=fill)
    if vein_color:
        vein = tuple(vein_color[:3]) + (alpha,)
        rad = math.radians(angle)
        x1 = cx - math.cos(rad) * length * 0.42
        y1 = cy - math.sin(rad) * length * 0.42
        x2 = cx + math.cos(rad) * length * 0.42
        y2 = cy + math.sin(rad) * length * 0.42
        draw.line([(x1, y1), (x2, y2)], fill=vein, width=max(2, int(width * 0.055)))
    return pts


def draw_lobed_leaf(draw, cx, cy, length, width, angle, color, shade, lobes=3):
    """银叶菊风格深裂叶：用多段圆弧叠出柔和裂片"""
    rad = math.radians(angle)
    ca, sa = math.cos(rad), math.sin(rad)
    # 主叶轴为角度方向；用多边形基础叶 + 两侧圆裂片
    base_pts = []
    for t in range(0, 21):
        u = -0.5 + t / 20
        half = width * 0.32 * math.sin(math.pi * (u + 0.5))
        x = u * length
        y = half
        base_pts.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    for t in range(0, 21):
        u = 0.5 - t / 20
        half = width * 0.32 * math.sin(math.pi * (u + 0.5))
        x = u * length
        y = -half
        base_pts.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    draw.polygon(base_pts, fill=color)
    for side in (-1, 1):
        for k in range(lobes):
            u = -0.28 + (k + 0.5) * (0.56 / lobes)
            lobe_len = width * (0.36 - 0.04 * k)
            lx = u * length
            ly = side * width * 0.22
            px = cx + lx * ca - ly * sa
            py = cy + lx * sa + ly * ca
            lobe_angle = angle + side * 42
            pts = rotated_ellipse_points(px, py, lobe_len * 0.55, lobe_len * 0.32, lobe_angle)
            draw.polygon(pts, fill=shade if k % 2 else color)
    draw.line(
        [
            (cx - ca * length * 0.46, cy - sa * length * 0.46),
            (cx + ca * length * 0.46, cy + sa * length * 0.46),
        ],
        fill=shade_rgb(color, 0.86),
        width=max(2, int(width * 0.04)),
    )


def render_delphinium(draw, palette, rng, scale):
    blue = hex_to_rgb(palette[0] if palette else "#6F9BE6", (111, 155, 230))
    light = hex_to_rgb(palette[1] if len(palette) > 1 else "#BBD2F6", (187, 210, 246))
    deep = mix_rgb(blue, (46, 64, 138), 0.35)
    stem_green = (116, 148, 112)
    leaf_green = mix_rgb(stem_green, (82, 118, 88), 0.4)
    center = (250, 244, 204)
    cx = 960 * scale
    base_y = 1720 * scale
    top_y = 350 * scale

    # 主茎微弧
    stem_pts = []
    for i in range(30):
        t = i / 29
        y = base_y + (top_y - base_y) * t
        x = cx + math.sin(t * math.pi * 0.9) * 38 * scale
        stem_pts.append((x, y))
    draw.line(stem_pts, fill=stem_green, width=int(11 * scale), joint="curve")

    # 基生掌状叶
    for side, ty, angle in ((-1, 0.86, -146), (1, 0.92, -34), (-1, 0.75, -155), (1, 0.7, -26)):
        sx = cx + side * 42 * scale
        sy = base_y + (top_y - base_y) * ty
        for k in range(5):
            a = angle + (k - 2) * 24
            draw_leaf(
                draw,
                sx + math.cos(math.radians(a)) * 75 * scale,
                sy + math.sin(math.radians(a)) * 75 * scale,
                170 * scale,
                52 * scale,
                a,
                mix_rgb(leaf_green, light, 0.06 + 0.04 * k),
                shade_rgb(leaf_green, 0.82),
            )

    # 侧枝与花序
    blossoms = []
    positions = [0.16, 0.24, 0.32, 0.4, 0.48, 0.56, 0.64, 0.72, 0.8, 0.58, 0.42, 0.3]
    for idx, t in enumerate(positions):
        y = top_y + (base_y - top_y) * t
        stem_x = cx + math.sin(((base_y - y) / (base_y - top_y)) * math.pi * 0.9) * 38 * scale
        side = -1 if idx % 2 == 0 else 1
        branch_len = (128 - 44 * t) * scale
        bx = stem_x + side * branch_len
        by = y - (32 - 10 * t) * scale
        draw.line([(stem_x, y), (bx, by)], fill=shade_rgb(stem_green, 0.92), width=int(5 * scale))
        blossoms.append((bx, by, 1.0 - 0.28 * t, idx))
    # 顶部花苞
    blossoms.append((cx + 26 * scale, top_y + 24 * scale, 0.62, 99))

    for bx, by, size_factor, idx in blossoms:
        hue_shift = (idx % 4) / 4.0
        base_color = mix_rgb(blue, light, 0.15 + 0.35 * hue_shift)
        edge_color = mix_rgb(base_color, deep, 0.2)
        r = 43 * scale * size_factor
        for petal in range(5):
            a = -90 + petal * 72 + (idx * 11) % 24
            px = bx + math.cos(math.radians(a)) * r * 0.52
            py = by + math.sin(math.radians(a)) * r * 0.52
            pts = rotated_ellipse_points(px, py, r * 0.66, r * 0.44, a + 90)
            draw.polygon(pts, fill=base_color if petal % 2 == 0 else edge_color)
        # 花心与蜜叶
        draw.ellipse([bx - r * 0.26, by - r * 0.26, bx + r * 0.26, by + r * 0.26], fill=center)
        draw.ellipse([bx - r * 0.12, by - r * 0.12, bx + r * 0.12, by + r * 0.12], fill=(230, 198, 108))
        # 花距细线
        draw.line(
            [
                (bx, by + r * 0.15),
                (bx + (rng.random() - 0.5) * r * 0.4, by + r * 0.78),
            ],
            fill=shade_rgb(base_color, 0.82),
            width=max(2, int(3 * scale)),
        )


def render_tweedia(draw, palette, rng, scale):
    blue = hex_to_rgb(palette[0] if palette else "#8AB8E8", (138, 184, 232))
    pale = mix_rgb(blue, (255, 255, 255), 0.55)
    stem_green = (132, 158, 128)
    leaf_green = mix_rgb(stem_green, (176, 196, 168), 0.45)
    white = (255, 255, 255)
    base_x, base_y = 960 * scale, 1730 * scale
    stems = [
        ((-1, 0.86), 470, 300),
        ((0.06, 1.0), 470, 270),
        ((1, 0.82), 430, 310),
        ((0.55, 0.68), 300, 220),
        ((-0.62, 0.72), 320, 230),
    ]
    for (dx, height_ratio), offset_x, top_x in stems:
        pts = []
        for i in range(26):
            t = i / 25
            y = base_y - (base_y - 360 * scale) * height_ratio * t
            x = base_x + dx * 120 * scale * t + math.sin(t * math.pi) * offset_x * 0.35 * scale
            pts.append((x, y))
        draw.line(pts, fill=stem_green, width=int(7 * scale), joint="curve")
        # 对生绒毛叶
        for k in range(9):
            t = 0.14 + k * 0.085
            x, y = pts[min(len(pts) - 1, int(t * (len(pts) - 1)))]
            side = -1 if k % 2 == 0 else 1
            draw_leaf(
                draw,
                x + side * 26 * scale,
                y - 10 * scale,
                82 * scale,
                30 * scale,
                -30 * side - 20,
                mix_rgb(leaf_green, (230, 236, 228), 0.22),
                shade_rgb(leaf_green, 0.86),
            )
        # 顶端与中段星形花
        for k, t in enumerate((0.98, 0.76, 0.58)):
            x, y = pts[min(len(pts) - 1, int(t * (len(pts) - 1)))]
            r = (62 - k * 10) * scale
            for petal in range(5):
                a = -90 + petal * 72 + k * 12
                px = x + math.cos(math.radians(a)) * r * 0.56
                py = y + math.sin(math.radians(a)) * r * 0.56
                pts_p = rotated_ellipse_points(px, py, r * 0.6, r * 0.34, a + 90)
                draw.polygon(pts_p, fill=mix_rgb(blue, pale, 0.15 + 0.12 * (petal % 2)))
            # 星形副花冠
            for petal in range(5):
                a = -54 + petal * 72
                px = x + math.cos(math.radians(a)) * r * 0.25
                py = y + math.sin(math.radians(a)) * r * 0.25
                draw.polygon(rotated_ellipse_points(px, py, r * 0.23, r * 0.16, a + 90), fill=pale)
            draw.ellipse([x - r * 0.16, y - r * 0.16, x + r * 0.16, y + r * 0.16], fill=white)
            draw.ellipse([x - r * 0.07, y - r * 0.07, x + r * 0.07, y + r * 0.07], fill=(240, 226, 160))


def render_dusty_miller(draw, palette, rng, scale):
    silver = hex_to_rgb(palette[0] if palette else "#C7D0CC", (199, 208, 204))
    silver_light = mix_rgb(silver, (255, 255, 255), 0.36)
    silver_dark = mix_rgb(silver, (118, 138, 128), 0.36)
    stem = (138, 152, 140)
    base = (960 * scale, 1720 * scale)
    branches = [(-1, 0.95, 330), (-0.45, 0.8, 250), (0.05, 1.0, 280), (0.55, 0.78, 240), (1, 0.9, 320)]
    for idx, (dx, height_ratio, spread) in enumerate(branches):
        top_x = base[0] + dx * spread * scale
        top_y = base[1] - 1120 * scale * height_ratio
        mid_x = base[0] + dx * spread * 0.4 * scale + (18 if dx < 0 else -18) * scale
        mid_y = base[1] - 600 * scale * height_ratio
        draw.line([(base[0], base[1]), (mid_x, mid_y), (top_x, top_y)], fill=stem, width=int(8 * scale), joint="curve")
        for k in range(6):
            t = 0.22 + k * 0.145
            x = (1 - t) ** 2 * base[0] + 2 * (1 - t) * t * mid_x + t ** 2 * top_x
            y = (1 - t) ** 2 * base[1] + 2 * (1 - t) * t * mid_y + t ** 2 * top_y
            side = -1 if (k + idx) % 2 == 0 else 1
            angle = -90 + side * (44 - k * 3) - dx * 12
            length = (150 - k * 9) * scale
            width = (88 - k * 5) * scale
            lx = x + math.cos(math.radians(angle)) * length * 0.36
            ly = y + math.sin(math.radians(angle)) * length * 0.36
            draw_lobed_leaf(
                draw,
                lx,
                ly,
                length,
                width,
                angle,
                silver_light if (k + idx) % 3 else silver,
                silver_dark,
                lobes=3,
            )
        # 顶端新生裂叶
        draw_lobed_leaf(draw, top_x, top_y, 118 * scale, 70 * scale, -90, silver_light, silver_dark, lobes=2)


def render_lily(draw, palette, rng, scale):
    main = hex_to_rgb(palette[0] if palette else "#F4EFE4", (244, 239, 228))
    pink = hex_to_rgb(palette[1] if len(palette) > 1 else "#F3CED8", (243, 206, 216))
    stem = (112, 146, 108)
    leaf = mix_rgb(stem, (160, 186, 144), 0.45)
    base = (960 * scale, 1730 * scale)
    top = (960 * scale, 350 * scale)
    draw.line([base, (980 * scale, 1050 * scale), top], fill=stem, width=int(10 * scale), joint="curve")
    for k in range(8):
        t = 0.18 + k * 0.095
        y = base[1] - (base[1] - top[1]) * t
        x = base[0] + math.sin(t * math.pi) * 18 * scale
        side = -1 if k % 2 == 0 else 1
        draw_leaf(draw, x + side * 118 * scale, y - 40 * scale, 270 * scale, 62 * scale, -90 + side * 38, leaf, shade_rgb(leaf, 0.82))
    flowers = [(915 * scale, 520 * scale, 1.0, -18), (1040 * scale, 760 * scale, 0.84, 22), (860 * scale, 860 * scale, 0.72, -34)]
    for fx, fy, sz, tilt in flowers:
        r = 150 * scale * sz
        petal_colors = [mix_rgb(main, pink, 0.12), mix_rgb(main, pink, 0.32), mix_rgb(main, pink, 0.55)]
        for petal in range(6):
            a = tilt - 90 + petal * 60
            px = fx + math.cos(math.radians(a)) * r * 0.58
            py = fy + math.sin(math.radians(a)) * r * 0.58
            pts = rotated_ellipse_points(px, py, r * 0.72, r * 0.3, a + 90)
            draw.polygon(pts, fill=petal_colors[petal % 3])
            # 花脉柔线
            draw.line(
                [
                    (fx + math.cos(math.radians(a)) * r * 0.15, fy + math.sin(math.radians(a)) * r * 0.15),
                    (fx + math.cos(math.radians(a)) * r * 1.12, fy + math.sin(math.radians(a)) * r * 1.12),
                ],
                fill=shade_rgb(petal_colors[petal % 3], 0.94),
                width=max(2, int(3 * scale)),
            )
        draw.ellipse([fx - r * 0.14, fy - r * 0.14, fx + r * 0.14, fy + r * 0.14], fill=(220, 168, 94))
        for stamen in range(6):
            a = tilt + stamen * 60
            ex = fx + math.cos(math.radians(a)) * r * 0.5
            ey = fy + math.sin(math.radians(a)) * r * 0.5
            draw.line([(fx, fy), (ex, ey)], fill=(224, 178, 104), width=max(3, int(4 * scale)))
            draw.ellipse([ex - 9 * scale, ey - 9 * scale, ex + 9 * scale, ey + 9 * scale], fill=(192, 124, 78))


def render_generic_flower(draw, palette, rng, scale, style="rose"):
    primary = hex_to_rgb(palette[0] if palette else "#F0B7C8", (240, 183, 200))
    light = hex_to_rgb(palette[1] if len(palette) > 1 else "#FBE7EE", (251, 231, 238))
    leaf = (122, 154, 118)
    base = (960 * scale, 1720 * scale)
    cx, cy = 960 * scale, 780 * scale
    draw.line([base, (cx + 24 * scale, cy + 210 * scale), (cx + 10 * scale, cy + 80 * scale)], fill=leaf, width=int(10 * scale), joint="curve")
    for k, ang in enumerate((-152, -28, 152, 28)):
        ly = base[1] - (330 + k * 90) * scale
        side = -1 if k % 2 == 0 else 1
        draw_leaf(draw, cx + side * 150 * scale, ly, 240 * scale, 72 * scale, ang, mix_rgb(leaf, light, 0.12), shade_rgb(leaf, 0.82))

    if style == "daisy":
        r = 190 * scale
        for i in range(14):
            a = i * (360 / 14)
            px = cx + math.cos(math.radians(a)) * r * 0.62
            py = cy + math.sin(math.radians(a)) * r * 0.62
            draw.polygon(rotated_ellipse_points(px, py, r * 0.64, r * 0.19, a + 90), fill=mix_rgb(light, (255, 255, 255), 0.4))
        draw.ellipse([cx - r * 0.32, cy - r * 0.32, cx + r * 0.32, cy + r * 0.32], fill=(244, 202, 92))
        draw.ellipse([cx - r * 0.19, cy - r * 0.19, cx + r * 0.19, cy + r * 0.19], fill=(226, 170, 62))
    else:
        # 层叠花园玫瑰
        layers = 7
        for layer in range(layers):
            t = layer / (layers - 1)
            radius = (250 - 172 * t) * scale
            petal_color = mix_rgb(light, primary, 0.25 + 0.65 * t)
            count = 7 - (layer % 2)
            for i in range(count):
                a = (i * 360 / count + layer * 24 + rng.random() * 6) % 360
                px = cx + math.cos(math.radians(a)) * radius * 0.38
                py = cy + math.sin(math.radians(a)) * radius * 0.38
                pts = rotated_ellipse_points(px, py, radius * 0.62, radius * 0.46, a)
                draw.polygon(pts, fill=petal_color)
                draw.line(
                    [pts[0], (cx + (px - cx) * 0.45, cy + (py - cy) * 0.45)],
                    fill=shade_rgb(petal_color, 0.92),
                    width=max(2, int(2.4 * scale)),
                )
        draw.ellipse([cx - 58 * scale, cy - 58 * scale, cx + 58 * scale, cy + 58 * scale], fill=mix_rgb(primary, (176, 98, 112), 0.34))
        for i in range(4):
            a = i * 90 + 24
            px = cx + math.cos(math.radians(a)) * 28 * scale
            py = cy + math.sin(math.radians(a)) * 28 * scale
            draw.polygon(rotated_ellipse_points(px, py, 34 * scale, 22 * scale, a), fill=mix_rgb(primary, (255, 255, 255), 0.18))


def detect_specimen_style(spec):
    combined = " ".join(str(spec.get(k, "")) for k in ("id", "name", "latin", "style", "kind")).lower()
    if "delphinium" in combined or "飞燕" in combined or "翠雀" in combined:
        return "delphinium"
    if "tweedia" in combined or "蓝星" in combined or "oxypetalum" in combined:
        return "tweedia"
    if "dusty" in combined or "银叶菊" in combined or "jacobaea" in combined or "senecio" in combined:
        return "dusty"
    if "lily" in combined or "百合" in combined:
        return "lily"
    if "daisy" in combined or "菊" in combined or "chamomile" in combined:
        return "daisy"
    if "rose" in combined or "玫瑰" in combined or "月季" in combined:
        return "rose"
    return "generic"


def cmd_render_specimen(args):
    with open(args.spec_json, "r", encoding="utf-8") as f:
        spec = json.load(f)
    if isinstance(spec, list):
        spec = spec[0] if spec else {}
    palette = spec.get("palette") or spec.get("orb") or ["#E8A6BC", "#FBE7EE", "#7FA883"]
    style = spec.get("style") or detect_specimen_style(spec)
    seed_text = f"{spec.get('id','')}|{spec.get('name','')}|{style}"
    rng = random.Random(int(hashlib.sha256(seed_text.encode("utf-8")).hexdigest()[:16], 16))
    # 逻辑坐标基于 1920×1920 画布（中心 x=960），渲染后按内容包围盒居中缩放到 960×960
    scale = 1.0
    canvas = Image.new("RGBA", (1920, 1920), (255, 255, 255, 0))
    draw = ImageDraw.Draw(canvas)

    if style == "delphinium":
        render_delphinium(draw, palette, rng, scale)
    elif style == "tweedia":
        render_tweedia(draw, palette, rng, scale)
    elif style == "dusty":
        render_dusty_miller(draw, palette, rng, scale)
    elif style == "lily":
        render_lily(draw, palette, rng, scale)
    elif style == "daisy":
        render_generic_flower(draw, palette, rng, scale, style="daisy")
    else:
        render_generic_flower(draw, palette, rng, scale, style="rose")

    padding_ratio = 0.18
    inner = int(round(960 * (1 - 2 * padding_ratio)))
    bbox = canvas.getbbox()
    final = Image.new("RGB", (960, 960), WHITE)
    content_box = None
    if bbox:
        cropped = canvas.crop(bbox)
        fit_scale = min(inner / float(cropped.width), inner / float(cropped.height))
        target_w = max(1, int(round(cropped.width * fit_scale)))
        target_h = max(1, int(round(cropped.height * fit_scale)))
        resized = cropped.resize((target_w, target_h), Image.Resampling.LANCZOS)
        offset_x = (960 - target_w) // 2
        offset_y = (960 - target_h) // 2
        final.paste(resized, (offset_x, offset_y), resized)
        content_box = (offset_x, offset_y, offset_x + target_w, offset_y + target_h)
    save_jpeg(final, args.out, quality=93, optimize=True, progressive=True, subsampling=0)
    meta = image_meta(args.out)
    return {
        "ok": True,
        "command": "render-specimen",
        "out": meta["path"],
        "output": meta,
        "width": 960,
        "height": 960,
        "bytes": meta["bytes"],
        "sha256": meta["sha256"],
        "style": style,
        "background": "#FFFFFF",
        "paddingRatio": padding_ratio,
        "contentBox": content_box,
        "spec": {"id": spec.get("id"), "name": spec.get("name"), "latin": spec.get("latin")},
    }


def cmd_dominant_color(args):
    inputs = args.input if isinstance(args.input, list) else [args.input]
    buckets = {}
    total_weight = 0.0
    all_rgb = [0, 0, 0]
    all_count = 0
    for path in inputs:
        try:
            im = load_rgb(path, bg=WHITE)
        except Exception:
            continue
        im = im.resize((96, 96), Image.Resampling.BILINEAR)
        for r, g, b in im.getdata():
            h, s, v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            if lum < 18:
                continue
            # 压低纯白/极浅灰与低饱和棚拍背景权重，突出花材真实色彩
            sat_weight = max(0.0, s) ** 1.6
            bg_weight = 0.02 if ((lum > 232 and s < 0.1) or s < 0.055) else 1.0
            weight = bg_weight * (0.02 + sat_weight * 1.8) * (0.35 + v * 0.65)
            key = (r // 28, g // 28, b // 28)
            entry = buckets.get(key)
            if entry is None:
                entry = {"weight": 0.0, "r": 0.0, "g": 0.0, "b": 0.0, "count": 0}
                buckets[key] = entry
            entry["weight"] += weight
            entry["r"] += r * weight
            entry["g"] += g * weight
            entry["b"] += b * weight
            entry["count"] += 1
            total_weight += weight
            all_rgb[0] += r
            all_rgb[1] += g
            all_rgb[2] += b
            all_count += 1
    ranked = sorted(buckets.values(), key=lambda x: x["weight"], reverse=True)[:8]
    colors = []
    for entry in ranked:
        if entry["weight"] <= 0:
            continue
        r = int(round(entry["r"] / entry["weight"]))
        g = int(round(entry["g"] / entry["weight"]))
        b = int(round(entry["b"] / entry["weight"]))
        colors.append(
            {
                "hex": f"#{r:02X}{g:02X}{b:02X}",
                "rgb": [r, g, b],
                "ratio": round(entry["weight"] / total_weight, 4) if total_weight > 0 else 0.0,
            }
        )
    dominant = colors[0]["hex"] if colors else "#F298B8"
    avg_hex = "#F298B8"
    if all_count > 0:
        avg_hex = "#{:02X}{:02X}{:02X}".format(
            int(round(all_rgb[0] / all_count)),
            int(round(all_rgb[1] / all_count)),
            int(round(all_rgb[2] / all_count)),
        )
    return {
        "ok": True,
        "command": "dominant-color",
        "inputs": [os.path.abspath(p) for p in inputs],
        "dominant": dominant,
        "averageHex": avg_hex,
        "colors": colors,
    }


# ─────────────────────────────────────────────────────────────
# 体检 audit-image / audit-batch
# ─────────────────────────────────────────────────────────────

EXPECTED_SPECS = {
    "cover": {"width": 1200, "height": 1200, "ratio": 1.0, "edge": "studio", "threshold": 0.72, "maxBytes": 10 * 1024 * 1024},
    "specimen": {"width": 960, "height": 960, "ratio": 1.0, "edge": "white", "threshold": 0.9, "maxBytes": 5 * 1024 * 1024},
}


def edge_stats(im):
    w, h = im.size
    thickness = max(4, int(round(min(w, h) * 0.02)))
    step = 2 if min(w, h) >= 600 else 1
    pixels = im.load()
    pure_white = 0
    light_neutral = 0
    studio = 0
    count = 0
    sum_r = sum_g = sum_b = 0.0
    sum_lum = 0.0
    sum_chroma = 0.0

    def visit(x, y):
        nonlocal pure_white, light_neutral, studio, count, sum_r, sum_g, sum_b, sum_lum, sum_chroma
        r, g, b = pixels[x, y]
        mx, mn = max(r, g, b), min(r, g, b)
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        chroma = mx - mn
        if mn >= 250:
            pure_white += 1
        if lum >= 165 and chroma <= 26:
            light_neutral += 1
        if abs(r - 246) <= 16 and abs(g - 246) <= 16 and abs(b - 248) <= 16:
            studio += 1
        sum_r += r
        sum_g += g
        sum_b += b
        sum_lum += lum
        sum_chroma += chroma
        count += 1

    for y in range(0, h, step if h > 1 else 1):
        if y < thickness or y >= h - thickness:
            for x in range(0, w, step):
                visit(x, y)
        else:
            for x in range(0, thickness, step):
                visit(x, y)
            for x in range(max(thickness, w - thickness), w, step):
                visit(x, y)
    if count == 0:
        return {
            "thickness": thickness,
            "samples": 0,
            "pureWhiteRatio": 0.0,
            "lightNeutralRatio": 0.0,
            "studioBgRatio": 0.0,
            "meanRGB": [0, 0, 0],
            "meanLuminance": 0.0,
            "meanChroma": 0.0,
        }
    return {
        "thickness": thickness,
        "samples": count,
        "pureWhiteRatio": round(pure_white / count, 4),
        "lightNeutralRatio": round(light_neutral / count, 4),
        "studioBgRatio": round(studio / count, 4),
        "meanRGB": [round(sum_r / count, 1), round(sum_g / count, 1), round(sum_b / count, 1)],
        "meanLuminance": round(sum_lum / count, 2),
        "meanChroma": round(sum_chroma / count, 2),
    }


def audit_image_core(path, kind="cover", expected_width=None, expected_height=None, reference_path=None, category="cut-flower"):
    resolved = os.path.abspath(path)
    kind = kind if kind in EXPECTED_SPECS else "cover"
    spec = EXPECTED_SPECS[kind]
    base = {
        "ok": False,
        "readable": False,
        "decoded": False,
        "kind": kind,
        "path": resolved,
        "bytes": None,
        "sha256": None,
        "issues": [],
    }
    if not os.path.isfile(resolved):
        base["error"] = "文件不存在"
        base["issues"].append("文件不存在")
        return base
    try:
        base["bytes"] = os.path.getsize(resolved)
        base["sha256"] = sha256_file(resolved)
        with Image.open(resolved) as probe:
            probe.verify()
        im = Image.open(resolved)
        im.load()
        fmt = im.format
        mode = im.mode
        width, height = im.size
        base["readable"] = True
        base["decoded"] = True
    except Exception as exc:
        base["error"] = f"图片无法解码：{exc}"
        base["issues"].append(base["error"])
        return base

    ew = int(expected_width) if expected_width else spec["width"]
    eh = int(expected_height) if expected_height else spec["height"]
    ratio = round(width / height, 6) if height else 0.0
    expected_ratio = ew / eh if eh else 1.0
    dimensions_ok = width == ew and height == eh
    ratio_ok = abs((width / height if height else 0) - expected_ratio) <= 0.015
    mode_ok = mode == "RGB"
    format_ok = fmt in ("JPEG", "MPO")
    bytes_size = base["bytes"]
    size_ok = bytes_size is not None and bytes_size > 0 and bytes_size <= spec["maxBytes"]

    try:
        rgb_im = to_srgb_rgb(im, bg=WHITE)
    except Exception:
        rgb_im = im.convert("RGB")
    stats = edge_stats(rgb_im)
    edge_mode = spec["edge"]
    if edge_mode == "white":
        purity = stats["pureWhiteRatio"]
    elif edge_mode == "studio":
        purity = stats["lightNeutralRatio"]
    else:
        purity = stats["lightNeutralRatio"]
    edge_ok = True if edge_mode == "none" else purity >= spec["threshold"]
    if expected_width or expected_height:
        # 非标准派生尺寸（如 600 缩略图 / 540 轻版帧）沿用 kind 的边缘标准
        pass

    issues = []
    if not dimensions_ok:
        issues.append(f"尺寸 {width}×{height} 不符合期望 {ew}×{eh}")
    if not ratio_ok:
        issues.append(f"比例 {ratio} 不符合期望 {round(expected_ratio, 4)}")
    if not mode_ok:
        issues.append(f"色彩模式 {mode} 非 RGB")
    if not format_ok:
        issues.append(f"格式 {fmt} 非 JPEG")
    if not size_ok:
        issues.append(f"文件大小 {bytes_size} 超出限制 {spec['maxBytes']}")
    if not edge_ok:
        metric_name = "纯白" if edge_mode == "white" else "浅灰白中性"
        issues.append(f"外圈{metric_name}占比 {purity} 低于阈值 {spec['threshold']}")

    base.update(
        {
            "ok": len(issues) == 0,
            "format": fmt,
            "mode": mode,
            "isRgb": mode_ok,
            "isJpeg": format_ok,
            "width": width,
            "height": height,
            "ratio": ratio,
            "expected": {"width": ew, "height": eh, "ratio": round(expected_ratio, 4)},
            "dimensionsOk": dimensions_ok,
            "ratioOk": ratio_ok,
            "modeOk": mode_ok,
            "formatOk": format_ok,
            "sizeOk": size_ok,
            "sizeKB": round(bytes_size / 1024, 2) if bytes_size else 0,
            "maxBytes": spec["maxBytes"],
            "edge": {
                **stats,
                "mode": edge_mode,
                "threshold": spec["threshold"],
                "ok": edge_ok,
            },
            "edgePurity": purity,
            "edgePureWhiteRatio": stats["pureWhiteRatio"],
            "edgeLightNeutralRatio": stats["lightNeutralRatio"],
            "edgeOk": edge_ok,
            "checks": {
                "readable": True,
                "decoded": True,
                "dimensions": dimensions_ok,
                "ratio": ratio_ok,
                "rgb": mode_ok,
                "jpeg": format_ok,
                "size": size_ok,
                "edge": edge_ok,
            },
            "issues": issues,
        }
    )
    if reference_path and kind == "specimen" and os.path.isfile(os.path.abspath(reference_path)):
        try:
            color_diff = compare_specimen_color(reference_path, resolved, category=category)
            base["colorDiff"] = color_diff
            if color_diff.get("level") == "warn" and color_diff.get("warning"):
                base["warnings"] = [color_diff["warning"]]
        except Exception as exc:
            base["colorDiff"] = {"ok": False, "advisoryOnly": True, "level": "warn", "error": str(exc)}
    return base


def cmd_audit_image(args):
    return audit_image_core(
        args.input,
        args.kind,
        args.expected_width,
        args.expected_height,
        reference_path=getattr(args, "reference", None),
        category=getattr(args, "category", "cut-flower"),
    )


def cmd_audit_batch(args):
    if args.spec_json == "-":
        data = json.load(sys.stdin)
    else:
        with open(args.spec_json, "r", encoding="utf-8") as f:
            data = json.load(f)
    items = data if isinstance(data, list) else data.get("items") or data.get("files") or []
    results = []
    for item in items:
        if not isinstance(item, dict):
            item = {"path": str(item)}
        path = item.get("path") or item.get("input") or ""
        kind = item.get("kind") or "cover"
        result = audit_image_core(
            path,
            kind,
            item.get("expectedWidth") or item.get("width"),
            item.get("expectedHeight") or item.get("height"),
            reference_path=item.get("referencePath") or item.get("reference"),
            category=item.get("category") or "cut-flower",
        )
        for key in ("id", "label", "role"):
            if key in item:
                result[key] = item[key]
        results.append(result)
    return {"ok": True, "command": "audit-batch", "count": len(results), "results": results}


def build_parser():
    parser = argparse.ArgumentParser(prog="media-tools.py")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("normalize-cover")
    p.add_argument("--input", required=True)
    p.add_argument("--out-main", required=True)
    p.add_argument("--out-thumb", required=True)
    p.add_argument("--aspect", default="1:1", choices=["1:1", "3:4"])

    p = sub.add_parser("normalize-specimen")
    p.add_argument("--input", required=True)
    p.add_argument("--out", required=True)

    p = sub.add_parser("audit-image")
    p.add_argument("--input", required=True)
    p.add_argument("--kind", default="cover", choices=["cover", "specimen"])
    p.add_argument("--expected-width", type=int, default=None)
    p.add_argument("--expected-height", type=int, default=None)
    p.add_argument("--reference", default=None)
    p.add_argument("--category", default="cut-flower", choices=["cut-flower", "foliage"])

    p = sub.add_parser("audit-batch")
    p.add_argument("--spec-json", required=True)

    p = sub.add_parser("compare-color")
    p.add_argument("--reference", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--category", default="cut-flower", choices=["cut-flower", "foliage"])

    p = sub.add_parser("render-specimen")
    p.add_argument("--spec-json", required=True)
    p.add_argument("--out", required=True)

    p = sub.add_parser("dominant-color")
    p.add_argument("--input", action="append", required=True)

    return parser


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "normalize-cover":
            payload = cmd_normalize_cover(args)
        elif args.command == "normalize-specimen":
            payload = cmd_normalize_specimen(args)
        elif args.command == "audit-image":
            payload = cmd_audit_image(args)
        elif args.command == "audit-batch":
            payload = cmd_audit_batch(args)
        elif args.command == "compare-color":
            payload = cmd_compare_color(args)
        elif args.command == "render-specimen":
            payload = cmd_render_specimen(args)
        elif args.command == "dominant-color":
            payload = cmd_dominant_color(args)
        else:
            raise ValueError(f"未知子命令：{args.command}")
        emit(payload)
        return 0
    except Exception as exc:
        emit({"ok": False, "command": getattr(args, "command", ""), "error": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
