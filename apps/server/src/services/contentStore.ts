import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { errors } from '../errors';
import { atomicWriteBuffer } from '../utils/atomicWrite';

export function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

const HASH_PATTERN = /^[0-9a-f]{64}$/;

/**
 * 内容寻址存储（PRD 9.1 / 9.2）：已发布版本的文件按 sha256 存放，
 * 版本清单只引用内容哈希；已发布内容不可变，删除草稿不会影响历史版本与快照。
 */
export class ContentStore {
  constructor(private readonly rootDir: string) {}

  blobPath(hash: string): string {
    if (!HASH_PATTERN.test(hash)) throw errors.validation('内容哈希格式不正确。');
    return path.join(this.rootDir, hash.slice(0, 2), hash);
  }

  has(hash: string): boolean {
    if (!HASH_PATTERN.test(hash)) return false;
    return existsSync(this.blobPath(hash));
  }

  put(buffer: Buffer): { hash: string; size: number } {
    const hash = sha256Hex(buffer);
    const target = this.blobPath(hash);
    if (!existsSync(target)) {
      mkdirSync(path.dirname(target), { recursive: true });
      atomicWriteBuffer(target, buffer);
    }
    return { hash, size: buffer.length };
  }

  read(hash: string): Buffer {
    const target = this.blobPath(hash);
    if (!existsSync(target)) throw errors.io(`已发布内容文件缺失：${hash}`);
    return readFileSync(target);
  }
}
