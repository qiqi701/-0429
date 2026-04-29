/**
 * 将平台返回的「分类/标签」文案归一化为固定 5 类 + 其他，供列表展示与筛选。
 * 使用关键词匹配；无法归入五类时记为「其他」。
 */
export const FICTION_CANON_CATEGORIES = [
  '现代言情',
  '古代言情',
  '都市现代',
  '家庭斗争',
  '穿越系统',
] as const;

export const FICTION_ALL_FILTER_VALUES = [
  'All',
  ...FICTION_CANON_CATEGORIES,
  '其他',
] as const;

export type FictionCanonCategory = (typeof FICTION_CANON_CATEGORIES)[number];
export type FictionFilterValue = (typeof FICTION_ALL_FILTER_VALUES)[number];

const RULES: Array<{ cat: FictionCanonCategory; re: RegExp }> = [
  { cat: '穿越系统', re: /快穿|系统|穿书|金手指|读心/ },
  { cat: '古代言情', re: /古言|古耽|宫斗|宫廷|宅斗|医妃|王爷|世子|侯府|嫡女|女尊|皇后|后妃|古穿/ },
  { cat: '家庭斗争', re: /家庭|婆媳|养崽|养娃|家长里短|萌宝/ },
  { cat: '都市现代', re: /都市|神豪|职场|商战|赘婿|总裁|豪门/ },
  { cat: '现代言情', re: /现言|现代言情|甜宠|先婚后爱|破镜重圆/ },
];

/**
 * 根据分类原始文案和可选书名做归一化（书名用于补充关键词极少时的判断）。
 */
export function resolveFictionDisplayCategory(rawCategory: string, title = ''): FictionCanonCategory | '其他' {
  const s = `${rawCategory || ''} ${title || ''}`.replace(/\s+/g, '');
  if (!s) {
    return '其他';
  }
  for (const { cat, re } of RULES) {
    if (re.test(s)) {
      return cat;
    }
  }
  if (/穿越/.test(s)) {
    return '穿越系统';
  }
  return '其他';
}

export function fictionFilterLabel(v: FictionFilterValue): string {
  return v === 'All' ? '全部分类' : v;
}
