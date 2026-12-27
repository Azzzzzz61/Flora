import { ERROR_CODES, FloraError } from './errors.mjs';
import { MAX_AVATAR_BYTES, MAX_AVATAR_DIM } from './validation.mjs';

/**
 * 纯 JS 零原生依赖头像安全校验与元数据剥离模块（JPEG / PNG）
 *
 * 严格遵循 Phase C G8 与 cloudbase-arch-contract.md §4：
 * - 校验字节大小（16 .. 2 MiB）与真实文件魔数；
 * - 真实解析 JPEG SOF（0xC0..0xCF 非 DHT/DAC/JPG）与 PNG IHDR 宽高（1 .. 2048）；
 * - 剥离 JPEG EXIF / XMP / APP1-APP15 / COM 段落，仅保留必要像素与色彩段；
 * - 剥离 PNG 非必要辅助块（eXIf / tEXt / iTXt / zTXt / tIME / pHYs / iCCP 等），
 *   仅保留 IHDR / PLTE / tRNS / IDAT / IEND / sRGB / gAMA / cHRM；
 * - 零 native binary 依赖，保证跨平台云函数打包 100% 确定性。
 */

// Keep tiny malformed chunks from allocating hundreds of thousands of Buffer views.
const MAX_IMAGE_PARTS = 4096;
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_ALLOWED_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'tRNS',
  'IDAT',
  'IEND',
  'sRGB',
  'gAMA',
  'cHRM',
]);

function isStandaloneJpegMarker(marker) {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8 || marker === 0xd9;
}

function isStrippedJpegMarker(marker) {
  // 剥离 APP1..APP15 (EXIF / XMP / IPTC / Adobe 等) 与 COM (0xFE)
  return (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
}

function assertValidDimensions(width, height) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_AVATAR_DIM ||
    height > MAX_AVATAR_DIM
  ) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像图片尺寸超出 1–2048px 允许范围', 'avatar_dim_invalid');
  }
}

function parseAndStripJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件不是有效的 JPEG 图片', 'jpeg_bad_soi');
  }

  const outParts = [Buffer.from([0xff, 0xd8])];
  let offset = 2;
  let width = 0;
  let height = 0;
  let foundSos = false;
  let foundEoi = false;
  let strippedSegments = 0;

  let segments = 0;
  while (offset < buf.length) {
    if (++segments > MAX_IMAGE_PARTS) throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 段过多');
    if (buf[offset] !== 0xff) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 文件结构损坏', 'jpeg_expected_marker');
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 文件异常截断', 'jpeg_truncated_marker');
    }

    const marker = buf[offset];
    offset += 1;

    if (marker === 0xd9) {
      outParts.push(Buffer.from([0xff, 0xd9]));
      foundEoi = true;
      break;
    }

    if (marker === 0xd8) throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 图片头重复');
    if (isStandaloneJpegMarker(marker)) {
      outParts.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (offset + 2 > buf.length) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 段落长度字段截断', 'jpeg_truncated_len');
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 段落长度非法', 'jpeg_invalid_seg_len');
    }

    const segBodyStart = offset;
    const segEnd = offset + segLen;

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (width || height || segLen < 7) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG SOF 头不完整', 'jpeg_bad_sof');
      }
      // payload: [len(2), precision(1), height(2), width(2), ...]
      height = buf.readUInt16BE(segBodyStart + 3);
      width = buf.readUInt16BE(segBodyStart + 5);
      assertValidDimensions(width, height);
    }

    if (marker === 0xda) {
      // SOS: 写入 SOS 段头并扫描熵编码流直至 EOI (0xFF 0xD9)
      foundSos = true;
      outParts.push(Buffer.from([0xff, 0xda]));
      outParts.push(buf.subarray(segBodyStart, segEnd));

      let scanPos = segEnd;
      let eoiPos = -1;
      while (scanPos < buf.length - 1) {
        if (buf[scanPos] === 0xff) {
          const next = buf[scanPos + 1];
          if (next === 0x00) {
            // 字节填充 0xFF 0x00
            scanPos += 2;
            continue;
          }
          if (next === 0xff) {
            scanPos += 1;
            continue;
          }
          if (next >= 0xd0 && next <= 0xd7) {
            // RST0..RST7
            scanPos += 2;
            continue;
          }
          if (next === 0xd9) {
            eoiPos = scanPos;
            break;
          }
          // 多扫描帧（渐进 JPEG 等）：停止当前扫描并继续解析后续段
          break;
        }
        scanPos += 1;
      }

      if (eoiPos >= 0) {
        outParts.push(buf.subarray(segEnd, eoiPos + 2));
        foundEoi = true;
        offset = eoiPos + 2;
        break;
      }
      if (scanPos < buf.length && buf[scanPos] === 0xff) {
        outParts.push(buf.subarray(segEnd, scanPos));
        offset = scanPos;
        continue;
      }
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 缺少结束标记', 'jpeg_missing_eoi');
    }

    if (isStrippedJpegMarker(marker)) {
      strippedSegments += 1;
    } else {
      outParts.push(Buffer.from([0xff, marker]));
      outParts.push(buf.subarray(segBodyStart, segEnd));
    }
    offset = segEnd;
  }

  if (!foundSos || !foundEoi || width === 0 || height === 0) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, 'JPEG 图片缺少必要头信息或已损坏', 'jpeg_incomplete');
  }
  assertValidDimensions(width, height);

  return {
    contentType: 'image/jpeg',
    width,
    height,
    bytes: Buffer.concat(outParts),
    strippedCount: strippedSegments,
  };
}

