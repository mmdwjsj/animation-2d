import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { CharacterEditorDescriptor } from '@animation/shared';
import { errors } from '../errors';
import { createZipArchive, type ZipWriteEntry } from '../utils/zipWriter';
import type { AssetLibraryService } from './assetLibraryService';
import type { CharacterEditorService } from './characterEditorService';

/**
 * V1.2.1 阶段八：人物素材包导出（PRD 6.3 / 6.4 / 10.3）。
 *
 * 导出的是磁盘上真实的 character.json 与真实图片文件，目录结构与 ZIP 导入约定一致：
 *   character.json、poses/<poseId>/full.<ext>、poses/<poseId>/mouth_<嘴型>.<ext>、
 *   poses/<poseId>/<slot>.<ext>、shared/<slot>.<ext>
 * 姿态数量与类别全部来自描述符，不写死 standing/sitting；导出的包可直接再次导入。
 */
export class AssetExportService {
  constructor(
    private readonly library: AssetLibraryService,
    private readonly characterEditor: CharacterEditorService,
  ) {}

  exportCharacter(id: string): { filename: string; base64: string; files: string[] } {
    const state = this.characterEditor.getState(id);
    const descriptor: CharacterEditorDescriptor = state.descriptor;
    const descriptorFile = this.library.resolveFile({ sourceType: 'global' }, id);
    if (!descriptorFile || !existsSync(descriptorFile)) {
      throw errors.assetNotFound('人物描述符文件不存在，无法导出。');
    }
    const root = path.dirname(descriptorFile);

    const relative = new Set<string>();
    for (const pose of descriptor.poses) {
      if (pose.assets.fullImage) relative.add(pose.assets.fullImage);
      for (const file of Object.values(pose.assets.mouthImages ?? {})) if (file) relative.add(file);
      for (const file of Object.values(pose.assets.layers)) if (file) relative.add(file);
    }
    for (const file of Object.values(descriptor.sharedLayers)) if (file) relative.add(file);

    const entries: ZipWriteEntry[] = [
      { path: 'character.json', buffer: Buffer.from(JSON.stringify(descriptor, null, 2), 'utf8') },
    ];
    const files: string[] = ['character.json'];
    for (const item of [...relative].sort()) {
      this.library.assertSafeRelativePath(item);
      const absolute = path.resolve(root, ...item.replace(/\\/g, '/').split('/'));
      if (!absolute.startsWith(root + path.sep) || !existsSync(absolute)) continue;
      entries.push({ path: item, buffer: readFileSync(absolute) });
      files.push(item);
    }
    // 泰文元音/声调属于组合标记 \p{M}，必须保留，否则名字会被洗成「สมหญ_ง」。
    const name = descriptor.name.replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '_').slice(0, 60) || 'character';
    return {
      filename: `${name}.zip`,
      base64: createZipArchive(entries).toString('base64'),
      files,
    };
  }
}
