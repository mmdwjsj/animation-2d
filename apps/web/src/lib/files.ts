import type { UploadedAssetFile } from '@animation/shared';
import { libraryApi } from './api';

/** 读取文件为纯 Base64（去掉 data URL 前缀）。 */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('读取文件失败。'));
        return;
      }
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取文件失败。'));
    reader.readAsDataURL(file);
  });
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('读取文件失败。'));
    };
    reader.onerror = () => reject(new Error('读取文件失败。'));
    reader.readAsDataURL(file);
  });
}

export function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function downloadBase64(filename: string, base64: string, mime: string): void {
  const url = URL.createObjectURL(base64ToBlob(base64, mime));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 在浏览器端测量图片像素尺寸（服务端未能从文件头解析时兜底）。 */
export function measureImageFile(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法读取图片尺寸，请确认文件是有效图片。'));
    };
    image.src = url;
  });
}

export interface UploadedImage {
  path: string;
  width: number;
  height: number;
}

/** 上传图片到素材工作副本，返回 `files/...` 引用与像素尺寸。 */
export async function uploadAssetImage(assetId: string, file: File): Promise<UploadedImage> {
  const base64 = await fileToBase64(file);
  const uploaded: UploadedAssetFile = await libraryApi.uploadFile(assetId, { filename: file.name, base64 });
  if (uploaded.width && uploaded.height) {
    return { path: uploaded.path, width: uploaded.width, height: uploaded.height };
  }
  const measured = await measureImageFile(file);
  return { path: uploaded.path, width: measured.width, height: measured.height };
}

export function imageFileFilter(): string {
  return 'image/png,image/jpeg,image/webp';
}
