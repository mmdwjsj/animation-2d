import { inflateRawSync } from 'node:zlib';

/**
 * V1.2 阶段五：安全的 ZIP 只读解析（PRD 10.2 / 10.7）。
 * 只依赖 Node 内置 zlib，解析中央目录并逐个解压，不写任何临时文件。
 *
 * 安全约束（全部在真正解压前校验）：
 * - 限制 ZIP 字节数、条目数、解压后总大小与单文件大小，防压缩炸弹；
 * - 拒绝多卷 / ZIP64 / 加密 / 不支持的压缩方法 / data descriptor 异常；
 * - 文件名按 POSIX 规范化后逐段检查，禁止绝对路径、盘符、反斜杠与 .. 穿越；
 * - 每个条目校验 local header 与 CRC32，防止伪造偏移导致的越界读取。
 */

export interface ZipLimits {
  maxZipBytes: number;
  maxFiles: number;
  maxTotalBytes: number;
  maxFileBytes: number;
}

export const ZIP_LIMITS: ZipLimits = {
  maxZipBytes: 24 * 1024 * 1024,
  maxFiles: 500,
  maxTotalBytes: 60 * 1024 * 1024,
  maxFileBytes: 10 * 1024 * 1024,
};

export interface ZipEntry {
  /** 相对 ZIP 根的 POSIX 路径，已通过路径范围校验。 */
  path: string;
  buffer: Buffer;
}

export interface ZipArchive {
  entries: ZipEntry[];
  directories: string[];
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

export function readZipArchive(input: Buffer, limits: ZipLimits = ZIP_LIMITS): ZipArchive {
  if (input.length < 22) throw new Error('ZIP 文件为空或已损坏。');
  if (input.length > limits.maxZipBytes) {
    throw new Error(`ZIP 文件超过大小限制（最大 ${Math.floor(limits.maxZipBytes / 1024 / 1024)} MB）。`);
  }
  const eocd = findEocd(input);
  const diskNumber = input.readUInt16LE(eocd + 4);
  const cdDisk = input.readUInt16LE(eocd + 6);
  const entriesOnDisk = input.readUInt16LE(eocd + 8);
  const totalEntries = input.readUInt16LE(eocd + 10);
  const cdSize = input.readUInt32LE(eocd + 12);
  const cdOffset = input.readUInt32LE(eocd + 16);
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('不支持多卷 ZIP 压缩包。');
  }
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    input.subarray(eocd).includes(Buffer.from([0x50, 0x4b, 0x06, 0x07]))
  ) {
    throw new Error('暂不支持 ZIP64 格式的压缩包。');
  }
  if (totalEntries > limits.maxFiles) {
    throw new Error(`ZIP 内文件数量超过限制（最多 ${limits.maxFiles} 个）。`);
  }
  if (cdOffset + cdSize > eocd || cdSize < totalEntries * 46) {
    throw new Error('ZIP 中央目录损坏或超出文件范围。');
  }

  const entries: ZipEntry[] = [];
  const directories: string[] = [];
  let cursor = cdOffset;
  let totalBytes = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > cdOffset + cdSize || input.readUInt32LE(cursor) !== SIG_CENTRAL) {
      throw new Error('ZIP 中央目录条目损坏。');
    }
    const flags = input.readUInt16LE(cursor + 8);
    const method = input.readUInt16LE(cursor + 10);
    const crc = input.readUInt32LE(cursor + 16);
    const compressedSize = input.readUInt32LE(cursor + 20);
    const uncompressedSize = input.readUInt32LE(cursor + 24);
    const nameLength = input.readUInt16LE(cursor + 28);
    const extraLength = input.readUInt16LE(cursor + 30);
    const commentLength = input.readUInt16LE(cursor + 32);
    const externalAttrs = input.readUInt32LE(cursor + 38);
    const localOffset = input.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd + extraLength + commentLength > cdOffset + cdSize) {
      throw new Error('ZIP 中央目录条目越界。');
    }
    const rawName = input.subarray(nameStart, nameEnd);
    const path = decodeName(rawName, flags);
    cursor = nameEnd + extraLength + commentLength;

    if (flags & 0x0001) throw new Error(`ZIP 条目「${path}」已加密，无法导入。`);
    if (method !== 0 && method !== 8) {
      throw new Error(`ZIP 条目「${path}」使用了不支持的压缩方法（${method}）。`);
    }
    const normalized = assertSafePath(path);
    const isDirectory = normalized.endsWith('/') || Boolean((externalAttrs >>> 16) & 0x10);
    if (isDirectory) {
      directories.push(normalized.replace(/\/+$/, ''));
      continue;
    }
    if (entries.length >= limits.maxFiles) {
      throw new Error(`ZIP 内文件数量超过限制（最多 ${limits.maxFiles} 个）。`);
    }
    if (uncompressedSize > limits.maxFileBytes || compressedSize > limits.maxZipBytes) {
      throw new Error(`ZIP 条目「${path}」声明的大小超过限制，疑似压缩炸弹。`);
    }
    totalBytes += uncompressedSize;
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error('ZIP 解压后总大小超过限制，疑似压缩炸弹。');
    }
    if (localOffset + 30 > eocd) {
      throw new Error(`ZIP 条目「${path}」的本地文件头越界。`);
    }
    if (input.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new Error(`ZIP 条目「${path}」的本地文件头损坏。`);
    }
    const localNameLength = input.readUInt16LE(localOffset + 26);
    const localExtraLength = input.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressedSize > eocd) {
      throw new Error(`ZIP 条目「${path}」的数据区越界。`);
    }
    const compressed = input.subarray(dataOffset, dataOffset + compressedSize);
    let buffer: Buffer;
    try {
      buffer = method === 0
        ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: limits.maxFileBytes + 1 });
    } catch {
      throw new Error(`ZIP 条目「${path}」解压失败，文件可能已损坏。`);
    }
    if (buffer.length !== uncompressedSize || buffer.length > limits.maxFileBytes) {
      throw new Error(`ZIP 条目「${path}」解压后大小与声明不一致，疑似压缩炸弹。`);
    }
    if (crc32(buffer) !== crc) {
      throw new Error(`ZIP 条目「${path}」CRC 校验失败，文件可能已损坏。`);
    }
    entries.push({ path: normalized, buffer });
  }
  return { entries, directories };
}

