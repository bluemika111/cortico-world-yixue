/**
 * CSV 的读写：既是兜底导入格式，也能把现有课表完整导出（含学期开始日与节次表）。
 *
 * 文件长这样——`#` 开头是元信息，导入时会被读出来；正文照抄 WakeUp 的七列，
 * 需要时再加 `开始时间,结束时间,备注` 三列（只有真的用到才写，保持和 WakeUp 兼容）。
 */
import { compressWeeks } from './parse.ts';
import type { PeriodSlot, Timetable } from './model.ts';

const HEADER = ['课程名称', '星期', '开始节数', '结束节数', '老师', '地点', '周数'];
const EXTRA_HEADER = ['开始时间', '结束时间', '备注'];

/** Excel 另存 UTF-8 时习惯带 BOM，WakeUp 的模板也有；我们导出的也带上。 */
const BOM = '\uFEFF';

export interface CsvMeta {
  termStartDate?: string;
  name?: string;
  periods?: PeriodSlot[];
}

export interface CsvDocument {
  meta: CsvMeta;
  rows: string[][];
}

/** 给用户填的模板：说明 + 表头 + 三行示例。 */
export function csvTemplate(): string {
  const lines = [
    '# 课表模板：以 # 开头的是说明，可以不写；下面的表头与示例照着填，填完删掉示例行。',
    '# 学期开始日: 2026-09-07',
    '# 表名: 示例学期',
    '# 节次: 1=08:30-09:10',
    '# 节次: 2=09:15-09:55',
    '# 节次: 3=10:10-10:50',
    '# 节次: 4=10:55-11:35',
    '# 星期填 1-7（周一为 1）；周数写 1-16、1-5、7-11单、2、5、8 都行；没有课的时间段直接不写行。',
    HEADER.join(','),
    '高等数学,1,1,2,张三,逸夫楼101,1-5、7-11单、12-16双',
    '大学英语,2,3,4,李四,文成楼125,1-16',
    '实验室课,4,6,7,无,实验楼B101,3、5、7',
    '',
  ];
  return BOM + lines.join('\r\n');
}

/** 把课表导成 CSV：元信息 + 七列 +（用到时）多三列。 */
export function toCsv(timetable: Timetable): string {
  const meta: string[] = [
    '# 一起学导出的课表，改完可以直接再导回来。',
    `# 学期开始日: ${timetable.termStartDate}`,
    `# 表名: ${timetable.name}`,
  ];
  for (const slot of [...timetable.periods].sort((a, b) => a.index - b.index)) {
    meta.push(`# 节次: ${slot.index}=${slot.start}-${slot.end}`);
  }

  const entries = [...timetable.entries].sort((a, b) => (a.day === b.day ? a.startPeriod - b.startPeriod : a.day - b.day));
  const needExtra = entries.some((entry) => entry.note || entry.startTime || entry.endTime);
  const header = needExtra ? [...HEADER, ...EXTRA_HEADER] : HEADER;

  const rows = entries.map((entry) => {
    const base = [
      entry.course,
      String(entry.day),
      String(entry.startPeriod),
      String(entry.endPeriod),
      entry.teacher ?? '',
      entry.room ?? '',
      weekText(entry.weeks),
    ];
    return needExtra ? [...base, entry.startTime ?? '', entry.endTime ?? '', entry.note ?? ''] : base;
  });

  const serialized = [header, ...rows].map((row) => row.map(escapeCell).join(','));
  return BOM + [...meta, ...serialized, ''].join('\r\n');
}

/** 拆出 `#` 元信息与正文行。 */
export function parseCsvDocument(text: string): CsvDocument {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const meta: CsvMeta = {};
  const periods: PeriodSlot[] = [];
  const body: string[] = [];

  for (const line of clean.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      body.push(line);
      continue;
    }
    if (!trimmed.startsWith('#')) {
      body.push(line);
      continue;
    }
    const match = /^#\s*([^:：]+)\s*[:：]\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const key = (match[1] ?? '').trim();
    const value = (match[2] ?? '').trim();
    if (!value) continue;
    if (key === '学期开始日' || key === 'termStart') {
      if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(value)) meta.termStartDate = value;
    } else if (key === '表名' || key === 'name') {
      meta.name = value;
    } else if (key === '节次' || key === 'period') {
      const slot = parsePeriod(value);
      if (slot) periods.push(slot);
    }
  }

  if (periods.length) {
    meta.periods = periods.sort((a, b) => a.index - b.index);
  }
  return { meta, rows: parseRows(body.join('\n')) };
}

/** `1=08:30-09:10` */
function parsePeriod(value: string): PeriodSlot | null {
  const match = /^(\d{1,2})\s*=\s*(\d{1,2}:\d{2})\s*[-~–—]\s*(\d{1,2}:\d{2})$/.exec(value);
  if (!match) return null;
  return { index: Number(match[1]), start: match[2] as string, end: match[3] as string };
}

/** 够用的 CSV 切分：支持引号内的逗号与换行。 */
function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  row.push(cell);
  rows.push(row);
  return rows.map((line) => line.map((value) => value.trim()));
}

function weekText(weeks: Timetable['entries'][number]['weeks']): string {
  if (!weeks.weeks.length) return '';
  const base = compressWeeks(weeks.weeks).replace(/,/g, '、');
  if (weeks.structure === 'odd') return `${base}单`;
  if (weeks.structure === 'even') return `${base}双`;
  return base;
}

function escapeCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}
