export type EditorSideTab = 'nodes' | 'poses';

/**
 * 人物编辑器左侧「素材节点」视图（V1.0/V1.2 兼容视图）的显示规则（纯函数，无 IO）。
 *
 * 只有一个入口：设置页「显示素材管理（V1.0）」开关。
 * - 开关关闭：页签、节点属性、节点统计文案全部隐藏，编辑器只有「姿态管理」；
 * - 开关打开：显示旧版兼容视图，供主动排查 / 分层素材维护使用。
 *
 * 不再因为人物里存在历史节点数据就自动把视图露出来——那会让新项目看起来
 * 像是还在使用旧版素材节点，造成误导。历史数据仍保留在服务端，不影响渲染。
 */
export interface NodeViewVisibility {
  /** 是否显示「素材节点」页签与右侧「节点属性」编辑区。 */
  showNodesTab: boolean;
  /** 隐藏时强制回到「姿态管理」，避免停在被隐藏的页签上。 */
  effectiveTab: EditorSideTab;
}

export function resolveNodeViewVisibility(
  showLegacyAssets: boolean,
  requestedTab: EditorSideTab,
): NodeViewVisibility {
  return {
    showNodesTab: showLegacyAssets,
    effectiveTab: showLegacyAssets ? requestedTab : 'poses',
  };
}
