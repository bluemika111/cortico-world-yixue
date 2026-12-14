/**
 * 一起学：定时用登录 Cookie 拉雨课堂与学习通的课程活动，把未完成作业/考试的截止时间写成事件交给她。
 * 这里不判断该不该开口、说什么；只陈述哪门课、哪项作业、什么时候截止、还剩多久。
 * 面板负责登录多个服务器、按课程看动态；登录态由浏览器窗口自动取回。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EventEnvelope, PushOptions, ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import { AccountStore } from './accounts.ts';
import {
  ACTIVITY_PAGE_SIZE,
  YuketangClient,
  YuketangError,
  deadlineOf,
  readCookie,
  type CourseInfo,
  type DueItem,
} from './client.ts';
import { YIXUE_CONFIG_GROUP, type YixueConfigSection } from './config.ts';
import { BrowserLogin, type LoginTarget } from './login.ts';
import { renderCheckSummary, renderClassSoon, renderDueNotice, renderSessionProblem, renderStageReport, renderStatus, renderTomorrowReport } from './model-text.ts';
import { SERVERS, baseUrlOf, findServer, loginUrlOf, type YuketangServer } from './servers.ts';
import { diffDueItems, type DueNotice, type StoredItem } from './state.ts';
import { formatDue, toEpochMs } from './time.ts';
import { ChaoxingClient, ChaoxingError, type ChaoxingCourse, type ChaoxingUser } from './chaoxing/client.ts';
import {
  STAGE_LABEL,
  groupByStage,
  hasEarlyClass,
  occurrencesInWeek,
  occurrencesOnDate,
  parseDate,
  upcoming,
  weekOf,
  weekStartDate,
  type EntryOccurrence,
  type PeriodSlot,
  type StageKey,
  type Timetable,
  type TimetableException,
} from './timetable/model.ts';
import { TimetableStore } from './timetable/store.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));

/** 打包后 `import.meta.url` 指向产物，模板要回到包目录里找。 */
function resolveEnvPromptPath(packageDir?: string): string {
  if (existsSync(ENV_PROMPT_FILE)) return ENV_PROMPT_FILE;
  if (packageDir) {
    const candidate = join(packageDir, 'src', 'ENV_PROMPT.md');
    if (existsSync(candidate)) return candidate;
  }
  return ENV_PROMPT_FILE;
}

const STATE_FILE = 'yixue-state.json';
/** 改名前叫 yuketang-state.json；第一次启动时把旧存档迁过来，免得把老作业当新作业重报一遍。 */
const LEGACY_STATE_FILE = 'yuketang-state.json';
const COOKIE_SECRET = 'YUKETANG_COOKIE';
/** 定时自检间隔；真正多久拉一次由 `pollMinutes` 决定。 */
const TICK_MS = 30_000;
/** 挂载后先等一小会儿再查，避免和应用启动抢资源。 */
const FIRST_POLL_MS = 3_000;
/** 同一种登录问题的提醒最多 12 小时一次。 */
const SESSION_NOTICE_MS = 12 * 3600_000;
const COURSE_CACHE_MS = 60_000;

export const PANEL_YUKETANG = 'yuketang';
export const PANEL_CHAOXING = 'chaoxing';
export const PANEL_TIMETABLE = 'timetable';
export const PANEL_REMINDERS = 'reminders';

/** 学习通的登录窗口与 Cookie 收集目标。 */
const CHAOXING_TARGET: LoginTarget = {
  key: 'chaoxing',
  url: 'https://i.chaoxing.com/base',
  cookieDomains: ['chaoxing.com'],
  sessionCookie: '_uid',
  label: '学习通',
  hint: '请登录学习通（手机号/账号密码，或用学习通 App 扫码）；登录成功后会自动保存。',
};

/** 全部工具的声明；定义里的 describe 与 `tools()` 都取它。 */
export const YIXUE_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'yixue_check',
    description:
      'Pull the student\'s Rain Classroom courses and activities now, and list unfinished homework and exams that carry a deadline, soonest first. Read-only; the same check also advances the reminders.',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'yixue_status',
    description:
      'Report which Rain Classroom servers are logged in, when the last check ran, the reminder windows, and the last failure. Read-only.',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'yixue_set_session',
    description:
      'Save an operator-supplied Rain Classroom web session cookie (the whole Cookie header value from a logged-in browser) for the Changjiang server. Prefer the panel\'s login window; call this only when the operator hands over a cookie directly.',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cookie: {
          type: 'string',
          description: 'The complete Cookie header value copied from a logged-in changjiang.yuketang.cn request.',
        },
      },
      required: ['cookie'],
    },
  },
  {
    name: 'yixue_timetable',
    description:
      'Read the imported class timetable: what classes are on today, tomorrow, this week or a given week, with time, room and teacher. Read-only.',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        when: {
          type: 'string',
          enum: ['today', 'tomorrow', 'week', 'next'],
          description: 'Which slice to read. Defaults to today.',
        },
        week: {
          type: 'number',
          description: 'With when=week, read this exact week number instead of the current one.',
        },
      },
    },
  },
];

interface WorldState {
  version: 1;
  items: Record<string, StoredItem>;
  lastPollAt: number;
  lastError: string | null;
  /** 每个服务器最近一次提醒登录问题的时间，用来压住重复提醒。 */
  sessionNotified: Record<string, number>;
  /** 已经提醒过的课：`<entryId>@<date>` → 提醒时刻。 */
  classNotified: Record<string, number>;
  /** 阶段预报去重：`<date>:<stage>` → 时刻。 */
  stageReported: Record<string, number>;
  /** 明日播报最近一次的日期（YYYY-MM-DD）。 */
  tomorrowReported?: string;
}

export interface YixueWorldOptions {
  cfg: YixueConfigSection;
  timezone: string;
  /** 存档、账号与登录窗口 profile 写在它下面。 */
  dataDir: string;
  /** 扩展包目录；打包后用来回找 `src/ENV_PROMPT.md`。 */
  packageDir?: string;
  /** 按名字读部署密钥，见 `YUKETANG_COOKIE`。 */
  secret?: (name: string) => string;
  storeSecret?: (name: string, value: string) => void;
  /** 测试注入。 */
  now?: () => number;
  fetchImpl?: typeof fetch;
  log?: { warn(message: string, meta?: Record<string, unknown>): void };
}

