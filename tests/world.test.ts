import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorldHost } from 'cortico/core/types.ts';
import { YIXUE_DEFAULTS } from '../src/config.ts';
import { YixueWorld } from '../src/world.ts';

const NOW = Date.parse('2026-12-06T04:00:00.000Z');

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function fakeHost(): { host: WorldHost; pushes: Array<{ type: string; text: string; senderKey?: string; origin?: string }> } {
  const pushes: Array<{ type: string; text: string; senderKey?: string; origin?: string }> = [];
  const host = {
    pushEvent: async (event: { type: string; text: string; senderKey?: string; origin?: string }) => {
      pushes.push(event);
      return { ...event, cursor: pushes.length };
    },
    log: { warn: () => {}, info: () => {} },
  } as unknown as WorldHost;
  return { host, pushes };
}

describe('YixueWorld', () => {
  it('拉课程、发现新作业、投递 new_item', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/v2/api/web/courses/list')) {
        return jsonResponse({ data: { list: [{ classroom_id: 42, course: { name: '线性代数' } }] } });
      }
      if (url.includes('/v2/api/web/logs/learn/42')) {
        const page = Number(new URL(url).searchParams.get('page') ?? '0');
        if (page > 0) return jsonResponse({ data: { activities: [] } });
        return jsonResponse({
          data: {
            activities: [
              { id: 7, type: 19, title: '第二章作业', deadline: Math.round((NOW + 3600_000) / 1000), status: 0 },
            ],
          },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: true },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => 'csrftoken=abc; sessionid=xyz',
      storeSecret: () => {},
      now: () => NOW,
      fetchImpl,
    });
    const { host, pushes } = fakeHost();
    await world.start(host);
    try {
      const result = await world.runCheck();
      expect(result.error).toBeUndefined();
      expect(result.items).toHaveLength(1);
      expect(pushes).toHaveLength(1);
      expect(pushes[0].type).toBe('yixue.new_item');
      // 外部环境事件：交给框架按 external 做隔离投递，不能伪装成 internal。
      expect(pushes[0].origin).toBe('external');
      expect(pushes[0].senderKey).toBe('changjiang:42:7');
      expect(pushes[0].text).toContain('线性代数');
      expect(pushes[0].text).toContain('第二章作业');
    } finally {
      await world.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('课程详情不列已结束的活动', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    const activities = [
      { id: 1, type: 19, title: '过期作业', content: { score_d: NOW - 3600_000 } },
      { id: 2, type: 19, title: '进行中作业', content: { score_d: NOW + 3600_000 } },
      { id: 3, type: 14, title: '已结束课堂', is_finished: true },
      { id: 4, type: 14, title: '进行中课堂', is_finished: false },
      { id: 5, type: 9, title: '很久前公告', create_time: NOW - 90 * 24 * 3600_000 },
      { id: 6, type: 9, title: '最近公告', create_time: NOW - 24 * 3600_000 },
    ];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/v2/api/web/logs/learn/42')) return jsonResponse({ data: { activities } });
      return jsonResponse({ data: { list: [] } });
    }) as typeof fetch;
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: true },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => 'csrftoken=abc; sessionid=xyz',
      now: () => NOW,
      fetchImpl,
    });
    const invoke = world.webUi('zh').invoke as (panel: string, method: string, args: unknown[]) => Promise<unknown>;
    try {
      const result = (await invoke('yuketang', 'detail', ['changjiang', '42', 'all'])) as {
        rows: Array<{ title: string }>;
      };
      const titles = result.rows.map((row) => row.title);
      expect(titles).toEqual(['进行中作业', '进行中课堂', '最近公告']);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('旧环境变量只迁移一次，退出后重启也不会重新登录', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    const makeWorld = () =>
      new YixueWorld({
        cfg: { ...YIXUE_DEFAULTS, enabled: true },
        timezone: 'Asia/Shanghai',
        dataDir,
        secret: () => 'csrftoken=abc; sessionid=legacy',
        now: () => NOW,
      });
    try {
      const first = makeWorld();
      const invoke = first.webUi('zh').invoke as (panel: string, method: string, args: unknown[]) => Promise<unknown>;
      const before = (await invoke('yuketang', 'overview', [])) as { loggedCount: number };
      expect(before.loggedCount).toBe(1);
      await invoke('yuketang', 'logout', ['changjiang']);
      const after = (await invoke('yuketang', 'overview', [])) as { loggedCount: number };
      expect(after.loggedCount).toBe(0);

      // 模拟重启：新实例仍然看得到同一个 .env，但不该再把它当成登录态。
      const restarted = makeWorld();
      const invokeAgain = restarted.webUi('zh').invoke as (
        panel: string,
        method: string,
        args: unknown[],
      ) => Promise<unknown>;
      const again = (await invokeAgain('yuketang', 'overview', [])) as { loggedCount: number };
      expect(again.loggedCount).toBe(0);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('登录态失效时投递 session_expired', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    const fetchImpl = (async () => new Response('', { status: 401 })) as typeof fetch;
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: true },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => 'csrftoken=abc; sessionid=xyz',
      storeSecret: () => {},
      now: () => NOW,
      fetchImpl,
    });
    const { host, pushes } = fakeHost();
    await world.start(host);
    try {
      const result = await world.runCheck();
      expect(result.error).toContain('HTTP 401');
      expect(pushes.map((push) => push.type)).toEqual(['yixue.session_expired']);
      expect(pushes[0].text).toContain('Cookie');
    } finally {
      await world.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('没有 Cookie 时不发请求，报告缺口', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    let requests = 0;
    const fetchImpl = (async () => {
      requests += 1;
      return jsonResponse({ data: { list: [] } });
    }) as typeof fetch;
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: true },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => '',
      storeSecret: () => {},
      now: () => NOW,
      fetchImpl,
    });
    const { host, pushes } = fakeHost();
    await world.start(host);
    try {
      const result = await world.runCheck();
      expect(result.error).toContain('登录');
      expect(requests).toBe(0);
      expect(pushes.map((push) => push.type)).toEqual(['yixue.session_expired']);
    } finally {
      await world.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('改名前的老存档会被读进来，避免把旧作业当新作业重报', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    const key = 'changjiang:42:7';
    writeFileSync(
      join(dataDir, 'yuketang-state.json'),
      JSON.stringify({
        version: 1,
        items: {
          [key]: {
            key,
            kind: 'homework',
            classroomId: '42',
            courseName: '线性代数',
            activityId: '7',
            title: '第二章作业',
            dueAt: NOW + 20 * 3600_000,
            firstSeenAt: NOW - 86_400_000,
            lastSeenAt: NOW - 60_000,
            leadNotifiedFor: NOW + 20 * 3600_000,
          },
        },
        lastPollAt: NOW - 60_000,
        lastError: null,
        sessionNotified: {},
      }),
    );
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/v2/api/web/courses/list')) {
        return jsonResponse({ data: { list: [{ classroom_id: 42, course: { name: '线性代数' } }] } });
      }
      if (url.includes('/v2/api/web/logs/learn/42')) {
        const page = Number(new URL(url).searchParams.get('page') ?? '0');
        if (page > 0) return jsonResponse({ data: { activities: [] } });
        return jsonResponse({
          data: {
            activities: [
              { id: 7, type: 19, title: '第二章作业', deadline: Math.round((NOW + 20 * 3600_000) / 1000), status: 0 },
            ],
          },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: true },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => 'csrftoken=abc; sessionid=xyz',
      storeSecret: () => {},
      now: () => NOW,
      fetchImpl,
    });
    const { host, pushes } = fakeHost();
    await world.start(host);
    try {
      const result = await world.runCheck();
      expect(result.items).toHaveLength(1);
      // 已经提醒过、且截止时间没变，所以不该再来一条「新作业」。
      expect(pushes).toHaveLength(0);
      // 落盘换成新文件名。
      const saved = JSON.parse(readFileSync(join(dataDir, 'yixue-state.json'), 'utf8')) as { items: Record<string, unknown> };
      expect(Object.keys(saved.items)).toEqual([key]);
    } finally {
      await world.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('yixue_set_session 把 Cookie 存进长江账号', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => '',
      now: () => NOW,
    });
    try {
      const tool = world.tools().find((entry) => entry.name === 'yixue_set_session');
      if (!tool) throw new Error('缺少 yixue_set_session');
      const text = await tool.handler({ cookie: 'csrftoken=abc; sessionid=xyz; university_id=3078' }, {} as never);
      expect(text).toContain('已保存');
      const saved = JSON.parse(readFileSync(join(dataDir, 'accounts.json'), 'utf8')) as {
        accounts: Record<string, { cookie: string }>;
      };
      expect(saved.accounts.changjiang.cookie).toContain('sessionid=xyz');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('只登录学习通时也收集作业并投递 new_item', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    writeFileSync(
      join(dataDir, 'chaoxing-account.json'),
      JSON.stringify({
        version: 1,
        accounts: { default: { cookie: '_uid=1; fid=1234; _d=abc', savedAt: NOW } },
        legacyImported: true,
      }),
    );
    const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('userLogin4Uname.do')) {
        return jsonResponse({ msg: { name: '李同学', schoolname: '示例大学', fid: 1234 } });
      }
      if (url.includes('backclazzdata')) {
        return jsonResponse({
          channelList: [
            {
              content: {
                id: '2000001',
                name: '2026级1班',
                cpi: '3000001',
                course: { data: [{ id: '1000001', name: '示例英语A班', teacherfactor: '王老师' }] },
              },
            },
          ],
        });
      }
      if (url.includes('stucoursemiddle')) {
        return html('<a href="/work/getAllWork?courseId=1000001&clazzid=2000001&enc=abc">作业</a>');
      }
      if (url.includes('/work/getAllWork')) {
        return html(
          '<ul><li><a href="/work/doHomeWorkNew?courseId=1000001&workId=555" title="示例作业1">示例作业1</a>' +
            '<span>截止时间：</span>2026-12-10 23:17<span>作业状态：</span><strong>待做</strong></li></ul>',
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: true },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => '',
      storeSecret: () => {},
      now: () => NOW,
      fetchImpl,
    });
    const { host, pushes } = fakeHost();
    await world.start(host);
    try {
      const result = await world.runCheck();
      expect(result.error).toBeUndefined();
      expect(result.items).toHaveLength(1);
      expect(pushes.map((push) => push.type)).toEqual(['yixue.new_item']);
      expect(pushes[0].senderKey).toBe('chaoxing:1000001:work:555');
      expect(pushes[0].text).toContain('学习通');
      expect(pushes[0].text).toContain('示例作业1');
      expect(pushes[0].text).toContain('示例英语A班');
    } finally {
      await world.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('导入课表后 yixue_timetable 读得出今天的课', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    // NOW = 2026-12-06 12:00 +08，是第 1 周的周日（12-06 是周日）。
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: false },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => '',
      storeSecret: () => {},
      now: () => NOW,
    });
    const invoke = world.webUi('zh').invoke as (panel: string, method: string, args: unknown[]) => Promise<unknown>;
    try {
      const before = (await invoke('timetable', 'overview', [])) as { timetable: unknown };
      expect(before.timetable).toBeNull();

      const imported = (await invoke('timetable', 'import', [
        {
          name: '示例学期',
          termStartDate: '2026-11-30',
          maxWeek: 20,
          periods: [
            { index: 1, start: '08:30', end: '09:10' },
            { index: 2, start: '09:15', end: '09:55' },
          ],
          source: 'test',
          entries: [
            {
              id: 'e1',
              course: '高等数学',
              room: '教学楼B102',
              teacher: '李老师',
              day: 7,
              startPeriod: 1,
              endPeriod: 2,
              weeks: { weeks: [1], structure: 'all', text: '1' },
            },
            {
              // 下周一（第 2 周）：用来验证「周日问明天」要按目标日期的周次算。
              id: 'e2',
              course: '示例物理',
              room: '教学楼C103',
              day: 1,
              startPeriod: 1,
              endPeriod: 2,
              weeks: { weeks: [2], structure: 'all', text: '2' },
            },
          ],
        },
      ])) as { ok: boolean; overview: { timetable: { entries: unknown[] }; today: unknown[] } };
      expect(imported.ok).toBe(true);
      expect(imported.overview.timetable.entries).toHaveLength(2);
      expect(imported.overview.today).toHaveLength(1);

      const tool = world.tools().find((entry) => entry.name === 'yixue_timetable');
      if (!tool) throw new Error('缺少 yixue_timetable');
      const today = await tool.handler({ when: 'today' }, {} as never);
      expect(today).toContain('高等数学');
      expect(today).toContain('教学楼B102');
      const week = await tool.handler({ when: 'week' }, {} as never);
      expect(week).toContain('第 1 周');
      // 明天 = 12-07 周一，落在第 2 周；不能因为今天是第 1 周就说没课。
      const tomorrow = await tool.handler({ when: 'tomorrow' }, {} as never);
      expect(tomorrow).toContain('示例物理');
      expect(tomorrow).toContain('第 2 周');
      // 再往后一天（12-08 周二）确实没课。
      const emptyWorld = await tool.handler({ when: 'week', week: 5 }, {} as never);
      expect(emptyWorld).toContain('没有课');
    } finally {
      await world.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('上课前按配置投递 class_soon，同一次课只报一遍', async () => {
    vi.useFakeTimers();
    const dataDir = mkdtempSync(join(tmpdir(), 'yixue-world-'));
    // 用**本地**时间造「2026-12-08 12:00」：节次时间按本地时区算，
    // 写成固定 UTC 时间戳的话，CI 的机器跑在 UTC 就会差 8 小时。
    const at = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const world = new YixueWorld({
      cfg: { ...YIXUE_DEFAULTS, enabled: false, classRemindMinutes: 15 },
      timezone: 'Asia/Shanghai',
      dataDir,
      secret: () => '',
      storeSecret: () => {},
      now: () => at,
    });
    writeFileSync(
      join(dataDir, 'timetable.json'),
      JSON.stringify({
        version: 1,
        timetable: {
          name: '示例学期',
          termStartDate: '2026-12-07',
          maxWeek: 20,
          periods: [
            { index: 1, start: '12:10', end: '12:55' },
            { index: 2, start: '13:00', end: '13:45' },
          ],
          entries: [
            {
              id: 'e1',
              course: '大学英语A1',
              room: '教学楼C103',
              teacher: '王老师',
              day: 2,
              startPeriod: 1,
              endPeriod: 2,
              weeks: { weeks: [1], structure: 'all', text: '1' },
              color: '#ff3d00',
            },
          ],
          source: 'test',
          importedAt: at,
        },
      }),
    );
    const { host, pushes } = fakeHost();
    try {
      await world.start(host);
      await vi.advanceTimersByTimeAsync(4_000);
      const classSoon = pushes.filter((push) => push.type === 'yixue.class_soon');
      expect(classSoon).toHaveLength(1);
      expect(classSoon[0]!.text).toContain('大学英语A1');
      expect(classSoon[0]!.text).toContain('10 分钟后开始');

      // 再走一个 tick，不该重复提醒。
      await vi.advanceTimersByTimeAsync(31_000);
      expect(pushes.filter((push) => push.type === 'yixue.class_soon')).toHaveLength(1);
    } finally {
      await world.stop();
      vi.useRealTimers();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
