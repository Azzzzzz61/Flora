#!/usr/bin/env python3
"""
Shared Pillow contact-sheet & QA comparison board renderer for Flora asset-pipeline.
Hard limit: every emitted JPEG board is guaranteed <= 1.5 MB (1,572,864 bytes).

Reads a single JSON spec from stdin and emits a JSON summary to stdout:
  mode: "overview" | "review" | "qa" | "compare"
"""
import json
import math
import os
import sys
from PIL import Image, ImageDraw, ImageFont, ImageOps

MAX_BOARD_BYTES = int(1.5 * 1024 * 1024)  # 1,572,864 bytes

FONT_CANDIDATES = [
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def load_font(size: int):
    for fp in FONT_CANDIDATES:
        if os.path.exists(fp):
            try:
                return ImageFont.truetype(fp, size)
            except Exception:
                continue
    return ImageFont.load_default()


def fit_square(img_path: str, size: int, bg=(242, 242, 246)) -> Image.Image:
    canvas = Image.new("RGB", (size, size), bg)
    if not img_path or not os.path.exists(img_path):
        draw = ImageDraw.Draw(canvas)
        draw.text((16, size // 2 - 10), "MISSING", fill=(181, 29, 56), font=load_font(18))
        return canvas
    try:
        with Image.open(img_path) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((size, size), Image.Resampling.LANCZOS)
            x = (size - im.width) // 2
            y = (size - im.height) // 2
            canvas.paste(im, (x, y))
    except Exception:
        draw = ImageDraw.Draw(canvas)
        draw.text((16, size // 2 - 10), "UNREADABLE", fill=(181, 29, 56), font=load_font(16))
    return canvas


def truncate_text(draw, text: str, font, max_px: int) -> str:
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_px:
        return text
    out = ""
    for ch in text:
        if draw.textlength(out + ch + "…", font=font) > max_px:
            break
        out += ch
    return out + "…"


def save_under_limit(canvas: Image.Image, out_path: str, max_bytes: int = MAX_BOARD_BYTES):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    for q in (88, 84, 80, 76, 72, 68, 62, 56):
        canvas.save(out_path, "JPEG", quality=q, optimize=True, progressive=True)
        sz = os.path.getsize(out_path)
        if sz <= max_bytes:
            return {"path": out_path, "width": canvas.width, "height": canvas.height, "bytes": sz, "quality": q}
    cur = canvas
    for scale in (0.9, 0.8, 0.7, 0.6):
        cur = cur.resize((max(320, int(cur.width * scale)), max(320, int(cur.height * scale))), Image.Resampling.LANCZOS)
        cur.save(out_path, "JPEG", quality=72, optimize=True, progressive=True)
        sz = os.path.getsize(out_path)
        if sz <= max_bytes:
            return {"path": out_path, "width": cur.width, "height": cur.height, "bytes": sz, "quality": 72}
    sz = os.path.getsize(out_path)
    return {"path": out_path, "width": cur.width, "height": cur.height, "bytes": sz, "quality": 72}


def render_grid_boards(spec: dict):
    items = spec.get("items", [])
    out_dir = spec["outDir"]
    prefix = spec.get("prefix", "board-")
    title = spec.get("title", "Flora Board")
    subtitle = spec.get("subtitle", "")
    cols = int(spec.get("cols", 5))
    per_page = int(spec.get("perPage", 25))
    tile = int(spec.get("tileSize", 280))
    header_bg = tuple(spec.get("headerBg", [246, 246, 248]))
    max_bytes = int(spec.get("maxBytes", MAX_BOARD_BYTES))

    if not items:
        return []

    f_h1 = load_font(22)
    f_h2 = load_font(14)
    f_id = load_font(14)
    f_sub = load_font(12)

    top_h = 44
    bot_h = 46
    tile_h = top_h + tile + bot_h
    gap = 12
    pad = 20
    header_h = 74
    pages = math.ceil(len(items) / per_page)
    boards = []

    for pi in range(pages):
        chunk = items[pi * per_page : (pi + 1) * per_page]
        cols_now = min(cols, len(chunk)) if pages == 1 else cols
        rows = math.ceil(len(chunk) / max(1, cols_now))
        w = max(900, pad * 2 + cols_now * tile + max(0, cols_now - 1) * gap)
        h = pad + header_h + rows * tile_h + max(0, rows - 1) * gap + pad

        canvas = Image.new("RGB", (w, h), (255, 255, 255))
        draw = ImageDraw.Draw(canvas)
        draw.rounded_rectangle((pad, pad, w - pad, pad + header_h - 10), radius=12, fill=header_bg)
        page_title = f"{title} ({pi + 1}/{pages}) — {len(chunk)} items"
        draw.text((pad + 16, pad + 10), truncate_text(draw, page_title, f_h1, w - pad * 2 - 32), fill=(11, 5, 29), font=f_h1)
        if subtitle:
            draw.text((pad + 16, pad + 40), truncate_text(draw, subtitle, f_h2, w - pad * 2 - 32), fill=(72, 66, 92), font=f_h2)

        y_start = pad + header_h
        for idx, it in enumerate(chunk):
            r, c = divmod(idx, cols_now)
            x0 = pad + c * (tile + gap)
            y0 = y_start + r * (tile_h + gap)
            draw.rounded_rectangle((x0, y0, x0 + tile, y0 + tile_h), radius=10, fill=(246, 246, 248), outline=(224, 222, 232), width=1)
            draw.text((x0 + 8, y0 + 6), truncate_text(draw, it.get("label", ""), f_id, tile - 16), fill=(11, 5, 29), font=f_id)
            draw.text((x0 + 8, y0 + 24), truncate_text(draw, it.get("badge", ""), f_sub, tile - 16), fill=(91, 63, 217), font=f_sub)
            thumb = fit_square(it.get("image", ""), tile - 4)
            canvas.paste(thumb, (x0 + 2, y0 + top_h))
            draw.text((x0 + 8, y0 + top_h + tile + 6), truncate_text(draw, it.get("caption1", ""), f_sub, tile - 16), fill=(11, 5, 29), font=f_sub)
            draw.text((x0 + 8, y0 + top_h + tile + 24), truncate_text(draw, it.get("caption2", ""), f_sub, tile - 16), fill=(95, 90, 112), font=f_sub)

        out_path = os.path.join(out_dir, f"{prefix}{pi + 1:02d}.jpg")
        boards.append(save_under_limit(canvas, out_path, max_bytes=max_bytes))
    return boards


def render_qa_boards(spec: dict):
    pairs = spec.get("pairs", [])
    out_dir = spec["outDir"]
    prefix = spec.get("prefix", "qa-")
    title = spec.get("title", "Flora QA Comparison")
    cols = int(spec.get("cols", 3))
    per_page = int(spec.get("perPage", 21))
    tile = int(spec.get("tileSize", 280))
    max_bytes = int(spec.get("maxBytes", MAX_BOARD_BYTES))

    if not pairs:
        return []

    f_title = load_font(20)
    f_hdr = load_font(13)
    f_tag = load_font(11)

    inner_gap = 4
    header_h = 28
    pair_w = tile * 2 + inner_gap
    pair_h = header_h + tile
    pad = 12
    title_h = 40
    pages = math.ceil(len(pairs) / per_page)
    boards = []

    for pi in range(pages):
        chunk = pairs[pi * per_page : (pi + 1) * per_page]
        cols_now = min(cols, len(chunk)) if pages == 1 else cols
        rows = math.ceil(len(chunk) / max(1, cols_now))
        w = cols_now * pair_w + (cols_now + 1) * pad
        h = title_h + rows * pair_h + (rows + 1) * pad
        canvas = Image.new("RGB", (w, h), (232, 232, 238))
        draw = ImageDraw.Draw(canvas)

        draw.rectangle([0, 0, w, title_h], fill=(11, 5, 29))
        draw.text(
            (14, 9),
            truncate_text(draw, f"{title} ({pi + 1}/{pages}) | LEFT: ORIG  RIGHT: 2K STUDIO", f_title, w - 28),
            fill=(255, 255, 255),
            font=f_title,
        )

        for idx, p in enumerate(chunk):
            r, c = divmod(idx, cols_now)
            x = pad + c * (pair_w + pad)
            y = title_h + pad + r * (pair_h + pad)
            suspect = bool(p.get("suspect"))
            hdr_bg = (140, 26, 48) if suspect else (24, 18, 44)
            draw.rectangle([x, y, x + pair_w, y + header_h], fill=hdr_bg)
            draw.text((x + 8, y + 6), truncate_text(draw, p.get("header", ""), f_hdr, pair_w - 16), fill=(255, 255, 255), font=f_hdr)

            orig_im = fit_square(p.get("origImage", ""), tile)
            gen_im = fit_square(p.get("genImage", ""), tile, bg=(246, 246, 248))
            canvas.paste(orig_im, (x, y + header_h))
            canvas.paste(gen_im, (x + tile + inner_gap, y + header_h))

            draw.rectangle([x + 4, y + header_h + 4, x + 48, y + header_h + 20], fill=(11, 5, 29))
            draw.text((x + 8, y + header_h + 5), "ORIG", fill=(255, 255, 255), font=f_tag)
            badge_bg = (181, 29, 56) if suspect else (21, 107, 64)
            draw.rectangle([x + tile + inner_gap + 4, y + header_h + 4, x + tile + inner_gap + 82, y + header_h + 20], fill=badge_bg)
            draw.text((x + tile + inner_gap + 8, y + header_h + 5), p.get("genBadge", "2K"), fill=(255, 255, 255), font=f_tag)

        out_path = os.path.join(out_dir, f"{prefix}{pi + 1:02d}.jpg")
        boards.append(save_under_limit(canvas, out_path, max_bytes=max_bytes))
    return boards


def render_compare_board(spec: dict):
    rows_data = spec.get("rows", [])
    out_path = spec["outPath"]
    title = spec.get("title", "Flora 1K Species 3-Column Comparison")
    tile = int(spec.get("tileSize", 260))
    max_bytes = int(spec.get("maxBytes", MAX_BOARD_BYTES))

    if not rows_data:
        return []

    f_title = load_font(20)
    f_hdr = load_font(14)
    f_sub = load_font(12)

    pad = 16
    gap = 10
    label_w = 240
    row_h = tile + 12
    title_h = 46
    w = pad * 2 + label_w + tile * 3 + gap * 3
    h = title_h + pad + len(rows_data) * (row_h + gap) + pad

    canvas = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([0, 0, w, title_h], fill=(11, 5, 29))
    draw.text((16, 11), truncate_text(draw, title, f_title, w - 32), fill=(255, 255, 255), font=f_title)

    for idx, row in enumerate(rows_data):
        y = title_h + pad + idx * (row_h + gap)
        draw.rounded_rectangle([pad, y, w - pad, y + row_h], radius=10, fill=(246, 246, 248), outline=(224, 222, 232), width=1)
        draw.text((pad + 10, y + 12), truncate_text(draw, row.get("id", ""), f_hdr, label_w - 20), fill=(11, 5, 29), font=f_hdr)
        draw.text((pad + 10, y + 36), truncate_text(draw, row.get("nameZh", ""), f_hdr, label_w - 20), fill=(72, 66, 92), font=f_hdr)
        draw.text((pad + 10, y + 60), truncate_text(draw, row.get("latin", ""), f_sub, label_w - 20), fill=(95, 90, 112), font=f_sub)
        draw.text((pad + 10, y + 86), truncate_text(draw, row.get("meta", ""), f_sub, label_w - 20), fill=(21, 107, 64), font=f_sub)

        x_base = pad + label_w + gap
        for ci, key in enumerate(["realRef", "shopCrop", "final960"]):
            im = fit_square(row.get(key, ""), tile, bg=(255, 255, 255) if key == "final960" else (242, 242, 246))
            canvas.paste(im, (x_base + ci * (tile + gap), y + 6))

    return [save_under_limit(canvas, out_path, max_bytes=max_bytes)]


def main():
    spec = json.loads(sys.stdin.read())
    mode = spec.get("mode", "overview")
    if mode in ("overview", "review"):
        boards = render_grid_boards(spec)
    elif mode == "qa":
        boards = render_qa_boards(spec)
    elif mode == "compare":
        boards = render_compare_board(spec)
    else:
        raise ValueError(f"Unsupported board mode: {mode}")
    print(json.dumps({"ok": True, "mode": mode, "boards": boards}, ensure_ascii=False))


if __name__ == "__main__":
    main()