function parseAndStripPng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件不是有效的 PNG 图片', 'png_bad_signature');
  }

  const outParts = [Buffer.from(PNG_SIGNATURE)];
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  let strippedChunks = 0;

  let chunks = 0;
  while (offset + 12 <= buf.length) {
    if (++chunks > MAX_IMAGE_PARTS) throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 块过多');
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
    if (!/^[A-Za-z]{4}$/.test(type)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 块标识不合法', 'png_bad_chunk_type');
    }
    const chunkEnd = offset + 12 + length;
    if (length > MAX_AVATAR_BYTES || chunkEnd > buf.length) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 块长度越界或已截断', 'png_chunk_oob');
    }

    if (sawIhdr && type === 'IHDR') throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 图片头重复');
    if (!sawIhdr) {
      if (type !== 'IHDR' || length !== 13) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 缺少合法的 IHDR 头块', 'png_missing_ihdr');
      }
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
      assertValidDimensions(width, height);
      sawIhdr = true;
    }

    if (type === 'IDAT') sawIdat = true;

    if (PNG_ALLOWED_CHUNKS.has(type)) {
      outParts.push(buf.subarray(offset, chunkEnd));
    } else {
      // 严禁丢弃未识别的关键块（首字母大写且非允许集）
      const isCritical = type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90;
      if (isCritical) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 包含不支持的关键块', `png_unknown_critical:${type}`);
      }
      strippedChunks += 1;
    }

    offset = chunkEnd;
    if (type === 'IEND') {
      if (length !== 0) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG IEND 块格式非法', 'png_bad_iend');
      }
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIdat || !sawIend) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, 'PNG 图片缺少必要像素数据或结束块', 'png_incomplete');
  }

  return {
    contentType: 'image/png',
    width,
    height,
    bytes: Buffer.concat(outParts),
    strippedCount: strippedChunks,
  };
}

/**
 * 检测、校验并剥离 JPEG / PNG 头像元数据（EXIF / APP1-APP15 / COM / PNG 辅助文本块）
 */
export function validateAndSanitizeAvatarImage(rawBytes) {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength > MAX_AVATAR_BYTES) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件大小超出限制');
  }
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  if (buf.length < 16) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件大小超出限制', 'avatar_bytes_invalid');
  }

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return parseAndStripJpeg(buf);
  }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return parseAndStripPng(buf);
  }

  throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件不是有效的 JPEG 或 PNG 图片', 'avatar_magic_invalid');
}
