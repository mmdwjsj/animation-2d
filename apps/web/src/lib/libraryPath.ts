/**
 * V1.2.2：/library 是「素材组管理」的二级页面，返回链路必须保留当前素材组，
 * 否则编辑完素材会跳回「全部素材」，用户找不到回素材组管理的路。
 */
export function libraryPath(groupId?: string | null): string {
  return groupId ? `/library?groupId=${encodeURIComponent(groupId)}` : '/library';
}
