/** 交给模型的事件正文与工具回执，只写 World 能确认的事实。 */
import type { DueItem, DueKind } from './client.ts';
import type { NoticeStage } from './state.ts';
import { groupByStage, hasEarlyClass, type EntryOccurrence } from './timetable/model.ts';
import { formatDue, formatRemaining } from './time.ts';

const KIND_LABEL: Record<DueKind, string> = {
  homework: '作业',
  exam: '考试',
  courseware: '课件',
  task: '任务',
};

function describe(item: DueItem, now: number, timezone: string): string {
  const due = formatDue(item.dueAt, timezone);
  const left = formatRemaining(item.dueAt, now);
  const server = item.serverName ? `【${item.serverName}】` : '';
  return `${server}《${item.courseName}》的${KIND_LABEL[item.kind]}「${item.title}」截止 ${due}（还有 ${left}）`;
}

/** 新作业 / 提前提醒 / 最后提醒。 */
export function renderDueNotice(item: DueItem, stage: NoticeStage, now: number, timezone: string): string {
  const head = describe(item, now, timezone);
  const source = item.serverName ?? '雨课堂';
  if (stage === 'new') return `${source}新${KIND_LABEL[item.kind]}：${head}。`;
  if (stage === 'final') return `${source}提醒：${head}，就要截止了。`;
  return `${source}提醒：${head}。`;
}

/** 登录 Cookie 缺失或失效。 */
export function renderSessionProblem(reason: string): string {
  return `登录态（Cookie）用不了（${reason}），作业截止检查已暂停；打开对应面板重新登录一次就能恢复。`;
}

/** `yixue_check` 的回执：按截止时间排好的未提交清单。 */
export function renderCheckSummary(items: readonly DueItem[], now: number, timezone: string): string {
  const open = items
    .filter((item) => !item.finished && item.dueAt > now)
    .sort((a, b) => a.dueAt - b.dueAt);
  if (!open.length) return '雨课堂和学习通里没有带截止时间、尚未完成的作业或考试。';
  const lines = open.slice(0, 15).map((item) => {
    const due = formatDue(item.dueAt, timezone);
    const server = item.serverName ? `【${item.serverName}】` : '';
    return `- ${server}《${item.courseName}》${KIND_LABEL[item.kind]}「${item.title}」，截止 ${due}（还有 ${formatRemaining(item.dueAt, now)}）`;
  });
  const more = open.length > lines.length ? `\n还有 ${open.length - lines.length} 条未列出。` : '';
  return `雨课堂与学习通里未完成、带截止时间的有 ${open.length} 条：\n${lines.join('\n')}${more}`;
}

/** 上课提醒：课表里的一节课快开始了。 */
export function renderClassSoon(item: EntryOccurrence, minutesLeft: number): string {
  const room = item.entry.room ? `，地点 ${item.entry.room}` : '';
  const teacher = item.entry.teacher ? `，老师 ${item.entry.teacher}` : '';
  const when = minutesLeft <= 0 ? '马上开始' : `${minutesLeft} 分钟后开始`;
  return `课表提醒：「${item.entry.course}」${item.start}-${item.end}，${when}${room}${teacher}（${item.date}）。`;
}

/** 下阶段课程预报：上午 / 下午 / 晚上。 */
export function renderStageReport(label: string, items: readonly EntryOccurrence[]): string {
  if (!items.length) return `${label}没有课。`;
  const list = items.map((item) => `「${item.entry.course}」${item.start}`).join('、');
  return `${label}有 ${items.length} 节：${list}。`;
}

/** 明日课程播报：只报有没有早八 + 三个阶段各自的课程名。 */
export function renderTomorrowReport(date: string, items: readonly EntryOccurrence[]): string {
  if (!items.length) return `明天（${date}）没有课，好好休息。`;
  // 先把事实摆出来，判定线一起写，读的人自己也能核。
  const first = items[0] as EntryOccurrence;
  const early = hasEarlyClass(items)
    ? `有早八（第一节 ${first.start} 开始，早于 09:00）`
    : `没有早八（第一节 ${first.start} 开始，不早于 09:00）`;
  const parts = groupByStage(items).map((group) => {
    if (!group.items.length) return `${group.label}没课`;
    const names = group.items.map((item) => `《${item.entry.course}》`).join('、');
    return `${group.label}有 ${names}`;
  });
  return `明天（${date}）${early}：${parts.join('，')}。`;
}

export interface StatusFacts {
  servers: string[];
  pollMinutes: number;
  leadHours: number;
  finalHours: number;
  lastPollAt: number;
  lastError: string | null;
  stored: number;
  upcoming: number;
  now: number;
  timezone: string;
}

/** `yixue_status` 的回执。 */
export function renderStatus(facts: StatusFacts): string {
  const session = facts.servers.length
    ? `已登录：${facts.servers.join('、')}`
    : '还没有登录雨课堂或学习通（打开对应面板登录）';
  const lastPoll = facts.lastPollAt
    ? `上次检查在 ${formatDue(facts.lastPollAt, facts.timezone)}`
    : '还没有检查过';
  const window = `提前提醒 ${facts.leadHours} 小时、最后提醒 ${facts.finalHours} 小时，每 ${facts.pollMinutes} 分钟检查一次`;
  const parts = [
    session,
    lastPoll,
    window,
    `存档里 ${facts.stored} 条待办，其中未截止 ${facts.upcoming} 条`,
  ];
  if (facts.lastError) parts.push(`上次失败：${facts.lastError}`);
  return `${parts.join('；')}。`;
}
