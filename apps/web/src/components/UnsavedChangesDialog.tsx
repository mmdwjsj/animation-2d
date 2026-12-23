import Button from './Button';
import Modal from './Modal';
import StatusBadge from './StatusBadge';
import { ErrorBanner } from './fields';
import type { SaveStatus } from '../lib/useAutosave';

interface UnsavedChangesDialogProps {
  open: boolean;
  saving: boolean;
  error: string | null;
  status: SaveStatus;
  title?: string;
  message?: string;
  stayLabel?: string;
  discardLabel?: string;
  saveLabel?: string;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}

const STATUS_HINTS: Record<SaveStatus, string> = {
  saved: '当前修改已保存到服务器。',
  dirty: '当前修改尚未保存到服务器。',
  saving: '正在保存当前修改，请稍候…',
  error: '最近一次自动保存失败；直接离开可能丢失画布与未保存的编辑内容。',
};

/** 离开未保存确认弹窗：区分未保存 / 保存中 / 保存失败，保存失败时留在当前页面（PRD 12.2）。 */
export default function UnsavedChangesDialog({
  open,
  saving,
  error,
  status,
  title = '有尚未保存的修改',
  message = '选择「保存并继续」会先写入服务器再继续；选择「不保存继续」将放弃本次未保存的修改。',
  stayLabel = '留在当前页',
  discardLabel = '不保存继续',
  saveLabel = '保存并继续',
  onStay,
  onDiscard,
  onSave,
}: UnsavedChangesDialogProps) {
  const busy = saving || status === 'saving';
  const savedInBackground = status === 'saved' && !error && !saving;

  return (
    <Modal
      open={open}
      title={savedInBackground ? '修改已自动保存' : title}
      closeOnOverlayClick={!busy}
      onClose={() => {
        if (!busy) onStay();
      }}
      footer={
        <>
          <Button variant="ghost" className="h-8 px-3 text-xs" disabled={busy} onClick={onDiscard}>
            {discardLabel}
          </Button>
          <Button variant="secondary" className="h-8 px-3 text-xs" disabled={saving} onClick={onStay}>
            {stayLabel}
          </Button>
          <Button variant="primary" className="h-8 px-3 text-xs" loading={busy} onClick={onSave}>
            {savedInBackground ? '继续' : saveLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs leading-5 text-ink">
        <p className="text-muted">
          {savedInBackground ? '当前修改已由自动保存在后台写入服务器，可以安全继续；也可以选择留在当前页。' : message}
        </p>
        <div className="flex items-center gap-2">
          <span className="text-muted">当前保存状态：</span>
          <StatusBadge status={status} />
          <span className="text-[11px] text-muted">{STATUS_HINTS[status]}</span>
        </div>
        {error && <ErrorBanner message={error} />}
        <p className="text-[11px] leading-4 text-muted">
          保存失败时不会离开当前页面，画布与编辑内容会保留在当前页面中，可稍后在顶部状态栏重试保存。
        </p>
      </div>
    </Modal>
  );
}
