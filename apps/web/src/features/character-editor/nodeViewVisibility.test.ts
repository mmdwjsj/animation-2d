import type { CharacterNodeStatus } from '@animation/shared';
import { describe, expect, it } from 'vitest';
import { resolveNodeViewVisibility } from './nodeViewVisibility';

function node(id: string, configured: boolean, exists = configured): CharacterNodeStatus {
  return { node: id, label: id, configured, exists };
}

describe('resolveNodeViewVisibility', () => {
  it('开关关闭且没有维护过节点时隐藏素材节点视图', () => {
    const view = resolveNodeViewVisibility(false, [node('standing', false), node('sitting', false)], 'nodes');
    expect(view).toEqual({
      showNodesTab: false,
      keptForLegacyData: false,
      maintainedCount: 0,
      effectiveTab: 'poses',
    });
  });

  it('开关关闭但已有维护过的节点时保留视图，可选择、可编辑删除', () => {
    const nodes = [node('standing', true), node('sitting', true), node('waving', false)];
    const view = resolveNodeViewVisibility(false, nodes, 'nodes');
    expect(view.showNodesTab).toBe(true);
    expect(view.keptForLegacyData).toBe(true);
    expect(view.maintainedCount).toBe(2);
    expect(view.effectiveTab).toBe('nodes');
  });

  it('文件缺失但已配置过素材引用的节点仍算维护过，便于替换或删除', () => {
    const view = resolveNodeViewVisibility(false, [node('standing', true, false)], 'poses');
    expect(view.showNodesTab).toBe(true);
    expect(view.maintainedCount).toBe(1);
    expect(view.effectiveTab).toBe('poses');
  });

  it('开关打开时始终显示，即使没有任何已维护节点', () => {
    const view = resolveNodeViewVisibility(true, [], 'nodes');
    expect(view.showNodesTab).toBe(true);
    expect(view.keptForLegacyData).toBe(false);
    expect(view.effectiveTab).toBe('nodes');
    expect(resolveNodeViewVisibility(true, [], 'poses').effectiveTab).toBe('poses');
  });

  it('开关打开且已有节点时不显示历史数据保留提示', () => {
    const view = resolveNodeViewVisibility(true, [node('standing', true)], 'nodes');
    expect(view.keptForLegacyData).toBe(false);
    expect(view.maintainedCount).toBe(1);
  });

  it('删掉最后一个已维护节点后自动收起，并强制回到姿态管理', () => {
    const before = resolveNodeViewVisibility(false, [node('standing', true)], 'nodes');
    expect(before.showNodesTab).toBe(true);
    const after = resolveNodeViewVisibility(false, [node('standing', false)], before.effectiveTab);
    expect(after.showNodesTab).toBe(false);
    expect(after.keptForLegacyData).toBe(false);
    expect(after.effectiveTab).toBe('poses');
  });

  it('视图隐藏时忽略残留的素材节点页签选择', () => {
    const view = resolveNodeViewVisibility(false, [], 'nodes');
    expect(view.effectiveTab).toBe('poses');
  });
});
