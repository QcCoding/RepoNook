import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const START = '<!-- entries:start -->';
const END = '<!-- entries:end -->';
const HEADER = '# 当前进度\n\n仅保留最近 10 次状态，最新在前。旧状态自动移至 `archive/progress/YYYY-MM-DD.md`。时区：Asia/Shanghai。\n\n';

export function shanghaiTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(date);
  return `${parts} +08:00`;
}

async function readOrEmpty(path) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

export async function appendProgress(root, entry, date = new Date()) {
  if (!entry.title?.trim()) throw new Error('需要 --title');
  const path = resolve(root, 'docs/progress.md');
  const previous = (await readOrEmpty(path)).replaceAll('\r\n', '\n');
  if (previous && (!previous.includes(START) || !previous.includes(END))) {
    throw new Error('进度文件缺少边界标记，停止写入以保护现有内容');
  }
  const body = previous ? previous.split(START)[1].split(END)[0].trim() : '';
  const records = body ? body.split(/\n+(?=### \d{4}-\d{2}-\d{2} )/).filter(Boolean) : [];
  const timestamp = shanghaiTimestamp(date);
  const value = (text) => (text || '无').trim().replaceAll('\n', '\n  ');
  const record = `### ${timestamp} · ${entry.title.trim().replaceAll('\n', ' ')}\n\n- 完成：${value(entry.done)}\n- 验证：${value(entry.validation)}\n- 下一步：${value(entry.next)}\n- 阻塞：${value(entry.blockers)}`;
  records.unshift(record);
  const overflow = records.slice(10);
  for (const old of overflow) {
    const day = old.match(/^### (\d{4}-\d{2}-\d{2}) /)?.[1];
    if (!day) throw new Error('发现无法识别日期的状态，停止归档');
    const archivePath = resolve(root, `docs/archive/progress/${day}.md`);
    const existing = await readOrEmpty(archivePath);
    const heading = old.split('\n')[0];
    if (!existing.split('\n').includes(heading)) {
      await mkdir(dirname(archivePath), { recursive: true });
      await writeFile(archivePath, `${existing.trimEnd() || `# ${day} 进度归档\n\n时区：Asia/Shanghai。` }\n\n${old.trim()}\n`, 'utf8');
    }
  }
  await mkdir(dirname(path), { recursive: true });
  const header = previous ? previous.split(START)[0] : HEADER;
  await writeFile(path, `${header}${START}\n\n${records.slice(0, 10).map((item) => item.trim()).join('\n\n')}\n\n${END}\n`, 'utf8');
  return { retained: Math.min(records.length, 10), archived: overflow.length, timestamp };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const entry = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]?.replace(/^--/, '');
    if (!['title', 'done', 'validation', 'next', 'blockers'].includes(key) || !args[index + 1]) {
      throw new Error('用法: npm run progress -- --title 标题 --done 完成 --validation 验证 --next 下一步 --blockers 无');
    }
    entry[key] = args[index + 1];
  }
  const result = await appendProgress(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), entry);
  console.log(`进度已记录 ${result.timestamp}；当前 ${result.retained} 条，归档 ${result.archived} 条。`);
}
