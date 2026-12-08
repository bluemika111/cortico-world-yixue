/**
 * 学习通（超星）只读接口：用户信息、课程列表、作业与考试（含截止时间）。
 * 只读：不提交、不改动任何课程数据。
 *
 * 页面与接口来自网页端：
 * - 课程列表：mooc1-api.chaoxing.com/mycourse/backclazzdata
 * - 课程中间页：mooc1.chaoxing.com/visit/stucoursemiddle（带作业/考试页的签名链接）
 * - 作业页：/work/getAllWork?...（服务端渲染，含标题/起止时间/状态）
 * - 考试页：/exam/test?...（同上）
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const DONE_MARKS = ['已完成', '已提交', '待批阅', '已批阅', '已批改'];

export type ChaoxingErrorKind = 'network' | 'timeout' | 'http' | 'session' | 'shape';

export class ChaoxingError extends Error {
  readonly kind: ChaoxingErrorKind;
  readonly status?: number;

  constructor(message: string, kind: ChaoxingErrorKind, status?: number) {
    super(message);
    this.name = 'ChaoxingError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

export interface ChaoxingUser {
  name: string;
  school?: string;
  fid?: string;
}

export interface ChaoxingCourse {
  courseId: string;
  classId: string;
  /** 课程名，如「示例英语A班」。 */
  name: string;
  /** 班级（教学班）名，如「2026级1班」。 */
  className?: string;
  teacher?: string;
  cpi?: string;
}

export type ChaoxingKind = 'homework' | 'exam';

export interface ChaoxingItem {
  /** 课程内唯一键：courseId + work/exam id。 */
  key: string;
  kind: ChaoxingKind;
  courseId: string;
  classId: string;
  /** 带班级的课程显示名。 */
  courseName: string;
  title: string;
  /** 截止时刻，毫秒。 */
  dueAt: number;
  /** 状态原文，如 待做 / 待批阅 / 已完成 / 已过期。 */
  status: string;
  finished: boolean;
}

export interface ChaoxingClientOptions {
  cookie: string;
  timeoutMs?: number;
  /** 作业/考试列表最多翻几页（学习通默认每页 12 条）。 */
  maxPages?: number;
  fetchImpl?: typeof fetch;
}

type Rec = Record<string, unknown>;

