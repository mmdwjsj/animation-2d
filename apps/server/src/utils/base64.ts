import { errors } from '../errors';

/** 严格 Base64 解码：拒绝非法字符，避免 Buffer.from 静默丢弃内容。 */
export function decodeBase64Strict(raw: string, label = '文件'): Buffer {
  const cleaned = raw.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw errors.validation(`${label}内容不是合法的 Base64 编码。`);
  }
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0) throw errors.validation(`${label}内容为空。`);
  return buffer;
}