interface FeedRow {
  id: string;
  title: string;
  sub: string;
  timeText: string;
  group: string;
  tag: string;
  color: string;
  deadlineText: string | null;
}

interface PanelServer {
  key: string;
  name: string;
  host: string;
  color: string;
  generic: boolean;
  logged: boolean;
  savedAt: number | null;
}

interface PanelOverview {
  servers: PanelServer[];
  loggedCount: number;
  lastPollAt: number;
  lastError: string | null;
  pollMinutes: number;
  leadHours: number;
  finalHours: number;
  timezone: string;
}

const GROUP_META: Record<string, { tag: string; color: string }> = {
  class: { tag: '课堂', color: '#2F7CF6' },
  online: { tag: '学习', color: '#30C48D' },
  exam: { tag: '试卷', color: '#8B5CF6' },
  notice: { tag: '公告', color: '#F5A524' },
  discussion: { tag: '讨论', color: '#E5484D' },
  other: { tag: '动态', color: '#6B7280' },
};

const CLASS_TYPES = new Set([3, 14, 16]);
const ONLINE_TYPES = new Set([2, 15, 19]);
const EXAM_TYPES = new Set([5, 20]);
const NOTICE_TYPES = new Set([6, 9]);
const DISCUSSION_TYPES = new Set([4, 18]);

function groupOf(type: number): string {
  if (CLASS_TYPES.has(type)) return 'class';
  if (EXAM_TYPES.has(type)) return 'exam';
  if (ONLINE_TYPES.has(type)) return 'online';
  if (NOTICE_TYPES.has(type)) return 'notice';
  if (DISCUSSION_TYPES.has(type)) return 'discussion';
  return 'other';
}

export class YixueWorld implements World {
  readonly id = 'yixue';

  private host: WorldHost | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private checking = false;
  private loaded = false;
  private state: WorldState = { version: 1, items: {}, lastPollAt: 0, lastError: null, sessionNotified: {}, classNotified: {}, stageReported: {} };
  private readonly clock: () => number;
  private log: { warn(message: string, meta?: Record<string, unknown>): void };
  private readonly accounts: AccountStore;
  private readonly chaoxingAccounts: AccountStore;
  private readonly timetable: TimetableStore;
  private readonly login: BrowserLogin;
  private readonly courseCache = new Map<string, { at: number; courses: CourseInfo[] }>();
  private chaoxingCache: { at: number; courses: ChaoxingCourse[]; user: ChaoxingUser | null } | null = null;

  constructor(private readonly opts: YixueWorldOptions) {
    this.clock = opts.now ?? Date.now;
    this.log = opts.log ?? { warn: () => {} };
    this.accounts = new AccountStore(opts.dataDir, { warn: (message, meta) => this.log.warn(message, meta) });
    this.chaoxingAccounts = new AccountStore(opts.dataDir, { warn: (message, meta) => this.log.warn(message, meta) }, 'chaoxing-account.json');
    this.timetable = new TimetableStore(opts.dataDir, { warn: (message, meta) => this.log.warn(message, meta) });
    this.login = new BrowserLogin({
      dataDir: opts.dataDir,
      onCookie: (key, cookie) => {
        if (key === CHAOXING_TARGET.key) this.chaoxingAccounts.set('default', cookie);
        else this.accounts.set(key, cookie);
      },
      log: { warn: (message, meta) => this.log.warn(message, meta) },
    });
  }

  envPromptVars(): Record<string, string> {
    return {};
  }

  tools(): ToolDef[] {
    return [
      {
        ...YIXUE_TOOL_DECLS[0],
        handler: async () => {
          const result = await this.runCheck();
          if (result.error) return `检查失败：${result.error}`;
          return renderCheckSummary(result.items, this.now(), this.opts.timezone);
        },
      },
      {
        ...YIXUE_TOOL_DECLS[1],
        handler: async () => this.renderStatus(),
      },
      {
        ...YIXUE_TOOL_DECLS[2],
        handler: async (args) => this.saveSession(args.cookie),
      },
      {
        ...YIXUE_TOOL_DECLS[3],
        handler: async (args) => this.renderTimetable(String(args.when ?? 'today'), args.week),
      },
    ];
  }

