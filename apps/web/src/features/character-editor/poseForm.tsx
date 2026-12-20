export type PoseFormState = {
  name: string;
  id: string;
  categoryId: string;
  description: string;
  anchorX: string;
  anchorY: string;
  anchorLabel: string;
  width: string;
  height: string;
  copyFrom: string;
  copyAssets: boolean;
};

export const EMPTY_POSE_FORM: PoseFormState = {
  name: '',
  id: '',
  categoryId: '',
  description: '',
  anchorX: '180',
  anchorY: '600',
  anchorLabel: '',
  width: '',
  height: '',
  copyFrom: '',
  copyAssets: true,
};

export type PoseFormField = (key: keyof PoseFormState, value: string | boolean) => void;

export function sizeFromForm(form: PoseFormState): { width: number; height: number } | undefined {
  if (!form.width && !form.height) return undefined;
  const width = Number(form.width);
  const height = Number(form.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('默认尺寸必须填写正数。');
  }
  return { width, height };
}

export function anchorFromForm(form: PoseFormState): { x: number; y: number } {
  const x = Number(form.anchorX);
  const y = Number(form.anchorY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('锚点坐标必须是数字。');
  return { x, y };
}

/** 新增 / 编辑姿态共用的基础信息表单。 */
export function PoseForm({
  form,
  categories,
  field,
  prefix,
  hideId = false,
}: {
  form: PoseFormState;
  categories: { id: string; name: string }[];
  field: PoseFormField;
  prefix: string;
  hideId?: boolean;
}) {
  return (
    <>
      <div>
        <p className="field-label">姿态名称</p>
        <input className="field-input" data-testid={`pose-${prefix}-name`} value={form.name} onChange={(event) => field('name', event.target.value)} />
      </div>
      {!hideId && (
        <div className="mt-3">
          <p className="field-label">姿态 ID（留空自动生成）</p>
          <input className="field-input" data-testid={`pose-${prefix}-id`} value={form.id} onChange={(event) => field('id', event.target.value)} />
        </div>
      )}
      <div className="mt-3">
        <p className="field-label">姿态类别</p>
        <select className="field-input" data-testid={`pose-${prefix}-category`} value={form.categoryId} onChange={(event) => field('categoryId', event.target.value)}>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.name}（{category.id}）</option>)}
        </select>
      </div>
      <div className="mt-3">
        <p className="field-label">描述（可选）</p>
        <input className="field-input" value={form.description} onChange={(event) => field('description', event.target.value)} />
      </div>
    </>
  );
}

/** 锚点与默认尺寸属于「姿态信息」弹窗，卡片上不再出现。 */
export function AnchorFields({
  form,
  field,
  showSize = false,
}: {
  form: PoseFormState;
  field: PoseFormField;
  showSize?: boolean;
}) {
  return (
    <>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <div>
          <p className="field-label">锚点 X</p>
          <input className="field-input" type="number" data-testid="pose-anchor-x" value={form.anchorX} onChange={(event) => field('anchorX', event.target.value)} />
        </div>
        <div>
          <p className="field-label">锚点 Y</p>
          <input className="field-input" type="number" data-testid="pose-anchor-y" value={form.anchorY} onChange={(event) => field('anchorY', event.target.value)} />
        </div>
        <div>
          <p className="field-label">锚点说明</p>
          <input className="field-input" data-testid="pose-anchor-label" value={form.anchorLabel} onChange={(event) => field('anchorLabel', event.target.value)} />
        </div>
      </div>
      {showSize && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div>
            <p className="field-label">默认宽度</p>
            <input className="field-input" type="number" data-testid="pose-edit-width" value={form.width} onChange={(event) => field('width', event.target.value)} />
          </div>
          <div>
            <p className="field-label">默认高度</p>
            <input className="field-input" type="number" data-testid="pose-edit-height" value={form.height} onChange={(event) => field('height', event.target.value)} />
          </div>
        </div>
      )}
    </>
  );
}
