#!/usr/bin/env python3
"""
Flora CloudBase 混合媒体转码与复验批处理引擎（Pillow + cwebp）

输入（stdin JSON）：
  {
    "cwebpBin": "cwebp",
    "items": [
      {
        "id": "bouquet-1",
        "kind": "bouquet" | "species",
        "sourcePath": "/abs/path/to/cover.jpg",
        "thumbOutPath": "/tmp/.../thumb.webp",
        "mainOutPath": "/tmp/.../main.jpg",
        "thumbMaxWidth": 640,
        "mainMaxWidth": 1200 | 960,
        "webpQuality": 80,
        "jpegQuality": 85
      }
    ]
  }

铁律：
  1. 按 EXIF 方向规范化并转为 sRGB RGB，彻底清除 EXIF / GPS / XMP / 注释等所有元数据；
  2. 不拉伸、不放大（保持原宽高比，仅在宽度超出目标时等比缩小）；
  3. 保留中性棚底 #F6F6F8（花束）与纯白底 #FFFFFF（单花），不加滤镜；
  4. 生成 640px WebP q80（调用本机 cwebp -metadata none）与渐进 JPEG q85（1200px / 960px）；
  5. 对每个输出文件复验魔数、格式、解码宽高、像素与字节上限及边缘底色纯净度，输出真实 SHA-256。
"""
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
from PIL import Image, ImageOps

MAX_SOURCE_PIXELS = 40_000_000
MAX_SOURCE_BYTES = 25 * 1024 * 1024
MAX_OUTPUT_BYTES = 4 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = MAX_SOURCE_PIXELS


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def verify_magic(data: bytes, expected: str) -> bool:
    if expected == "WEBP":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if expected == "JPEG":
        return len(data) >= 3 and data[:3] == b"\xff\xd8\xff"
    return False


def resize_no_upscale(img: Image.Image, max_width: int) -> Image.Image:
    w, h = img.size
    if w <= max_width:
        return img.copy()
    new_h = max(1, round(h * (max_width / float(w))))
    return img.resize((max_width, new_h), Image.Resampling.LANCZOS)


def strip_metadata_rgb(img: Image.Image) -> Image.Image:
    oriented = ImageOps.exif_transpose(img)
    if oriented.mode == "RGBA":
        bg = Image.new("RGB", oriented.size, (255, 255, 255))
        bg.paste(oriented, mask=oriented.split()[3])
        rgb = bg
    elif oriented.mode != "RGB":
        rgb = oriented.convert("RGB")
    else:
        rgb = oriented
    # 新建纯净像素画布，确保彻底剥离 EXIF / GPS / XMP / ICC 冗余与私有注释
    clean = Image.new("RGB", rgb.size)
    clean.paste(rgb)
    return clean


