/** 课表存档：`<dataDir>/timetable.json`。只读写一个文件，坏了就当没有。 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PeriodSlot, Timetable, TimetableEntry } from './model.ts';
import { DEFAULT_PERIODS } from './model.ts';

const FILE = 'timetable.json';

interface FileShape {
  version: 1;
  timetable: Timetable | null;
}

export class TimetableStore {
  private loaded = false;
  private timetable: Timetable | null = null;

  constructor(
    private readonly dir: string,
    private readonly log?: { warn(message: string, meta?: Record<string, unknown>): void },
  ) {}

  private file(): string {
    return join(this.dir, FILE);
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const file = this.file();
    if (!existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FileShape>;
      const candidate = raw?.timetable;
      if (candidate && Array.isArray(candidate.entries) && typeof candidate.termStartDate === 'string') {
        this.timetable = normalize(candidate);
      }
    } catch (error) {
      this.log?.warn('读取课表存档失败，按没有处理', { error: String(error) });
    }
  }

  get(): Timetable | null {
    this.load();
    return this.timetable;
  }

  save(timetable: Timetable): void {
    this.load();
    this.timetable = normalize(timetable);
    try {
      mkdirSync(this.dir, { recursive: true });
      const file = this.file();
      const tmp = `${file}.tmp`;
      const payload: FileShape = { version: 1, timetable: this.timetable };
      writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      renameSync(tmp, file);
    } catch (error) {
      this.log?.warn('写入课表存档失败', { error: String(error) });
    }
  }

  clear(): void {
    this.load();
    this.timetable = null;
    try {
      const file = this.file();
      if (existsSync(file)) {
        const payload: FileShape = { version: 1, timetable: null };
        writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      }
    } catch (error) {
      this.log?.warn('清空课表存档失败', { error: String(error) });
    }
  }
}

/** 补齐缺省字段，顺手把明显不合法的条目剔掉。 */
function normalize(input: Timetable): Timetable {
  const periods = Array.isArray(input.periods) && input.periods.length ? input.periods.map(fixPeriod) : DEFAULT_PERIODS;
  const entries = (Array.isArray(input.entries) ? input.entries : [])
    .filter(
      (entry): entry is TimetableEntry =>
        Boolean(entry) &&
        typeof entry.course === 'string' &&
        entry.course.trim() !== '' &&
        entry.day >= 1 &&
        entry.day <= 7 &&
        entry.startPeriod >= 1,
    )
    .map((entry) => ({
      ...entry,
      endPeriod: entry.endPeriod >= entry.startPeriod ? entry.endPeriod : entry.startPeriod,
      weeks:
        entry.weeks && Array.isArray(entry.weeks.weeks)
          ? entry.weeks
          : { weeks: [], structure: 'all' as const, text: '' },
    }));
  const maxWeek = Math.max(
    Number(input.maxWeek) || 0,
    1,
    ...entries.flatMap((entry) => entry.weeks.weeks),
  );
  return {
    name: input.name?.trim() || '我的课表',
    termStartDate: input.termStartDate,
    maxWeek,
    periods,
    ...(input.periodsOrigin ? { periodsOrigin: input.periodsOrigin } : {}),
    entries,
    source: input.source ?? 'unknown',
    importedAt: Number(input.importedAt) || Date.now(),
  };
}

function fixPeriod(slot: PeriodSlot, index: number): PeriodSlot {
  return {
    index: Number(slot?.index) || index + 1,
    start: /^\d{1,2}:\d{2}$/.test(slot?.start ?? '') ? slot.start : '08:00',
    end: /^\d{1,2}:\d{2}$/.test(slot?.end ?? '') ? slot.end : '08:45',
  };
}
