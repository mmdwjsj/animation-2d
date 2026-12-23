import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AUTOSAVE_DELAY_MS } from '@animation/shared';
import { getErrorMessage } from './api';
import type { LocalDraft } from './types';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

const LOCAL_DRAFT_PREFIX = 'animation-video.draft.';

export function loadLocalDraft<T>(key: string): LocalDraft<T> | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_DRAFT_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalDraft<T>> | null;
    if (!parsed || typeof parsed.savedAt !== 'number' || !('value' in parsed)) return null;
    return { savedAt: parsed.savedAt, value: parsed.value as T };
  } catch {
    return null;
  }
}

export function clearLocalDraft(key: string): void {
  try {
    window.localStorage.removeItem(LOCAL_DRAFT_PREFIX + key);
  } catch {
    // localStorage 不可用时忽略（隐私模式等）
  }
}

function writeLocalDraft(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(LOCAL_DRAFT_PREFIX + key, JSON.stringify({ savedAt: Date.now(), value }));
  } catch {
    // 超出配额或被禁用时忽略，不阻塞编辑
  }
}

export interface UseAutosaveOptions<T> {
  /** 当前待保存值；null 表示尚未加载完成。 */
  value: T | null;
  onSave: (value: T) => Promise<void>;
  delayMs?: number;
  enabled?: boolean;
  /** 提供后，未保存内容会实时备份到 localStorage，保存成功后清除（PRD 12.4）。 */
  localKey?: string;
}

export interface UseAutosaveResult<T = unknown> {
  status: SaveStatus;
  error: string | null;
  lastSavedAt: string | null;
  /** 立即保存当前值（会等待正在进行的保存）；返回保存后是否已无未保存修改。 */
  saveNow: () => Promise<boolean>;
  /** 把当前（或指定）值标记为已保存基线：加载完成、外部应用服务端结果后调用。 */
  markSaved: (value?: T | null) => void;
  /** 保存失败后手动重试。 */
  retry: () => void;
}

/**
 * 防抖自动保存：值变化 → dirty → 延迟后保存；保存期间的新改动会排队再保存一次；
 * 失败停在 error（不自动死循环重试），等待下一次修改或手动 saveNow。
 */
export function useAutosave<T>(options: UseAutosaveOptions<T>): UseAutosaveResult<T> {
  const { value, onSave, delayMs = AUTOSAVE_DELAY_MS, enabled = true, localKey } = options;

  const serialized = useMemo(() => (value === null ? null : JSON.stringify(value)), [value]);

  const [status, setStatus] = useState<SaveStatus>('saved');
  const [error, setError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const valueRef = useRef<T | null>(value);
  const serializedRef = useRef<string | null>(serialized);
  const baselineRef = useRef<string | null>(null);
  const hasBaselineRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);
  const onSaveRef = useRef(onSave);
  const delayRef = useRef(delayMs);
  const localKeyRef = useRef(localKey);
  const runSaveRef = useRef<() => Promise<void>>(async () => undefined);

  valueRef.current = value;
  serializedRef.current = serialized;
  onSaveRef.current = onSave;
  delayRef.current = delayMs;
  localKeyRef.current = localKey;

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const schedule = useCallback(
    (ms: number): void => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void runSaveRef.current();
      }, ms);
    },
    [clearTimer],
  );

  const runSave = useCallback(async (): Promise<void> => {
    while (inFlightRef.current) {
      await inFlightRef.current;
    }
    const currentValue = valueRef.current;
    const currentSerialized = serializedRef.current;
    if (currentValue === null || currentSerialized === null) return;
    if (currentSerialized === baselineRef.current) return;

    if (mountedRef.current) {
      setStatus('saving');
      setError(null);
    }
    let succeeded = false;
    const task = (async () => {
      try {
        await onSaveRef.current(currentValue);
        baselineRef.current = currentSerialized;
        succeeded = true;
        if (!mountedRef.current) return;
        setLastSavedAt(new Date().toISOString());
        if (serializedRef.current === currentSerialized) {
          if (localKeyRef.current) clearLocalDraft(localKeyRef.current);
          setStatus('saved');
        } else {
          if (localKeyRef.current) writeLocalDraft(localKeyRef.current, valueRef.current);
          setStatus('dirty');
        }
      } catch (cause) {
        if (mountedRef.current) {
          setError(getErrorMessage(cause));
          setStatus('error');
        }
      }
    })();
    inFlightRef.current = task;
    await task;
    inFlightRef.current = null;

    // 保存期间又有新改动：成功时立刻进入下一轮；失败时等待用户修改或手动重试。
    if (
      succeeded &&
      mountedRef.current &&
      serializedRef.current !== null &&
      serializedRef.current !== baselineRef.current &&
      timerRef.current === null
    ) {
      schedule(0);
    }
  }, [schedule]);

  runSaveRef.current = runSave;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (serialized === null) {
      hasBaselineRef.current = false;
      baselineRef.current = null;
      clearTimer();
      return;
    }
    if (!enabled) return;
    if (!hasBaselineRef.current) {
      hasBaselineRef.current = true;
      baselineRef.current = serialized;
      return;
    }
    if (serialized === baselineRef.current) {
      clearTimer();
      if (localKeyRef.current) clearLocalDraft(localKeyRef.current);
      if (!inFlightRef.current) {
        setStatus((prev) => (prev === 'error' ? prev : 'saved'));
      }
      return;
    }
    if (localKeyRef.current) writeLocalDraft(localKeyRef.current, valueRef.current);
    setStatus((prev) => (prev === 'saving' ? prev : 'dirty'));
    setError(null);
    schedule(delayRef.current);
  }, [serialized, enabled, clearTimer, schedule]);

  const saveNow = useCallback(async (): Promise<boolean> => {
    clearTimer();
    await runSaveRef.current();
    return serializedRef.current !== null && serializedRef.current === baselineRef.current;
  }, [clearTimer]);

  const markSaved = useCallback(
    (nextValue?: T | null): void => {
      clearTimer();
      const target =
        nextValue === undefined
          ? serializedRef.current
          : nextValue === null
            ? null
            : JSON.stringify(nextValue);
      baselineRef.current = target;
      hasBaselineRef.current = target !== null;
      setError(null);
      setStatus('saved');
      if (localKeyRef.current) clearLocalDraft(localKeyRef.current);
    },
    [clearTimer],
  );

  const retry = useCallback((): void => {
    clearTimer();
    setError(null);
    void runSaveRef.current();
  }, [clearTimer]);

  return { status, error, lastSavedAt, saveNow, markSaved, retry };
}