  webUi(_language?: string): WorldWebUiDecl {
    return {
      panels: [
        {
          id: PANEL_TIMETABLE,
          title: '课表',
          description: '导入课表（教务导出、WakeUp 模板或日历文件），按周看课，上课前提醒。',
        },
        {
          id: PANEL_REMINDERS,
          title: '提醒设置',
          description: '集中调作业、上课、阶段与明日播报的提醒开关与时间。',
        },
        {
          id: PANEL_YUKETANG,
          title: '雨课堂',
          description: '登录各雨课堂服务器、按课程查看动态；截止提醒由事件递给她。',
        },
        {
          id: PANEL_CHAOXING,
          title: '学习通',
          description: '登录学习通、查看已选课程与作业/考试截止；提醒由事件递给她。',
        },
      ],
      invoke: (panel, method, args) => this.invokePanel(panel, method, args),
      config: [YIXUE_CONFIG_GROUP],
      promptDocs: [
        {
          key: 'worlds.yixue.envPrompt',
          title: '一起学 · 环境提示词',
          description: '说明这些事件是什么、什么时候来。',
          path: resolveEnvPromptPath(this.opts.packageDir),
          role: 'envPrompt',
          vars: [],
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    this.log = host.log;
    this.running = true;
    this.loadState();
    this.ensureLegacyImported();
    this.schedule(FIRST_POLL_MS);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.login.stopAll();
    this.host = null;
  }

  private schedule(delay: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      void this.tickClasses()
        .catch(() => {})
        .then(() => this.poll())
        .catch(() => {})
        .finally(() => this.schedule(TICK_MS));
    }, delay);
    this.timer.unref?.();
  }

  /**
   * 上课提醒：每 30 秒看一眼课表，把「快开始了且还没提醒过」的课递出去。
   * 跟作业检查解耦——没登录雨课堂也能用课表。
   */
  private async tickClasses(): Promise<void> {
    if (!this.running || !this.host) return;
    const minutes = this.classRemindMinutes();
    if (minutes <= 0) return;
    const timetable = this.timetable.get();
    if (!timetable) return;
    const now = this.now();
    const week = weekOf(now, timetable.termStartDate);
    if (week == null || week < 1) return;
    const windowMs = minutes * 60_000;
    let changed = false;
    for (const item of occurrencesInWeek(timetable, week)) {
      const left = item.startAt - now;
      if (left <= 0 || left > windowMs) continue;
      const key = `${item.entry.id}@${item.date}`;
      if (this.state.classNotified[key]) continue;
      this.state.classNotified[key] = now;
      changed = true;
      const text = renderClassSoon(item, Math.round(left / 60_000));
      const trigger: PushOptions['trigger'] = this.opts.cfg.wakeOnClass === true ? 'flush' : 'piggyback';
      await this.push('yixue.class_soon', text, trigger, `class:${key}`);
    }
    // 只留最近两天的记录，别越攒越长。
    for (const [key, at] of Object.entries(this.state.classNotified)) {
      if (now - at > 2 * 86_400_000) {
        delete this.state.classNotified[key];
        changed = true;
      }
    }
    if (changed) this.saveState();
  }

  /**
   * 阶段预报与明日播报：跟上课提醒共用 30 秒一跳。
   * 两种都用「日期 + 类型」去重，保证一天只响一次。
   */
  private async tickReports(): Promise<void> {
    if (!this.running || !this.host) return;
    const timetable = this.timetable.get();
    if (!timetable) return;
    const now = this.now();
    const today = formatToday(now);

    // ── 下阶段课程预报 ──
    if (this.opts.cfg.stageReport === true) {
      const todayItems = occurrencesInWeek(timetable, weekOf(now, timetable.termStartDate) ?? 0).filter(
        (item) => item.date === today,
      );
      const stage = this.nextStage(todayItems, now, this.opts.cfg.stageMode === 'fixed', this.stageFixedTime());
      if (stage && this.state.stageReported[`${today}:${stage.stage}`] == null) {
        this.state.stageReported[`${today}:${stage.stage}`] = now;
        this.saveState();
        const text = renderStageReport(stage.label, stage.items);
        await this.push('yixue.stage_report', text, this.opts.cfg.wakeOnClass === true ? 'flush' : 'piggyback', `stage:${today}:${stage.stage}`);
      }
    }

    // ── 明日课程播报 ──
    if (this.opts.cfg.tomorrowReport === true) {
      const at = this.tomorrowTime();
      const nowClock = clockOf(new Date(now).toTimeString().slice(0, 5)) ?? '00:00';
      if (nowClock >= at && this.state.tomorrowReported !== today) {
        const tomorrowMs = now + 86_400_000;
        const tomorrowWeek = weekOf(tomorrowMs, timetable.termStartDate) ?? 0;
        const items = occurrencesInWeek(timetable, tomorrowWeek).filter((item) => item.date === formatToday(tomorrowMs));
        this.state.tomorrowReported = today;
        this.saveState();
        const text = renderTomorrowReport(formatToday(tomorrowMs), items);
        await this.push('yixue.tomorrow_report', text, 'piggyback', `tomorrow:${today}`);
      }
    }
  }

  /** 该报哪个阶段：after=刚下课那一段的下一段；fixed=时间到了报当前之后的下一段。 */
  private nextStage(
    todayItems: readonly EntryOccurrence[],
    now: number,
    fixed: boolean,
    fixedTime: string,
  ): { stage: StageKey; label: string; items: EntryOccurrence[] } | null {
    const groups = groupByStage(todayItems);
    if (fixed) {
      if ((clockOf(new Date(now).toTimeString().slice(0, 5)) ?? '00:00') < fixedTime) return null;
      const upcomingGroup = groups.find((group) => group.items.some((item) => item.startAt > now));
      return upcomingGroup ? { stage: upcomingGroup.stage, label: upcomingGroup.label, items: upcomingGroup.items } : null;
    }
    // after：找刚结束的那一段（30 分钟内下课），报它的下一段。
    const justEnded = groups.find(
      (group) => group.items.length > 0 && group.items.every((item) => item.endAt <= now) &&
        now - Math.max(...group.items.map((item) => item.endAt)) < 30 * 60_000,
    );
    if (!justEnded) return null;
    const order: StageKey[] = ['morning', 'afternoon', 'evening'];
    const nextKey = order[order.indexOf(justEnded.stage) + 1];
    if (!nextKey) return null;
    const nextGroup = groups.find((group) => group.stage === nextKey);
    return nextGroup ? { stage: nextGroup.stage, label: nextGroup.label, items: nextGroup.items } : null;
  }

  private async poll(): Promise<void> {
    if (!this.running || !this.host || this.checking) return;
    if (this.opts.cfg.enabled !== true) return;
    const now = this.now();
    if (this.state.lastPollAt && now - this.state.lastPollAt < this.pollMinutes() * 60_000) return;
    if (!this.sessions().length && !this.chaoxingAccounts.get('default')?.cookie) {
      await this.notifySession('all', '还没有登录雨课堂或学习通');
      return;
    }
    this.checking = true;
    try {
      await this.runCheck();
    } finally {
      this.checking = false;
    }
  }

  /** 拉全部已登录服务器的活动、推进提醒去重、落盘。工具与定时都走这里。 */
  async runCheck(): Promise<{ items: DueItem[]; error?: string }> {
    this.loadState();
    const sessions = this.sessions();
    const chaoxing = this.chaoxingAccounts.get('default');
    if (!sessions.length && !chaoxing?.cookie) {
      await this.notifySession('all', '还没有登录雨课堂或学习通');
      return { items: [], error: '还没有登录雨课堂或学习通。' };
    }

    const now = this.now();
    const collected: DueItem[] = [];
    const failures: string[] = [];
    for (const { server, cookie } of sessions) {
      try {
        const client = this.clientFor(server, cookie);
        const items = await client.collectDueItems({
          includeCourseware: this.opts.cfg.includeCourseware === true,
          maxPages: this.maxPages(),
          now,
        });
        for (const item of items) {
          collected.push({
            ...item,
            key: `${server.key}:${item.key}`,
            serverKey: server.key,
            serverName: server.name,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${server.name}：${message}`);
        if (error instanceof YuketangError && error.kind === 'session') {
          await this.notifySession(server.key, `${server.name}：${message}`);
        }
      }
    }

    if (chaoxing?.cookie) {
      try {
        const client = new ChaoxingClient({
          cookie: chaoxing.cookie,
          timeoutMs: this.timeoutMs(),
          maxPages: this.maxPages(),
          fetchImpl: this.opts.fetchImpl,
        });
        const items = await client.collectDueItems({ concurrency: 2 });
        for (const item of items) {
          collected.push({
            key: `chaoxing:${item.key}`,
            kind: item.kind,
            classroomId: item.classId,
            courseName: item.courseName,
            activityId: item.key,
            title: item.title,
            dueAt: item.dueAt,
            finished: item.finished,
            serverKey: 'chaoxing',
            serverName: '学习通',
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`学习通：${message}`);
        if (error instanceof ChaoxingError && error.kind === 'session') {
          await this.notifySession('chaoxing', `学习通：${message}`);
        }
      }
    }

    const leadHours = this.leadHours();
    const finalHours = Math.min(this.finalHours(), leadHours);
    const diff = diffDueItems(this.state.items, collected, { now, leadHours, finalHours });
    this.state.items = diff.items;
    for (const notice of diff.notices) await this.pushNotice(notice);

    this.state.lastPollAt = now;
    this.state.lastError = failures.length ? failures.join('；') : null;
    this.saveState();
    if (!collected.length && failures.length) return { items: [], error: this.state.lastError ?? '' };
    return { items: collected };
  }

  private clientFor(server: YuketangServer, cookie: string): YuketangClient {
    return new YuketangClient({
      cookie,
      baseUrl: baseUrlOf(server),
      timeoutMs: this.timeoutMs(),
      fetchImpl: this.opts.fetchImpl,
    });
  }

  /** 旧版把 Cookie 写在部署 `.env` 里；导入一次后就只认账号文件。 */
  private ensureLegacyImported(): void {
    if (this.accounts.legacyAlreadyImported()) return;
    this.accounts.importLegacyCookie(this.opts.secret?.(COOKIE_SECRET) ?? '');
  }

  private sessions(): Array<{ server: YuketangServer; cookie: string }> {
    this.ensureLegacyImported();
    const stored = this.accounts.list();
    const out: Array<{ server: YuketangServer; cookie: string }> = [];
    for (const server of SERVERS) {
      const cookie = stored[server.key]?.cookie?.trim();
      if (cookie) out.push({ server, cookie });
    }
    return out;
  }

  private sessionFor(key: string): { server: YuketangServer; cookie: string } | null {
    return this.sessions().find((entry) => entry.server.key === key) ?? null;
  }

  private async pushNotice(notice: DueNotice): Promise<void> {
    const type = notice.stage === 'new' ? 'yixue.new_item' : 'yixue.due_soon';
    const trigger: PushOptions['trigger'] =
      notice.stage === 'new'
        ? this.opts.cfg.wakeOnNewItem === true ? 'flush' : 'debounce'
        : this.opts.cfg.wakeOnDueSoon === true ? 'flush' : 'piggyback';
    await this.push(type, renderDueNotice(notice.item, notice.stage, this.now(), this.opts.timezone), trigger, notice.item.key);
  }

  private async notifySession(scope: string, reason: string): Promise<void> {
    const now = this.now();
    const last = this.state.sessionNotified[scope] ?? 0;
    if (now - last < SESSION_NOTICE_MS) return;
    this.state.sessionNotified[scope] = now;
    this.saveState();
    await this.push('yixue.session_expired', renderSessionProblem(reason), 'flush', `session:${scope}`);
  }

  private async push(
    type: string,
    text: string,
    trigger: PushOptions['trigger'],
    senderKey: string,
  ): Promise<EventEnvelope | null> {
    const host = this.host;
    if (!host) return null;
    try {
      return await host.pushEvent(
        { type, ts: nowIso(this.opts.timezone), source: this.id, origin: 'internal', senderKey, text },
        { trigger },
      );
    } catch (error) {
      this.log.warn('一起学事件投递失败', { error: String(error) });
      return null;
    }
  }

  private saveSession(value: unknown): string {
    const cookie = typeof value === 'string' ? value.trim() : '';
    if (!cookie) return '没有收到 Cookie，未保存。';
    if (!/sessionid=/i.test(cookie)) {
      return '这段内容不像网页端的登录 Cookie（缺 sessionid），未保存。可以用「雨课堂」面板里的登录窗口。';
    }
    this.accounts.set('changjiang', cookie);
    return '已保存长江雨课堂的登录 Cookie，下一轮检查会用它。';
  }

  private renderStatus(): string {
    const now = this.now();
    const stored = Object.values(this.state.items);
    const logged = this.sessions().map((entry) => entry.server.name);
    if (this.chaoxingAccounts.get('default')?.cookie) logged.push('学习通');
    return renderStatus({
      servers: logged,
      pollMinutes: this.pollMinutes(),
      leadHours: this.leadHours(),
      finalHours: Math.min(this.finalHours(), this.leadHours()),
      lastPollAt: this.state.lastPollAt,
      lastError: this.state.lastError,
      stored: stored.length,
      upcoming: stored.filter((item) => item.dueAt > now).length,
      now,
      timezone: this.opts.timezone,
    });
  }

  // ── 面板数据面 ──────────────────────────────────────────────────────

  private async invokePanel(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (panel === PANEL_REMINDERS) return this.invokeRemindersPanel(method);
    if (panel === PANEL_TIMETABLE) return this.invokeTimetablePanel(method, args);
    if (panel === PANEL_CHAOXING) return this.invokeChaoxingPanel(method, args);
    if (panel !== PANEL_YUKETANG) throw new Error(`未知面板：${panel}`);
    switch (method) {
      case 'overview':
        return this.panelOverview();
      case 'login': {
        const server = findServer(String(args[0] ?? ''));
        if (!server) throw new Error('未知服务器');
        return this.login.start({
          key: server.key,
          url: loginUrlOf(server),
          cookieDomains: ['yuketang.cn'],
          sessionCookie: 'sessionid',
          label: server.name,
        });
      }
      case 'loginStatus':
        return this.login.status(String(args[0] ?? ''));
      case 'logout': {
        const key = String(args[0] ?? '');
        this.login.clearProfile(key);
        this.accounts.remove(key);
        this.courseCache.delete(key);
        this.dropItemsFor(key);
        // 冷却也清掉：重新登录后如果真是账号失效，能立刻提醒。
        if (this.state.sessionNotified[key] !== undefined) {
          delete this.state.sessionNotified[key];
          this.saveState();
        }
        return { ok: true };
      }
      case 'setCookie': {
        const key = String(args[0] ?? '');
        const cookie = String(args[1] ?? '');
        if (!findServer(key)) throw new Error('未知服务器');
        if (!/sessionid=/i.test(cookie)) throw new Error('Cookie 里没有 sessionid');
        this.accounts.set(key, cookie);
        return { ok: true };
      }
      case 'courses':
        return this.panelCourses(String(args[0] ?? ''));
      case 'detail':
        return this.panelDetail(String(args[0] ?? ''), String(args[1] ?? ''), String(args[2] ?? 'all'));
      case 'check': {
        const result = await this.runCheck();
        return { ok: !result.error, error: result.error ?? null, overview: this.panelOverview() };
      }
      default:
        throw new Error(`未知方法：${method}`);
    }
  }

  private panelOverview(): PanelOverview {
    this.ensureLegacyImported();
    const stored = this.accounts.list();
    const servers: PanelServer[] = SERVERS.map((server) => {
      const record = stored[server.key];
      return {
        key: server.key,
        name: server.name,
        host: server.host,
        color: server.color,
        generic: server.generic,
        logged: Boolean(record?.cookie),
        savedAt: record?.savedAt ?? null,
      };
    });
    return {
      servers,
      loggedCount: servers.filter((server) => server.logged).length,
      lastPollAt: this.state.lastPollAt,
      lastError: this.state.lastError,
      pollMinutes: this.pollMinutes(),
      leadHours: this.leadHours(),
      finalHours: Math.min(this.finalHours(), this.leadHours()),
      timezone: this.opts.timezone,
    };
  }

  // ── 课表面板 ─────────────────────────────────────────────────────────

  /** 「提醒设置」页签读当前生效配置；写由面板走框架的配置面。 */
  private invokeRemindersPanel(method: string): unknown {
    if (method !== 'get') throw new Error(`未知方法：${method}`);
    const cfg = this.opts.cfg;
    return {
      leadHours: this.leadHours(),
      finalHours: Math.min(this.finalHours(), this.leadHours()),
      wakeOnDueSoon: cfg.wakeOnDueSoon === true,
      wakeOnNewItem: cfg.wakeOnNewItem === true,
      classRemindMinutes: this.classRemindMinutes(),
      wakeOnClass: cfg.wakeOnClass === true,
      stageReport: cfg.stageReport !== false,
      stageMode: cfg.stageMode === 'fixed' ? 'fixed' : 'after',
      stageFixedTime: this.stageFixedTime(),
      tomorrowReport: cfg.tomorrowReport !== false,
      tomorrowTime: this.tomorrowTime(),
    };
  }
  private async invokeTimetablePanel(method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'overview':
        return this.timetableOverview();
      case 'import':
        return this.importTimetable(args[0]);
      case 'clear':
        this.timetable.clear();
        return this.timetableOverview();
      case 'settings':
        return this.updateTimetableSettings(args[0]);
      case 'adjust':
        return this.adjustTimetable(args[0]);
      case 'undoAdjust':
        return this.undoAdjust(String(args[0] ?? ''));
      case 'day':
        return this.timetableDay(String(args[0] ?? ''));
      default:
        throw new Error(`未知方法：${method}`);
    }
  }

  /** 临时调整：停课 / 改时间地点 / 临时加课。只影响指定那一天。 */
  private adjustTimetable(raw: unknown): { ok: boolean; error?: string; overview?: unknown; day?: unknown } {
    const timetable = this.timetable.get();
    if (!timetable) return { ok: false, error: '还没有课表。' };
    const input = (raw ?? {}) as Record<string, unknown>;
    const date = typeof input.date === 'string' ? input.date : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: '日期不对。' };
    const kind = input.kind;
    if (kind !== 'cancel' && kind !== 'override' && kind !== 'add') return { ok: false, error: '未知的调整类型。' };

    const exception: TimetableException = {
      id: `x${this.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      date,
      kind,
      ...(typeof input.entryId === 'string' && input.entryId ? { entryId: input.entryId } : {}),
      ...(typeof input.course === 'string' && input.course.trim() ? { course: input.course.trim() } : {}),
      ...(typeof input.room === 'string' && input.room.trim() ? { room: input.room.trim() } : {}),
      ...(typeof input.teacher === 'string' && input.teacher.trim() ? { teacher: input.teacher.trim() } : {}),
      ...(clockOf(input.start) ? { start: clockOf(input.start) as string } : {}),
      ...(clockOf(input.end) ? { end: clockOf(input.end) as string } : {}),
      ...(typeof input.note === 'string' && input.note.trim() ? { note: input.note.trim() } : {}),
    };
    if ((kind === 'cancel' || kind === 'override') && !exception.entryId) {
      return { ok: false, error: '没指定要调整哪节课。' };
    }
    if (kind === 'add' && !exception.course) return { ok: false, error: '临时加的课要有课程名。' };
    if (kind === 'override' && !exception.start && !exception.end && !exception.room) {
      return { ok: false, error: '改时间地点至少填一样。' };
    }

    const next: Timetable = {
      ...timetable,
      exceptions: [...(timetable.exceptions ?? []), exception],
    };
    this.timetable.save(next);
    return { ok: true, overview: this.timetableOverview(), day: this.timetableDay(date) };
  }

  private undoAdjust(id: string): { ok: boolean; error?: string; overview?: unknown } {
    const timetable = this.timetable.get();
    if (!timetable) return { ok: false, error: '还没有课表。' };
    const exceptions = (timetable.exceptions ?? []).filter((entry) => entry.id !== id);
    this.timetable.save({ ...timetable, exceptions });
    return { ok: true, overview: this.timetableOverview() };
  }

  /** 某一天的课（已套用临时调整）+ 那天挂着哪些调整。 */
  private timetableDay(date: string): {
    date: string;
    items: Array<{ id: string; course: string; start: string; end: string; room?: string; teacher?: string }>;
    exceptions: TimetableException[];
  } {
    const timetable = this.timetable.get();
    if (!timetable || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { date, items: [], exceptions: [] };
    const dateMs = parseDate(date) ?? this.now();
    const items = occurrencesOnDate(timetable, dateMs, this.now()).map((item) => ({
      id: item.entry.id,
      course: item.entry.course,
      start: item.start,
      end: item.end,
      ...(item.entry.room ? { room: item.entry.room } : {}),
      ...(item.entry.teacher ? { teacher: item.entry.teacher } : {}),
    }));
    return { date, items, exceptions: (timetable.exceptions ?? []).filter((entry) => entry.date === date) };
  }

  /** 面板打开时拿的那一份：整张表 + 本周 + 接下来几节课。 */
  private timetableOverview(): {
    timetable: Timetable | null;
    currentWeek: number | null;
    today: EntryOccurrence[];
    upcoming: EntryOccurrence[];
    todayDate: string;
    remindMinutes: number;
  } {
    const timetable = this.timetable.get();
    const now = this.now();
    if (!timetable) {
      return {
        timetable: null,
        currentWeek: null,
        today: [],
        upcoming: [],
        todayDate: formatToday(now),
        remindMinutes: this.classRemindMinutes(),
      };
    }
    const currentWeek = weekOf(now, timetable.termStartDate);
    const weekItems = currentWeek == null ? [] : occurrencesInWeek(timetable, currentWeek);
    const todayDate = formatToday(now);
    return {
      timetable,
      currentWeek,
      today: weekItems.filter((item) => item.date === todayDate),
      upcoming: upcoming(timetable, now, 5),
      todayDate,
      remindMinutes: this.classRemindMinutes(),
    };
  }

  /** 面板解析完把整份草稿送过来；这里是唯一的落盘口。 */
  private importTimetable(raw: unknown): { ok: boolean; error?: string; overview?: unknown } {
    const draft = asDraft(raw);
    if (!draft) return { ok: false, error: '收到的东西不像课表：缺学期开始日期或课程列表。' };
    const timetable: Timetable = { ...draft, importedAt: this.now() };
    this.timetable.save(timetable);
    // 换表后旧的提醒记录就没意义了。
    if (Object.keys(this.state.classNotified).length) {
      this.state.classNotified = {};
      this.saveState();
    }
    return { ok: true, overview: this.timetableOverview() };
  }

  private updateTimetableSettings(raw: unknown): { ok: boolean; error?: string; overview?: unknown } {
    const current = this.timetable.get();
    if (!current) return { ok: false, error: '还没有课表。' };
    const patch = (raw ?? {}) as Record<string, unknown>;
    const next: Timetable = { ...current };
    if (typeof patch.termStartDate === 'string' && /^\d{4}-\d{1,2}-\d{1,2}$/.test(patch.termStartDate)) {
      next.termStartDate = patch.termStartDate;
    }
    if (Number.isFinite(Number(patch.maxWeek)) && Number(patch.maxWeek) > 0) {
      next.maxWeek = Math.min(60, Math.round(Number(patch.maxWeek)));
    }
    if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim();
    if (Array.isArray(patch.periods) && patch.periods.length) {
      next.periods = patch.periods
        .map((slot, index) => {
          const record = (slot ?? {}) as Record<string, unknown>;
          const index0 = Number(record.index);
          return {
            index: Number.isFinite(index0) && index0 > 0 ? Math.round(index0) : index + 1,
            start: clockText(record.start) ?? '08:00',
            end: clockText(record.end) ?? '08:45',
          } satisfies PeriodSlot;
        })
        .sort((a, b) => a.index - b.index);
      next.periodsOrigin = 'user';
    }
    this.timetable.save(next);
    this.state.classNotified = {};
    this.saveState();
    return { ok: true, overview: this.timetableOverview() };
  }

  /** `yixue_timetable` 的回执。 */
  private renderTimetable(when: string, weekArg: unknown): string {
    const timetable = this.timetable.get();
    if (!timetable) return '还没有导入课表。可以在「课表」面板里导入教务导出的表格、WakeUp 的 CSV 或日历文件。';
    const now = this.now();
    const currentWeek = weekOf(now, timetable.termStartDate);
    if (currentWeek == null) return '课表的学期开始日期填得不对，先在面板里改一下。';

    const describe = (item: EntryOccurrence): string => {
      const room = item.entry.room ? `（${item.entry.room}）` : '';
      return `- ${item.start}-${item.end} ${item.entry.course}${room}`;
    };

    if (when === 'week' || when === 'next') {
      const week = when === 'next'
        ? currentWeek + 1
        : Number.isFinite(Number(weekArg)) && Number(weekArg) > 0
          ? Math.round(Number(weekArg))
          : currentWeek;
      const items = occurrencesInWeek(timetable, week);
      if (!items.length) return `第 ${week} 周按课表没有课。`;
      const byDay = new Map<number, EntryOccurrence[]>();
      for (const item of items) {
        const list = byDay.get(item.day) ?? [];
        list.push(item);
        byDay.set(item.day, list);
      }
      const lines = [...byDay.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([day, list]) => `${WEEKDAY_LABEL[day - 1] ?? `周${day}`}：\n${list.map(describe).join('\n')}`);
      return `第 ${week} 周（共 ${items.length} 节）：\n${lines.join('\n')}`;
    }

    // 周日问「明天」就是下一周的周一了，所以要按目标日期自己算周次，不能沿用今天那周。
    const targetMs = when === 'tomorrow' ? now + 86_400_000 : now;
    const targetDate = formatToday(targetMs);
    const label = when === 'tomorrow' ? '明天' : '今天';
    const targetWeek = weekOf(targetMs, timetable.termStartDate);
    if (targetWeek == null) return `${label}（${targetDate}）算不出是第几周，先检查课表的学期开始日。`;
    const items = occurrencesInWeek(timetable, targetWeek).filter((item) => item.date === targetDate);
    if (!items.length) return `${label}（${targetDate}，第 ${targetWeek} 周）按课表没有课。`;
    return `${label}（${targetDate}，第 ${targetWeek} 周）有 ${items.length} 节：\n${items.map(describe).join('\n')}`;
  }

  // ── 学习通面板 ───────────────────────────────────────────────────────

  private async invokeChaoxingPanel(method: string, _args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'overview':
        return this.chaoxingOverview();
      case 'login':
        return this.login.start(CHAOXING_TARGET);
      case 'loginStatus':
        return this.login.status(CHAOXING_TARGET.key);
      case 'logout':
        this.login.clearProfile(CHAOXING_TARGET.key);
        this.chaoxingAccounts.remove('default');
        this.chaoxingCache = null;
        return { ok: true };
      case 'courses':
        return this.panelChaoxingCourses();
      case 'detail':
        return this.panelChaoxingDetail(String(_args[0] ?? ''), String(_args[1] ?? ''));
      default:
        throw new Error(`未知方法：${method}`);
    }
  }

  private chaoxingOverview(): { logged: boolean; savedAt: number | null; user: ChaoxingUser | null } {
    const record = this.chaoxingAccounts.get('default');
    return {
      logged: Boolean(record?.cookie),
      savedAt: record?.savedAt ?? null,
      user: this.chaoxingCache?.user ?? null,
    };
  }

  private async panelChaoxingCourses(): Promise<{
    courses: ChaoxingCourse[];
    user: ChaoxingUser | null;
    fetchedAt: number;
    error?: string;
  }> {
    const record = this.chaoxingAccounts.get('default');
    if (!record?.cookie) {
      return { courses: [], user: null, fetchedAt: this.now(), error: '还没有登录学习通。' };
    }
    if (this.chaoxingCache && this.now() - this.chaoxingCache.at < COURSE_CACHE_MS) {
      return { courses: this.chaoxingCache.courses, user: this.chaoxingCache.user, fetchedAt: this.chaoxingCache.at };
    }
    try {
      const client = new ChaoxingClient({ cookie: record.cookie, timeoutMs: this.timeoutMs() });
      const [user, courses] = await Promise.all([client.getUser(), client.listCourses()]);
      this.chaoxingCache = { at: this.now(), courses, user };
      return { courses, user, fetchedAt: this.now() };
    } catch (error) {
      return {
        courses: [],
        user: this.chaoxingCache?.user ?? null,
        fetchedAt: this.now(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async panelChaoxingDetail(courseId: string, classId: string): Promise<{ rows: FeedRow[]; error?: string }> {
    const record = this.chaoxingAccounts.get('default');
    if (!record?.cookie) return { rows: [], error: '还没有登录学习通。' };
    const client = new ChaoxingClient({ cookie: record.cookie, timeoutMs: this.timeoutMs(), maxPages: this.maxPages(), fetchImpl: this.opts.fetchImpl });
    try {
      const cached = this.chaoxingCache;
      const courses = cached?.courses ?? (await client.listCourses());
      if (!cached) this.chaoxingCache = { at: this.now(), courses, user: null };
      const course = courses.find((entry) => entry.courseId === courseId && entry.classId === classId);
      if (!course) return { rows: [], error: '没有找到这门课。' };
      const items = await client.listCourseItems(course);
      const rows: FeedRow[] = items
        .slice()
        .sort((a, b) => a.dueAt - b.dueAt)
        .map((item) => ({
          id: item.key,
          title: item.title,
          sub: item.status,
          timeText: `截止 ${formatDue(item.dueAt, this.opts.timezone)}`,
          group: item.kind,
          tag: item.kind === 'exam' ? '考试' : '作业',
          color: item.kind === 'exam' ? '#8B5CF6' : '#30C48D',
          deadlineText: formatDue(item.dueAt, this.opts.timezone),
        }));
      return { rows };
    } catch (error) {
      return { rows: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async panelCourses(key: string): Promise<{ courses: CourseInfo[]; fetchedAt: number; error?: string }> {
    const session = this.sessionFor(key);
    if (!session) return { courses: [], fetchedAt: this.now(), error: '还没有登录这个服务器。' };
    const cached = this.courseCache.get(key);
    if (cached && this.now() - cached.at < COURSE_CACHE_MS) {
      return { courses: cached.courses, fetchedAt: cached.at };
    }
    try {
      const courses = await this.clientFor(session.server, session.cookie).listCourses();
      this.courseCache.set(key, { at: this.now(), courses });
      return { courses, fetchedAt: this.now() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof YuketangError && error.kind === 'session') {
        await this.notifySession(key, `${session.server.name}：${message}`);
      }
      return { courses: [], fetchedAt: this.now(), error: message };
    }
  }

  private async panelDetail(
    key: string,
    classroomId: string,
    _tab: string,
  ): Promise<{ rows: FeedRow[]; error?: string }> {
    const session = this.sessionFor(key);
    if (!session) return { rows: [], error: '还没有登录这个服务器。' };
    const client = this.clientFor(session.server, session.cookie);
    const rows: FeedRow[] = [];
    try {
      for (let page = 0; page < Math.min(this.maxPages(), 5); page += 1) {
        const activities = await client.listActivities(classroomId, page);
        if (!activities.length) break;
        for (const raw of activities) {
          const row = this.feedRow(raw);
          if (row) rows.push(row);
        }
        if (activities.length < ACTIVITY_PAGE_SIZE) break;
      }
      return { rows };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof YuketangError && error.kind === 'session') {
        await this.notifySession(key, `${session.server.name}：${message}`);
      }
      return { rows, error: message };
    }
  }

  private feedRow(raw: unknown): FeedRow | null {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    const type = Number(record.type);
    if (!Number.isFinite(type)) return null;
    const group = groupOf(type);
    const meta = GROUP_META[group] ?? GROUP_META.other;
    const title = String(record.title ?? '').trim();
    if (!title) return null;
    const now = this.now();
    const deadline = deadlineOf(record);
    const created = toEpochMs(record.create_time);
    const status = Number(record.status);
    const finished =
      record.is_finished === true ||
      (Number.isFinite(status) && status >= 2);
    // 已经结束的不用再列：截止已过、课堂已完成、课件结束时间已过。
    const coursewareEnd = type === 2 ? toEpochMs(record.end) : null;
    if (
      (deadline != null && deadline <= now) ||
      (group === 'class' && finished) ||
      (coursewareEnd != null && coursewareEnd <= now)
    ) {
      return null;
    }
    // 没有截止时间的公告/讨论只留最近两个月的，免得越积越多。
    if (
      deadline == null &&
      (group === 'notice' || group === 'discussion' || group === 'other') &&
      created != null &&
      now - created > 60 * 24 * 3600_000
    ) {
      return null;
    }
    const content = record.content && typeof record.content === 'object' ? (record.content as Record<string, unknown>) : {};
    const problemCount = Number(content.problem_count ?? record.problem_count);
    const sub =
      deadline != null
        ? `截止 ${formatDue(deadline, this.opts.timezone)}`
        : Number.isFinite(problemCount) && problemCount > 0
          ? `${problemCount} 题`
          : '';
    return {
      id: String(record.id ?? `${type}:${title}`),
      title,
      sub,
      timeText: created != null ? formatDue(created, this.opts.timezone) : '',
      group,
      tag: meta.tag,
      color: meta.color,
      deadlineText: deadline != null ? formatDue(deadline, this.opts.timezone) : null,
    };
  }

  /** 退出某个服务器时，把它的提醒记录一并清掉。 */
  private dropItemsFor(serverKey: string): void {
    let changed = false;
    for (const key of Object.keys(this.state.items)) {
      if (key.startsWith(`${serverKey}:`)) {
        delete this.state.items[key];
        changed = true;
      }
    }
    if (changed) this.saveState();
  }

  private now(): number {
    return this.clock();
  }

  private pollMinutes(): number {
    return clamp(Number(this.opts.cfg.pollMinutes) || 30, 10, 240);
  }

  private leadHours(): number {
    return clamp(Number(this.opts.cfg.leadHours) || 24, 1, 720);
  }

  private finalHours(): number {
    return clamp(Number(this.opts.cfg.finalHours) || 6, 1, 168);
  }

  private maxPages(): number {
    return clamp(Number(this.opts.cfg.maxPages) || 5, 1, 20);
  }

  /** 上课前多少分钟提醒；0 表示关掉。 */
  private classRemindMinutes(): number {
    const value = Number(this.opts.cfg.classRemindMinutes);
    return Number.isFinite(value) ? clamp(value, 0, 120) : 15;
  }

  /** 阶段预报的固定时间，HH:mm。 */
  private stageFixedTime(): string {
    return clockOf(this.opts.cfg.stageFixedTime) ?? '12:30';
  }

  /** 明日播报时间，HH:mm；限制在 20:00–23:59。 */
  private tomorrowTime(): string {
    const value = clockOf(this.opts.cfg.tomorrowTime) ?? '22:30';
    return value < '20:00' ? '20:00' : value;
  }

  private timeoutMs(): number {
    return clamp(Number(this.opts.cfg.timeoutMs) || 20_000, 3000, 120_000);
  }

  private loadState(): void {
    if (this.loaded) return;
    this.loaded = true;
    const file = this.stateFile();
    if (!existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<WorldState> & { sessionNotifiedAt?: number };
      if (raw && typeof raw === 'object') {
        const sessionNotified: Record<string, number> = {};
        if (raw.sessionNotified && typeof raw.sessionNotified === 'object') {
          for (const [key, value] of Object.entries(raw.sessionNotified)) {
            const at = Number(value);
            if (Number.isFinite(at)) sessionNotified[key] = at;
          }
        } else if (Number.isFinite(raw.sessionNotifiedAt)) {
          sessionNotified.changjiang = Number(raw.sessionNotifiedAt);
        }
        this.state = {
          version: 1,
          items: migrateItemKeys(raw.items),
          lastPollAt: Number(raw.lastPollAt) || 0,
          lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
          sessionNotified,
          classNotified: numberRecord(raw.classNotified),
          stageReported: numberRecord(raw.stageReported),
          ...(typeof raw.tomorrowReported === 'string' ? { tomorrowReported: raw.tomorrowReported } : {}),
        };
      }
    } catch (error) {
      this.log.warn('读取一起学存档失败，按空处理', { error: String(error) });
    }
  }

  /** 优先用新文件名；改名前的老存档还在时读它一次，下一次落盘就写到新名字。 */
  private stateFile(): string {
    const file = join(this.opts.dataDir, STATE_FILE);
    if (existsSync(file)) return file;
    const legacy = join(this.opts.dataDir, LEGACY_STATE_FILE);
    return existsSync(legacy) ? legacy : file;
  }

  private saveState(): void {
    try {
      mkdirSync(this.opts.dataDir, { recursive: true });
      const file = join(this.opts.dataDir, STATE_FILE);
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
      renameSync(tmp, file);
    } catch (error) {
      this.log.warn('写入一起学存档失败', { error: String(error) });
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

const WEEKDAY_LABEL = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** `HH:mm` 规范化；给了非法值返回 null。 */
function clockOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

/** `YYYY-MM-DD`，按本地时区。 */
function formatToday(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function clockText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
}

function numberRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== 'object') return out;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const at = Number(raw);
    if (Number.isFinite(at)) out[key] = at;
  }
  return out;
}

/** 面板送上来的课表草稿：只认必要字段，其余交给 TimetableStore 兜。 */
function asDraft(raw: unknown): Omit<Timetable, 'importedAt'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.termStartDate !== 'string' || !/^\d{4}-\d{1,2}-\d{1,2}$/.test(record.termStartDate)) return null;
  if (!Array.isArray(record.entries) || !record.entries.length) return null;
  return {
    name: typeof record.name === 'string' && record.name.trim() ? record.name.trim() : '我的课表',
    termStartDate: record.termStartDate,
    maxWeek: Number(record.maxWeek) > 0 ? Math.round(Number(record.maxWeek)) : 20,
    periods: Array.isArray(record.periods) ? (record.periods as PeriodSlot[]) : [],
    entries: record.entries as Timetable['entries'],
    source: typeof record.source === 'string' ? record.source : 'unknown',
  };
}

/** 单服务器时代的条目没有服务器前缀，补上 changjiang:，退出登录时才能按服务器清掉。 */
function migrateItemKeys(raw: unknown): Record<string, StoredItem> {
  const items: Record<string, StoredItem> = {};
  if (!raw || typeof raw !== 'object') return items;
  const prefixes = SERVERS.map((server) => `${server.key}:`);
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const item = value as StoredItem;
    const nextKey = prefixes.some((prefix) => key.startsWith(prefix)) ? key : `changjiang:${key}`;
    items[nextKey] = { ...item, key: nextKey };
  }
  return items;
}
