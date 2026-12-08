/**
 * 长江雨课堂的只读接口：用学生自己的登录 Cookie 调网页端接口，
 * 列出课程与课程活动，从中取未提交作业/考试的截止时间。
 * 只读：不提交、不改动任何课程数据。
 */
import { toEpochMs } from './time.ts';

export const BASE_URL = 'https://changjiang.yuketang.cn';
/** 活动列表一页 50 条；少于这个数就当作翻到底了。 */
const PAGE_SIZE = 50;
export const ACTIVITY_PAGE_SIZE = PAGE_SIZE;

export type YuketangErrorKind = 'network' | 'timeout' | 'http' | 'session' | 'shape';

export class YuketangError extends Error {
  readonly kind: YuketangErrorKind;
  readonly status?: number;

  constructor(message: string, kind: YuketangErrorKind, status?: number) {
    super(message);
    this.name = 'YuketangError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

export interface YuketangSession {
  /** 网页端请求头 Cookie 的完整值。 */
  cookie: string;
  universityId?: string;
  platformId?: string;
}

export interface YuketangClientOptions extends YuketangSession {
  timeoutMs?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface CourseInfo {
  classroomId: string;
  name: string;
  /** 课堂（班级）名，如「2026秋-2026计算机3班」；同一门课开给多个班时用它区分。 */
  className?: string;
  studentCount?: number;
}

export type DueKind = 'homework' | 'exam' | 'courseware' | 'task';

export interface DueItem {
  /** 跨轮次识别同一活动的键：classroomId + activityId。 */
  key: string;
  kind: DueKind;
  /** 由 World 在汇总多个服务器时补上。 */
  serverKey?: string;
  serverName?: string;
  classroomId: string;
  courseName: string;
  activityId: string;
  title: string;
  /** 截止时刻，毫秒。 */
  dueAt: number;
  finished: boolean;
}

/**
 * 活动类型：网页端把旧版与新版活动分成两组编号。
 * 6/19 是作业，5/20 是考试，2 是课件；其余类型只有带截止时间时才当任务。
 */
const HOMEWORK_TYPES = new Set([6, 19]);
const EXAM_TYPES = new Set([5, 20]);
const COURSEWARE_TYPES = new Set([2]);

export function classifyKind(type: number): DueKind | null {
  if (HOMEWORK_TYPES.has(type)) return 'homework';
  if (EXAM_TYPES.has(type)) return 'exam';
  if (COURSEWARE_TYPES.has(type)) return 'courseware';
  return null;
}

export function readCookie(cookie: string, name: string): string | undefined {
  for (const part of cookie.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

function looksLikeHtml(text: string): boolean {
  const head = text.slice(0, 400).toLowerCase().trimStart();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** `/v2/api/web/courses/list` 的响应；兼容 data.list 与直接数组。 */
export function parseCourses(payload: unknown): CourseInfo[] {
  const root = asRecord(payload);
  const data = root?.data ?? payload;
  const dataRecord = asRecord(data);
  const list = Array.isArray(data)
    ? data
    : (dataRecord?.list ?? dataRecord?.courses);
  if (!Array.isArray(list)) return [];
  const courses: CourseInfo[] = [];
  for (const raw of list) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const classroomId = entry.classroom_id ?? entry.classroomId;
    if (classroomId == null || classroomId === '') continue;
    const course = asRecord(entry.course) ?? entry;
    const name = course?.name ?? entry.course_name ?? entry.name;
    const courseName = typeof name === 'string' && name.trim() ? name.trim() : `课程 ${classroomId}`;
    const rawClass = entry.name ?? entry.classroom_name;
    const className = typeof rawClass === 'string' && rawClass.trim() && rawClass.trim() !== courseName ? rawClass.trim() : undefined;
    const studentCount = Number(entry.students_count ?? entry.student_count);
    courses.push({
      classroomId: String(classroomId),
      name: courseName,
      ...(className ? { className } : {}),
      ...(Number.isFinite(studentCount) && studentCount > 0 ? { studentCount } : {}),
    });
  }
  return courses;
}

/**
 * 活动行的截止时间。网页端自己按 `deadline → score_deadline → score_deadline_ts → end_time` 取；
 * 作业（type 19）的行上没有这几个字段，截止时间放在 `content.score_d` 里。
 */
export function deadlineOf(raw: unknown): number | null {
  const row = asRecord(raw);
  if (!row) return null;
  const activity = asRecord(row.activity);
  const content = asRecord((activity ?? row).content);
  const candidates: unknown[] = [
    row.deadline,
    row.score_deadline,
    row.score_deadline_ts,
    row.end_time,
    activity?.deadline,
    activity?.score_deadline,
    activity?.score_deadline_ts,
    activity?.end_time,
    content?.score_d,
    content?.score_deadline,
    content?.score_deadline_ts,
    content?.deadline,
    content?.end_time,
    row.end,
  ];
  for (const value of candidates) {
    const at = toEpochMs(value);
    if (at != null) return at;
  }
  return null;
}

export interface ParseActivityOptions {
  includeCourseware: boolean;
}

/** 把一行活动变成待办项；没有截止时间或与截止无关的行返回 null。 */
export function parseActivityRow(raw: unknown, course: CourseInfo, options: ParseActivityOptions): DueItem | null {
  const row = asRecord(raw);
  if (!row) return null;
  const activity = asRecord(row.activity) ?? row;
  const content = asRecord(activity.content) ?? asRecord(row.content);
  const type = Number(activity.type ?? row.type);
  if (!Number.isFinite(type)) return null;

  const dueAt = deadlineOf(row);
  if (dueAt == null) return null;

  let kind = classifyKind(type);
  if (kind === null) kind = 'task';
  if (kind === 'courseware' && !options.includeCourseware) return null;
  // 任务类只认带截止时间的行，避免把普通讨论/公告也收进来。
  if (kind === 'task' && type === 9) return null;

  const title =
    firstString(row.title, activity.title, content?.title) ?? `活动 ${String(row.id ?? activity.id ?? '')}`.trim();
  const activityId = String(row.id ?? activity.id ?? row.courseware_id ?? content?.leaf_id ?? `${type}:${title}`);
  // 考试行带 status：0 未开始、1 进行中、2 已提交、3 已批改；作业行目前没有这个字段。
  const status = Number(row.status ?? activity.status);
  const finished =
    row.is_finished === true ||
    activity.is_finished === true ||
    ((kind === 'homework' || kind === 'exam') && Number.isFinite(status) && status >= 2);

  return {
    key: `${course.classroomId}:${activityId}`,
    kind,
    classroomId: course.classroomId,
    // 同一门课开给多个班时，提醒里带上班级名才能分清是哪一份作业。
    courseName: course.className ? `${course.name} · ${course.className}` : course.name,
    activityId,
    title,
    dueAt,
    finished,
  };
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

export interface CollectOptions {
  includeCourseware: boolean;
  maxPages: number;
  concurrency?: number;
  now?: number;
}

export class YuketangClient {
  private readonly opts: YuketangClientOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(opts: YuketangClientOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = Math.max(3000, Math.round(opts.timeoutMs ?? 20_000));
    this.baseUrl = opts.baseUrl ?? BASE_URL;
  }

  async listCourses(): Promise<CourseInfo[]> {
    const payload = await this.get('/v2/api/web/courses/list', { identity: 2 });
    return parseCourses(payload);
  }

  async listActivities(classroomId: string, page: number): Promise<unknown[]> {
    const payload = await this.get(`/v2/api/web/logs/learn/${encodeURIComponent(classroomId)}`, {
      actype: '-1',
      page,
      offset: PAGE_SIZE,
      sort: '-1',
    });
    const data = asRecord(payload)?.data ?? payload;
    const dataRecord = asRecord(data);
    const activities = Array.isArray(data) ? data : dataRecord?.activities;
    return Array.isArray(activities) ? activities : [];
  }

  /** 拉全部课程的活动，返回带截止时间的待办项；同一活动在多页出现时按键去重。 */
  async collectDueItems(options: CollectOptions): Promise<DueItem[]> {
    const courses = await this.listCourses();
    const queue = courses.slice();
    const items: DueItem[] = [];
    let fatal: unknown = null;

    const worker = async (): Promise<void> => {
      for (;;) {
        if (fatal) return;
        const course = queue.shift();
        if (!course) return;
        for (let page = 0; page < options.maxPages; page += 1) {
          let rows: unknown[];
          try {
            rows = await this.listActivities(course.classroomId, page);
          } catch (error) {
            // 登录态失效是全局的，继续翻别的课没有意义；单课的其他错误只跳过这门课。
            if (error instanceof YuketangError && error.kind === 'session') fatal = error;
            break;
          }
          if (!rows.length) break;
          for (const row of rows) {
            const item = parseActivityRow(row, course, options);
            if (item) items.push(item);
          }
          if (rows.length < PAGE_SIZE) break;
        }
      }
    };

    const workers = Math.max(1, Math.min(options.concurrency ?? 3, queue.length || 1));
    await Promise.all(Array.from({ length: workers }, worker));
    if (fatal) throw fatal;

    const unique = new Map<string, DueItem>();
    for (const item of items) unique.set(item.key, item);
    return [...unique.values()];
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: 'application/json, text/plain, */*',
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'x-requested-with': 'XMLHttpRequest',
      // 学校部署的前端对这四个域名都发 ykt；xtbz 只区分 pro/学堂在线主站等形态。
      xtbz: 'ykt',
      referer: `${this.baseUrl}/v2/web/index`,
      cookie: this.opts.cookie,
    };
    const csrf = readCookie(this.opts.cookie, 'csrftoken');
    if (csrf) headers['x-csrftoken'] = csrf;
    const universityId = this.opts.universityId || readCookie(this.opts.cookie, 'university_id');
    if (universityId) headers['university-id'] = universityId;
    const platformId = this.opts.platformId || readCookie(this.opts.cookie, 'platform_id');
    if (platformId) headers['platform-id'] = platformId;
    return headers;
  }

  private async get(path: string, params?: Record<string, string | number>): Promise<unknown> {
    const url = new URL(path, this.baseUrl);
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, String(value));

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: this.headers(),
        redirect: 'follow',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new YuketangError(`请求超时（${Math.round(this.timeoutMs / 1000)} 秒内没有响应）`, 'timeout');
      }
      throw new YuketangError(
        `连不上长江雨课堂：${cause?.code ?? cause?.message ?? (error instanceof Error ? error.message : String(error))}`,
        'network',
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new YuketangError('读取响应超时', 'timeout');
      }
      throw new YuketangError(`读取响应失败：${error instanceof Error ? error.message : String(error)}`, 'network');
    }

    if (response.status === 401 || response.status === 403) {
      throw new YuketangError(`雨课堂返回 HTTP ${response.status}`, 'session', response.status);
    }
    if (!response.ok) {
      throw new YuketangError(`雨课堂返回 HTTP ${response.status}`, 'http', response.status);
    }
    if (looksLikeHtml(text)) {
      throw new YuketangError('雨课堂返回的是登录页，登录态可能已经失效', 'session');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new YuketangError('雨课堂返回的不是 JSON', 'shape');
    }

    const record = asRecord(payload);
    const code = Number(record?.errcode ?? record?.code ?? 0);
    if (Number.isFinite(code) && code !== 0) {
      const message = String(record?.errmsg ?? record?.msg ?? '');
      if (code === 401 || code === 403 || /登录|login/i.test(message)) {
        throw new YuketangError(`雨课堂接口返回 ${code}：${message || '需要重新登录'}`, 'session');
      }
      throw new YuketangError(`雨课堂接口返回 ${code}：${message || '未知错误'}`, 'http');
    }
    return payload;
  }
}
