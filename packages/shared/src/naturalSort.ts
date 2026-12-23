/**
 * 文件名自然排序（PRD 4.2）：数字段按数值比较，例如 frame2 < frame10；
 * 不依赖 locale，保证同一批文件在任何环境下排序结果一致。
 */
function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function compareNumericChunks(a: string, b: string): number {
  const trimmedA = a.replace(/^0+(?=\d)/, '');
  const trimmedB = b.replace(/^0+(?=\d)/, '');
  if (trimmedA.length !== trimmedB.length) return trimmedA.length - trimmedB.length;
  if (trimmedA !== trimmedB) return trimmedA < trimmedB ? -1 : 1;
  // 数值相同（如 "01" 与 "1"）：保持确定性，再按原始长度/字符比较
  if (a.length !== b.length) return a.length - b.length;
  return 0;
}

export function naturalCompare(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  let i = 0;
  let j = 0;
  while (i < lowerA.length && j < lowerB.length) {
    const codeA = lowerA.charCodeAt(i);
    const codeB = lowerB.charCodeAt(j);
    if (isDigit(codeA) && isDigit(codeB)) {
      const startA = i;
      const startB = j;
      while (i < lowerA.length && isDigit(lowerA.charCodeAt(i))) i += 1;
      while (j < lowerB.length && isDigit(lowerB.charCodeAt(j))) j += 1;
      const diff = compareNumericChunks(lowerA.slice(startA, i), lowerB.slice(startB, j));
      if (diff !== 0) return diff;
      continue;
    }
    if (codeA !== codeB) return codeA < codeB ? -1 : 1;
    i += 1;
    j += 1;
  }
  if (i < lowerA.length) return 1;
  if (j < lowerB.length) return -1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 按名称自然排序的稳定副本。 */
export function sortByNaturalName<T>(items: readonly T[], getName: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index, name: getName(item) }))
    .sort((left, right) => {
      const diff = naturalCompare(left.name, right.name);
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map((entry) => entry.item);
}
