import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  compressWeeks,
  parseCourseTable,
  parseDelimited,
  parseIcs,
  parseSchoolGrid,
  parseTimetable,
  parseWeeks,
} from '../src/timetable/parse.ts';
import { isActiveInWeek, occurrencesInWeek, upcoming, weekOf } from '../src/timetable/model.ts';
import { csvTemplate, parseCsvDocument, toCsv } from '../src/timetable/csv.ts';

/** 示例大学教务导出的「大节网格」表（脱敏：课程/教师/教室换过，周次与节次保留原样）。 */
const schoolGrid = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'school-grid.json'), 'utf8'),
) as string[][];

describe('parseWeeks', () => {
  it('区间、枚举、顿号、单双周都认', () => {
    expect(parseWeeks('1-16').weeks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(parseWeeks('2,4-5,7-8').weeks).toEqual([2, 4, 5, 7, 8]);
    expect(parseWeeks('3').weeks).toEqual([3]);
    expect(parseWeeks('1-16单').structure).toBe('odd');
    expect(parseWeeks('1-16单').weeks).toHaveLength(16);
    expect(parseWeeks('1-16双').structure).toBe('even');
    expect(parseWeeks('1-5、7-11单').weeks).toEqual([1, 2, 3, 4, 5, 7, 8, 9, 10, 11]);
  });

  it('Excel 把 1-5 变成日期也能读回周次', () => {
    expect(parseWeeks('2026/1/5').weeks).toEqual([5]);
  });

  it('空文本表示全学期', () => {
    expect(parseWeeks('').weeks).toEqual([]);
  });
});

describe('compressWeeks', () => {
  it('把散列压回区间', () => {
    expect(compressWeeks([1, 2, 3, 5, 7, 8, 9])).toBe('1-3,5,7-9');
    expect(compressWeeks([])).toBe('');
  });
});

describe('parseSchoolGrid', () => {
  const result = parseSchoolGrid(schoolGrid, { termStartDate: '2026-09-07' });

  it('认得出是大节网格，并读出课程', () => {
    expect(result.draft).not.toBeNull();
    expect(result.format).toContain('大节网格');
    expect(result.draft!.entries.length).toBeGreaterThan(20);
    expect(result.draft!.termStartDate).toBe('2026-09-07');
  });

  it('课程名、周次、节次、教室都对', () => {
    const mechanics = result.draft!.entries.find((entry) => entry.course === '课程0' && entry.day === 1);
    expect(mechanics).toBeDefined();
    expect(mechanics!.startPeriod).toBe(1);
    expect(mechanics!.endPeriod).toBe(2);
    expect(mechanics!.weeks.weeks).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(mechanics!.room).toBeTruthy();
  });

  it('同一格里多门课按 // 拆开', () => {
    const day3 = result.draft!.entries.filter((entry) => entry.day === 3);
    expect(new Set(day3.map((entry) => entry.course)).size).toBeGreaterThan(1);
  });

  it('跨 6 节的课节次范围正确', () => {
    const long = result.draft!.entries.find((entry) => entry.endPeriod - entry.startPeriod >= 5);
    expect(long).toBeDefined();
    expect(long!.endPeriod - long!.startPeriod).toBe(5);
  });
});

describe('parseCourseTable（WakeUp 模板）', () => {
  const csv = [
    '课程名称,星期,开始节数,结束节数,老师,地点,周数',
    '高等数学,1,1,2,小明,逸夫楼201,1-5、7-11单、12-16双',
    '线性代数,2,3,4,小红,理工楼110,1-16',
    '大学英语,2,3,4,小红,文成楼125,2、5、8',
  ].join('\n');

  it('解析出三门课，周次保留单双周', () => {
    const result = parseCourseTable(parseDelimited(csv), { termStartDate: '2026-09-07' });
    expect(result.draft).not.toBeNull();
    expect(result.draft!.entries).toHaveLength(3);
    const math = result.draft!.entries[0]!;
    expect(math.course).toBe('高等数学');
    expect(math.teacher).toBe('小明');
    expect(math.room).toBe('逸夫楼201');
    expect(math.weeks.structure).toBe('all');
    expect(math.weeks.weeks).toHaveLength(5 + 5 + 5);
  });

  it('地点写「无」当成没有', () => {
    const csv2 = ['课程名称,星期,开始节数,结束节数,老师,地点,周数', '物理,3,1,2,无,无,1-16'].join('\n');
    const result = parseCourseTable(parseDelimited(csv2));
    expect(result.draft!.entries[0]!.room).toBeUndefined();
    expect(result.draft!.entries[0]!.teacher).toBeUndefined();
  });

  it('Tab 分隔（从 Excel 直接粘贴）也认', () => {
    const tsv = ['课程名称\t星期\t开始节数\t结束节数\t老师\t地点\t周数', '物理\t3\t1\t2\t李四\t无\t1-16'].join('\n');
    const result = parseCourseTable(parseDelimited(tsv));
    expect(result.draft!.entries).toHaveLength(1);
  });
});

describe('parseTimetable 自动识别', () => {
  it('网格表走大节网格解析', () => {
    const result = parseTimetable(schoolGrid);
    expect(result.draft!.source).toBe('school-grid');
  });

  it('课程表格走表格解析', () => {
    const rows = parseDelimited('课程,周次,星期,开始节,结束节\n物理,1-16,3,5,6\n');
    const result = parseTimetable(rows);
    expect(result.draft!.source).toBe('table');
    expect(result.draft!.entries[0]!.course).toBe('物理');
  });

  it('认不出来的给警告而不是崩', () => {
    const result = parseTimetable([['随便', '两下'], ['没有', '表头']]);
    expect(result.draft).toBeNull();
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe('parseIcs', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'SUMMARY:高等数学',
    'LOCATION:逸夫楼101',
    'DTSTART;TZID=Asia/Shanghai:20260907T083000',
    'DTEND;TZID=Asia/Shanghai:20260907T101000',
    'RRULE:FREQ=WEEKLY;UNTIL=20261221',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  // WakeUp「导出为日历文件」的真实结构：DESCRIPTION 里带节次，LOCATION 是「教室 老师」，
  // UNTIL 是 UTC 时刻，还带一个提前 20 分钟的 VALARM。
  const wakeupIcs = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//YZune//WakeUpSchedule//EN',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'DTSTAMP:20261208T015129Z',
    'UID:WakeUpSchedule-0001',
    'SUMMARY:力学',
    'DTSTART;TZID=Asia/Shanghai:20260921T083000',
    'DTEND;TZID=Asia/Shanghai:20260921T095500',
    'RRULE:FREQ=WEEKLY;UNTIL=20270103T160000Z;INTERVAL=1',
    'LOCATION:教学楼A101 张老师',
    'DESCRIPTION:第1 - 2节\\n教学楼A101\\n张老师',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER;RELATED=START:-PT20M',
    'DESCRIPTION:力学@教学楼A101\\n',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  it('展开成周次并反推学期开始日', () => {
    const result = parseIcs(ics);
    expect(result.draft).not.toBeNull();
    expect(result.draft!.termStartDate).toBe('2026-09-07');
    const entry = result.draft!.entries[0]!;
    expect(entry.course).toBe('高等数学');
    expect(entry.room).toBe('逸夫楼101');
    expect(entry.day).toBe(1);
    expect(entry.startTime).toBe('08:30');
    expect(entry.weeks.weeks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('WakeUp 导出的日历：节次、教室、老师、UTC 的 UNTIL 都对', () => {
    // 学期从 09-07 开始，09-21 就是第 3 周。
    const result = parseIcs(wakeupIcs, { termStartDate: '2026-09-07' });
    const entry = result.draft!.entries[0]!;
    expect(entry.course).toBe('力学');
    expect(entry.room).toBe('教学楼A101');
    expect(entry.teacher).toBe('张老师');
    expect(entry.startPeriod).toBe(1);
    expect(entry.endPeriod).toBe(2);
    expect(entry.startTime).toBe('08:30');
    expect(entry.endTime).toBe('09:55');
    // UNTIL=20270103T160000Z 是 UTC，换算成北京时间正好是 01-04 00:00，所以到第 17 周为止。
    expect(entry.weeks.weeks[0]).toBe(3);
    expect(entry.weeks.weeks[entry.weeks.weeks.length - 1]).toBe(17);
  });

  it('空日历（只有表头）说清楚原因', () => {
    const empty = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';
    const result = parseIcs(empty);
    expect(result.draft).toBeNull();
    expect(result.warnings.join('')).toContain('没有事件');
  });
});

describe('CSV 模板与导出', () => {
  const draft = parseSchoolGrid(schoolGrid, { termStartDate: '2026-09-07' }).draft!;
  const timetable = { ...draft, importedAt: 0 };

  it('模板能被自己的解析器读回，元信息与表头都在', () => {
    const template = csvTemplate();
    expect(template.startsWith('\uFEFF')).toBe(true);
    const document = parseCsvDocument(template);
    expect(document.meta.termStartDate).toBe('2026-09-07');
    expect(document.meta.name).toBe('示例学期');
    expect(document.meta.periods).toHaveLength(4);
    expect(document.rows[0]).toEqual(['课程名称', '星期', '开始节数', '结束节数', '老师', '地点', '周数']);
    const parsed = parseCourseTable(document.rows, { termStartDate: '2026-09-07' });
    expect(parsed.draft!.entries).toHaveLength(3);
    expect(parsed.draft!.entries[0]!.course).toBe('高等数学');
  });

  it('导出带学期开始日与节次表，能原样导回来', () => {
    const document = parseCsvDocument(toCsv(timetable));
    expect(document.meta.termStartDate).toBe(timetable.termStartDate);
    expect(document.meta.periods?.length).toBe(timetable.periods.length);
    const back = parseCourseTable(document.rows, {
      termStartDate: document.meta.termStartDate,
      periods: document.meta.periods,
    });
    expect(back.draft).not.toBeNull();
    expect(back.draft!.entries).toHaveLength(timetable.entries.length);
    const before = [...timetable.entries]
      .map((entry) => `${entry.course}|${entry.day}|${entry.startPeriod}|${entry.endPeriod}|${entry.weeks.text}`)
      .sort();
    const after = [...back.draft!.entries]
      .map((entry) => `${entry.course}|${entry.day}|${entry.startPeriod}|${entry.endPeriod}|${entry.weeks.text}`)
      .sort();
    expect(after).toEqual(before);
  });

  it('备注与自定义钟点也能往返', () => {
    const withExtras = {
      ...timetable,
      entries: [
        {
          ...timetable.entries[0]!,
          note: '(通识体育7)',
          startTime: '12:30',
          endTime: '13:15',
        },
      ],
    };
    const document = parseCsvDocument(toCsv(withExtras));
    expect(document.rows[0]).toContain('备注');
    const back = parseCourseTable(document.rows);
    const entry = back.draft!.entries[0]!;
    expect(entry.note).toBe('(通识体育7)');
    expect(entry.startTime).toBe('12:30');
    expect(entry.endTime).toBe('13:15');
  });

  it('导出的单双周写成 WakeUp 认的形式', () => {
    const odd = {
      ...timetable,
      entries: [
        {
          ...timetable.entries[0]!,
          weeks: { weeks: [1, 2, 3, 4], structure: 'odd' as const, text: '1-4单' },
        },
      ],
    };
    const csv = toCsv(odd);
    expect(csv).toContain('1-4单');
    const back = parseCourseTable(parseCsvDocument(csv).rows);
    expect(back.draft!.entries[0]!.weeks.structure).toBe('odd');
  });

  it('逗号、引号、换行会被转义', () => {
    const tricky = {
      ...timetable,
      entries: [
        {
          ...timetable.entries[0]!,
          course: '数据,结构与"算法"',
          room: '实验楼,A',
        },
      ],
    };
    const back = parseCourseTable(parseCsvDocument(toCsv(tricky)).rows);
    expect(back.draft!.entries[0]!.course).toBe('数据,结构与"算法"');
    expect(back.draft!.entries[0]!.room).toBe('实验楼,A');
  });
});

describe('周次与周视图', () => {
  const draft = parseSchoolGrid(schoolGrid, { termStartDate: '2026-09-07' }).draft!;

  it('第几周按学期开始日算', () => {
    // 2026-09-07 是第 1 周周一；两周后是第 3 周。
    expect(weekOf(new Date(2026, 8, 7).getTime(), '2026-09-07')).toBe(1);
    expect(weekOf(new Date(2026, 8, 21).getTime(), '2026-09-07')).toBe(3);
    expect(weekOf(new Date(2026, 11, 8).getTime(), '2026-09-07')).toBe(14);
  });

  it('某一周的课按时间排序，单双周生效', () => {
    const week3 = occurrencesInWeek({ ...draft, importedAt: 0 }, 3);
    expect(week3.length).toBeGreaterThan(5);
    for (let i = 1; i < week3.length; i += 1) {
      expect(week3[i]!.startAt).toBeGreaterThanOrEqual(week3[i - 1]!.startAt);
    }
    const oddOnly = {
      ...draft,
      importedAt: 0,
      entries: draft.entries.map((entry) => ({ ...entry, weeks: { weeks: [1, 2, 3, 4], structure: 'odd' as const, text: '1-4单' } })),
    };
    expect(occurrencesInWeek(oddOnly, 2)).toHaveLength(0);
    expect(occurrencesInWeek(oddOnly, 3).length).toBeGreaterThan(0);
  });

  it('isActiveInWeek 认单双周', () => {
    expect(isActiveInWeek({ weeks: [1, 2, 3], structure: 'odd', text: '1-3单' }, 2)).toBe(false);
    expect(isActiveInWeek({ weeks: [1, 2, 3], structure: 'even', text: '1-3双' }, 2)).toBe(true);
  });

  it('upcoming 只给未来两周内最近的课', () => {
    const now = new Date(2026, 11, 8, 9, 0).getTime();
    const next = upcoming({ ...draft, importedAt: 0 }, now, 3);
    expect(next.length).toBeGreaterThan(0);
    expect(next[0]!.startAt).toBeGreaterThan(now);
  });
});