export class ChaoxingClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxPages: number;

  constructor(private readonly opts: ChaoxingClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = Math.max(3000, Math.round(opts.timeoutMs ?? 20_000));
    this.maxPages = Math.max(1, Math.min(20, Math.round(opts.maxPages ?? 6)));
  }

  /** 当前登录用户：姓名、学校、fid。 */
  async getUser(): Promise<ChaoxingUser> {
    const payload = await this.getJson('https://sso.chaoxing.com/apis/login/userLogin4Uname.do', {
      referer: 'https://i.chaoxing.com/base',
    });
    const errorMsg = firstString(payload.errorMsg);
    if (errorMsg && /登录|登录超时|未登录/.test(errorMsg)) {
      throw new ChaoxingError(errorMsg, 'session');
    }
    const msg = asRecord(payload.msg);
    if (msg) {
      const name = firstString(msg.name, msg.nick, msg.uname);
      if (name) {
        return {
          name,
          ...(firstString(msg.schoolname) ? { school: firstString(msg.schoolname) } : {}),
          ...(msg.fid != null ? { fid: String(msg.fid) } : {}),
        };
      }
    }
    for (const node of collectRecords(payload)) {
      const school = firstString(node.schoolname);
      const name = firstString(node.name, node.nick);
      if (school && name) {
        return { name, school, ...(node.fid != null ? { fid: String(node.fid) } : {}) };
      }
    }
    throw new ChaoxingError('没有读到学习通用户信息', 'shape');
  }

  /** 我修的课程列表：channelList → content.course.data[]。 */
  async listCourses(): Promise<ChaoxingCourse[]> {
    const payload = await this.getJson(
      'https://mooc1-api.chaoxing.com/mycourse/backclazzdata?view=json&rss=1',
      { referer: 'https://i.chaoxing.com/base' },
    );
    this.throwIfLoginProblem(payload);
    const courses = new Map<string, ChaoxingCourse>();
    const channels = Array.isArray(payload.channelList) ? payload.channelList : [];
    for (const rawChannel of channels) {
      const channel = asRecord(rawChannel);
      const content = asRecord(channel?.content);
      if (!content) continue;
      const classId = content.id ?? channel?.key;
      if (classId == null || classId === '') continue;
      const courseData = asRecord(content.course)?.data;
      if (!Array.isArray(courseData)) continue;
      for (const rawCourse of courseData) {
        const course = asRecord(rawCourse);
        const courseId = course?.id ?? course?.courseid;
        const name = firstString(course?.name);
        if (courseId == null || courseId === '' || !name) continue;
        const key = `${courseId}:${classId}`;
        if (courses.has(key)) continue;
        const className = firstString(content.name);
        const teacher = firstString(course?.teacherfactor, course?.teacherName);
        const cpi = content.cpi != null ? String(content.cpi) : undefined;
        courses.set(key, {
          courseId: String(courseId),
          classId: String(classId),
          name,
          ...(className && className !== name ? { className } : {}),
          ...(teacher ? { teacher } : {}),
          ...(cpi ? { cpi } : {}),
        });
      }
    }
    if (!courses.size) {
      if (channels.length) return [];
      throw new ChaoxingError('没有读到学习通课程列表', 'shape');
    }
    return [...courses.values()];
  }

  /** 一门课的作业与考试（有截止时间的才有 dueAt）。 */
  async listCourseItems(course: ChaoxingCourse): Promise<ChaoxingItem[]> {
    const middle = this.courseMiddleUrl(course);
    const page = await this.getText(middle, { referer: 'https://i.chaoxing.com/base' });
    if (!page.includes('/work/getAllWork') && /用户登录|请登录/.test(page)) {
      throw new ChaoxingError('登录态失效，请重新登录学习通', 'session');
    }
    const items: ChaoxingItem[] = [];
    const workUrl = pickUrl(page, /\/work\/getAllWork\?[^"'\s]+/);
    if (workUrl) {
      items.push(
        ...(await this.listPaged(joinUrl('https://mooc1.chaoxing.com', workUrl), middle, (html) =>
          parseHomeworkPage(html, course),
        )),
      );
    }
    const examUrl = pickUrl(page, /\/exam\/test\?[^"'\s]+/);
    if (examUrl) {
      items.push(
        ...(await this.listPaged(joinUrl('https://mooc1.chaoxing.com', examUrl), middle, (html) =>
          parseExamPage(html, course),
        )),
      );
    }
    return items;
  }

  /** 列表页按 `page.showPage(当前页, 总页数)` 翻页，最多 maxPages 页。 */
  private async listPaged(
    firstUrl: string,
    referer: string,
    parse: (html: string) => ChaoxingItem[],
  ): Promise<ChaoxingItem[]> {
    const first = await this.getText(firstUrl, { referer });
    const items = parse(first);
    const total = pageCountOf(first);
    const base = new URL(firstUrl);
    for (let page = 2; page <= Math.min(total, this.maxPages); page += 1) {
      const url = new URL(base.toString());
      url.searchParams.set('pageNum', String(page));
      const html = await this.getText(url.toString(), { referer });
      const chunk = parse(html);
      if (!chunk.length) break;
      items.push(...chunk);
    }
    return items;
  }

  /** 全部课程的作业与考试，单门失败只跳过这门课。 */
  async collectDueItems(options: { concurrency?: number } = {}): Promise<ChaoxingItem[]> {
    const courses = await this.listCourses();
    const queue = courses.slice();
    const items: ChaoxingItem[] = [];
    let fatal: unknown = null;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (fatal) return;
        const course = queue.shift();
        if (!course) return;
        try {
          items.push(...(await this.listCourseItems(course)));
        } catch (error) {
          if (error instanceof ChaoxingError && error.kind === 'session') fatal = error;
        }
      }
    };
    const workers = Math.max(1, Math.min(options.concurrency ?? 2, queue.length || 1));
    await Promise.all(Array.from({ length: workers }, worker));
    if (fatal) throw fatal;
    // 同一把键只该对应同一条作业；万一页面结构变化让两条撞上，用标题哈希兜开，绝不互相顶掉。
    const unique = new Map<string, ChaoxingItem>();
    for (const item of items) {
      let key = item.key;
      const existing = unique.get(key);
      if (existing && existing.title !== item.title) {
        key = `${key}#${hashText(item.title)}`;
        item.key = key;
      }
      if (!unique.has(key)) unique.set(key, item);
    }
    return [...unique.values()];
  }

  private courseMiddleUrl(course: ChaoxingCourse): string {
    const params = new URLSearchParams({
      courseid: course.courseId,
      clazzid: course.classId,
      ...(course.cpi ? { cpi: course.cpi } : {}),
    });
    return `https://mooc1.chaoxing.com/visit/stucoursemiddle?${params.toString()}`;
  }

  private throwIfLoginProblem(payload: Rec): void {
    const result = Number(payload.result);
    const message = firstString(payload.msg, payload.errorMsg) ?? '';
    if (Number.isFinite(result) && result === 0 && /登录/.test(message)) {
      throw new ChaoxingError(message || '请重新登录', 'session');
    }
  }

  private async getJson(url: string, extra: Record<string, string>): Promise<Rec> {
    const text = await this.getText(url, { ...extra, accept: 'application/json, text/javascript, */*; q=0.01' });
    try {
      const parsed = JSON.parse(text) as unknown;
      const record = asRecord(parsed);
      if (record) return record;
    } catch {
      // 落到下面的报错。
    }
    throw new ChaoxingError('学习通接口返回的不是 JSON，登录态可能失效', 'session');
  }

  private async getText(url: string, extra: Record<string, string>): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          'user-agent': UA,
          'x-requested-with': 'XMLHttpRequest',
          cookie: this.opts.cookie,
          ...extra,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError') throw new ChaoxingError('请求学习通接口超时', 'timeout');
      throw new ChaoxingError(`连接学习通失败：${error instanceof Error ? error.message : String(error)}`, 'network');
    }
    const text = await response.text();
    if (response.status === 401 || response.status === 403) {
      throw new ChaoxingError('登录态失效，请重新登录学习通', 'session', response.status);
    }
    if (!response.ok) {
      throw new ChaoxingError(`学习通接口返回 HTTP ${response.status}`, 'http', response.status);
    }
    return text;
  }
}

