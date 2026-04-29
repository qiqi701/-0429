/**
 * 小说库批量 AI 切章（本地 Python + 大模型，覆盖原 .txt）
 *
 * 用法（在 前端代码 目录下）:
 *   npx tsx scripts/batch-ai-chapter-library.ts --limit 3
 *   npx tsx scripts/batch-ai-chapter-library.ts --start 0 --limit 20 --delay 2000
 *
 * 全库约两千本时（费用与极长耗时），需显式确认环境变量:
 *   BATCH_AI_CHAPTER_ALL=1 npx tsx scripts/batch-ai-chapter-library.ts
 *
 * 或仍建议分批: --start 0 --limit 100, --start 100 --limit 100 …
 */
import {
  batchAiChapterSplitLibrary,
  listLibraryNovelTxtFiles,
} from '../server/aiNovelLibraryBatch';
import { localNovelDir } from '../server/config';

function parseArgs(argv: string[]) {
  let limit: number | undefined;
  let start = 0;
  let delay = 1500;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--limit' && argv[i + 1]) {
      limit = Math.max(0, parseInt(argv[i + 1]!, 10) || 0) || undefined;
      i += 1;
    } else if (a === '--start' && argv[i + 1]) {
      start = Math.max(0, parseInt(argv[i + 1]!, 10) || 0);
      i += 1;
    } else if (a === '--delay' && argv[i + 1]) {
      delay = Math.max(0, parseInt(argv[i + 1]!, 10) || 0);
      i += 1;
    }
  }
  return { limit, start, delay };
}

async function main() {
  const { limit, start, delay } = parseArgs(process.argv.slice(2));
  const all = listLibraryNovelTxtFiles();
  const pickEnd =
    limit != null && limit > 0 ? Math.min(start + limit, all.length) : all.length;
  const toRun = Math.max(0, pickEnd - start);

  // eslint-disable-next-line no-console
  console.log(`小说库目录: ${localNovelDir}`);
  // eslint-disable-next-line no-console
  console.log(`共发现 ${all.length} 个 .txt；本次自索引 ${start} 起处理 ${toRun} 本（delay ${delay}ms）`);

  const isEntireLibraryFromStart =
    start === 0 && (limit == null || Number(limit) <= 0) && toRun === all.length;
  const mustConfirm =
    (toRun > 200 || isEntireLibraryFromStart) && !process.env.BATCH_AI_CHAPTER_ALL;
  if (mustConfirm) {
    // eslint-disable-next-line no-console
    console.error(
      '\n本次将一次处理 200+ 本，或自 0 起覆盖**整库全部** txt。费用与耗时会非常可观，请确认后设置环境变量再运行：\n' +
        '  BATCH_AI_CHAPTER_ALL=1 npx tsx scripts/batch-ai-chapter-library.ts' +
        (start ? ` --start ${start}` : '') +
        (limit != null && limit > 0 ? ` --limit ${limit}` : '') +
        '\n',
    );
    process.exit(1);
  }

  const t0 = Date.now();
  const r = await batchAiChapterSplitLibrary({
    limit: limit && limit > 0 ? limit : undefined,
    startIndex: start,
    delayMs: delay,
    onProgress: (item, index, total) => {
      const name = item.file.split(/[/\\]/).pop() || item.file;
      const st = item.ok
        ? `ok ${(item.charCount || 0).toLocaleString('zh-CN')} 字`
        : `失败 ${item.error || ''}`;
      // eslint-disable-next-line no-console
      console.log(`[${index + 1}/${total}] ${name} — ${st}`);
    },
  });
  // eslint-disable-next-line no-console
  console.log(
    `\n完成: 成功 ${r.ok}，失败 ${r.failed}，共 ${r.totalPicked} 本，耗时 ${Math.round(
      (Date.now() - t0) / 1000,
    )}s`,
  );
  if (r.failed > 0) {
    const errs = r.items.filter((i) => !i.ok);
    // eslint-disable-next-line no-console
    console.log('失败样例（前 5 条）:');
    errs.slice(0, 5).forEach((e) => {
      // eslint-disable-next-line no-console
      console.log(`  ${e.file}\n    ${e.error}`);
    });
    process.exit(1);
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
