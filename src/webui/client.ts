/**
 * 「雨课堂」与「学习通」两个页签。
 * 雨课堂：多服务器登录（自动登录窗口）、课程大栏、课程详情五类动态。
 * 学习通：预留页，尚未接入。
 * 面板只画服务端 `invoke` 给的状态，把操作交回去；不碰 document.body。
 */
import type { WebUiPanel, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import timetablePanel from './timetable.ts';

interface OverviewServer {
  key: string;
  name: string;
  host: string;
  color: string;
  generic: boolean;
  logged: boolean;
  savedAt: number | null;
}

interface Overview {
  servers: OverviewServer[];
  loggedCount: number;
  lastPollAt: number;
  lastError: string | null;
  pollMinutes: number;
  leadHours: number;
  finalHours: number;
  timezone: string;
}

interface CourseRow {
  classroomId: string;
  name: string;
  className?: string;
  studentCount?: number;
}

interface CoursesResult {
  courses: CourseRow[];
  fetchedAt: number;
  error?: string;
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

interface DetailResult {
  rows: FeedRow[];
  error?: string;
}

interface LoginSnapshot {
  state: 'idle' | 'waiting' | 'done' | 'failed';
  message?: string;
}

interface DetailState {
  serverKey: string;
  classroomId: string;
  name: string;
  /** 班级名与人数，同一门课多班时用来区分。 */
  classLabel?: string;
  tab: string;
}

const FEED_TABS: Array<{ key: string; label: string }> = [
  { key: 'all', label: '全部日志' },
  { key: 'class', label: '课堂' },
  { key: 'online', label: '线上学习' },
  { key: 'exam', label: '试卷' },
  { key: 'notice', label: '公告' },
];

/* 颜色全部取自宿主的主题变量（--paper/--sheet/--ink/--line/--accent…），明暗跟随 Coopanion 设置；
   这里只起别名，避免与宿主同名变量打架。变量缺失时回退到浅色调，不至于白屏。 */
const CSS = `
.ytk{--panel-bg:var(--paper,#f4f5f4);--panel-surface:var(--sheet,#fbfbfb);--panel-surface-2:var(--sheet-2,#f2f3f2);
--panel-surface-3:var(--sheet-3,#e8e9e8);--panel-edge:var(--line,#e3e4e3);--panel-edge-2:var(--line-2,#d0d2d0);
--panel-edge-strong:var(--line-strong,#aeb0ae);--panel-text:var(--ink,#1b1a1e);--panel-text-2:var(--ink-soft,#5c5c60);
--panel-text-3:var(--ink-dim,#8b8b8f);--accent-soft:color-mix(in srgb,var(--accent,#00a870) 14%,transparent);
--good:var(--ok,#19815e);--warn:var(--warn,#96743b);--danger:var(--danger,#b45950);--ease:cubic-bezier(.2,.8,.2,1);
color:var(--panel-text);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
background:var(--panel-bg);border-radius:14px;padding:26px 24px 40px;min-height:420px}
.ytk *{box-sizing:border-box}
.ytk button{font-family:inherit;cursor:pointer}
.ytk .wrap{max-width:1080px;margin:0 auto}
.ytk .hero{background:linear-gradient(135deg,var(--panel-surface-2),var(--panel-surface));border:1px solid var(--panel-edge-2);
border-radius:18px;padding:26px 28px;display:flex;align-items:center;gap:18px;position:relative;overflow:hidden;margin-bottom:26px}
.ytk .hero::after{content:"";position:absolute;right:-60px;top:-70px;width:220px;height:220px;border-radius:50%;
background:radial-gradient(circle,color-mix(in srgb,var(--accent) 18%,transparent),transparent 70%)}
.ytk .hero-icon{width:54px;height:54px;border-radius:15px;flex:none;display:grid;place-items:center;
background:var(--accent-soft);border:1px solid color-mix(in srgb,var(--accent) 42%,transparent);font-size:24px}
.ytk .hero h1{font-size:21px;font-weight:650;margin:0}
.ytk .hero p{font-size:12px;color:var(--panel-text-2);margin:8px 0 0;line-height:1.7}
.ytk .kicker{display:flex;align-items:center;gap:12px;margin:30px 0 14px;font-size:12px;color:var(--panel-text-3);letter-spacing:1px;font-weight:600}
.ytk .kicker::after{content:"";flex:1;height:1px;background:var(--panel-edge)}
.ytk .login-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.ytk .server{display:flex;align-items:center;gap:14px;text-align:left;background:var(--panel-surface);
border:1px solid var(--panel-edge);border-radius:14px;padding:18px 20px;color:var(--panel-text);transition:.2s var(--ease)}
.ytk .server:hover{transform:translateY(-3px);border-color:var(--sc);background:var(--panel-surface-2)}
.ytk .sicon{width:42px;height:42px;border-radius:11px;flex:none;display:grid;place-items:center;color:#fff;font-weight:800;font-size:15px}
.ytk .sinfo{flex:1;min-width:0;text-align:left}
.ytk .sname{font-size:15px;font-weight:600;display:block}
.ytk .sdesc{font-size:11px;color:var(--panel-text-3);margin-top:4px;display:block}
.ytk .warn-inline{color:var(--warn);font-size:11px;margin-top:5px;display:block;font-weight:600}
.ytk .head-row{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:20px}
.ytk .head-row h1{font-size:20px;margin:0;font-weight:650}
.ytk .head-row p{font-size:12px;color:var(--panel-text-3);margin:6px 0 0}
.ytk .ghost{background:transparent;border:1px solid var(--panel-edge);color:var(--panel-text-3);border-radius:8px;padding:7px 12px;font-size:12px;transition:.2s}
.ytk .ghost:hover{border-color:var(--accent);color:var(--panel-text)}
.ytk .primary{background:var(--accent,#00a870);border:1px solid var(--accent,#00a870);color:var(--on-accent,#fff);border-radius:8px;padding:8px 14px;font-size:12px;font-weight:600}
.ytk .primary:hover{filter:brightness(1.06)}
.ytk .block{background:var(--panel-surface);border:1px solid var(--panel-edge);border-radius:16px;padding:20px 22px 24px;margin-bottom:18px}
.ytk .block-head{display:flex;align-items:center;gap:14px;padding-bottom:16px;border-bottom:1px solid var(--panel-edge);margin-bottom:18px}
.ytk .block-title{flex:1;min-width:0}
.ytk .block-title h2{font-size:16px;margin:0;font-weight:650;display:flex;align-items:center;gap:8px}
.ytk .dot{width:7px;height:7px;border-radius:50%;background:var(--good);box-shadow:0 0 0 4px color-mix(in srgb,var(--good) 16%,transparent)}
.ytk .block-title p{font-size:11px;color:var(--panel-text-3);margin:5px 0 0}
.ytk .actions{display:flex;gap:8px;flex:none}
.ytk .actions button{background:var(--panel-surface-2);border:1px solid var(--panel-edge);border-radius:8px;color:var(--panel-text-3);font-size:12px;padding:7px 12px}
.ytk .actions button:hover{border-color:var(--accent);color:var(--panel-text)}
.ytk .actions .danger:hover{border-color:var(--danger);color:var(--danger)}
.ytk .courses{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.ytk .course{background:var(--panel-surface-2);border:1px solid transparent;border-radius:13px;padding:16px;transition:.2s var(--ease)}
.ytk .course:hover{transform:translateY(-3px);border-color:var(--sc);background:var(--panel-surface-3)}
.ytk .course-top{display:flex;align-items:center;justify-content:flex-end;margin-bottom:10px}
.ytk .badge{font-size:10px;padding:3px 8px;border-radius:6px;font-weight:600;background:var(--sc-soft);color:var(--sc)}
.ytk .course h3{font-size:13px;margin:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ytk .course .sub{font-size:11px;color:var(--panel-text-3);margin-top:6px}
.ytk .course .go{font-size:11px;color:var(--panel-text-3);margin-top:12px;padding-top:11px;border-top:1px solid var(--panel-edge);display:block}
.ytk .course:hover .go{color:var(--sc)}
.ytk .more{margin-top:22px;border:1.5px dashed var(--panel-edge-2);border-radius:16px;padding:20px 22px;background:linear-gradient(180deg,color-mix(in srgb,var(--accent) 5%,transparent),transparent 60%)}
.ytk .more-head{display:flex;align-items:center;gap:13px;margin-bottom:16px}
.ytk .more-icon{width:40px;height:40px;border-radius:11px;display:grid;place-items:center;background:var(--accent-soft);border:1px solid color-mix(in srgb,var(--accent) 35%,transparent);color:var(--accent);font-size:20px}
.ytk .more-head h2{font-size:15px;margin:0}
.ytk .more-head p{font-size:11px;color:var(--panel-text-3);margin:5px 0 0}
.ytk .more-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px}
.ytk .more-server{display:flex;align-items:center;gap:12px;background:var(--panel-surface);border:1px solid var(--panel-edge);border-radius:11px;padding:12px 14px;color:var(--panel-text);text-align:left}
.ytk .more-server:hover{border-color:var(--sc)}
.ytk .more-server .sicon{width:34px;height:34px;font-size:13px}
.ytk .more-server .ms-name{font-size:12px;font-weight:600;flex:1}
.ytk .ms-add{font-size:11px;color:var(--accent);font-weight:600}
.ytk .back{display:inline-flex;align-items:center;gap:7px;background:var(--panel-surface);border:1px solid var(--panel-edge);border-radius:9px;color:var(--panel-text-2);padding:9px 14px;font-size:12px;margin-bottom:18px}
.ytk .back:hover{border-color:var(--accent);color:var(--panel-text)}
.ytk .detail-hero{background:linear-gradient(120deg,var(--panel-surface-2),var(--panel-surface));border:1px solid var(--panel-edge);border-radius:16px;padding:22px 24px;display:flex;align-items:center;gap:16px}
.ytk .detail-hero h1{font-size:19px;margin:0}
.ytk .detail-hero p{font-size:12px;color:var(--panel-text-2);margin:6px 0 0}
.ytk .detail-server{margin-left:auto;text-align:right;font-size:11px;color:var(--panel-text-3)}
.ytk .detail-server b{display:block;font-size:12px;color:var(--sc);margin-top:4px}
.ytk .tabs{margin:18px 0 14px;background:var(--panel-surface);border:1px solid var(--panel-edge);border-radius:10px;padding:4px;display:flex;gap:2px;max-width:640px}
.ytk .tabs button{flex:1;height:36px;border:0;border-radius:7px;background:transparent;color:var(--panel-text-3);font-size:12px}
.ytk .tabs button.on{background:var(--accent-soft);color:var(--accent);font-weight:600;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 45%,transparent)}
.ytk .feeds{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.ytk .feed{display:flex;gap:12px;background:var(--panel-surface);border:1px solid var(--panel-edge);border-radius:12px;padding:14px 16px}
.ytk .feed:hover{border-color:var(--panel-edge-strong)}
.ytk .ficon{width:34px;height:34px;border-radius:9px;flex:none;display:grid;place-items:center;font-size:14px;font-weight:700}
.ytk .fbody{flex:1;min-width:0}
.ytk .ftitle{font-size:12px;font-weight:550;line-height:1.5;word-break:break-all}
.ytk .fsub{font-size:11px;color:var(--panel-text-3);margin-top:5px}
.ytk .ftime{font-size:10px;color:var(--panel-text-3);margin-top:7px}
.ytk .ftag{font-size:10px;padding:3px 7px;border-radius:5px;height:fit-content;font-weight:600;flex:none}
.ytk .empty,.ytk .error{border:1px solid var(--panel-edge);border-radius:12px;padding:16px 18px;background:var(--panel-surface);font-size:12px;color:var(--panel-text-2);margin-bottom:16px}
.ytk .error{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 40%,transparent)}
.ytk .waiting{border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);background:var(--accent-soft);border-radius:12px;padding:14px 16px;font-size:12px;color:var(--panel-text-2);margin-bottom:14px;display:flex;align-items:center;gap:10px}
.ytk .spin{width:14px;height:14px;border:2px solid color-mix(in srgb,var(--accent) 30%,transparent);border-top-color:var(--accent);border-radius:50%;animation:ytk-spin .9s linear infinite;flex:none}
@keyframes ytk-spin{to{transform:rotate(360deg)}}
.ytk .toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,12px);background:var(--panel-surface-3);border:1px solid var(--panel-edge-2);
color:var(--panel-text);padding:10px 18px;border-radius:999px;font-size:12px;opacity:0;pointer-events:none;transition:.25s;z-index:99;box-shadow:0 8px 22px -12px color-mix(in srgb,var(--panel-text) 60%,transparent)}
.ytk .toast.show{opacity:1;transform:translate(-50%,0)}
@media(max-width:900px){.ytk .courses{grid-template-columns:repeat(2,1fr)}}
@media(max-width:620px){.ytk .login-grid,.ytk .courses,.ytk .feeds{grid-template-columns:1fr}}
`;

const zh = {
  loginTitle: '未登录雨课堂账号',
  loginDesc: '请选择一个服务器登录。支持同时登录多个站点，各站点课程会作为独立大栏依次排列。',
  pickServer: '选择服务器',
  genericWarn: '！通用抓取，不保证准确性',
  logged: (n: number) => `已登录 ${n} / ${todayServers()} 个服务器`,
  myCourses: '我的课程',
  coursesDesc: (n: number) => `已登录 ${n} 个服务器 · 每个服务器独立成栏，向下排列`,
  moreTitle: '需要登录其它服务器？',
  moreDesc: '新登录的服务器会作为下一个大栏附加在上方，本区块始终在最底部',
  remaining: (n: number) => `剩余 ${n} 个`,
  add: '+ 登录',
  logout: '退出登录',
  refresh: '立即检查',
  reset: '全部退出',
  back: '返回课程列表',
  noCourses: '这门课没有拉到活动，或登录态已失效。',
  loading: '正在读取…',
  waitingLogin: '登录窗口已打开：',
  waitingHint: '请在窗口里用微信扫码或账号密码登录；登录成功后 Cookie 会自动保存，这个页面会自动刷新。',
  failed: '登录失败',
  detailEmpty: '这一类还没有动态。',
  detailError: '读取失败',
  courseCount: (n: number) => `${n} 门修读课程`,
  checkDone: '检查完成',
  loggedOut: '已退出登录',
  checkFailed: '检查失败',
  chaoxingTitle: '学习通',
  chaoxingDesc: '登录一次学习通，读出账号名下的课程与作业、考试截止时间。',
  chaoxingNote: '已接入学习通：作业和考试的截止时间会像雨课堂一样提前递给她。',
  chaoxingLogin: '登录学习通',
  chaoxingCourses: '我的课程',
  chaoxingCoursesDesc: (n: number) => `${n} 门课程`,
  chaoxingEmpty: '这个账号下还没有课程。',
  chaoxingWaiting: '登录窗口已打开，请在窗口里完成登录；成功后会自动保存。',
  chaoxingRefresh: '刷新课程',
  chaoxingBack: '返回课程列表',
  chaoxingDetailEmpty: '这门课没有作业或考试。',
};

function todayServers(): number {
  return 4;
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timeText(ms: number | null, timezone: string): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function initialOf(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1) : '课';
}

interface State {
  overview: Overview | null;
  loading: boolean;
  error: string;
  detail: DetailState | null;
  courses: Map<string, CoursesResult>;
  loginStates: Map<string, LoginSnapshot>;
  detailRows: FeedRow[];
  detailLoading: boolean;
  detailError: string;
}

const yuketangPanel: WebUiPanel = {
  mount: async (ctx: WebUiPanelContext) => {
    const state: State = {
      overview: null,
      loading: true,
      error: '',
      detail: null,
      courses: new Map(),
      loginStates: new Map(),
      detailRows: [],
      detailLoading: false,
      detailError: '',
    };
    const root = ctx.root;
    root.classList.add('ytk');
    const style = root.ownerDocument.createElement('style');
    style.textContent = CSS;
    const wrap = root.ownerDocument.createElement('div');
    wrap.className = 'wrap';
    const toastEl = root.ownerDocument.createElement('div');
    toastEl.className = 'toast';
    root.append(style, wrap, toastEl);

    const doc = root.ownerDocument;
    let toastTimer: number | undefined;
    const toast = (text: string) => {
      toastEl.textContent = text;
      toastEl.classList.add('show');
      if (toastTimer) ctx.root.ownerDocument.defaultView?.clearTimeout(toastTimer);
      toastTimer = ctx.root.ownerDocument.defaultView?.setTimeout(() => toastEl.classList.remove('show'), 2200);
    };

    const serverByKey = (key: string): OverviewServer | undefined =>
      state.overview?.servers.find((server) => server.key === key);

    const render = () => {
      wrap.innerHTML = '';
      if (state.loading && !state.overview) {
        wrap.append(el('div', 'empty', zh.loading));
        return;
      }
      if (state.error && !state.overview) {
        wrap.append(el('div', 'error', state.error));
        return;
      }
      if (!state.overview) return;
      wrap.append(state.detail ? renderDetail() : renderHome());
    };

    function el(tag: string, className = '', text?: string): HTMLElement {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    function serverIcon(server: OverviewServer, cls = 'sicon'): HTMLElement {
      const node = el('span', cls, initialOf(server.name));
      node.style.background = `linear-gradient(135deg,${server.color},${server.color}AA)`;
      return node;
    }

    function renderHome(): HTMLElement {
      const overview = state.overview!;
      const container = doc.createElement('div');
      const logged = overview.servers.filter((server) => server.logged);

      if (!logged.length) {
        const hero = el('div', 'hero');
        const icon = el('div', 'hero-icon', '雨');
        const body = el('div');
        body.append(el('h1', '', zh.loginTitle), el('p', '', zh.loginDesc));
        hero.append(icon, body);
        container.append(hero, el('div', 'kicker', zh.pickServer));

        const grid = el('div', 'login-grid');
        for (const server of overview.servers) {
          grid.append(loginCard(server, true));
        }
        container.append(grid);

        const waiting = renderWaiting();
        if (waiting) container.append(waiting);
        return container;
      }

      const head = el('div', 'head-row');
      const headText = el('div');
      headText.append(el('h1', '', zh.myCourses), el('p', '', zh.coursesDesc(logged.length)));
      const headActions = el('div', 'actions');
      const refresh = el('button', 'ghost', zh.refresh) as HTMLButtonElement;
      refresh.dataset.action = 'check';
      const reset = el('button', 'ghost', zh.reset) as HTMLButtonElement;
      reset.dataset.action = 'reset';
      headActions.append(refresh, reset);
      head.append(headText, headActions);
      container.append(head);

      for (const server of logged) container.append(renderServerBlock(server));

      const waiting = renderWaiting();
      if (waiting) container.append(waiting);

      const remaining = overview.servers.filter((server) => !server.logged);
      if (remaining.length) {
        const more = el('div', 'more');
        const moreHead = el('div', 'more-head');
        moreHead.append(el('span', 'more-icon', '+'));
        const moreText = el('div');
        moreText.append(el('h2', '', zh.moreTitle), el('p', '', zh.moreDesc));
        moreHead.append(moreText, el('span', 'badge', zh.remaining(remaining.length)));
        const list = el('div', 'more-list');
        for (const server of remaining) {
          const button = el('button', 'more-server') as HTMLButtonElement;
          button.dataset.action = 'login';
          button.dataset.key = server.key;
          button.style.setProperty('--sc', server.color);
          const info = el('span', 'sinfo');
          info.append(el('span', 'ms-name', server.name));
          if (server.generic) info.append(el('span', 'warn-inline', zh.genericWarn));
          button.append(serverIcon(server), info, el('span', 'ms-add', zh.add));
          list.append(button);
        }
        more.append(moreHead, list);
        container.append(more);
      }
      return container;
    }

    function loginCard(server: OverviewServer, wide: boolean): HTMLElement {
      const button = el('button', 'server') as HTMLButtonElement;
      button.dataset.action = 'login';
      button.dataset.key = server.key;
      button.style.setProperty('--sc', server.color);
      const info = el('span', 'sinfo');
      info.append(el('span', 'sname', server.name), el('span', 'sdesc', server.host));
      if (server.generic) info.append(el('span', 'warn-inline', zh.genericWarn));
      button.append(serverIcon(server, wide ? 'sicon' : 'sicon'), info, el('span', 'ms-add', zh.add));
      return button;
    }

    function renderWaiting(): HTMLElement | null {
      const waiting = [...state.loginStates.entries()].filter(([, snapshot]) => snapshot.state === 'waiting');
      if (!waiting.length) return null;
      const box = el('div', 'waiting');
      box.append(el('span', 'spin'));
      const body = el('div');
      for (const [key, snapshot] of waiting) {
        const server = serverByKey(key);
        const line = el('div', '', `${zh.waitingLogin}${server?.name ?? key} · ${snapshot.message ?? ''}`);
        body.append(line);
      }
      body.append(el('div', '', zh.waitingHint));
      box.append(body);
      return box;
    }

    function renderServerBlock(server: OverviewServer): HTMLElement {
      const block = el('section', 'block');
      block.style.setProperty('--sc', server.color);
      block.style.setProperty('--sc-soft', `${server.color}22`);
      const head = el('div', 'block-head');
      const title = el('div', 'block-title');
      const h2 = el('h2');
      h2.append(doc.createTextNode(server.name), el('span', 'dot'));
      title.append(h2);
      const result = state.courses.get(server.key);
      title.append(el('p', '', `${server.host} · ${zh.courseCount(result?.courses.length ?? 0)}`));
      if (server.generic) title.append(el('p', 'warn-inline', zh.genericWarn));
      const actions = el('div', 'actions');
      const logout = el('button', 'danger', zh.logout) as HTMLButtonElement;
      logout.dataset.action = 'logout';
      logout.dataset.key = server.key;
      actions.append(logout);
      head.append(serverIcon(server), title, actions);
      block.append(head);

      if (result?.error) block.append(el('div', 'error', result.error));
      const grid = el('div', 'courses');
      for (const course of result?.courses ?? []) {
        const card = el('article', 'course') as HTMLElement;
        card.dataset.action = 'detail';
        card.dataset.key = server.key;
        card.dataset.classroom = course.classroomId;
        card.dataset.name = course.name;
        // 同一门课开给多个班时，班级名放在卡片副标题上区分。
        const classLabel = course.className
          ? `${course.className}${course.studentCount ? ` · ${course.studentCount} 人` : ''}`
          : '';
        if (classLabel) card.dataset.classLabel = classLabel;
        card.style.setProperty('--sc', server.color);
        card.style.setProperty('--sc-soft', `${server.color}22`);
        const top = el('div', 'course-top');
        top.append(el('span', 'badge', '修读'));
        card.append(top, el('h3', '', course.name), el('div', 'sub', classLabel || server.name), el('span', 'go', '查看详情 →'));
        grid.append(card);
      }
      if (!result) grid.append(el('div', 'empty', zh.loading));
      else if (!result.courses.length && !result.error) grid.append(el('div', 'empty', zh.noCourses));
      block.append(grid);
      return block;
    }

    function renderDetail(): HTMLElement {
      const detail = state.detail!;
      const server = serverByKey(detail.serverKey);
      const container = doc.createElement('div');
      const back = el('button', 'back', '← ' + zh.back) as HTMLButtonElement;
      back.dataset.action = 'back';
      container.append(back);

      const hero = el('section', 'detail-hero');
      hero.style.setProperty('--sc', server?.color ?? '#2F7CF6');
      const body = el('div');
      body.append(el('h1', '', detail.name));
      const heroSub = [detail.classLabel, server?.name].filter((part): part is string => Boolean(part)).join(' · ');
      body.append(el('p', '', heroSub));
      const right = el('div', 'detail-server');
      right.append(doc.createTextNode('所属服务器'));
      right.append(el('b', '', server?.name ?? ''));
      hero.append(body, right);
      if (server?.generic) body.append(el('p', 'warn-inline', zh.genericWarn));
      container.append(hero);

      const tabs = el('div', 'tabs');
      for (const tab of FEED_TABS) {
        const button = el('button', detail.tab === tab.key ? 'on' : '', tab.label) as HTMLButtonElement;
        button.dataset.action = 'tab';
        button.dataset.tab = tab.key;
        tabs.append(button);
      }
      container.append(tabs);

      if (state.detailError) container.append(el('div', 'error', `${zh.detailError}：${state.detailError}`));
      if (state.detailLoading) container.append(el('div', 'empty', zh.loading));
      const rows = state.detailRows.filter((row) => detail.tab === 'all' || row.group === detail.tab);
      if (!state.detailLoading && !rows.length && !state.detailError) {
        container.append(el('div', 'empty', zh.detailEmpty));
      }
      const grid = el('div', 'feeds');
      for (const row of rows) {
        const item = el('article', 'feed');
        const icon = el('span', 'ficon', row.tag.slice(0, 1));
        icon.style.background = `${row.color}22`;
        icon.style.color = row.color;
        const body = el('div', 'fbody');
        body.append(el('div', 'ftitle', row.title));
        if (row.sub) body.append(el('div', 'fsub', row.sub));
        if (row.timeText) body.append(el('div', 'ftime', row.timeText));
        const tag = el('span', 'ftag', row.tag);
        tag.style.background = `${row.color}22`;
        tag.style.color = row.color;
        item.append(icon, body, tag);
        grid.append(item);
      }
      container.append(grid);
      return container;
    }

    async function refreshOverview(): Promise<void> {
      try {
        state.overview = await ctx.invoke<Overview>('overview');
        state.error = '';
        state.loading = false;
        render();
        for (const server of state.overview.servers.filter((entry) => entry.logged)) {
          void loadCourses(server.key);
        }
      } catch (error) {
        state.error = error instanceof Error ? error.message : String(error);
        state.loading = false;
        render();
      }
    }

    async function loadCourses(key: string): Promise<void> {
      const cached = state.courses.get(key);
      if (cached && Date.now() - cached.fetchedAt < 60_000) return;
      try {
        const result = await ctx.invoke<CoursesResult>('courses', [key]);
        state.courses.set(key, result);
        if (!state.detail) render();
      } catch (error) {
        state.courses.set(key, {
          courses: [],
          fetchedAt: Date.now(),
          error: error instanceof Error ? error.message : String(error),
        });
        if (!state.detail) render();
      }
    }

    async function openDetail(key: string, classroomId: string, name: string, classLabel?: string): Promise<void> {
      state.detail = { serverKey: key, classroomId, name, ...(classLabel ? { classLabel } : {}), tab: 'all' };
      state.detailRows = [];
      state.detailError = '';
      state.detailLoading = true;
      render();
      try {
        const result = await ctx.invoke<DetailResult>('detail', [key, classroomId, 'all']);
        state.detailRows = result.rows;
        state.detailError = result.error ?? '';
      } catch (error) {
        state.detailError = error instanceof Error ? error.message : String(error);
      } finally {
        state.detailLoading = false;
        if (state.detail) render();
      }
    }

    async function startLogin(key: string): Promise<void> {
      state.loginStates.set(key, { state: 'waiting', message: '正在打开登录窗口…' });
      render();
      try {
        const snapshot = await ctx.invoke<LoginSnapshot>('login', [key]);
        state.loginStates.set(key, snapshot);
      } catch (error) {
        state.loginStates.set(key, {
          state: 'failed',
          message: error instanceof Error ? error.message : String(error),
        });
        toast(zh.failed);
      }
      render();
    }

    async function pollLogins(): Promise<void> {
      const waiting = [...state.loginStates.entries()].filter(([, snapshot]) => snapshot.state === 'waiting');
      for (const [key] of waiting) {
        try {
          const snapshot = await ctx.invoke<LoginSnapshot>('loginStatus', [key]);
          const previous = state.loginStates.get(key);
          state.loginStates.set(key, snapshot);
          if (snapshot.state === 'done' && previous?.state !== 'done') {
            state.courses.delete(key);
            toast(`已登录「${serverByKey(key)?.name ?? key}」`);
            await refreshOverview();
          } else if (snapshot.state === 'failed') {
            toast(snapshot.message ?? zh.failed);
            render();
          } else if (snapshot.state === 'waiting') {
            render();
          }
        } catch {
          // 面板卸载或临时失败，下一拍再试。
        }
      }
    }

    ctx.interval(() => void pollLogins(), 1500);

    root.addEventListener(
      'click',
      (event) => {
        const target = (event.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
        if (!target) return;
        const action = target.dataset.action;
        const key = target.dataset.key ?? '';
        if (action === 'login' && key) {
          void startLogin(key);
        } else if (action === 'logout' && key) {
          // 先本地生效，再等服务端确认：按钮点下去就要有反应。
          const server = state.overview?.servers.find((entry) => entry.key === key);
          if (server) server.logged = false;
          if (state.overview) {
            state.overview.loggedCount = state.overview.servers.filter((entry) => entry.logged).length;
          }
          state.courses.delete(key);
          state.loginStates.delete(key);
          toast(zh.loggedOut);
          render();
          void ctx
            .invoke('logout', [key])
            .then(() => refreshOverview())
            .catch((error: unknown) => {
              toast(error instanceof Error ? error.message : String(error));
              return refreshOverview();
            });
        } else if (action === 'detail' && key) {
          void openDetail(key, target.dataset.classroom ?? '', target.dataset.name ?? '', target.dataset.classLabel);
        } else if (action === 'back') {
          state.detail = null;
          state.detailRows = [];
          render();
        } else if (action === 'tab' && state.detail) {
          state.detail.tab = target.dataset.tab ?? 'all';
          render();
        } else if (action === 'check') {
          void ctx
            .invoke<{ ok: boolean; error: string | null; overview: Overview }>('check')
            .then((result) => {
              state.overview = result.overview;
              toast(result.ok ? zh.checkDone : `${zh.checkFailed}：${result.error ?? ''}`);
              render();
            })
            .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error)));
        } else if (action === 'reset') {
          const logged = state.overview?.servers.filter((server) => server.logged) ?? [];
          void Promise.all(logged.map((server) => ctx.invoke('logout', [server.key])))
            .then(() => {
              state.courses.clear();
              state.loginStates.clear();
              state.detail = null;
              return refreshOverview();
            })
            .catch(() => {});
        }
      },
      { signal: ctx.signal },
    );

    await refreshOverview();
  },
};

interface ChaoxingUserView {
  name: string;
  school?: string;
  fid?: string;
}

interface ChaoxingCourseRow {
  courseId: string;
  classId: string;
  name: string;
  className?: string;
  teacher?: string;
}

interface ChaoxingOverview {
  logged: boolean;
  savedAt: number | null;
  user: ChaoxingUserView | null;
}

interface ChaoxingCoursesResult {
  courses: ChaoxingCourseRow[];
  user: ChaoxingUserView | null;
  fetchedAt: number;
  error?: string;
}

const chaoxingPanel: WebUiPanel = {
  mount: async (ctx: WebUiPanelContext) => {
    const doc = ctx.root.ownerDocument;
    ctx.root.classList.add('ytk');
    const style = doc.createElement('style');
    style.textContent = CSS;
    const wrap = doc.createElement('div');
    wrap.className = 'wrap';
    ctx.root.append(style, wrap);

    const el = (tag: string, className = '', text?: string): HTMLElement => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };

    let overview: ChaoxingOverview | null = null;
    let courses: ChaoxingCourseRow[] = [];
    let error = '';
    let waiting = false;
    let loading = true;
    let detail: { courseId: string; classId: string; name: string; classLabel: string } | null = null;
    let detailRows: FeedRow[] = [];
    let detailLoading = false;
    let detailError = '';

    const render = () => {
      wrap.innerHTML = '';
      if (loading && !overview) {
        wrap.append(el('div', 'empty', zh.loading));
        return;
      }
      if (waiting) {
        const box = el('div', 'waiting');
        box.append(el('span', 'spin'), el('div', '', zh.chaoxingWaiting));
        wrap.append(box);
        return;
      }
      if (!overview?.logged) {
        const hero = el('div', 'block');
        const head = el('div', 'block-head');
        const title = el('div', 'block-title');
        title.append(el('h2', '', zh.chaoxingTitle), el('p', '', 'chaoxing.com · 学习通'));
        head.append(title);
        const body = el('div');
        body.append(
          el('p', '', zh.chaoxingDesc),
          el('div', 'empty', zh.chaoxingNote),
        );
        const actions = el('div', 'actions');
        const button = el('button', 'server', zh.chaoxingLogin) as HTMLButtonElement;
        button.style.setProperty('--sc', '#F5A524');
        button.style.setProperty('--sc-soft', '#F5A52422');
        button.addEventListener('click', () => void startLogin(), { signal: ctx.signal });
        actions.append(button);
        const blockBody = el('div');
        blockBody.append(body, actions);
        hero.append(head, blockBody, error ? el('div', 'error', error) : el('div'));
        wrap.append(hero);
        return;
      }

      if (detail) {
        wrap.append(renderDetail(detail));
        return;
      }

      const header = el('div', 'head-row');
      const headText = el('div');
      const user = overview.user;
      const who = user ? `${user.name}${user.school ? ` · ${user.school}` : ''}` : '学习通';
      headText.append(el('h1', '', zh.chaoxingCourses), el('p', '', `${who} · ${zh.chaoxingCoursesDesc(courses.length)}`));
      const actions = el('div', 'actions');
      const refresh = el('button', 'ghost', zh.chaoxingRefresh) as HTMLButtonElement;
      refresh.addEventListener('click', () => void loadCourses().then(render), { signal: ctx.signal });
      const logout = el('button', 'danger', zh.logout) as HTMLButtonElement;
      logout.addEventListener('click', () => void doLogout(), { signal: ctx.signal });
      actions.append(refresh, logout);
      header.append(headText, actions);
      wrap.append(header);

      if (error) wrap.append(el('div', 'error', error));
      const grid = el('div', 'courses');
      for (const course of courses) {
        const card = el('article', 'course') as HTMLElement;
        card.style.cursor = 'pointer';
        card.style.setProperty('--sc', '#F5A524');
        card.style.setProperty('--sc-soft', '#F5A52422');
        const classLabel = course.className && course.className !== course.name ? course.className : '';
        card.addEventListener(
          'click',
          () => void openDetail(course.courseId, course.classId, course.name, classLabel),
          { signal: ctx.signal },
        );
        const top = el('div', 'course-top');
        top.append(el('span', 'badge', '在读'));
        card.append(top, el('h3', '', course.name), el('div', 'sub', classLabel || course.teacher || ''));
        card.append(el('span', 'go', '查看详情 →'));
        grid.append(card);
      }
      if (!courses.length && !error) grid.append(el('div', 'empty', zh.chaoxingEmpty));
      wrap.append(grid, el('div', 'empty', zh.chaoxingNote));
    };

    const renderDetail = (d: { courseId: string; classId: string; name: string; classLabel: string }): HTMLElement => {
      const container = el('div');
      const back = el('button', 'back', '← ' + zh.chaoxingBack) as HTMLButtonElement;
      back.addEventListener(
        'click',
        () => {
          detail = null;
          detailRows = [];
          detailError = '';
          render();
        },
        { signal: ctx.signal },
      );
      container.append(back);

      const hero = el('section', 'detail-hero');
      hero.style.setProperty('--sc', '#F5A524');
      const body = el('div');
      body.append(el('h1', '', d.name));
      body.append(el('p', '', [d.classLabel, '学习通'].filter(Boolean).join(' · ')));
      const right = el('div', 'detail-server');
      right.append(doc.createTextNode('作业 / 考试'));
      right.append(el('b', '', `${detailRows.length} 项`));
      hero.append(body, right);
      container.append(hero);

      if (detailError) container.append(el('div', 'error', `${zh.detailError}：${detailError}`));
      if (detailLoading) container.append(el('div', 'empty', zh.loading));
      if (!detailLoading && !detailRows.length && !detailError) {
        container.append(el('div', 'empty', zh.chaoxingDetailEmpty));
      }
      const grid = el('div', 'feeds');
      for (const row of detailRows) {
        const item = el('article', 'feed');
        const icon = el('span', 'ficon', row.tag.slice(0, 1));
        icon.style.background = `${row.color}22`;
        icon.style.color = row.color;
        const body = el('div', 'fbody');
        body.append(el('div', 'ftitle', row.title));
        if (row.sub) body.append(el('div', 'fsub', row.sub));
        if (row.timeText) body.append(el('div', 'ftime', row.timeText));
        const tag = el('span', 'ftag', row.tag);
        tag.style.background = `${row.color}22`;
        tag.style.color = row.color;
        item.append(icon, body, tag);
        grid.append(item);
      }
      container.append(grid);
      return container;
    };

    const openDetail = async (courseId: string, classId: string, name: string, classLabel: string) => {
      detail = { courseId, classId, name, classLabel };
      detailRows = [];
      detailError = '';
      detailLoading = true;
      render();
      try {
        const result = await ctx.invoke<DetailResult>('detail', [courseId, classId]);
        detailRows = result.rows;
        detailError = result.error ?? '';
      } catch (err) {
        detailError = err instanceof Error ? err.message : String(err);
      } finally {
        detailLoading = false;
        if (detail) render();
      }
    };

    const loadCourses = async () => {
      try {
        const result = await ctx.invoke<ChaoxingCoursesResult>('courses');
        courses = result.courses;
        error = result.error ?? '';
        if (result.user && overview) overview = { ...overview, user: result.user };
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    };

    const loadOverview = async () => {
      try {
        overview = await ctx.invoke<ChaoxingOverview>('overview');
        if (overview.logged) await loadCourses();
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      } finally {
        loading = false;
      }
      render();
    };

    const startLogin = async () => {
      waiting = true;
      error = '';
      render();
      try {
        await ctx.invoke<LoginSnapshot>('login');
      } catch (err) {
        waiting = false;
        error = err instanceof Error ? err.message : String(err);
        render();
      }
    };

    const pollLogin = async () => {
      if (!waiting) return;
      try {
        const snapshot = await ctx.invoke<LoginSnapshot>('loginStatus', ['chaoxing']);
        if (snapshot.state === 'done') {
          waiting = false;
          loading = true;
          await loadOverview();
        } else if (snapshot.state === 'failed') {
          waiting = false;
          error = snapshot.message ?? zh.failed;
          render();
        }
      } catch {
        // 下一拍再试。
      }
    };

    const doLogout = async () => {
      if (overview) overview = { ...overview, logged: false, user: null };
      courses = [];
      render();
      try {
        await ctx.invoke('logout');
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        render();
      }
    };

    ctx.interval(() => void pollLogin(), 1500);
    await loadOverview();
  },
};

const panels: Record<string, WebUiPanel> = {
  timetable: timetablePanel,
  yuketang: yuketangPanel,
  chaoxing: chaoxingPanel,
};

export default { panels };
