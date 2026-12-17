import type { AssetBackupInfo } from '@animation/shared';
import { useCallback, useEffect, useState } from 'react';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { getErrorMessage, libraryApi } from '../../lib/api';

const SOURCE_LABELS: Record<string, string> = {
  projects: '项目数据',
  assets: 'V1.0 素材目录',
};

/** 阶段七：备份与恢复入口（PRD 13.3 / 15.5）。恢复必须二次确认且不静默删除现场。 */
export default function BackupDialog({
  open,
  onClose,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  onRestored: () => void;
}) {
  const [backups, setBackups] = useState<AssetBackupInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setBackups(await libraryApi.listBackups());
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  }, []);

  useEffect(() => {
    if (open) void load();
    else {
      setConfirmId(null);
      setResult(null);
    }
  }, [open, load]);

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const id = await libraryApi.createBackup();
      setResult(`已创建备份 ${id}`);
      await load();
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (): Promise<void> => {
    if (!confirmId) return;
    setBusy(true);
    setError(null);
    try {
      const restored = await libraryApi.restoreBackup(confirmId);
      setResult(
        `已恢复备份 ${confirmId}` +
          (restored.preservedDir ? `，恢复前的数据已保留在 ${restored.preservedDir}` : ''),
      );
      setConfirmId(null);
      await load();
      onRestored();
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        title="备份与恢复"
        widthClass="w-[560px]"
        onClose={onClose}
        footer={
          <>
            <Button onClick={onClose}>关闭</Button>
            <Button loading={busy} onClick={() => void create()} data-testid="backup-create">
              创建备份
            </Button>
          </>
        }
      >
        <div data-testid="backup-dialog">
          <p className="mb-3 text-xs text-muted">
            升级前会自动备份；也可在此主动留档。恢复会用备份中的项目数据替换当前项目数据，恢复前的目录会改名保留，不会被静默删除。
          </p>
          {error && <p className="mb-3 text-xs text-danger">{error}</p>}
          {result && <p className="mb-3 text-xs text-success" data-testid="backup-result">{result}</p>}
          {backups === null ? (
            <p className="text-xs text-muted">正在读取备份…</p>
          ) : backups.length === 0 ? (
            <p className="text-xs text-muted">暂无备份，可点击「创建备份」立即留档。</p>
          ) : (
            <div className="space-y-2" data-testid="backup-list">
              {backups.map((item) => (
                <div
                  key={item.id}
                  data-testid={`backup-item-${item.id}`}
                  className="flex items-center justify-between gap-3 rounded border border-line bg-subtle px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-ink">{item.id}</div>
                    <div className="mt-0.5 text-[11px] text-muted">
                      {new Date(item.createdAt).toLocaleString()} · {item.projectCount} 个项目 ·{' '}
                      {item.sources.map((source) => SOURCE_LABELS[source] ?? source).join('、') || '无清单'}
                    </div>
                  </div>
                  <Button
                    variant="danger"
                    disabled={!item.hasProjects || busy}
                    data-testid={`backup-restore-${item.id}`}
                    onClick={() => {
                      setResult(null);
                      setError(null);
                      setConfirmId(item.id);
                    }}
                  >
                    恢复
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={confirmId !== null}
        title="确认恢复备份"
        onClose={() => setConfirmId(null)}
        footer={
          <>
            <Button onClick={() => setConfirmId(null)}>取消</Button>
            <Button variant="danger" loading={busy} onClick={() => void restore()} data-testid="backup-confirm">
              确认恢复
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink">
          即将用备份 <span className="font-mono">{confirmId}</span> 的项目数据替换当前项目数据。
          当前项目目录会改名保留现场；建议先确认没有未保存的编辑。
        </p>
      </Modal>
    </>
  );
}