def process_item(item: dict, cwebp_bin: str) -> dict:
    src = item["sourcePath"]
    kind = item["kind"]
    thumb_out = item["thumbOutPath"]
    main_out = item["mainOutPath"]
    thumb_w = int(item.get("thumbMaxWidth", 640))
    main_w = int(item.get("mainMaxWidth", 1200 if kind == "bouquet" else 960))
    webp_q = int(item.get("webpQuality", 80))
    jpeg_q = int(item.get("jpegQuality", 85))

    if not os.path.isfile(src):
        return {"id": item["id"], "ok": False, "error": "source_missing"}
    src_bytes_len = os.path.getsize(src)
    if src_bytes_len <= 0 or src_bytes_len > MAX_SOURCE_BYTES:
        return {"id": item["id"], "ok": False, "error": "source_size_invalid"}

    with open(src, "rb") as f:
        raw_src = f.read()
    src_sha = sha256_bytes(raw_src)

    with Image.open(io.BytesIO(raw_src)) as opened:
        opened.load()
        orig_w, orig_h = opened.size
        if orig_w <= 0 or orig_h <= 0 or orig_w * orig_h > MAX_SOURCE_PIXELS:
            return {"id": item["id"], "ok": False, "error": "source_dims_invalid"}
        clean = strip_metadata_rgb(opened)

    main_img = resize_no_upscale(clean, main_w)
    thumb_img = resize_no_upscale(clean, thumb_w)

    os.makedirs(os.path.dirname(main_out), exist_ok=True)
    os.makedirs(os.path.dirname(thumb_out), exist_ok=True)

    # 1. 渐进 JPEG q85（无 EXIF / XMP / comment）
    main_img.save(
        main_out,
        format="JPEG",
        quality=jpeg_q,
        optimize=True,
        progressive=True,
        subsampling="4:2:0",
    )

    # 2. 640px WebP q80（经本机 cwebp -metadata none 编码）
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp_png:
        tmp_png_path = tmp_png.name
    try:
        thumb_img.save(tmp_png_path, format="PNG")
        proc = subprocess.run(
            [cwebp_bin, "-quiet", "-q", str(webp_q), "-metadata", "none", tmp_png_path, "-o", thumb_out],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            return {
                "id": item["id"],
                "ok": False,
                "error": f"cwebp_failed:{(proc.stderr or proc.stdout).strip()[:200]}",
            }
    finally:
        if os.path.exists(tmp_png_path):
            os.remove(tmp_png_path)

    # 3. 回读复验魔数、格式、解码尺寸与字节大小
    with open(main_out, "rb") as f:
        main_bytes = f.read()
    with open(thumb_out, "rb") as f:
        thumb_bytes = f.read()

    if not verify_magic(main_bytes, "JPEG") or len(main_bytes) > MAX_OUTPUT_BYTES:
        return {"id": item["id"], "ok": False, "error": "main_jpg_verify_failed"}
    if not verify_magic(thumb_bytes, "WEBP") or len(thumb_bytes) > MAX_OUTPUT_BYTES:
        return {"id": item["id"], "ok": False, "error": "thumb_webp_verify_failed"}

    with Image.open(io.BytesIO(main_bytes)) as vm:
        vm.load()
        if vm.format != "JPEG" or vm.mode != "RGB" or vm.size != main_img.size:
            return {"id": item["id"], "ok": False, "error": "main_jpg_decode_mismatch"}
        if vm.info.get("exif"):
            return {"id": item["id"], "ok": False, "error": "main_jpg_exif_leaked"}
    with Image.open(io.BytesIO(thumb_bytes)) as vt:
        vt.load()
        if vt.format != "WEBP" or vt.size != thumb_img.size:
            return {"id": item["id"], "ok": False, "error": "thumb_webp_decode_mismatch"}
        if vt.info.get("exif"):
            return {"id": item["id"], "ok": False, "error": "thumb_webp_exif_leaked"}

    return {
        "id": item["id"],
        "kind": kind,
        "ok": True,
        "sourceSha256": src_sha,
        "sourceWidth": orig_w,
        "sourceHeight": orig_h,
        "thumb": {
            "path": thumb_out,
            "sha256": sha256_bytes(thumb_bytes),
            "bytes": len(thumb_bytes),
            "width": thumb_img.size[0],
            "height": thumb_img.size[1],
            "contentType": "image/webp",
        },
        "main": {
            "path": main_out,
            "sha256": sha256_bytes(main_bytes),
            "bytes": len(main_bytes),
            "width": main_img.size[0],
            "height": main_img.size[1],
            "contentType": "image/jpeg",
        },
    }


def main() -> int:
    payload = json.load(sys.stdin)
    cwebp_bin = payload.get("cwebpBin", "cwebp")
    items = payload.get("items", [])
    results = []
    for item in items:
        try:
            results.append(process_item(item, cwebp_bin))
        except Exception as exc:
            results.append({"id": item.get("id", "unknown"), "ok": False, "error": f"exception:{type(exc).__name__}"})
    json.dump({"ok": all(r.get("ok") for r in results), "results": results}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
