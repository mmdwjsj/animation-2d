import type { CharacterEditorState, PoseManagerState } from '@animation/shared';

export type PoseMutationResult = { editor: CharacterEditorState; manager: PoseManagerState };

/** 所有姿态操作走真实 API 并落盘，父组件负责先把编辑器的防抖保存刷掉。 */
export type PoseExecute = (action: () => Promise<PoseMutationResult>) => Promise<boolean>;
