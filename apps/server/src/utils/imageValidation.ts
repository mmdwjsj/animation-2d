/**
 * V1.2 阶段二：上传图片的真实校验（PRD 10.1 / 13.2）。
 * 位图依赖文件头二进制解析，SVG 解析根标签属性；不引入图像解码库：
 * 校验格式、文件大小、图片尺寸、文件名与解码可用性。
 */

export type ImageExtension = 'png' | 'jpg' | 'jpeg' | 'webp' | 'svg';

export interface ValidatedImage {
  extension: ImageExtension;
  mime: string;
  width: number;
  height: number;
  buffer: Buffer;
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** 允许各语言字母、数字与组合标记（泰文元音/声调），但不含路径分隔符与空格。 */
const FILENAME_PATTERN = /^[\p{L}\p{N}\p{M}_-]+\.(png|jpg|jpeg|webp|svg)$/iu;

/** SVG 根标签；允许 BOM、XML 声明、注释与 DOCTYPE 前缀。 */
const SVG_ROOT = /^\uFEFF?\s*(?:<\?xml[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg\b([^>]*)>/i;
const SVG_UNIT_TO_PX: Record<string, number> = {
  px: 1,
  pt: 96 / 72,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
  em: 16,
  ex: 8,
};

export function validateImage(
  buffer: Buffer,
  filename: string,
  maxBytes: number = MAX_IMAGE_BYTES,
): ValidatedImage {
  if (!FILENAME_PATTERN.test(filename)) {
    throw new Error('文件名不合法：只允许各语言字母、数字、下划线、连字符和 png/jpg/jpeg/webp/svg 扩展名。');
  }
  if (buffer.length === 0) throw new Error('图片内容为空。');
  if (buffer.length > maxBytes) {
    throw new Error(`图片超过大小限制（最大 ${Math.floor(maxBytes / 1024 / 1024)} MB）。`);
  }

  const detected = detectImage(buffer);
  const claimed = filename.split('.').pop()?.toLowerCase() ?? '';
  const aliases: Record<ImageExtension, string[]> = {
    png: ['png'],
    jpg: ['jpg', 'jpeg'],
    jpeg: ['jpg', 'jpeg'],
    webp: ['webp'],
    svg: ['svg'],
  };
  if (!aliases[detected.extension].includes(claimed)) {
    throw new Error(`文件扩展名与图片实际格式不符（实际为 ${detected.extension}）。`);
  }
  return { ...detected, buffer };
}

function detectImage(buffer: Buffer): Omit<ValidatedImage, 'buffer'> {
  if (isPng(buffer)) {
    if (buffer.length < 24) throw new Error('PNG 文件不完整，无法解码。');
    return {
      extension: 'png',
      mime: 'image/png',
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }
  if (isJpeg(buffer)) {
    const size = jpegSize(buffer);
    if (!size) throw new Error('JPEG 文件缺少尺寸信息，无法解码。');
    return { extension: 'jpg', mime: 'image/jpeg', ...size };
  }
  if (isWebp(buffer)) {
    const size = webpSize(buffer);
    if (!size) throw new Error('WebP 文件缺少尺寸信息，无法解码。');
    return { extension: 'webp', mime: 'image/webp', ...size };
  }
  if (svgRootAttributes(buffer) !== null) {
    const size = svgSize(buffer);
    if (!size) throw new Error('SVG 缺少可解析的宽高（width/height 或 viewBox），无法解码。');
    return { extension: 'svg', mime: 'image/svg+xml', ...size };
  }
  throw new Error('不支持的图片格式，仅支持 PNG、JPG、JPEG、WebP、SVG。');
}

function svgRootAttributes(buffer: Buffer): string | null {
  // 根标签一定在文件头部；只转换前 64 KB，避免大文件全量解码。
  const head = buffer.toString('utf8', 0, Math.min(buffer.length, 64 * 1024));
  return SVG_ROOT.exec(head)?.[1] ?? null;
}

function svgAttribute(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/** SVG 长度：纯数字或带物理单位按 96dpi 折算；百分比无法定尺寸，交给 viewBox。 */
function svgLength(raw: string | null): number | null {
  if (raw === null) return null;
  const match = /^\s*(\d*\.?\d+)\s*(px|pt|pc|mm|cm|in|em|ex|%)?\s*$/i.exec(raw);
  if (!match || match[2] === '%') return null;
  const value = Number(match[1]) * (match[2] ? SVG_UNIT_TO_PX[match[2].toLowerCase()] ?? 1 : 1);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function svgSize(buffer: Buffer): { width: number; height: number } | null {
  const attrs = svgRootAttributes(buffer);
  if (attrs === null) return null;
  const width = svgLength(svgAttribute(attrs, 'width'));
  const height = svgLength(svgAttribute(attrs, 'height'));
  if (width !== null && height !== null) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const viewBox = svgAttribute(attrs, 'viewBox');
  if (viewBox !== null) {
    const numbers = viewBox.trim().split(/[\s,]+/).map(Number);
    if (numbers.length === 4 && numbers.every(Number.isFinite) && numbers[2] > 0 && numbers[3] > 0) {
      return { width: Math.round(numbers[2]), height: Math.round(numbers[3]) };
    }
  }
  return null;
}

function isPng(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

function isJpeg(buffer: Buffer): boolean {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function isWebp(buffer: Buffer): boolean {
  return (
    buffer.length >= 16 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  );
}

function jpegSize(buffer: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = buffer[offset + 1];
    while (marker === 0xff) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    if (marker === undefined) return null;
    // 无长度字段的独立标记
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > buffer.length) return null;
    const sof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (sof) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(buffer: Buffer): { width: number; height: number } | null {
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    if (buffer.length < 30) return null;
    const width = 1 + buffer.readUIntLE(24, 3);
    const height = 1 + buffer.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8L') {
    if (buffer.length < 25) return null;
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ') {
    // 有损 WebP：帧头起始码 0x9d 0x01 0x2a 后的 14 位宽高。
    const start = buffer.indexOf(Buffer.from([0x9d, 0x01, 0x2a]), 20);
    if (start < 0 || start + 6 >= buffer.length) return null;
    return {
      width: buffer.readUInt16LE(start + 3) & 0x3fff,
      height: buffer.readUInt16LE(start + 5) & 0x3fff,
    };
  }
  return null;
}
