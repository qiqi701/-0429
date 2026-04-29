import type { Material } from '../types';

function isCategorylessLibraryMaterial(type: Material['type']): boolean {
  return type === 'TopLayer' || type === 'EndFrame';
}

/**
 * 展示用素材名：优先按本地绝对路径 `file` 取「去扩展名」主名，与 `materialIndex` 中 buildEntry
 * 的命名规则一致，避免只信任缓存里可能过时的 `name`。
 */
export function getMaterialDisplayName(m: Material): string {
  const f = m.file;
  if (f && f.length > 0) {
    const seg = f.split(/[/\\]/).filter(Boolean).pop() ?? '';
    if (seg) {
      const i = seg.lastIndexOf('.');
      if (i > 0) {
        return seg.slice(0, i);
      }
      return seg;
    }
  }
  return m.name;
}

/**
 * 展示用素材分类：顶层图 / 尾帧视频不参与题材分类，统一视为“无分类”。
 * 这里作为前端最后一道保险，避免旧缓存或历史脏数据再次把这两类素材带回题材名。
 */
export function getMaterialCategoryLabel(m: Pick<Material, 'type' | 'category'>): string {
  return isCategorylessLibraryMaterial(m.type) ? '' : m.category;
}

export function normalizeMaterialCategory<T extends Material>(material: T): T {
  if (!isCategorylessLibraryMaterial(material.type) || material.category === '') return material;
  return { ...material, category: '' };
}
