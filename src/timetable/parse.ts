/**
 * 课表解析：把「文件里的一堆格子」变成 `Timetable`。
 *
 * 支持四种来源，自动识别，用户不用选：
 * 1. 学校教务的大节网格表（`.xls` / `.xlsx` / 复制粘贴）：行是第 N 大节，列是星期，格子里是「课程/教师/周次[节次]/教室」；
 * 2. WakeUp 课程表的 CSV 模板：`课程名称,星期,开始节数,结束节数,老师,地点,周数`；
 * 3. 我们自己的长表格：列名认 `课程/周次/星期/开始节/结束节`；
 * 4. ICS 日历：`VEVENT` + `RRULE`。
 *
 * 只做解析，不读文件、不碰网络。
 */
import {
  DEFAULT_PERIODS,
  colorOf,
  parseDate,
  type Parity,
  type PeriodSlot,
  type Timetable,
  type TimetableEntry,
  type WeekSet,
} from './model.ts';

export type TimetableDraft = Omit<Timetable, 'importedAt'>;

export interface ImportResult {
  /** 识别到的格式说明，给用户看。 */
  format: string;
  draft: TimetableDraft | null;
  /** 解析不了的行/格子，原文 + 原因。 */
  warnings: string[];
}

const WEEKDAY_NAMES = ['一', '二', '三', '四', '五', '六', '日'];

/** 全角转半角、去掉不可见空白。 */
function normalize(text: string): string {
  return text
    .replace(/\u3000/g, ' ')
    .replace(/[，、]/g, ',')
    .replace(/[—－~～]/g, '-')
    .replace(/\r/g, '')
    .trim();
}

function compact(text: string): string {
  return normalize(text).replace(/\s+/g, '');
}

// ── 周次 ────────────────────────────────────────────────────────────

/**
 * 解析周次表达式：`1-16`、`1-5,7-11单`、`2,4-5,7-8`、`1-16周(单)`、`3`。
 * 空文本返回 `weeks: []`，由调用方按 maxWeek 补全。
 */
export function parseWeeks(raw: string, maxWeek = 30): WeekSet {
  const text = normalize(raw);
  if (!text) return { weeks: [], structure: 'all', text: '' };
  const body = text.replace(/周/g, '');
  const weeks = new Set<number>();
  let structure: Parity = 'all';
  let sawOdd = false;
  let sawEven = false;

  for (const token of body.split(',')) {
    const piece = token.trim();
    if (!piece) continue;
    const odd = /单/.test(piece);
    const even = /双/.test(piece);
    if (odd) sawOdd = true;
    if (even) sawEven = true;
    const numbers = piece
      .replace(/[单双()（）]/g, '')
      .split('-')
      .map((part) => dateAwareNumber(part))
      .filter((value): value is number => value != null);
    if (!numbers.length) continue;
    if (numbers.length === 1) {
      const [only] = numbers;
      if (only != null && only >= 1 && only <= 200) weeks.add(only);
      continue;
    }
    const from = numbers[0] ?? 1;
    const to = numbers[numbers.length - 1] ?? from;
    for (let week = Math.min(from, to); week <= Math.max(from, to); week += 1) {
      if (week >= 1 && week <= 200) weeks.add(week);
    }
  }

  if (sawOdd && !sawEven) structure = 'odd';
  else if (sawEven && !sawOdd) structure = 'even';
  const list = [...weeks].sort((a, b) => a - b);
  void maxWeek;
  return { weeks: list, structure, text };
}

/**
 * 单元格里的数字。除了纯数字，还吃 Excel 把 `1-5` 变成日期后的样子（`2026/1/5`）——
 * 取「日」那一段，正好是原本的周次。
 */
function dateAwareNumber(part: string): number | null {
  const text = part.trim();
  if (!text) return null;
  if (/^\d{1,3}$/.test(text)) return Number(text);
  const slash = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text);
  if (slash) return Number(slash[3]);
  const digits = /(\d{1,3})/.exec(text);
  return digits ? Number(digits[1]) : null;
}

// ── 分隔符文本 → 二维数组 ───────────────────────────────────────────

