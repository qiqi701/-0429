import path from 'path';

export const STYLE_CATEGORIES = ['现代言情', '都市现代', '家庭斗争', '古代言情', '穿越系统'] as const;
export type StyleCategory = (typeof STYLE_CATEGORIES)[number];

const STYLE_KEYWORDS: Record<StyleCategory, string[]> = {
  现代言情: ['现代言情', '现言', '甜宠', '先婚后爱', '破镜重圆'],
  都市现代: ['都市现代', '都市', '职场', '商战', '赘婿', '总裁', '豪门', '神豪'],
  家庭斗争: ['家庭斗争', '家庭', '婆媳', '养崽', '养娃', '家长里短', '萌宝'],
  古代言情: ['古代言情', '古言', '古代', '宫斗', '宅斗', '侯门', '权谋', '王妃', '将军', '医妃'],
  穿越系统: ['穿越系统', '快穿', '系统', '穿书', '金手指', '读心', '穿越'],
};

export function matchStyleCategory(text: string): StyleCategory | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const rawNormalized = raw.replace(/\s+/g, '');
  const tokens = raw.split(/[，,、/|；;\s]+/).filter(Boolean).map((token) => token.replace(/\s+/g, ''));

  for (const candidate of [rawNormalized, ...tokens]) {
    if ((STYLE_CATEGORIES as readonly string[]).includes(candidate)) {
      return candidate as StyleCategory;
    }
  }

  for (const category of STYLE_CATEGORIES) {
    const keywords = STYLE_KEYWORDS[category];
    if (keywords.some((keyword) => rawNormalized.includes(keyword))) {
      return category;
    }
    if (tokens.some((token) => keywords.some((keyword) => token.includes(keyword)))) {
      return category;
    }
  }
  return null;
}

export function inferNovelStyleFromFile(filepath: string, categoryText: string, title = ''): StyleCategory | null {
  const direct = matchStyleCategory(`${categoryText} ${title}`);
  if (direct) return direct;
  const parent = path.basename(path.dirname(filepath));
  return matchStyleCategory(`${parent} ${path.basename(filepath, path.extname(filepath))}`);
}
