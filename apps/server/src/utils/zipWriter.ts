import { deflateRawSync } from 'node:zlib';
import { assertSafePath, crc32, ZIP_LIMITS } from './zipReader';

/**
 * V1.2.1 阶段八：最小 ZIP 写入器（只依赖 Node 内置 zlib）。
 * 产出标准 UNIX 生成的 local header + central directory + EOCD，
 * 与 zipReader 的安全约束一致：干净 POSIX 相对路径、条目数/体积受限、CRC32 完整。
 * 用于把人物素材包（character.json + poses/ + shared/）导出成可再次导入的 ZIP。
 */

export interface ZipWriteEntry {
  path: string;
  buffer: Buffer;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

export function createZipArchive(entries: ZipWriteEntry[]): Buffer {
  if (entries.length === 0) throw new Error('导出包内没有任何文件。');
  if (entries.length > ZIP_LIMITS.maxFiles) throw new Error('导出包内文件数量超过限制。');
  let total = 0;
  for (const entry of entries) {
    total += entry.buffer.length;
    if (entry.buffer.length > ZIP_LIMITS.maxFileBytes) throw new Error(`导出文件过大：${entry.path}`);
  }
  if (total > ZIP_LIMITS.maxTotalBytes) throw new Error('导出包解压后总体积超过限制。');

  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const name = Buffer.from(assertSafePath(entry.path), 'utf8');
    const deflated = deflateRawSync(entry.buffer);
    const stored = deflated.length >= entry.buffer.length;
    const data = stored ? entry.buffer : deflated;
    const method = stored ? 0 : 8;
    const crc = crc32(entry.buffer);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed
    // bit 11：文件名为 UTF-8（泰文等非 ASCII 路径必须标注，否则读取端按 latin1 乱码）。
    local.writeUInt16LE(0x0800, 6); // flags
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.buffer.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    chunks.push(local, name, data);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(SIG_CENTRAL, 0);
    header.writeUInt16LE(20, 4); // version made by
    header.writeUInt16LE(20, 6); // version needed
    header.writeUInt16LE(0x0800, 8); // flags（UTF-8 文件名）
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(entry.buffer.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(0, 30); // extra
    header.writeUInt16LE(0, 32); // comment
    header.writeUInt16LE(0, 34); // disk number
    header.writeUInt16LE(0, 36); // internal attrs
    header.writeUInt32LE(0, 38); // external attrs
    header.writeUInt32LE(offset, 42);
    central.push(header, name);

    offset += local.length + name.length + data.length;
    centralSize += header.length + name.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, eocd]);
}