/** CSV/TSV 文本 → 行数组。引号内的分隔符与换行会被正确处理。 */
export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const firstLine = clean.split('\n', 1)[0] ?? '';
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const delimiter = tabs >= commas ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i] as string;
    if (quoted) {
      if (char === '"') {
        if (clean[i + 1] === '"') {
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
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows.map((line) => line.map((value) => value.trim()));
}

// ── 入口 ────────────────────────────────────────────────────────────

export interface ParseOptions {
  /** 表名，默认「我的课表」。 */
  name?: string;
  /** 学期第 1 周周一；ICS 可以不给，会从最早的课反推。 */
  termStartDate?: string;
  periods?: PeriodSlot[];
}

/** 自动识别格式并解析。 */
export function parseTimetable(rows: string[][], options: ParseOptions = {}): ImportResult {
  const grid = rows.filter((row) => row.some((cell) => cell.trim()));
  if (!grid.length) return { format: '', draft: null, warnings: ['文件是空的。'] };

  const school = parseSchoolGrid(grid, options);
  if (school.draft) return school;

  const table = parseCourseTable(grid, options);
  if (table.draft) return table;

  return {
    format: '',
    draft: null,
    warnings: [...school.warnings, ...table.warnings, '没认出这份课表的格式：既不是教务系统的大节网格，也不是课程表格。'],
  };
}

/** ICS 文本 → 课表。 */
export function parseIcs(text: string, options: ParseOptions = {}): ImportResult {
  const warnings: string[] = [];
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .reduce<string[]>((acc, line) => {
      if (/^[ \t]/.test(line) && acc.length) acc[acc.length - 1] += line.slice(1);
      else acc.push(line);
      return acc;
    }, []);

  interface Event {
    summary: string;
    location: string;
    description: string;
    start: number;
    end: number;
    until: number | null;
  }
  const events: Event[] = [];
  let current: Partial<Event> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current?.summary && current.start != null && current.end != null) {
        events.push({
          summary: current.summary,
          location: current.location ?? '',
          description: current.description ?? '',
          start: current.start,
          end: current.end,
          until: current.until ?? null,
        });
      } else {
        warnings.push('有一个日历事件缺开始/结束时间或标题，已跳过。');
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).toUpperCase();
    const value = line.slice(colon + 1);
    if (key.startsWith('DTSTART')) {
      const at = parseIcsTime(value);
      if (at != null) current.start = at;
    } else if (key.startsWith('DTEND')) {
      const at = parseIcsTime(value);
      if (at != null) current.end = at;
    } else if (key.startsWith('SUMMARY')) {
      current.summary = value.trim();
    } else if (key.startsWith('LOCATION')) {
      current.location = value.trim();
    } else if (key.startsWith('DESCRIPTION') && !current.description) {
      current.description = value.trim();
    } else if (key.startsWith('RRULE')) {
      // WakeUp 导出的 UNTIL 是 UTC 时刻（`20270103T160000Z`），也兼容只写日期。
      const until = /UNTIL=([0-9TZ]+)/.exec(value);
      if (until?.[1]) {
        const raw = until[1];
        const parsed = parseIcsTime(raw);
        if (parsed == null) current.until = null;
        else current.until = raw.length === 8 ? parsed + 86_400_000 - 1 : parsed;
      }
    }
  }

  if (!events.length) {
    return { format: 'ICS', draft: null, warnings: [...warnings, '这份 .ics 里没有事件（只有日历头），可能是导出时表是空的。'] };
  }

  // 最早一节课所在的周一，作为学期第 1 周（用户可以在面板里改）。
  const earliest = Math.min(...events.map((event) => event.start));
  const termStart = options.termStartDate ?? mondayOf(earliest);
  const periods = options.periods ?? DEFAULT_PERIODS;

  interface Group {
    course: string;
    room?: string;
    teacher?: string;
    day: number;
    startTime: string;
    endTime: string;
    startPeriod?: number;
    endPeriod?: number;
    weeks: Set<number>;
  }
  const groups = new Map<string, Group>();
  let guard = 0;
  for (const event of events) {
    const meta = describeIcsEvent(event);
    for (const start of expandEvent(event)) {
      guard += 1;
      if (guard > 5000) break;
      const date = new Date(start);
      const week = Math.floor((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - (parseDate(termStart) ?? start)) / (7 * 86_400_000)) + 1;
      if (week < 1 || week > 30) continue;
      const day = ((date.getDay() + 6) % 7) + 1;
      const startTime = clockOf(start);
      const endTime = clockOf(event.start + (event.end - event.start));
      const course = event.summary.replace(/^【[^】]*】/, '').trim() || event.summary;
      const key = `${course}|${meta.room ?? ''}|${day}|${startTime}|${endTime}`;
      const group = groups.get(key) ?? {
        course,
        ...(meta.room ? { room: meta.room } : {}),
        ...(meta.teacher ? { teacher: meta.teacher } : {}),
        day,
        startTime,
        endTime,
        ...(meta.startPeriod ? { startPeriod: meta.startPeriod } : {}),
        ...(meta.endPeriod ? { endPeriod: meta.endPeriod } : {}),
        weeks: new Set<number>(),
      };
      group.weeks.add(week);
      groups.set(key, group);
    }
  }

  const entries: TimetableEntry[] = [];
  for (const group of groups.values()) {
    const weeks = [...group.weeks].sort((a, b) => a - b);
    if (!weeks.length) continue;
    const fromClock = periodsFromClock(periods, group.startTime, group.endTime);
    entries.push(
      makeEntry({
        course: group.course,
        ...(group.room ? { room: group.room } : {}),
        ...(group.teacher ? { teacher: group.teacher } : {}),
        day: group.day,
        startPeriod: group.startPeriod ?? fromClock.startPeriod,
        endPeriod: group.endPeriod ?? group.startPeriod ?? fromClock.endPeriod,
        startTime: group.startTime,
        endTime: group.endTime,
        weeks: { weeks, structure: 'all', text: compressWeeks(weeks) },
      }),
    );
  }

  return {
    format: 'ICS 日历',
    draft: {
      name: options.name ?? '我的课表',
      termStartDate: termStart,
      maxWeek: Math.max(1, ...entries.flatMap((entry) => entry.weeks.weeks)),
      periods,
      periodsOrigin: options.periods ? 'derived' : 'default',
      entries: entries.sort(byTime),
      source: 'ics',
    },
    warnings,
  };
}

