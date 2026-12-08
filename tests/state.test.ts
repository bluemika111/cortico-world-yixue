import { describe, expect, it } from 'vitest';
import type { DueItem } from '../src/client.ts';
import { diffDueItems, type StoredItem } from '../src/state.ts';

const HOUR = 3600_000;
const NOW = Date.parse('2026-12-06T04:00:00.000Z');

function item(dueAt: number, overrides: Partial<DueItem> = {}): DueItem {
  return {
    key: '42:7',
    kind: 'homework',
    classroomId: '42',
    courseName: '线性代数',
    activityId: '7',
    title: '第二章作业',
    dueAt,
    finished: false,
    ...overrides,
  };
}

describe('diffDueItems', () => {
  it('新作业报一次 new', () => {
    const first = diffDueItems({}, [item(NOW + 72 * HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    expect(first.notices.map((n) => n.stage)).toEqual(['new']);
    expect(first.items['42:7'].firstSeenAt).toBe(NOW);
  });

  it('新作业直接落在最后窗口里只报一次 new', () => {
    const result = diffDueItems({}, [item(NOW + 2 * HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    expect(result.notices.map((n) => n.stage)).toEqual(['new']);
    expect(result.items['42:7'].finalNotifiedFor).toBe(NOW + 2 * HOUR);
  });

  it('进入提前窗口报 lead，同一条不重复', () => {
    const created = diffDueItems({}, [item(NOW + 30 * HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    const leadAt = NOW + 10 * HOUR; // 距截止 20 小时
    const lead = diffDueItems(created.items, [item(NOW + 30 * HOUR)], { now: leadAt, leadHours: 24, finalHours: 6 });
    expect(lead.notices.map((n) => n.stage)).toEqual(['lead']);
    const again = diffDueItems(lead.items, [item(NOW + 30 * HOUR)], { now: leadAt + HOUR, leadHours: 24, finalHours: 6 });
    expect(again.notices).toEqual([]);
  });

  it('进入最后窗口报 final，同一条不重复', () => {
    const created = diffDueItems({}, [item(NOW + 30 * HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    const finalAt = NOW + 25 * HOUR; // 距截止 5 小时
    const final = diffDueItems(created.items, [item(NOW + 30 * HOUR)], { now: finalAt, leadHours: 24, finalHours: 6 });
    expect(final.notices.map((n) => n.stage)).toEqual(['final']);
    const again = diffDueItems(final.items, [item(NOW + 30 * HOUR)], { now: finalAt + HOUR, leadHours: 24, finalHours: 6 });
    expect(again.notices).toEqual([]);
  });

  it('截止时间被改后按新时间重新提醒', () => {
    const created = diffDueItems({}, [item(NOW + 30 * HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    const moved = NOW + 100 * HOUR;
    const changed = diffDueItems(created.items, [item(moved)], { now: NOW + HOUR, leadHours: 24, finalHours: 6 });
    expect(changed.notices).toEqual([]);
    const later = diffDueItems(changed.items, [item(moved)], { now: moved - 20 * HOUR, leadHours: 24, finalHours: 6 });
    expect(later.notices.map((n) => n.stage)).toEqual(['lead']);
  });

  it('已提交与已截止的不提醒', () => {
    const finished = diffDueItems({}, [item(NOW + 2 * HOUR, { finished: true })], { now: NOW, leadHours: 24, finalHours: 6 });
    expect(finished.notices).toEqual([]);
    const expired = diffDueItems({}, [item(NOW - HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    expect(expired.notices).toEqual([]);
  });

  it('消失的条目保留三天，之后清掉', () => {
    const created = diffDueItems({}, [item(NOW + 30 * HOUR)], { now: NOW, leadHours: 24, finalHours: 6 });
    const dayLater = diffDueItems(created.items, [], { now: NOW + 24 * HOUR, leadHours: 24, finalHours: 6 });
    expect(dayLater.items['42:7']).toBeDefined();
    const afterPurge = diffDueItems(dayLater.items, [], { now: NOW + 4 * 24 * HOUR, leadHours: 24, finalHours: 6 });
    expect(afterPurge.items['42:7']).toBeUndefined();
  });

  it('存档里的旧记录不会因为字段改造丢掉', () => {
    const previous: Record<string, StoredItem> = {
      '42:7': {
        key: '42:7',
        kind: 'homework',
        classroomId: '42',
        courseName: '旧课程名',
        activityId: '7',
        title: '旧标题',
        dueAt: NOW + 30 * HOUR,
        firstSeenAt: NOW - 10 * HOUR,
        lastSeenAt: NOW - HOUR,
      },
    };
    const result = diffDueItems(previous, [item(NOW + 30 * HOUR, { courseName: '新课程名' })], {
      now: NOW,
      leadHours: 24,
      finalHours: 6,
    });
    expect(result.notices).toEqual([]);
    expect(result.items['42:7'].courseName).toBe('新课程名');
    expect(result.items['42:7'].firstSeenAt).toBe(NOW - 10 * HOUR);
  });
});
