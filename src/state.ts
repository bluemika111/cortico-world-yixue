/** 待办快照与提醒去重：纯函数，不碰文件、不碰定时器。 */
import type { DueItem, DueKind } from './client.ts';

export interface StoredItem {
  key: string;
  kind: DueKind;
  classroomId: string;
  courseName: string;
  activityId: string;
  title: string;
  /** 截止时刻，毫秒。 */
  dueAt: number;
  firstSeenAt: number;
  lastSeenAt: number;
  /** 这个截止时刻已经提前提醒过；截止时间变了要重置。 */
  leadNotifiedFor?: number;
  /** 这个截止时刻已经最后提醒过。 */
  finalNotifiedFor?: number;
}

export type NoticeStage = 'new' | 'lead' | 'final';

export interface DueNotice {
  item: DueItem;
  stage: NoticeStage;
}

export interface DiffOptions {
  now: number;
  leadHours: number;
  finalHours: number;
}

export interface DiffResult {
  items: Record<string, StoredItem>;
  notices: DueNotice[];
}

/** 已提交/消失的条目保留三天：既避免重复报「新作业」，也不会让存档无限长。 */
const RETAIN_MS = 3 * 24 * 3600_000;
/** 截止超过一个月的条目从存档里删掉。 */
const EXPIRE_MS = 30 * 24 * 3600_000;

export function diffDueItems(
  previous: Record<string, StoredItem>,
  current: readonly DueItem[],
  options: DiffOptions,
): DiffResult {
  const next: Record<string, StoredItem> = { ...previous };
  const notices: DueNotice[] = [];
  const currentKeys = new Set<string>();
  const leadMs = options.leadHours * 3600_000;
  const finalMs = options.finalHours * 3600_000;

  for (const item of current) {
    // 已提交的不提醒；已截止的也不再提醒，留给保留期慢慢清掉。
    if (item.finished || item.dueAt <= options.now) continue;
    currentKeys.add(item.key);

    const previousItem = previous[item.key];
    const record: StoredItem = previousItem
      ? { ...previousItem }
      : {
          key: item.key,
          kind: item.kind,
          classroomId: item.classroomId,
          courseName: item.courseName,
          activityId: item.activityId,
          title: item.title,
          dueAt: item.dueAt,
          firstSeenAt: options.now,
          lastSeenAt: options.now,
        };

    record.kind = item.kind;
    record.classroomId = item.classroomId;
    record.courseName = item.courseName;
    record.title = item.title;
    record.lastSeenAt = options.now;

    // 老师改了截止时间：按新时间重新提醒。
    if (record.dueAt !== item.dueAt) {
      record.dueAt = item.dueAt;
      record.leadNotifiedFor = undefined;
      record.finalNotifiedFor = undefined;
    }

    const remaining = item.dueAt - options.now;
    if (!previousItem) {
      notices.push({ item, stage: 'new' });
      // 新作业直接落在提醒窗口里时只报一次，别让「新作业」和「临期」刷两条。
      if (remaining <= finalMs) record.finalNotifiedFor = item.dueAt;
      else if (remaining <= leadMs) record.leadNotifiedFor = item.dueAt;
    } else if (remaining <= finalMs) {
      if (record.finalNotifiedFor !== item.dueAt) {
        record.finalNotifiedFor = item.dueAt;
        notices.push({ item, stage: 'final' });
      }
    } else if (remaining <= leadMs && record.leadNotifiedFor !== item.dueAt) {
      record.leadNotifiedFor = item.dueAt;
      notices.push({ item, stage: 'lead' });
    }

    next[item.key] = record;
  }

  for (const [key, record] of Object.entries(next)) {
    if (!currentKeys.has(key)) {
      if (options.now - record.lastSeenAt > RETAIN_MS) delete next[key];
    } else if (options.now - record.dueAt > EXPIRE_MS) {
      delete next[key];
    }
  }

  return { items: next, notices };
}
