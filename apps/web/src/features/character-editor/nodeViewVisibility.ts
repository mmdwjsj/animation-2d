import type { CharacterNodeStatus } from '@animation/shared';

export type EditorSideTab = 'nodes' | 'poses';

/**
 * 人物编辑器左侧「素材节点」视图（V1.0/V1.2 兼容视图）的显示规则（纯函数，无 IO）。
 *
 * - 设置页「显示素材管理（V1.0）」开关打开时始终显示，可自由选择节点；
 * - 开关关闭但该人物此前已维护过素材节点（configured 为 true，含文件缺失待修复的），
 *   仍保留视图，允许替换或删除历史节点；删完最后一个后视图自动收起；
 * - 其余情况隐藏，编辑器只保留「姿态管理」主数据视图。
 */
export interface NodeViewVisibility {
  /** 是否显示「素材节点」页签与右侧「节点属性」编辑区。 */
  showNodesTab: boolean;
  /** 开关未打开、仅因历史节点数据而保留。 */
  keptForLegacyData: boolean;
  /** 已配置（含文件缺失）的历史节点数量。 */
  maintainedCount: number;
  /** 隐藏时强制回到「姿态管理」，避免停在被隐藏的页签上。 */
  effectiveTab: EditorSideTab;
}

export function resolveNodeViewVisibility(
  showLegacyAssets: boolean,
  nodes: readonly CharacterNodeStatus[],
  requestedTab: EditorSideTab,
): NodeViewVisibility {
  const maintainedCount = nodes.filter((node) => node.configured).length;
  const showNodesTab = showLegacyAssets || maintainedCount > 0;
  return {
    showNodesTab,
    keptForLegacyData: !showLegacyAssets && maintainedCount > 0,
    maintainedCount,
    effectiveTab: showNodesTab ? requestedTab : 'poses',
  };
}
