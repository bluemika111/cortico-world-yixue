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
  /** 临时调整：停课、改时间地点、临时加课。按日期生效，不改原表。 */
  exceptions?: TimetableException[];
  /** 来源说明：csv / xls / ics / share。 */
  source: string;
  importedAt: number;
}

/** 一条临时调整，只影响它指的那一天。 */
export interface TimetableException {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** cancel=停课；override=改这条课的时间/地点；add=临时加一节课。 */
  kind: 'cancel' | 'override' | 'add';
  /** cancel / override 指向原课时。 */
  entryId?: string;
  /** add / override 用的字段。 */
  course?: string;
  room?: string;
  teacher?: string;
  /** HH:mm */
  start?: string;
  end?: string;
  startPeriod?: number;
  endPeriod?: number;
  note?: string;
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
  /** 这一天被临时调整过：改过时间/地点，或是临时加的课。 */
  adjusted?: 'override' | 'add';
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

/** 某一周的全部上课时段，按时间排序；已套用「临时调整」。 */
export function occurrencesInWeek(
  timetable: Timetable,
  week: number,
): EntryOccurrence[] {
  const monday = weekStartDate(timetable.termStartDate, week);
  if (monday == null) return [];
  const raw: EntryOccurrence[] = [];
  for (const entry of timetable.entries) {
    if (!isActiveInWeek(entry.weeks, week)) continue;
    if (!(entry.day >= 1 && entry.day <= 7)) continue;
    const dateMs = monday + (entry.day - 1) * DAY_MS;
    const clock = occurrenceAt(entry, timetable.periods, dateMs);
    if (!clock) continue;
    raw.push({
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
  return applyExceptions(timetable, raw, monday, week);
}

/**
 * 套用临时调整：停课（去掉）、改时间地点（覆盖）、临时加课（追加）。
 * 例外按日期匹配，所以改了某一天不会影响其它周。
 */
function applyExceptions(
  timetable: Timetable,
  items: EntryOccurrence[],
  monday: number,
  week: number,
): EntryOccurrence[] {
  const exceptions = timetable.exceptions ?? [];
  if (!exceptions.length) return items.sort((a, b) => a.startAt - b.startAt);

  const byDate = new Map<string, TimetableException[]>();
  for (const item of exceptions) {
    const list = byDate.get(item.date) ?? [];
    list.push(item);
    byDate.set(item.date, list);
  }

  const out: EntryOccurrence[] = [];
  for (const item of items) {
    const list = byDate.get(item.date) ?? [];
    const cancel = list.some((entry) => entry.kind === 'cancel' && (!entry.entryId || entry.entryId === item.entry.id));
    if (cancel) continue;
    const override = list.find((entry) => entry.kind === 'override' && entry.entryId === item.entry.id);
    if (!override) {
      out.push(item);
      continue;
    }
    const start = override.start ?? item.start;
    const end = override.end ?? item.end;
    out.push({
      ...item,
      start,
      end,
      startAt: atClock(item.startAt, start),
      endAt: atClock(item.startAt, end),
      adjusted: 'override',
      entry: {
        ...item.entry,
        ...(override.room ? { room: override.room } : {}),
        ...(override.teacher ? { teacher: override.teacher } : {}),
        ...(override.note ? { note: override.note } : {}),
      },
    });
  }

  // 临时加课：只在这一周里、且日期落在周一到周日之间。
  for (let offset = 0; offset < 7; offset += 1) {
    const dateMs = monday + offset * DAY_MS;
    const date = formatDate(dateMs);
    for (const added of byDate.get(date) ?? []) {
      if (added.kind !== 'add') continue;
      const start = added.start ?? '08:00';
      const end = added.end ?? start;
      out.push({
        entry: {
          id: `x:${added.id}`,
          course: added.course ?? '临时课程',
          ...(added.room ? { room: added.room } : {}),
          ...(added.teacher ? { teacher: added.teacher } : {}),
          ...(added.note ? { note: added.note } : {}),
          day: offset + 1,
          startPeriod: added.startPeriod ?? 1,
          endPeriod: added.endPeriod ?? added.startPeriod ?? 1,
          weeks: { weeks: [week], structure: 'all', text: String(week) },
          color: colorOf(added.course ?? '临时课程'),
        },
        date,
        day: offset + 1,
        week,
        adjusted: 'add',
        start,
        end,
        startAt: atClock(dateMs, start),
        endAt: atClock(dateMs, end),
      });
    }
  }

  return out.sort((a, b) => a.startAt - b.startAt);
}

/** 某一天的上课时段（周次 + 临时调整都已套好）。 */
export function occurrencesOnDate(timetable: Timetable, dateMs: number, now: number): EntryOccurrence[] {
  const week = weekOf(dateMs, timetable.termStartDate);
  if (week == null || week < 1) return [];
  const date = formatDate(dateMs);
  void now;
  return occurrencesInWeek(timetable, week).filter((item) => item.date === date);
}

export type StageKey = 'morning' | 'afternoon' | 'evening';

export const STAGE_LABEL: Record<StageKey, string> = {
  morning: '上午',
  afternoon: '下午',
  evening: '晚上',
};

/** 按开始钟点分段：12 点前上午，18 点前下午，其余晚上。 */
export function stageOf(clock: string): StageKey {
  const hour = Number(clock.slice(0, 2));
  if (!Number.isFinite(hour)) return 'morning';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

export interface StageGroup {
  stage: StageKey;
  label: string;
  items: EntryOccurrence[];
}

/** 把一天的课按上午/下午/晚上分组，三个阶段都返回（没课的是空数组）。 */
export function groupByStage(items: readonly EntryOccurrence[]): StageGroup[] {
  const groups: Record<StageKey, EntryOccurrence[]> = { morning: [], afternoon: [], evening: [] };
  for (const item of items) groups[stageOf(item.start)].push(item);
  return (['morning', 'afternoon', 'evening'] as StageKey[]).map((stage) => ({
    stage,
    label: STAGE_LABEL[stage],
    items: groups[stage],
  }));
}

/** 早八：当天第一节课 09:00 前开始（不含 9:00）。 */
export function hasEarlyClass(items: readonly EntryOccurrence[]): boolean {
  const first = items[0];
  if (!first) return false;
  const hour = Number(first.start.slice(0, 2));
  const minute = Number(first.start.slice(3, 5));
  return hour * 60 + minute < 9 * 60;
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
