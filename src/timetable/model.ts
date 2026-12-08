/**
 * 课表模型：一门课在「某些周的某个星期、某几节」上。
 * 这里只有纯函数：周次展开、日期换算、某周的上课时段。不碰文件、不碰网络。
 */

/** 单双周。`all` 每周都上。 */
export type Parity = 'all' | 'odd' | 'even';

/** 周次集合：显式列表，2 就写 [2]。 */
export interface WeekSet {
  /** 升序去重后的周次。 */
  weeks: number[];
  structure: 'all' | 'odd' | 'even';
  /** 解析原文，便于面板显示「1-5、7-11单」。 */
  text: string;
}

export interface TimetableEntry {
  /** 内容哈希，重导时用来对齐。 */
  id: string;
  course: string;
  teacher?: string;
  room?: string;
  /** 1=周一 … 7=周日。 */
  day: number;
  startPeriod: number;
  endPeriod: number;
  weeks: WeekSet;
  /** 该时段的固定钟点（老师自定时间/ICS 用），没有就按节次表算。 */
  startTime?: string;
  endTime?: string;
  note?: string;
  /** #RRGGBB；没给就按课程名稳定取色。 */
  color?: string;
}

export interface PeriodSlot {
  /** 第几节，从 1 开始。 */
  index: number;
  /** HH:mm */
  start: string;
  end: string;
}

export interface Timetable {
  /** 表名，如「示例学期」。 */
  name: string;
  /** 第 1 周周一，YYYY-MM-DD。 */
  termStartDate: string;
  /** 一共多少周。 */
  maxWeek: number;
  periods: PeriodSlot[];
  /** 节次表从哪来：默认那份 / 用户自己填的 / 从上一份课表继承的。 */
  periodsOrigin?: 'default' | 'user' | 'derived';
  entries: TimetableEntry[];
  /** 来源说明：csv / xls / ics / share。 */
  source: string;
  importedAt: number;
}

export interface EntryOccurrence {
  entry: TimetableEntry;
  /** YYYY-MM-DD */
  date: string;
  /** 1=周一 … 7=周日 */
  day: number;
  /** 第几周 */
  week: number;
  /** 这一天的开始/结束钟点（HH:mm），来自节次表或时段自有的时间。 */
  start: string;
  end: string;
  /** 开始时刻的毫秒时间戳（按本地时区算）。 */
  startAt: number;
  endAt: number;
}

const DAY_MS = 86_400_000;

/** 常见默认节次表：上午 4 节、下午 4 节、晚上 4 节。用户可在面板里改。 */
export const DEFAULT_PERIODS: PeriodSlot[] = [
  { index: 1, start: '08:00', end: '08:45' },
  { index: 2, start: '08:55', end: '09:40' },
  { index: 3, start: '10:00', end: '10:45' },
  { index: 4, start: '10:55', end: '11:40' },
  { index: 5, start: '14:00', end: '14:45' },
  { index: 6, start: '14:55', end: '15:40' },
  { index: 7, start: '16:00', end: '16:45' },
  { index: 8, start: '16:55', end: '17:40' },
  { index: 9, start: '19:00', end: '19:45' },
  { index: 10, start: '19:55', end: '20:40' },
  { index: 11, start: '20:50', end: '21:35' },
  { index: 12, start: '21:45', end: '22:30' },
];

/** `YYYY-MM-DD` → 当天 00:00 的本地时间戳。 */
export function parseDate(text: string): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text.trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

export function formatDate(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 某个时间戳属于第几周（第 1 周 = termStartDate 那一周，周一算起点）。 */
export function weekOf(now: number, termStartDate: string): number | null {
  const start = parseDate(termStartDate);
  if (start == null) return null;
  const dayMs = new Date(now).setHours(0, 0, 0, 0);
  return Math.floor((dayMs - start) / (7 * DAY_MS)) + 1;
}

/** 某一周周一的日期。 */
export function weekStartDate(termStartDate: string, week: number): number | null {
  const start = parseDate(termStartDate);
  if (start == null) return null;
  return start + (week - 1) * 7 * DAY_MS;
}

/** 展开成「这一周上不上」。 */
export function isActiveInWeek(weeks: WeekSet, week: number): boolean {
  if (!weeks.weeks.includes(week)) return false;
  if (weeks.structure === 'odd') return week % 2 === 1;
  if (weeks.structure === 'even') return week % 2 === 0;
  return true;
}

/** `HH:mm` → 当天的毫秒时间戳。 */
export function atClock(dateMs: number, clock: string): number {
  const date = new Date(dateMs);
  const [hh, mm] = clock.split(':').map(Number);
  date.setHours(hh || 0, mm || 0, 0, 0);
  return date.getTime();
}

function periodOf(periods: readonly PeriodSlot[], index: number): PeriodSlot | null {
  return periods.find((slot) => slot.index === index) ?? null;
}

/** 某条时段在指定日期的真实钟点。 */
export function occurrenceAt(
  entry: TimetableEntry,
  periods: readonly PeriodSlot[],
  dateMs: number,
): { start: string; end: string } | null {
  const start = entry.startTime ?? periodOf(periods, entry.startPeriod)?.start;
  const end = entry.endTime ?? periodOf(periods, entry.endPeriod)?.end;
  if (!start || !end) return null;
  return { start, end };
}

/** 某一周的全部上课时段，按时间排序。 */
export function occurrencesInWeek(
  timetable: Timetable,
  week: number,
): EntryOccurrence[] {
  const monday = weekStartDate(timetable.termStartDate, week);
  if (monday == null) return [];
  const out: EntryOccurrence[] = [];
  for (const entry of timetable.entries) {
    if (!isActiveInWeek(entry.weeks, week)) continue;
    if (!(entry.day >= 1 && entry.day <= 7)) continue;
    const dateMs = monday + (entry.day - 1) * DAY_MS;
    const clock = occurrenceAt(entry, timetable.periods, dateMs);
    if (!clock) continue;
    out.push({
      entry,
      date: formatDate(dateMs),
      day: entry.day,
      week,
      start: clock.start,
      end: clock.end,
      startAt: atClock(dateMs, clock.start),
      endAt: atClock(dateMs, clock.end),
    });
  }
  return out.sort((a, b) => a.startAt - b.startAt);
}

/** 从 now 往后最近的几节课。 */
export function upcoming(timetable: Timetable, now: number, limit = 5): EntryOccurrence[] {
  const current = weekOf(now, timetable.termStartDate);
  if (current == null) return [];
  const out: EntryOccurrence[] = [];
  for (let week = current; week <= current + 2 && out.length < limit; week += 1) {
    if (week > timetable.maxWeek) break;
    for (const item of occurrencesInWeek(timetable, week)) {
      if (item.startAt > now) out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out.slice(0, limit);
}

/** 按课程名稳定取色（同课同色，跨次导入不变）。 */
export function colorOf(course: string): string {
  const palette = [
    '#2F7CF6', '#30C48D', '#8B5CF6', '#F5A524', '#E5484D',
    '#0EA5E9', '#D946EF', '#84CC16', '#F97316', '#14B8A6',
  ];
  let hash = 0;
  for (let i = 0; i < course.length; i += 1) hash = (hash * 31 + course.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length] ?? palette[0];
}