// ── 页面解析 ─────────────────────────────────────────────────────────

/** 作业页：每个 li 含标题、开始时间、截止时间、作业状态。 */
export function parseHomeworkPage(html: string, course: ChaoxingCourse): ChaoxingItem[] {
  const items: ChaoxingItem[] = [];
  for (const block of splitBlocks(html)) {
    if (!block.includes('截止时间') || !block.includes('作业状态')) continue;
    const title = firstString(matchAttr(block, /<a[^>]*\btitle="([^"]+)"/));
    if (!title) continue;
    const dueText = matchText(block, /截止时间：<\/span>\s*([0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2})/);
    const startText = matchText(block, /开始时间：<\/span>\s*([0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2})/);
    const status = cleanText(matchText(block, /作业状态：<\/span>[\s\S]*?<strong>\s*([^<]*?)\s*<\/strong>/));
    const dueAt = dateToMs(dueText ?? startText);
    if (dueAt == null) continue;
    const id = workIdOf(block) ?? hashText(title);
    items.push(makeItem('homework', course, title, dueAt, status ?? '', `${course.courseId}:work:${id}`));
  }
  return items;
}

/** 考试页：标题、考试时间（起 至 止）、考试状态。 */
export function parseExamPage(html: string, course: ChaoxingCourse): ChaoxingItem[] {
  const items: ChaoxingItem[] = [];
  for (const block of splitBlocks(html)) {
    if (!block.includes('考试时间') || !block.includes('考试状态')) continue;
    const title = firstString(matchAttr(block, /<a[^>]*\btitle="([^"]+)"/));
    const range = matchGroups(
      block,
      /考试时间：<\/span>\s*([0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2})\s*至\s*([0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2})/,
    );
    const status = cleanText(matchText(block, /考试状态：<\/span>[\s\S]*?<strong>\s*([^<]*?)\s*<\/strong>/));
    if (!title || !range) continue;
    const endText = range[1] ?? range[0];
    const dueAt = dateToMs(endText);
    if (dueAt == null) continue;
    const id = examIdOf(block) ?? hashText(title);
    items.push(makeItem('exam', course, title, dueAt, status ?? '', `${course.courseId}:exam:${id}`));
  }
  return items;
}