/**
 * WakeUp 的 `DESCRIPTION` 是 `第1 - 2节 / 教室 / 老师` 三行，
 * `LOCATION` 是 `教室 老师`。优先用 DESCRIPTION，缺了再从 LOCATION 猜。
 */
function describeIcsEvent(event: { description: string; location: string }): {
  room?: string;
  teacher?: string;
  startPeriod?: number;
  endPeriod?: number;
} {
  const lines = event.description
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const periodLine = lines.find((line) => /第\s*\d+\s*[-–~]\s*\d+\s*节/.test(line));
  const numbers = periodLine
    ? /第\s*(\d+)\s*[-–~]\s*(\d+)\s*节/.exec(periodLine)
    : null;
  const rest = lines.filter((line) => line !== periodLine);
  let room: string | undefined = rest[0];
  let teacher: string | undefined = rest[1];
  if (!room && event.location) {
    const parts = event.location.split(/\s+/);
    room = parts.length > 1 ? parts.slice(0, -1).join(' ') : event.location;
    teacher = parts.length > 1 ? parts[parts.length - 1] : undefined;
  }
  return {
    ...(room ? { room } : {}),
    ...(teacher ? { teacher } : {}),
    ...(numbers?.[1] ? { startPeriod: Number(numbers[1]) } : {}),
    ...(numbers?.[2] ? { endPeriod: Number(numbers[2]) } : {}),
  };
}

function expandEvent(event: { start: number; end: number; until: number | null }): number[] {  const out: number[] = [];
  const step = 7 * 86_400_000;
  const limit = event.until ?? event.start + 20 * step;
  for (let at = event.start; at <= limit + 1; at += step) {
    out.push(at);
    if (out.length > 40) break;
  }
  return out;
}

