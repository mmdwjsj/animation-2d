import { useCallback, useState } from 'react';
import { MAX_HISTORY_ENTRIES } from '@animation/shared';

interface HistoryState<T> {
  past: T[];
  present: T;
  future: T[];
  lastKey: string | null;
  lastTime: number;
}

export interface CommitOptions {
  /** 同一 key 的连续提交合并为一个撤销步骤（如连续输入、整段拖拽）。 */
  key: string;
  /** 合并时间窗（毫秒）；Infinity 表示同一手势内始终合并。默认 800ms。 */
  windowMs?: number;
}

export interface HistoryApi<T> {
  canUndo: boolean;
  canRedo: boolean;
  /** 记录一步可撤销修改；updater 返回原对象引用时不产生历史。 */
  commit: (updater: (prev: T) => T, options?: CommitOptions) => void;
  /** 不产生历史记录的原地替换（用于加载、外部同步）。 */
  replace: (updater: (prev: T) => T) => void;
  /** 清空历史并直接设为给定值。 */
  reset: (value: T) => void;
  undo: () => void;
  redo: () => void;
}

const DEFAULT_WINDOW_MS = 800;

/** 带撤销/重做（最多 50 步）的状态容器，历史簿记全部放在 state 内保证纯函数更新。 */
export function useHistoryState<T>(
  initial: T,
  maxEntries: number = MAX_HISTORY_ENTRIES,
): [T, HistoryApi<T>] {
  const [state, setState] = useState<HistoryState<T>>({
    past: [],
    present: initial,
    future: [],
    lastKey: null,
    lastTime: 0,
  });

  const commit = useCallback(
    (updater: (prev: T) => T, options?: CommitOptions): void => {
      setState((prev) => {
        const next = updater(prev.present);
        if (next === prev.present) return prev;
        const now = Date.now();
        const windowMs = options?.windowMs ?? DEFAULT_WINDOW_MS;
        const coalesce =
          options !== undefined && prev.lastKey === options.key && now - prev.lastTime <= windowMs;
        if (coalesce) {
          return { ...prev, present: next, future: [], lastTime: now };
        }
        return {
          past: [...prev.past, prev.present].slice(-maxEntries),
          present: next,
          future: [],
          lastKey: options?.key ?? null,
          lastTime: now,
        };
      });
    },
    [maxEntries],
  );

  const replace = useCallback((updater: (prev: T) => T): void => {
    setState((prev) => {
      const next = updater(prev.present);
      if (next === prev.present) return prev;
      return { ...prev, present: next };
    });
  }, []);

  const reset = useCallback((value: T): void => {
    setState({ past: [], present: value, future: [], lastKey: null, lastTime: 0 });
  }, []);

  const undo = useCallback((): void => {
    setState((prev) => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1] as T;
      return {
        past: prev.past.slice(0, -1),
        present: previous,
        future: [prev.present, ...prev.future].slice(0, maxEntries),
        lastKey: null,
        lastTime: 0,
      };
    });
  }, [maxEntries]);

  const redo = useCallback((): void => {
    setState((prev) => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[0] as T;
      return {
        past: [...prev.past, prev.present].slice(-maxEntries),
        present: next,
        future: prev.future.slice(1),
        lastKey: null,
        lastTime: 0,
      };
    });
  }, [maxEntries]);

  const api: HistoryApi<T> = {
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    commit,
    replace,
    reset,
    undo,
    redo,
  };

  return [state.present, api];
}
