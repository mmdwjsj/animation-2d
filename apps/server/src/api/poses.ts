import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_LOGICAL_ANCHOR,
  DEFAULT_POSE_SIZE,
  poseAnchorUpdateSchema,
  poseCategoryCreateSchema,
  poseCopySchema,
  poseCreateSchema,
  poseDefaultSchema,
  poseFullImageCopySchema,
  poseFullImageUploadSchema,
  poseLayerCopySchema,
  poseLayerGeometryUpdateSchema,
  poseLayerScopeSchema,
  poseLayerSlotSchema,
  poseLayerUploadSchema,
  poseMouthVariantSchema,
  poseReorderSchema,
  poseSelectorQuerySchema,
  poseUpdateSchema,
  poseIdSchema,
  type PosePoint,
  type PoseSize,
} from '@animation/shared';
import type { CharacterEditorService } from '../services/characterEditorService';

const placementQuerySchema = z.object({
  x: z.coerce.number().finite().optional(),
  y: z.coerce.number().finite().optional(),
  width: z.coerce.number().positive().max(10000).optional(),
  height: z.coerce.number().positive().max(10000).optional(),
});

/** 换算入参：逻辑锚点位置与显示尺寸，缺省与工作台人物实例默认一致。 */
function placementArgs(query: unknown): { logical: PosePoint; displaySize: PoseSize } {
  const q = placementQuerySchema.parse(query ?? {});
  return {
    logical: { x: q.x ?? DEFAULT_LOGICAL_ANCHOR.x, y: q.y ?? DEFAULT_LOGICAL_ANCHOR.y },
    displaySize: { width: q.width ?? DEFAULT_POSE_SIZE.width, height: q.height ?? DEFAULT_POSE_SIZE.height },
  };
}

/**
 * V1.2.1 阶段二～六：人物姿态管理器、多姿态完整图片与分层素材、姿态锚点与切换换算、
 * 工作台姿态选择器 API（PRD 6.3 / 6.4 / 6.5.3 / 6.5.5 / 6.5.8 / 18.3 / 专项验收 5～9）。
 * 所有写操作都落在真实 character.json 与真实图片文件上并触发版本快照；
 * 删除操作在服务端强制做引用检查，不信任前端传来的「可以删」标记。
 */