function parseIcsTime(value: string): number | null {
  const text = value.trim();
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z?$/.exec(text);
  if (dateTime) {
    const [, y, mo, d, hh, mm, ss] = dateTime;
    // 带 Z 的是 UTC；不带 Z 的按本地时间（WakeUp 导出带 TZID，实际就是本地时刻）。
    if (text.endsWith('Z')) return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss ?? 0));
    return new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss ?? 0)).getTime();
  }
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly;
    return new Date(Number(y), Number(mo) - 1, Number(d)).getTime();
  }
  return null;
}

function clockOf(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function periodsFromClock(
  periods: readonly PeriodSlot[],
  startTime: string,
  endTime: string,
): { startPeriod: number; endPeriod: number } {
  const startIndex = periods.find((slot) => slot.start === startTime)?.index;
  const endIndex = periods.find((slot) => slot.end === endTime)?.index;
  const fallbackStart = periods[0]?.index ?? 1;
  const startPeriod = startIndex ?? endIndex ?? fallbackStart;
  return { startPeriod, endPeriod: endIndex ?? startPeriod };
}

function mondayOf(ms: number): string {
  const date = new Date(ms);
  const day = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - day);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ── 学校大节网格 ─────────────────────────────────────────────────────

/** 教务系统的「第 N 大节 × 星期」网格。 */
export function parseSchoolGrid(rows: string[][], options: ParseOptions = {}): ImportResult {
  const warnings: string[] = [];
  let headerRow = -1;
  let dayColumns: Array<{ column: number; day: number }> = [];

  for (let r = 0; r < Math.min(rows.length, 8); r += 1) {
    const row = rows[r] ?? [];
    const found: Array<{ column: number; day: number }> = [];
    for (let c = 0; c < row.length; c += 1) {
      const text = compact(row[c] ?? '');
      const match = /^(?:星期|周)([一二三四五六日天]|\d)$/.exec(text);
      if (match?.[1]) found.push({ column: c, day: weekdayNumber(match[1]) });
    }
    if (found.length >= 3) {
      headerRow = r;
      dayColumns = found;
      break;
    }
  }
  if (headerRow < 0 || !dayColumns.length) {
    return { format: '', draft: null, warnings: [] };
  }

  // 表头上方的「学年学期 / 班级 / 打印日期」顺手读出来。
  let meta = '';
  for (let r = 0; r < headerRow; r += 1) {
    const line = (rows[r] ?? []).map((cell) => normalize(cell)).filter(Boolean).join(' ');
    if (line && !meta) meta = line;
  }

  const entries: TimetableEntry[] = [];
  const periods = options.periods ?? DEFAULT_PERIODS;

  for (let r = headerRow + 1; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    const label = compact(row[0] ?? '');
    const labelPeriods = periodRangeFromLabel(label);
    let rowHadCourse = false;

    for (const { column, day } of dayColumns) {
      const raw = row[column] ?? '';
      if (!raw.trim()) continue;
      for (const chunk of splitCellBlocks(raw)) {
        const parsed = parseSchoolCell(chunk);
        if (!parsed) {
          // 表尾常有「军事训练 1-18周;社会实践…」这类备注，不是课，不必警告。
          // 真正的课程块一定带 `[01-02节]`，用它区分。
          if (/\[[0-9\-]+\s*节?\]/.test(chunk)) {
            warnings.push(`没认出这个格子：${chunk.replace(/\s+/g, ' ').trim().slice(0, 60)}`);
          }
          continue;
        }
        rowHadCourse = true;
        const startPeriod = parsed.startPeriod ?? labelPeriods?.[0];
        const endPeriod = parsed.endPeriod ?? labelPeriods?.[1] ?? startPeriod;
        if (startPeriod == null || endPeriod == null) {
          warnings.push(`「${parsed.course}」没有节次，已跳过。`);
          continue;
        }
        entries.push(
          makeEntry({
            course: parsed.course,
            teacher: parsed.teacher,
            room: parsed.room,
            note: parsed.note,
            day,
            startPeriod,
            endPeriod,
            weeks: parseWeeks(parsed.weeks),
          }),
        );
      }
    }
    void rowHadCourse;
  }

  if (!entries.length) {
    return { format: '教务大节网格', draft: null, warnings: [...warnings, '认出了星期表头，但格子里没有课程。'] };
  }

  const maxWeek = Math.max(
    20,
    ...entries.flatMap((entry) => (entry.weeks.weeks.length ? entry.weeks.weeks : [options.periods?.length ? 20 : 20])),
  );
  for (const entry of entries) {
    if (!entry.weeks.weeks.length) entry.weeks = { weeks: rangeOf(1, maxWeek), structure: 'all', text: `1-${maxWeek}` };
  }

  // 一门课横跨几个大节时，教务系统会在每个大节格子里重复写整条课，去掉重复的。
  const deduped = dedupe(entries);

  return {
    format: `教务大节网格${meta ? `（${meta.slice(0, 40)}）` : ''}`,
    draft: {
      name: options.name ?? tableNameOf(meta) ?? '我的课表',
      termStartDate: options.termStartDate ?? guessTermStart(),
      maxWeek,
      periods,
      periodsOrigin: options.periods ? 'derived' : 'default',
      entries: deduped.sort(byTime),
      source: 'school-grid',
    },
    warnings,
  };
}

function dedupe(entries: readonly TimetableEntry[]): TimetableEntry[] {
  const seen = new Map<string, TimetableEntry>();
  for (const entry of entries) {
    const key = [entry.course, entry.day, entry.startPeriod, entry.endPeriod, entry.weeks.text, entry.room ?? ''].join('|');
    if (!seen.has(key)) seen.set(key, entry);
  }
  return [...seen.values()];
}

/**
 * 一个格子里可能有多门课：教务系统用**空行**分隔（`\n\n`），
 * 也有人手抄成 `//`。两种都认。
 */
function splitCellBlocks(cell: string): string[] {
  return cell
    .replace(/\r/g, '')
    .split(/\n\s*\n|\/{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
}

/**
 * `力学 / 张老师(--) / 3-17([周])[01-02节] / 教学楼A101` → 结构化。
 * 字段既可能是换行分隔（教务系统原样），也可能是斜杠（复制粘贴时常见）。
 */
function parseSchoolCell(chunk: string): {
  course: string;
  teacher?: string;
  room?: string;
  note?: string;
  weeks: string;
  startPeriod?: number;
  endPeriod?: number;
} | null {
  const text = chunk.replace(/\r/g, '');
  if (!text.trim()) return null;
  const parts = text
    .split(/\n|\//)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  const weekIndex = parts.findIndex((part) => /\(\[周\]\)/.test(part));
  if (weekIndex < 0) return null;
  const weekPart = parts[weekIndex] as string;

  const weeks = /^([^()]*)/.exec(weekPart)?.[1]?.trim() ?? '';
  const periodMatch = /\[([0-9\-]+)\s*节?\]/.exec(weekPart);
  const periodNumbers = periodMatch?.[1]
    ?.split('-')
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0) ?? [];

  const course = parts[0] as string;
  const tail = parts.slice(weekIndex + 1);
  const room = tail.length ? tail[tail.length - 1] : undefined;
  const middle = parts.slice(1, weekIndex).filter(Boolean);
  let teacher: string | undefined;
  const notes: string[] = [];
  for (const item of middle) {
    // 以括号开头的是教学班（如 `(73（A类）)`、`(通识体育7)`），不是老师。
    if (/^[（(]/.test(item)) {
      notes.push(item);
      continue;
    }
    if (!teacher) teacher = item;
    else notes.push(item);
  }

  return {
    course,
    ...(teacher ? { teacher } : {}),
    ...(room ? { room } : {}),
    ...(notes.length ? { note: notes.join(' ') } : {}),
    weeks,
    ...(periodNumbers.length
      ? { startPeriod: Math.min(...periodNumbers), endPeriod: Math.max(...periodNumbers) }
      : {}),
  };
}

function periodRangeFromLabel(label: string): [number, number] | null {
  const match = /\(([0-9,\-\s]+)\)/.exec(label);
  if (!match?.[1]) return null;
  const numbers = match[1]
    .split(/[,\-]/)
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);
  if (!numbers.length) return null;
  return [Math.min(...numbers), Math.max(...numbers)];
}

function weekdayNumber(text: string): number {
  if (/\d/.test(text)) return Number(text);
  const index = WEEKDAY_NAMES.indexOf(text);
  return index < 0 ? 1 : index + 1;
}

function tableNameOf(meta: string): string | undefined {
  const match = /(\d{4}-\d{4}-\d)/.exec(meta);
  return match?.[1] ? `${match[1]} 学期` : undefined;
}

/** 没有学期开始日期时，给一个「本周是开学第 N 周」的猜测：按当前时间倒推。 */
function guessTermStart(): string {
  const now = new Date();
  const day = (now.getDay() + 6) % 7;
  const monday = new Date(now.getTime() - day * 86_400_000);
  return mondayOf(monday.getTime());
}

// ── 课程表格（WakeUp CSV / 我们自己的长表格）─────────────────────────

const COURSE_ALIASES = ['课程名称', '课程名', '课程', 'course', 'name'];
const DAY_ALIASES = ['星期', '周几', '星期几', 'day', 'weekday'];
const START_ALIASES = ['开始节数', '开始节', '起始节', 'startperiod', 'start'];
const END_ALIASES = ['结束节数', '结束节', '终止节', 'endperiod', 'end'];
const TEACHER_ALIASES = ['老师', '教师', 'teacher'];
const ROOM_ALIASES = ['地点', '教室', 'room', 'location'];
const WEEK_ALIASES = ['周数', '周次', 'weeks', 'week'];
const START_TIME_ALIASES = ['开始时间', 'starttime', 'from'];
const END_TIME_ALIASES = ['结束时间', 'endtime', 'to'];
const NOTE_ALIASES = ['备注', 'note', '备注信息'];

function columnOf(header: readonly string[], aliases: readonly string[]): number {
  for (let index = 0; index < header.length; index += 1) {
    const text = compact(header[index] ?? '').toLowerCase();
    if (aliases.includes(text)) return index;
  }
  return -1;
}

/** 一行一门课的长表格：WakeUp 模板或我们自己的列名。 */
export function parseCourseTable(rows: string[][], options: ParseOptions = {}): ImportResult {
  const warnings: string[] = [];
  let headerIndex = -1;
  let columns: Record<string, number> = {};

  for (let r = 0; r < Math.min(rows.length, 10); r += 1) {
    const header = rows[r] ?? [];
    const course = columnOf(header, COURSE_ALIASES);
    const day = columnOf(header, DAY_ALIASES);
    if (course >= 0 && day >= 0) {
      headerIndex = r;
      columns = {
        course,
        day,
        start: columnOf(header, START_ALIASES),
        end: columnOf(header, END_ALIASES),
        teacher: columnOf(header, TEACHER_ALIASES),
        room: columnOf(header, ROOM_ALIASES),
        weeks: columnOf(header, WEEK_ALIASES),
        startTime: columnOf(header, START_TIME_ALIASES),
        endTime: columnOf(header, END_TIME_ALIASES),
        note: columnOf(header, NOTE_ALIASES),
      };
      break;
    }
  }
  if (headerIndex < 0) return { format: '', draft: null, warnings: [] };

  const periods = options.periods ?? DEFAULT_PERIODS;
  const entries: TimetableEntry[] = [];
  for (let r = headerIndex + 1; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    const course = normalize(row[columns.course ?? 0] ?? '');
    if (!course) continue;
    const dayText = compact(row[columns.day ?? 1] ?? '');
    const dayMatch = /^(\d)$|^([一二三四五六日天])$/.exec(dayText);
    if (!dayMatch) {
      warnings.push(`第 ${r + 1} 行的星期看不懂：${dayText || '(空)'}`);
      continue;
    }
    const day = dayMatch[1] ? Number(dayMatch[1]) : weekdayNumber(dayMatch[2] as string);
    const start = columns.start >= 0 ? Number(row[columns.start] ?? '') : NaN;
    const end = columns.end >= 0 ? Number(row[columns.end] ?? '') : NaN;
    if (!(start > 0)) {
      warnings.push(`「${course}」没有开始节数。`);
      continue;
    }
    const startClock = columnTime(row, columns.startTime);
    const endClock = columnTime(row, columns.endTime);
    entries.push(
      makeEntry({
        course,
        ...(columns.teacher >= 0 ? keepIf(row, columns.teacher, 'teacher') : {}),
        ...(columns.room >= 0 ? keepIf(row, columns.room, 'room') : {}),
        ...(startClock ? { startTime: startClock } : {}),
        ...(endClock ? { endTime: endClock } : {}),
        ...(columns.note >= 0 ? keepIf(row, columns.note, 'note') : {}),
        day,
        startPeriod: start,
        endPeriod: end > 0 ? end : start,
        weeks: parseWeeks(columns.weeks >= 0 ? (row[columns.weeks] ?? '') : ''),
      }),
    );
  }

  if (!entries.length) {
    return { format: '课程表格', draft: null, warnings: [...warnings, '表头认得，但一行有效课程都没有。'] };
  }
  const maxWeek = Math.max(20, ...entries.flatMap((entry) => entry.weeks.weeks));
  for (const entry of entries) {
    if (!entry.weeks.weeks.length) entry.weeks = { weeks: rangeOf(1, maxWeek), structure: 'all', text: `1-${maxWeek}` };
  }
  return {
    format: '课程表格（CSV / Excel）',
    draft: {
      name: options.name ?? '我的课表',
      termStartDate: options.termStartDate ?? guessTermStart(),
      maxWeek,
      periods,
      periodsOrigin: options.periods ? 'derived' : 'default',
      entries: entries.sort(byTime),
      source: 'table',
    },
    warnings,
  };
}

function keepIf(row: string[], column: number, key: 'teacher' | 'room' | 'note'): Record<string, string> {
  const value = normalize(row[column] ?? '');
  if (!value || /^(无|—|-|none)$/i.test(value)) return {};
  return { [key]: value };
}

/** `HH:mm` / `H:mm` / `8:30` 都收。 */
function columnTime(row: string[], column: number): string | null {
  if (column < 0) return null;
  const match = /^(\d{1,2})[:：](\d{2})$/.exec(compact(row[column] ?? ''));
  if (!match) return null;
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
}

// ── 小工具 ──────────────────────────────────────────────────────────

function makeEntry(input: {
  course: string;
  teacher?: string;
  room?: string;
  note?: string;
  day: number;
  startPeriod: number;
  endPeriod: number;
  weeks: WeekSet;
  startTime?: string;
  endTime?: string;
}): TimetableEntry {
  const id = entryId(input);
  return {
    id,
    course: input.course,
    ...(input.teacher ? { teacher: input.teacher } : {}),
    ...(input.room ? { room: input.room } : {}),
    ...(input.note ? { note: input.note } : {}),
    day: input.day,
    startPeriod: input.startPeriod,
    endPeriod: input.endPeriod,
    weeks: input.weeks,
    ...(input.startTime ? { startTime: input.startTime } : {}),
    ...(input.endTime ? { endTime: input.endTime } : {}),
    color: colorOf(input.course),
  };
}

function entryId(input: {
  course: string;
  day: number;
  startPeriod: number;
  endPeriod: number;
  weeks: WeekSet;
  room?: string;
}): string {
  const seed = [input.course, input.day, input.startPeriod, input.endPeriod, input.weeks.text || 'all', input.room ?? '']
    .join('|');
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return `e${(hash >>> 0).toString(36)}`;
}

function rangeOf(from: number, to: number): number[] {
  const out: number[] = [];
  for (let value = from; value <= to; value += 1) out.push(value);
  return out;
}

/** 周次列表压回可读文本：`1-5,7,9-13`。 */
export function compressWeeks(weeks: readonly number[]): string {
  if (!weeks.length) return '';
  const sorted = [...new Set(weeks)].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0] as number;
  let prev = start;
  for (let i = 1; i < sorted.length; i += 1) {
    const value = sorted[i] as number;
    if (value === prev + 1) {
      prev = value;
      continue;
    }
    parts.push(start === prev ? String(start) : `${start}-${prev}`);
    start = value;
    prev = value;
  }
  parts.push(start === prev ? String(start) : `${start}-${prev}`);
  return parts.join(',');
}

function byTime(a: TimetableEntry, b: TimetableEntry): number {
  if (a.day !== b.day) return a.day - b.day;
  return a.startPeriod - b.startPeriod;
}