/**
 * 作业 id。已提交/已批阅的作业链接里带 `workId=`；
 * 待做、已过期的是 JS 按钮（class="inspectTask"），id 在标题那个 `<a>` 的 `data` 属性上。
 * 注意别抓 `<div class="titTxt" data="0">`——每块开头都有它，抓到就是所有作业同一把键。
 */
function workIdOf(block: string): string | null {
  return (
    matchText(block, /workId=(\d+)/) ??
    matchText(anchorOfTitle(block), /(?:^|\s)data="(\d+)"/) ??
    null
  );
}

function examIdOf(block: string): string | null {
  return (
    matchText(block, /examId=(\d+)/) ??
    matchText(anchorOfTitle(block), /(?:^|\s)data="(\d+)"/) ??
    null
  );
}

/** 带 title 的那个 `<a>` 标签本身；属性顺序不固定，所以取整段标签再在里面找 id。 */
function anchorOfTitle(block: string): string {
  return block.match(/<a\b[^>]*\btitle="[^"]+"[^>]*>/i)?.[0] ?? '';
}

/** 列表页分页：`page.showPage(当前页, 总页数, ...)`；没有就是单页。 */
function pageCountOf(html: string): number {
  const match = html.match(/page\.showPage\(\s*\d+\s*,\s*(\d+)/);
  const total = match ? Number(match[1]) : 1;
  return Number.isFinite(total) && total > 0 ? total : 1;
}

function makeItem(
  kind: ChaoxingKind,
  course: ChaoxingCourse,
  title: string,
  dueAt: number,
  status: string,
  key: string,
): ChaoxingItem {
  const finished = DONE_MARKS.some((mark) => status.includes(mark));
  return {
    key,
    kind,
    courseId: course.courseId,
    classId: course.classId,
    courseName: course.className ? `${course.name} · ${course.className}` : course.name,
    title,
    dueAt,
    status,
    finished,
  };
}

/** 把页面切成 li 块（够解析标题/时间用，不要求完整 DOM）。 */
function splitBlocks(html: string): string[] {
  return [...html.matchAll(/<li[\s>][\s\S]*?<\/li>/g)].map((match) => match[0]);
}

function matchAttr(html: string, pattern: RegExp): string | null {
  const match = html.match(pattern);
  return match ? match[1] : null;
}

function matchText(html: string, pattern: RegExp): string | null {
  const match = html.match(pattern);
  return match ? match[1] : null;
}

function matchGroups(html: string, pattern: RegExp): string[] {
  const match = html.match(pattern);
  return match ? match.slice(1).filter((part): part is string => Boolean(part)) : [];
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() || null;
}

/** 「2026-12-03 18:25」按北京时间换算成毫秒。 */
export function dateToMs(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = text.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!match) return null;
  const [, y, m, d, hh, mm] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh) - 8, Number(mm));
}

function pickUrl(html: string, pattern: RegExp): string | null {
  const match = html.match(pattern);
  if (!match) return null;
  return match[0].replace(/&amp;/g, '&');
}

function joinUrl(base: string, url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('//')) return `https:${url}`;
  return new URL(url, base).toString();
}

function hashText(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return `h${(hash >>> 0).toString(36)}`;
}

function asRecord(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;
}

/** 深度优先收集对象节点，找字段时不用关心嵌套层级。 */
function* collectRecords(value: unknown, depth = 0): Generator<Rec> {
  if (depth > 8) return;
  if (Array.isArray(value)) {
    for (const item of value) yield* collectRecords(item, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  yield record;
  for (const child of Object.values(record)) {
    if (child && typeof child === 'object') yield* collectRecords(child, depth + 1);
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}
