// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import client from '../src/webui/client.ts';

function makeCtx(invoke: (method: string, args?: unknown[]) => Promise<unknown>): WebUiPanelContext {
  const root = document.createElement('div');
  document.body.append(root);
  return {
    pageId: 'world:yixue',
    panelId: 'yuketang',
    language: 'zh',
    root,
    signal: new AbortController().signal,
    invoke,
    interval: () => ({ dispose() {} }),
    timeout: () => ({ dispose() {} }),
  } as unknown as WebUiPanelContext;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const servers = [
  { key: 'rain', name: '雨课堂', host: 'www.yuketang.cn', color: '#2F7CF6', generic: false, logged: false, savedAt: null },
  { key: 'hetang', name: '荷塘雨课堂', host: 'hetang.yuketang.cn', color: '#8B5CF6', generic: true, logged: false, savedAt: null },
  { key: 'changjiang', name: '长江雨课堂', host: 'changjiang.yuketang.cn', color: '#E5484D', generic: false, logged: true, savedAt: 1 },
  { key: 'huanghe', name: '黄河雨课堂', host: 'huanghe.yuketang.cn', color: '#F5A524', generic: true, logged: false, savedAt: null },
];

function overview(loggedCount: number) {
  return {
    servers: servers.map((server) => ({ ...server, logged: server.key === 'changjiang' && loggedCount > 0 })),
    loggedCount,
    lastPollAt: 0,
    lastError: null,
    pollMinutes: 30,
    leadHours: 24,
    finalHours: 6,
    timezone: 'Asia/Shanghai',
  };
}

describe('雨课堂面板', () => {
  it('未登录时显示四个服务器，非长江服务器带通用抓取提醒', async () => {
    const ctx = makeCtx(async () => overview(0));
    await client.panels.yuketang.mount(ctx);
    await flush();
    const text = ctx.root.textContent ?? '';
    expect(text).toContain('选择服务器');
    expect(text).toContain('长江雨课堂');
    expect(text).toContain('黄河雨课堂');
    expect(text).toContain('！通用抓取，不保证准确性');
  });

  it('已登录时显示课程大栏以及底部其它服务器', async () => {
    const ctx = makeCtx(async (method) => {
      if (method === 'courses') {
        return { courses: [{ classroomId: '42', name: '高等数学A1' }], fetchedAt: Date.now() };
      }
      return overview(1);
    });
    await client.panels.yuketang.mount(ctx);
    await flush();
    await flush();
    const text = ctx.root.textContent ?? '';
    expect(text).toContain('我的课程');
    expect(text).toContain('高等数学A1');
    expect(text).toContain('需要登录其它服务器');
    expect(text).toContain('退出登录');
  });
});

describe('退出登录', () => {
  it('点按钮会调用 logout 并回到登录页', async () => {
    let logged = true;
    const calls: string[] = [];
    const ctx = makeCtx(async (method) => {
      calls.push(method);
      if (method === 'logout') {
        logged = false;
        return { ok: true };
      }
      if (method === 'courses') {
        return { courses: [{ classroomId: '42', name: '高等数学A1' }], fetchedAt: Date.now() };
      }
      return overview(logged ? 1 : 0);
    });
    await client.panels.yuketang.mount(ctx);
    await flush();
    await flush();

    const button = [...ctx.root.querySelectorAll('button')].find(
      (element) => (element as HTMLElement).dataset.action === 'logout',
    );
    expect(button).toBeTruthy();
    button!.dispatchEvent(new (ctx.root.ownerDocument.defaultView!.MouseEvent)('click', { bubbles: true }));
    await flush();
    await flush();
    await flush();

    expect(calls).toContain('logout');
    expect(ctx.root.textContent).toContain('选择服务器');
  });
});

describe('课表面板', () => {
  const timetable = {
    name: '示例学期',
    termStartDate: '2026-09-07',
    maxWeek: 20,
    periods: [
      { index: 1, start: '08:30', end: '09:10' },
      { index: 2, start: '09:15', end: '09:55' },
      { index: 3, start: '10:10', end: '10:50' },
    ],
    entries: [
      {
        id: 'e1',
        course: '力学',
        room: '教学楼A101',
        teacher: '张老师',
        day: 1,
        startPeriod: 1,
        endPeriod: 2,
        startTime: '08:30',
        endTime: '09:55',
        weeks: { weeks: [1], structure: 'all', text: '1' },
        color: '#2F7CF6',
      },
      {
        id: 'e2',
        course: '高等数学A1',
        room: '教学楼B102',
        day: 1,
        startPeriod: 3,
        endPeriod: 3,
        weeks: { weeks: [1], structure: 'all', text: '1' },
        color: '#30C48D',
      },
    ],
    source: 'ics',
    importedAt: 1,
  };

  const overviewFor = () => ({
    timetable,
    currentWeek: 1,
    todayDate: '2026-09-07',
    today: [
      {
        entry: timetable.entries[0],
        date: '2026-09-07',
        day: 1,
        week: 1,
        start: '08:30',
        end: '09:55',
        startAt: 0,
        endAt: 0,
      },
    ],
    upcoming: [],
    remindMinutes: 15,
  });

  it('两节的课占两行（rowspan），不是挤在一格里', async () => {
    const ctx = makeCtx(async (method) => (method === 'overview' ? overviewFor() : {}));
    await client.panels.timetable.mount(ctx);
    await flush();
    const rows = [...ctx.root.querySelectorAll('tbody tr')];
    expect(rows.length).toBeGreaterThanOrEqual(3);

    const firstRowCells = [...rows[0]!.children];
    const lessonCell = firstRowCells.find((cell) => cell.querySelector('.lesson')) as HTMLTableCellElement;
    expect(lessonCell).toBeTruthy();
    expect(lessonCell.rowSpan).toBe(2);

    // 第二行这一天被上一行的 rowspan 盖住，不该再出现格子。
    const secondDayCells = [...rows[1]!.children].slice(1);
    expect(secondDayCells.every((cell) => !cell.querySelector('.lesson'))).toBe(true);
    expect(secondDayCells.length).toBeLessThan(firstRowCells.length - 1);
  });

  it('块里显示课程、真实钟点与教室老师', async () => {
    const ctx = makeCtx(async (method) => (method === 'overview' ? overviewFor() : {}));
    await client.panels.timetable.mount(ctx);
    await flush();
    const lesson = ctx.root.querySelector('.lesson');
    expect(lesson?.textContent).toContain('力学');
    expect(lesson?.textContent).toContain('08:30-09:55');
    expect(lesson?.textContent).toContain('教学楼A101');
    expect(lesson?.textContent).toContain('张老师');
  });

  /** 造一份「今天」的数据：已下课 / 正在上 / 稍后 / 昨天遗留的下一节。 */
  const dayScoped = (items: Array<{ start: string; end: string; startAt: number; endAt: number; course: string }>) => ({
    timetable,
    currentWeek: 1,
    todayDate: '2026-09-07',
    today: items.map((item) => ({
      entry: { ...timetable.entries[0], course: item.course },
      date: '2026-09-07',
      day: 1,
      week: 1,
      start: item.start,
      end: item.end,
      startAt: item.startAt,
      endAt: item.endAt,
    })),
    // 服务端会给未来几天，面板不该用。
    upcoming: [
      {
        entry: { ...timetable.entries[0], course: '明天的课' },
        date: '2026-09-08',
        day: 2,
        week: 1,
        start: '08:30',
        end: '09:55',
        startAt: Date.now() + 86_400_000,
        endAt: Date.now() + 86_400_000 + 5_400_000,
      },
    ],
    remindMinutes: 15,
  });

  it('今天上完的课从列表里去掉，并换成结束文案', async () => {
    const now = Date.now();
    const ctx = makeCtx(async (method) =>
      method === 'overview'
        ? dayScoped([
            { start: '08:30', end: '09:55', startAt: now - 3 * 3600_000, endAt: now - 2 * 3600_000, course: '力学' },
          ])
        : {},
    );
    await client.panels.timetable.mount(ctx);
    await flush();
    const todayCard = ctx.root.querySelector('.card') as HTMLElement;
    expect(todayCard.querySelector('.chip')).toBeNull();
    const status = todayCard.querySelector('.today-status');
    expect(status?.getAttribute('data-state')).toBe('done');
    expect((status?.textContent ?? '').length).toBeGreaterThan(4);
    // 「接下来」不该再出现任何跨天的课。
    expect(todayCard.querySelector('.next')).toBeNull();
  });

  it('今天没课时给无课文案，不显示「接下来」', async () => {
    const ctx = makeCtx(async (method) => (method === 'overview' ? dayScoped([]) : {}));
    await client.panels.timetable.mount(ctx);
    await flush();
    const status = ctx.root.querySelector('.today-status');
    expect(status?.getAttribute('data-state')).toBe('free');
    expect(ctx.root.textContent).not.toContain('接下来的课');
  });

  it('「接下来」只列今天的剩余课程', async () => {
    const now = Date.now();
    const ctx = makeCtx(async (method) =>
      method === 'overview'
        ? dayScoped([
            { start: '08:30', end: '09:55', startAt: now - 3600_000, endAt: now + 600_000, course: '逻辑学' },
            { start: '10:10', end: '10:50', startAt: now + 1800_000, endAt: now + 3600_000, course: '高等数学A1' },
          ])
        : {},
    );
    await client.panels.timetable.mount(ctx);
    await flush();
    const chips = [...ctx.root.querySelectorAll('.card')][0]!.querySelectorAll('.chip');
    const labels = [...chips].map((node) => node.textContent ?? '');
    expect(labels.some((label) => label.includes('逻辑学'))).toBe(true);
    expect(labels.some((label) => label.includes('高等数学A1'))).toBe(true);
    const nextBlock = ctx.root.querySelector('.next');
    const nextText = nextBlock?.textContent ?? '';
    expect(nextText).toContain('高等数学A1');
    expect(nextText).not.toContain('明天的课');
  });
});

describe('学习通面板', () => {
  it('未登录时显示登录入口', async () => {
    const ctx = makeCtx(async (method) => {
      if (method === 'overview') return { logged: false, savedAt: null, user: null };
      return {};
    });
    await client.panels.chaoxing.mount(ctx);
    await flush();
    const text = ctx.root.textContent ?? '';
    expect(text).toContain('学习通');
    expect(text).toContain('登录学习通');
  });

  it('已登录时显示用户与课程', async () => {
    const user = { name: '张三', school: '中央民族大学' };
    const ctx = makeCtx(async (method) => {
      if (method === 'overview') return { logged: true, savedAt: 1, user };
      if (method === 'courses') {
        return {
          courses: [{ courseId: '1', classId: '2', name: '大学英语', teacher: '李老师' }],
          user,
          fetchedAt: Date.now(),
        };
      }
      return {};
    });
    await client.panels.chaoxing.mount(ctx);
    await flush();
    await flush();
    const text = ctx.root.textContent ?? '';
    expect(text).toContain('我的课程');
    expect(text).toContain('大学英语');
    expect(text).toContain('退出登录');
  });
});