/** 从文件尾部 backwards 查找 EOCD，兼容带注释的 ZIP。 */
function findEocd(input: Buffer): number {
  const min = Math.max(0, input.length - 22 - 0xffff);
  for (let offset = input.length - 22; offset >= min; offset -= 1) {
    if (input.readUInt32LE(offset) === SIG_EOCD) {
      const commentLength = input.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === input.length) return offset;
    }
  }
  throw new Error('找不到 ZIP 结束标记，文件不是有效的 ZIP 压缩包。');
}

/** UTF-8 标志位（bit 11）决定文件名编码；非 UTF-8 按 latin1 读取。 */
function decodeName(raw: Buffer, flags: number): string {
  if (flags & 0x0800) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw new Error('ZIP 条目文件名不是合法的 UTF-8 编码。');
    }
  }
  return raw.toString('latin1');
}

/** 只允许相对、干净的 POSIX 路径；目录项以 / 结尾。 */
export function assertSafePath(value: string): string {
  if (value.length === 0 || value.length > 300) throw new Error('ZIP 条目路径为空或过长。');
  if (value.includes('\\') || value.includes('\0') || /[\x00-\x1f]/.test(value)) {
    throw new Error(`ZIP 条目路径含非法字符：${value}`);
  }
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) {
    throw new Error(`ZIP 条目路径必须是相对路径：${value}`);
  }
  const isDirectory = value.endsWith('/');
  const segments = value.split('/');
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === '' && isDirectory && index === segments.length - 1) continue;
    if (segment === '' || segment === '.' || segment === '..' || segment.includes(':')) {
      throw new Error(`ZIP 条目路径存在穿越风险：${value}`);
    }
  }
  return value;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

export function crc32(buffer: Buffer): number {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
