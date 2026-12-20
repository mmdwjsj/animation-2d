import { describe, expect, it } from 'vitest';
import { resolveNodeViewVisibility } from './nodeViewVisibility';

describe('resolveNodeViewVisibility', () => {
  it('开关关闭时隐藏素材节点视图，并强制回到姿态管理', () => {
    expect(resolveNodeViewVisibility(false, 'nodes')).toEqual({
      showNodesTab: false,
      effectiveTab: 'poses',
    });
    expect(resolveNodeViewVisibility(false, 'poses').effectiveTab).toBe('poses');
  });

  it('开关打开时才显示素材节点视图，并尊重当前页签选择', () => {
    expect(resolveNodeViewVisibility(true, 'nodes')).toEqual({
      showNodesTab: true,
      effectiveTab: 'nodes',
    });
    expect(resolveNodeViewVisibility(true, 'poses').effectiveTab).toBe('poses');
  });

  it('视图显示与否只由开关决定，与人物里是否存在历史节点无关', () => {
    // 历史节点数据不再作为显示依据（由纯函数签名保证：不接收节点列表）。
    expect(resolveNodeViewVisibility.length).toBe(2);
    expect(resolveNodeViewVisibility(false, 'nodes').showNodesTab).toBe(false);
    expect(resolveNodeViewVisibility(true, 'nodes').showNodesTab).toBe(true);
  });
});
