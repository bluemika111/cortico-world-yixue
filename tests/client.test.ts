import { describe, expect, it } from 'vitest';
import { deadlineOf, parseActivityRow, parseCourses, readCookie } from '../src/client.ts';

const course = { classroomId: '42', name: '线性代数' };

describe('parseCourses', () => {
  it('读出 data.list 里的 classroom_id 与课程名', () => {
    const courses = parseCourses({
      data: {
        list: [
          { classroom_id: 42, course: { id: 7, name: '线性代数' } },
          { classroom_id: '43', course: { name: '大学物理' } },
        ],
      },
    });
    expect(courses).toEqual([
      { classroomId: '42', name: '线性代数' },
      { classroomId: '43', name: '大学物理' },
    ]);
  });

  it('带上班级名与学生数', () => {
    const courses = parseCourses({
      data: {
        list: [
          {
            classroom_id: 42,
            course: { name: '工科数学分析（上）' },
            name: '2026秋-2026计算机3班',
            students_count: 214,
          },
        ],
      },
    });
    expect(courses).toEqual([
      { classroomId: '42', name: '工科数学分析（上）', className: '2026秋-2026计算机3班', studentCount: 214 },
    ]);
  });

  it('没有 classroom_id 的条目跳过', () => {
    expect(parseCourses({ data: { list: [{ course: { name: '没有班级' } }] } })).toEqual([]);
  });
});

describe('deadlineOf', () => {
  it('秒与毫秒都归一成毫秒', () => {
    expect(deadlineOf({ deadline: 1_796_700_000 })).toBe(1_796_700_000_000);
    expect(deadlineOf({ deadline: 1_796_700_000_000 })).toBe(1_796_700_000_000);
  });

  it('按网页端的顺序取：deadline 优先于 end', () => {
    expect(deadlineOf({ deadline: 1_796_700_000, end: 1_796_800_000 })).toBe(1_796_700_000_000);
  });

  it('ISO 字符串也认', () => {
    expect(deadlineOf({ end_time: '2026-12-08T15:59:00.000Z' })).toBe(Date.parse('2026-12-08T15:59:00.000Z'));
  });

  it('作业行的 content.score_d 是截止时间', () => {
    expect(deadlineOf({ id: 1, type: 19, content: { score_d: 1_796_572_799_000 } })).toBe(1_796_572_799_000);
  });

  it('0 与空值当作没有截止时间', () => {
    expect(deadlineOf({ deadline: 0, score_deadline: '', end_time: null })).toBeNull();
  });
});

describe('parseActivityRow', () => {
  const deadline = 1_796_700_000;

  it('作业（type 19）带截止时间与标题', () => {
    const item = parseActivityRow({ id: 7, type: 19, title: '第二章作业', deadline, status: 0 }, course, {
      includeCourseware: false,
    });
    expect(item).toMatchObject({
      key: '42:7',
      kind: 'homework',
      courseName: '线性代数',
      title: '第二章作业',
      dueAt: 1_796_700_000_000,
      finished: false,
    });
  });

  it('旧编号（type 6）与考试（type 20）也认', () => {
    expect(parseActivityRow({ id: 8, type: 6, title: '旧作业', deadline }, course, { includeCourseware: false })?.kind).toBe(
      'homework',
    );
    expect(parseActivityRow({ id: 9, type: 20, title: '期中考试', deadline }, course, { includeCourseware: false })?.kind).toBe(
      'exam',
    );
  });

  it('作业行带 status 2 或 3 都视为已完成', () => {
    for (const status of [2, 3]) {
      const item = parseActivityRow({ id: 7, type: 19, title: '第二章作业', deadline, status }, course, {
        includeCourseware: false,
      });
      expect(item?.finished).toBe(true);
    }
  });

  it('作业行没有 status 时按未完成处理', () => {
    const item = parseActivityRow(
      { id: 7, type: 19, title: '第二章作业', content: { score_d: 1_796_572_799_000 } },
      course,
      { includeCourseware: false },
    );
    expect(item?.finished).toBe(false);
    expect(item?.dueAt).toBe(1_796_572_799_000);
  });

  it('is_finished 也视为已完成', () => {
    const item = parseActivityRow({ id: 7, type: 19, title: '第二章作业', deadline, is_finished: true }, course, {
      includeCourseware: false,
    });
    expect(item?.finished).toBe(true);
  });

  it('没有截止时间的行不收', () => {
    expect(parseActivityRow({ id: 7, type: 19, title: '没有期限' }, course, { includeCourseware: false })).toBeNull();
  });

  it('课件默认跳过，打开后按结束时间收', () => {
    const row = { id: 3, type: 2, title: '第三章课件', end: deadline };
    expect(parseActivityRow(row, course, { includeCourseware: false })).toBeNull();
    expect(parseActivityRow(row, course, { includeCourseware: true })?.kind).toBe('courseware');
  });

  it('未知类型带截止时间时记为任务', () => {
    const item = parseActivityRow({ id: 11, type: 15, title: '学习任务', score_deadline: deadline }, course, {
      includeCourseware: false,
    });
    expect(item?.kind).toBe('task');
  });

  it('嵌套 activity 的字段也能读', () => {
    const item = parseActivityRow(
      { activity: { id: 12, type: 19, title: '嵌套作业', deadline }, status: 0 },
      course,
      { includeCourseware: false },
    );
    expect(item).toMatchObject({ key: '42:12', title: '嵌套作业' });
  });
});

describe('readCookie', () => {
  it('按名字取值', () => {
    expect(readCookie('csrftoken=abc; sessionid=xyz; university_id=3078', 'sessionid')).toBe('xyz');
    expect(readCookie('csrftoken=abc', 'missing')).toBeUndefined();
  });
});