export function registerPoseRoutes(app: FastifyInstance, editor: CharacterEditorService): void {
  /** 阶段六：工作台姿态选择器，可指定固定版本读取版本快照里的姿态定义。 */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>(
    '/api/library/characters/:id/pose-selector',
    async (request) => {
      const query = poseSelectorQuerySchema.parse(request.query ?? {});
      return { data: editor.poseSelector(request.params.id, query.version) };
    },
  );

  app.get<{ Params: { id: string } }>('/api/library/characters/:id/poses', async (request) => ({
    data: editor.poseManagerState(request.params.id),
  }));

  app.post<{ Params: { id: string } }>('/api/library/characters/:id/poses', async (request) => ({
    data: editor.addPose(request.params.id, poseCreateSchema.parse(request.body)),
  }));

  app.post<{ Params: { id: string } }>(
    '/api/library/characters/:id/poses/reorder',
    async (request) => ({
      data: editor.reorderPoses(request.params.id, poseReorderSchema.parse(request.body)),
    }),
  );

  app.get<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/usages',
    async (request) => ({
      data: editor.poseUsages(request.params.id, request.params.poseId),
    }),
  );

  app.put<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId',
    async (request) => ({
      data: editor.updatePose(
        request.params.id,
        request.params.poseId,
        poseUpdateSchema.parse(request.body),
      ),
    }),
  );

  app.post<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/copy',
    async (request) => ({
      data: editor.copyPose(
        request.params.id,
        request.params.poseId,
        poseCopySchema.parse(request.body ?? {}),
      ),
    }),
  );

  app.delete<{ Params: { id: string; poseId: string }; Querystring: { confirmed?: string } }>(
    '/api/library/characters/:id/poses/:poseId',
    async (request) => ({
      data: editor.removePose(
        request.params.id,
        request.params.poseId,
        request.query.confirmed === 'true',
      ),
    }),
  );

  // 阶段三：完整图片模式每个姿态独立的上传 / 替换 / 删除 / 复制图片。
  app.post<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/full-image',
    async (request) => ({
      data: editor.uploadPoseFullImage(
        request.params.id,
        request.params.poseId,
        poseFullImageUploadSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/full-image',
    async (request) => ({
      data: editor.deletePoseFullImage(request.params.id, request.params.poseId),
    }),
  );

  // 完整图片模式嘴型变体：与主图同画布尺寸的整图，逐帧按 mouthState 切换（几何不变）。
  app.post<{ Params: { id: string; poseId: string; variant: string } }>(
    '/api/library/characters/:id/poses/:poseId/mouth-images/:variant',
    async (request) => ({
      data: editor.uploadPoseMouthImage(
        request.params.id,
        request.params.poseId,
        poseMouthVariantSchema.parse(request.params.variant),
        poseFullImageUploadSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { id: string; poseId: string; variant: string } }>(
    '/api/library/characters/:id/poses/:poseId/mouth-images/:variant',
    async (request) => ({
      data: editor.deletePoseMouthImage(
        request.params.id,
        request.params.poseId,
        poseMouthVariantSchema.parse(request.params.variant),
      ),
    }),
  );

  app.post<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/full-image/copy',
    async (request) => ({
      data: editor.copyPoseFullImage(
        request.params.id,
        request.params.poseId,
        poseFullImageCopySchema.parse(request.body),
      ),
    }),
  );

  // 阶段四：分层素材模式每个姿态的上传 / 删除 / 复制 / 几何编辑。
  app.post<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/layers',
    async (request) => ({
      data: editor.uploadPoseLayer(
        request.params.id,
        request.params.poseId,
        poseLayerUploadSchema.parse(request.body),
      ),
    }),
  );

  app.post<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/layers/copy',
    async (request) => ({
      data: editor.copyPoseLayer(
        request.params.id,
        request.params.poseId,
        poseLayerCopySchema.parse(request.body),
      ),
    }),
  );

  app.delete<{
    Params: { id: string; poseId: string; slot: string };
    Querystring: { scope?: string; confirmed?: string };
  }>(
    '/api/library/characters/:id/poses/:poseId/layers/:slot',
    async (request) => ({
      data: editor.deletePoseLayer(
        request.params.id,
        request.params.poseId,
        poseLayerSlotSchema.parse(request.params.slot),
        poseLayerScopeSchema.parse(request.query.scope ?? 'pose'),
        request.query.confirmed === 'true',
      ),
    }),
  );

  app.put<{ Params: { id: string; poseId: string; slot: string } }>(
    '/api/library/characters/:id/poses/:poseId/layers/:slot/geometry',
    async (request) => ({
      data: editor.updatePoseLayerGeometry(
        request.params.id,
        request.params.poseId,
        poseLayerSlotSchema.parse(request.params.slot),
        poseLayerGeometryUpdateSchema.parse(request.body),
      ),
    }),
  );

  // 阶段五：姿态锚点的读取 / 可视化校准 / 待校准重置，以及姿态切换换算。
  app.get<{ Params: { id: string; poseId: string }; Querystring: Record<string, string> }>(
    '/api/library/characters/:id/poses/:poseId/anchor',
    async (request) => {
      const { logical, displaySize } = placementArgs(request.query);
      return { data: editor.posePlacement(request.params.id, request.params.poseId, logical, displaySize) };
    },
  );

  app.put<{ Params: { id: string; poseId: string } }>(
    '/api/library/characters/:id/poses/:poseId/anchor',
    async (request) => ({
      data: editor.setPoseAnchor(
        request.params.id,
        request.params.poseId,
        poseAnchorUpdateSchema.parse(request.body),
      ),
    }),
  );

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>(
    '/api/library/characters/:id/pose-switch',
    async (request) => {
      const query = placementQuerySchema.extend({
        from: poseIdSchema,
        to: poseIdSchema,
      }).parse(request.query);
      const { logical, displaySize } = placementArgs(query);
      return { data: editor.poseSwitch(request.params.id, query.from, query.to, logical, displaySize) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/library/characters/:id/pose-categories',
    async (request) => ({
      data: editor.addPoseCategory(request.params.id, poseCategoryCreateSchema.parse(request.body)),
    }),
  );

  app.delete<{ Params: { id: string; categoryId: string } }>(
    '/api/library/characters/:id/pose-categories/:categoryId',
    async (request) => ({
      data: editor.removePoseCategory(request.params.id, request.params.categoryId),
    }),
  );

  app.put<{ Params: { id: string } }>(
    '/api/library/characters/:id/default-pose',
    async (request) => ({
      data: editor.setDefaultPose(request.params.id, poseDefaultSchema.parse(request.body)),
    }),
  );
}
