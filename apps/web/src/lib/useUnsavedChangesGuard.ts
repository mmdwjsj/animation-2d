import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, type Location } from 'react-router-dom';

export interface UnsavedChangesGuardOptions {
  /** 存在尚未保存到服务器的改动时为 true。 */
  when: boolean;
  /** 立即保存当前内容，返回保存后是否已无未保存修改。 */
  onSave: () => Promise<boolean>;
  onDiscard?: () => void;
}

export interface UnsavedChangesGuardResult {
  blocked: boolean;
  saving: boolean;
  saveError: string | null;
  stay: () => void;
  discard: () => void;
  saveAndLeave: () => Promise<void>;
  setSaveError: (message: string | null) => void;
}

/**
 * 离开页面未保存守卫（PRD 12.2）：
 * - 站内路由跳转经 useBlocker 拦截，由 UnsavedChangesDialog 让用户选择留在当前页 / 不保存继续 / 保存并继续；
 * - 保存失败时不离开当前页面，当前画布与编辑内容保留；
 * - 关闭标签页或刷新由浏览器 beforeunload 原生提示。
 */
export function useUnsavedChangesGuard({
  when,
  onSave,
  onDiscard,
}: UnsavedChangesGuardOptions): UnsavedChangesGuardResult {
  const whenRef = useRef(when);
  whenRef.current = when;

  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: Location; nextLocation: Location }) =>
        whenRef.current && currentLocation.pathname !== nextLocation.pathname,
      [],
    ),
  );

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const blocked = blocker.state === 'blocked';

  useEffect(() => {
    if (!blocked) {
      setSaving(false);
      setSaveError(null);
    }
  }, [blocked]);

  useEffect(() => {
    if (!when) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [when]);

  const stay = useCallback((): void => {
    setSaveError(null);
    if (blocker.state === 'blocked') blocker.reset();
  }, [blocker]);

  const discard = useCallback((): void => {
    setSaveError(null);
    if (blocker.state === 'blocked') {
      onDiscard?.();
      blocker.proceed();
    }
  }, [blocker, onDiscard]);

  const saveAndLeave = useCallback(async (): Promise<void> => {
    if (blocker.state !== 'blocked' || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await onSave();
      setSaving(false);
      if (saved) {
        blocker.proceed();
      } else {
        setSaveError('保存失败，未离开当前页面；当前画布与编辑内容仍保留，请检查服务或网络后重试。');
      }
    } catch (cause) {
      setSaving(false);
      setSaveError(
        cause instanceof Error && cause.message
          ? `保存失败（${cause.message}），未离开当前页面；当前画布与编辑内容仍保留。`
          : '保存失败，未离开当前页面；当前画布与编辑内容仍保留，请检查服务或网络后重试。',
      );
    }
  }, [blocker, onSave, saving]);

  return { blocked, saving, saveError, stay, discard, saveAndLeave, setSaveError };
}
