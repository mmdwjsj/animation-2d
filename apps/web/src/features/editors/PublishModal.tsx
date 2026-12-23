import { useEffect, useState } from 'react';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { ErrorBanner, Field, NoticeBanner } from '../../components/fields';

interface PublishModalProps {
  open: boolean;
  assetName: string;
  currentVersion: number;
  published: boolean;
  busy: boolean;
  error: string | null;
  result: string | null;
  onClose: () => void;
  onPublish: (note: string) => void;
}

/** 发布版本弹窗：填写版本说明，发布后生成不可变版本供项目解析。 */
export default function PublishModal({
  open,
  assetName,
  currentVersion,
  published,
  busy,
  error,
  result,
  onClose,
  onPublish,
}: PublishModalProps) {
  const [note, setNote] = useState('');

  useEffect(() => {
    if (open) setNote('');
  }, [open]);

  return (
    <Modal
      open={open}
      title="发布版本"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button variant="primary" loading={busy} onClick={() => onPublish(note.trim())}>
              确认发布
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3">
        <ErrorBanner message={error} />
        {result ? (
          <NoticeBanner tone="success">{result}</NoticeBanner>
        ) : (
          <>
            <p className="text-xs leading-5 text-muted">
              将把「{assetName}」当前工作副本（描述符与已上传文件）冻结为不可变版本。
              {currentVersion > 0
                ? `当前已发布版本为 v${currentVersion}${published ? '（工作副本与其一致）' : '（工作副本有未发布修改）'}。`
                : '该素材尚未发布过，将生成 v1。'}
              已引用固定版本的项目不受影响；跟随最新版本的项目会解析到新版本。
            </p>
            <Field label="版本说明（可选）">
              <textarea
                className="field-input min-h-[72px]"
                value={note}
                maxLength={200}
                placeholder="例如：补充坐姿与挥手序列"
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
