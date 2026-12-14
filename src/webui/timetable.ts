/**
 * 「课表」页签：导入、按周看、改学期与节次。
 *
 * 解析在浏览器里做完（xls/xlsx 用 SheetJS，csv/tsv 自己拆，ics 自己读），
 * 只把解析好的结构交给服务端落盘，服务端不认文件格式。
 */
import type { WebUiPanel, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import * as XLSX from 'xlsx';
import {
  DEFAULT_PERIODS,
  occurrencesInWeek,
  type EntryOccurrence,
  type PeriodSlot,
  type Timetable,
} from '../timetable/model.ts';
import { parseIcs, parseTimetable, type TimetableDraft } from '../timetable/parse.ts';
import { csvTemplate, parseCsvDocument, toCsv } from '../timetable/csv.ts';

interface OverviewData {
  timetable: Timetable | null;
  currentWeek: number | null;
  today: EntryOccurrence[];
  upcoming: EntryOccurrence[];
  todayDate: string;
  remindMinutes: number;
}

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 今天没课 / 今天的课上完了 的文案。按日期取一句，同一天刷新不会跳。 */
const COPY = {
  noClassToday: [
    '今天没有课，不要忘了陪陪她呀',
    '今日无课程，愿你拥有轻松的一天',
    '今天没有课，把今天的时间交给你自己',
    '今日无课，把时间花在热爱上',
    '无课的一天，适合做点喜欢的事',
  ],
  doneToday: [
    '今日学业进度：100%',
    '辛苦啦，接下来的时间交给自己',
    '今日课程结束啦，愿接下来的时间轻松一点',
    '今日课程已落幕，晚风与你都自由',
    '今天的课上完了，多陪陪她哦',
  ],
};

/** 同一天固定同一句。 */
function pickLine(lines: readonly string[], seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return lines[Math.abs(hash) % lines.length] ?? lines[0] ?? '';
}

/** 触发一次本地下载；内容不进网络。 */
function download(doc: Document, filename: string, content: string): void {
  const view = doc.defaultView;
  if (!view) return;
  // 模板与导出都带 BOM，Excel 打开不会乱码。
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = view.URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  doc.body.append(anchor);
  anchor.click();
  anchor.remove();
  view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
}

const text = {
  loading: '正在读取课表…',
  emptyTitle: '还没有课表',
  emptyDesc:
    '三种来源随便挑一个：教务系统导出的课表（.xls / .xlsx）、WakeUp 课程表的 CSV 模板、手机日历导出的 .ics。文件只在本机解析。',
  import: '导入课表',
  reimport: '重新导入',
  clear: '清除课表',
  settings: '课表设置',
  adjust: '临时调整',
  adjustHint: '只影响选中的那一天：停课、改时间地点，或者临时加一节课。',
  cancelClass: '停课',
  editClass: '改时间',
  addClass: '加一节课',
  undo: '撤销',
  date: '日期',
  courseName: '课程名',
  startTime: '开始',
  endTime: '结束',
  room: '地点',
  noClassThatDay: '这天没有课。',
  adjustDone: '已更新这一天的课表',
  noAdjust: '这天还没有临时调整。',
  back: '返回课表',
  week: '第 {n} 周',
  total: '共 {n} 周',
  today: '今天',
  collect: '挑选文件',
  pasteTitle: '或者直接粘贴',
  pasteHint: '从 Excel 里框选复制粘贴过来也行（Tab 分隔）；已经是 CSV 文本也可以直接贴。',
  pastePlaceholder: '课程名称,星期,开始节数,结束节数,老师,地点,周数',
  templateHint: '没有导出文件也能手填：下载模板，按行填好再用上面的「选择文件」导进来。',
  pickFile: '选择课表文件…',
  noFile: '支持 .xls / .xlsx / .csv / .ics',
  downloadTemplate: '下载 CSV 模板',
  exportCsv: '导出当前课表（CSV）',
  csvNote: '都带 BOM，Excel 双击就能开；导出的文件含学期开始日与节次表，能原样导回来。',
  templateSaved: '模板已下载（UTF-8 带 BOM，Excel 直接打开）',
  csvSaved: '课表已导出成 CSV',
  parse: '解析',
  confirm: '确认导入',
  cancel: '取消',
  termStart: '学期第 1 周周一',
  termStartHint: '周次靠它换算成日期，填错会让整张表错位。',
  tableName: '表名',
  maxWeek: '共几周',
  periodsTitle: '节次时间',
  periodsHint: '第几节几点上课，按学校的填。',
  imported: '导入成功：{n} 门课 / {m} 个时段',
  parseFailed: '没解析出来',
  warnings: '这些问题被跳过了：',
  currentWeekUnknown: '学期还没开始或已结束',
  nextClass: '接下来',
  save: '保存',
  saved: '已保存',
  cleared: '课表已清除',
  remindHint: '上课前 {n} 分钟提醒（可在扩展配置里改）',
  entryCount: '{n} 个上课时段',
};

function el(doc: Document, tag: string, className = '', content?: string): HTMLElement {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function fmt(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));
}

/* 颜色全部取自宿主主题变量，明暗跟随 Coopanion 设置。 */
const CSS = `
.tbl { --fg:var(--ink,#1b1a1e); --muted:var(--ink-dim,#8b8b8f); --line:var(--line,#e3e4e3); --card:var(--sheet,#fbfbfb);
  --soft:var(--sheet-2,#f2f3f2); --edge-2:var(--line-2,#d0d2d0); color:var(--fg); }
.tbl .wrap { display:flex; flex-direction:column; gap:14px; padding:8px 20px 32px; }
.tbl .bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.tbl .bar h1 { font-size:18px; margin:0; font-weight:650; }
.tbl .bar .spacer { flex:1; }
.tbl .sub { color:var(--muted); font-size:12px; }
.tbl button { font:inherit; border:1px solid var(--line); background:var(--card); color:inherit; border-radius:8px; padding:6px 12px; cursor:pointer; }
.tbl button:hover { border-color:var(--accent,#00a870); color:var(--accent,#00a870); }
.tbl button.primary { background:var(--accent,#00a870); border-color:var(--accent,#00a870); color:var(--on-accent,#fff); }
.tbl button.ghost { border-color:transparent; color:var(--muted); }
.tbl button:disabled { opacity:.5; cursor:default; }
.tbl .card { border:1px solid var(--line); border-radius:12px; padding:14px; background:var(--card); }
.tbl .empty-state { text-align:center; padding:40px 20px; }
.tbl .empty-state h2 { font-size:16px; margin:0 0 8px; }
.tbl .empty-state p { color:var(--muted); font-size:13px; line-height:1.7; max-width:560px; margin:0 auto 16px; }
.tbl .grid-scroll { overflow-x:auto; }
.tbl table { border-collapse:collapse; width:100%; min-width:720px; table-layout:fixed; }
.tbl th, .tbl td { border:1px solid var(--line); padding:0; font-size:12px; }
.tbl th { background:var(--soft); font-weight:600; padding:6px 4px; }
.tbl td.period { width:72px; text-align:center; color:var(--muted); font-size:11px; line-height:1.2; padding:4px 2px; vertical-align:middle; }
.tbl td.period b { display:block; color:var(--fg); font-size:11px; font-weight:600; }
.tbl td.period i { font-style:normal; font-size:10px; }
.tbl td.slot { height:38px; padding:2px; vertical-align:stretch; }
.tbl .lesson { height:100%; min-height:34px; border-radius:6px; padding:4px 6px; line-height:1.25; color:#fff; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:1px; text-align:center; overflow:hidden; }
.tbl .lesson b { font-size:12px; font-weight:600; }
.tbl .lesson i { font-size:10px; font-style:normal; opacity:.85; }
.tbl .lesson span { font-size:10px; opacity:.9; }
.tbl .today-col { background:color-mix(in srgb,var(--accent,#00a870) 9%,var(--card)); }
.tbl .today-row { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
.tbl .today-status { margin-top:10px; font-size:13px; line-height:1.6; color:var(--fg); }
.tbl .today-status[data-state=free] { color:var(--muted); }
.tbl .today-status[data-state=done] { color:var(--ok,#19815e); }
.tbl .chip { border:1px solid var(--line); border-radius:999px; padding:3px 10px; font-size:12px; color:var(--muted); }
.tbl .next { display:flex; flex-direction:column; gap:6px; font-size:13px; }
.tbl .next div { display:flex; gap:8px; align-items:baseline; }
.tbl .next i { color:var(--muted); font-style:normal; font-size:12px; min-width:88px; }
.tbl textarea, .tbl input[type=text], .tbl input[type=date], .tbl input[type=number], .tbl input[type=time] {
  font:inherit; font-size:13px; width:100%; border:1px solid var(--edge-2); border-radius:8px; padding:8px; background:var(--card); color:inherit; box-sizing:border-box;
}
.tbl textarea { min-height:150px; font-family:ui-monospace,Consolas,monospace; resize:vertical; }
.tbl .field { display:flex; flex-direction:column; gap:6px; margin-bottom:12px; }
.tbl .field label { font-size:12px; color:var(--muted); }
.tbl .file-actions { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-top:8px; }
.tbl .hidden-file { display:none; }
.tbl .file-actions button { background:var(--soft); border-color:var(--edge-2); color:var(--fg); font-weight:500; }
.tbl .file-actions button:hover { border-color:var(--accent,#00a870); color:var(--accent,#00a870); }
.tbl .file-actions button.primary { background:var(--accent,#00a870); border-color:var(--accent,#00a870); color:var(--on-accent,#fff); }
.tbl .file-actions button.primary:hover { filter:brightness(1.06); color:var(--on-accent,#fff); }
.tbl .adjust-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:8px 0; border-top:1px solid var(--line); }
.tbl .adjust-row:first-of-type { border-top:0; }
.tbl .adjust-row .grow { flex:1; min-width:180px; font-size:13px; }
.tbl .adjust-row input { width:auto; min-width:104px; }
.tbl .adjust-row input[type=text] { min-width:150px; }
.tbl .row2 { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
.tbl .warn { border-left:3px solid var(--warn,#96743b); background:color-mix(in srgb,var(--warn,#96743b) 12%,transparent); padding:8px 10px; font-size:12px; border-radius:6px; color:var(--fg); white-space:pre-wrap; }
.tbl .ok { border-left:3px solid var(--ok,#19815e); background:color-mix(in srgb,var(--ok,#19815e) 12%,transparent); padding:8px 10px; font-size:12px; border-radius:6px; }
.tbl .periods { display:grid; grid-template-columns:repeat(auto-fill,minmax(190px,1fr)); gap:8px; }
.tbl .periods .p { display:grid; grid-template-columns:28px 1fr 1fr; gap:6px; align-items:center; font-size:12px; }
.tbl .periods .p b { color:var(--muted); font-weight:500; }
`;

const timetablePanel: WebUiPanel = {
  mount: async (ctx: WebUiPanelContext) => {
    const doc = ctx.root.ownerDocument;
    ctx.root.classList.add('tbl');
    const style = doc.createElement('style');
    style.textContent = CSS;
    const wrap = el(doc, 'div', 'wrap');
    const toast = el(doc, 'div', 'toast sub');
    ctx.root.append(style, wrap, toast);

    let overview: OverviewData | null = null;
    let loading = true;
    let error = '';
    let view: 'week' | 'import' | 'settings' | 'adjust' = 'week';
    let adjustDate = '';
    let dayData: { date: string; items: Array<{ id: string; course: string; start: string; end: string; room?: string; teacher?: string }>; exceptions: Array<{ id: string; kind: string; course?: string; start?: string; end?: string; room?: string }> } | null = null;
    let shownWeek: number | null = null;
    let pending: { result: TimetableDraft | null; format: string; warnings: string[]; error: string } | null = null;
    let importing = false;

    const say = (message: string) => {
      toast.textContent = message;
      const timer = doc.defaultView?.setTimeout(() => {
        if (toast.textContent === message) toast.textContent = '';
      }, 2600);
      void timer;
    };

    const load = async () => {
      try {
        overview = await ctx.invoke<OverviewData>('overview');
        shownWeek = overview.currentWeek ?? 1;
        error = '';
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      } finally {
        loading = false;
        render();
      }
    };

    const render = () => {
      wrap.innerHTML = '';
      if (loading) {
        wrap.append(el(doc, 'div', 'sub', text.loading));
        return;
      }
      if (error) {
        wrap.append(el(doc, 'div', 'warn', error));
        return;
      }
      if (view === 'import') wrap.append(renderImport());
      else if (view === 'adjust') wrap.append(renderAdjust());
      else if (view === 'settings') wrap.append(renderSettings());
      else if (overview?.timetable) wrap.append(renderWeek());
      else wrap.append(renderEmpty());
    };

    const button = (label: string, onClick: () => void, className = ''): HTMLButtonElement => {
      const node = el(doc, 'button', className, label) as HTMLButtonElement;
      node.addEventListener('click', onClick, { signal: ctx.signal });
      return node;
    };

    function renderEmpty(): HTMLElement {
      const box = el(doc, 'div', 'card empty-state');
      box.append(el(doc, 'h2', '', text.emptyTitle), el(doc, 'p', '', text.emptyDesc));
      box.append(button(text.import, () => {
        view = 'import';
        pending = null;
        render();
      }, 'primary'));
      return box;
    }

    function renderWeek(): HTMLElement {
      const timetable = overview!.timetable as Timetable;
      const week = shownWeek ?? overview!.currentWeek ?? 1;
      const container = el(doc, 'div');

      const bar = el(doc, 'div', 'bar');
      const title = el(doc, 'div');
      title.append(el(doc, 'h1', '', timetable.name));
      const meta = el(
        doc,
        'div',
        'sub',
        `${fmt(text.week, { n: week })} · ${fmt(text.total, { n: timetable.maxWeek })} · ${fmt(text.entryCount, {
          n: timetable.entries.length,
        })}${overview!.remindMinutes > 0 ? ` · ${fmt(text.remindHint, { n: overview!.remindMinutes })}` : ''}`,
      );
      title.append(meta);
      bar.append(
        title,
        el(doc, 'div', 'spacer'),
        button('‹', () => {
          shownWeek = Math.max(1, week - 1);
          render();
        }),
        button('›', () => {
          shownWeek = Math.min(timetable.maxWeek, week + 1);
          render();
        }),
        button(text.today === '今天' && overview!.currentWeek ? `回到第 ${overview!.currentWeek} 周` : '本周', () => {
          shownWeek = overview!.currentWeek ?? 1;
          render();
        }),
        button(text.import, () => {
          view = 'import';
          pending = null;
          render();
        }),
        button(text.adjust, () => {
          view = 'adjust';
          adjustDate = overview!.todayDate;
          void loadDay(adjustDate);
        }),
        button(text.settings, () => {
          view = 'settings';
          render();
        }),
      );
      container.append(bar, renderNext());

      const mondayMs = mondayOf(timetable.termStartDate, week);
      const items = occurrencesInWeek(timetable, week);
      const byDay = Array.from({ length: 7 }, (_, index) => items.filter((item) => item.day === index + 1));

      const scroller = el(doc, 'div', 'grid-scroll card');
      const table = el(doc, 'table');
      const head = el(doc, 'tr');
      head.append(el(doc, 'th', '', '节次'));
      byDay.forEach((dayItems, index) => {
        const dateMs = mondayMs == null ? null : mondayMs + index * 86_400_000;
        const label = WEEKDAYS[index] ?? '';
        const date = dateMs == null ? '' : `${new Date(dateMs).getMonth() + 1}/${new Date(dateMs).getDate()}`;
        const isToday = overview!.todayDate === (dateMs == null ? '' : ymd(dateMs));
        head.append(el(doc, 'th', isToday ? 'today-col' : '', `${label} ${date}`));
      });
      const thead = el(doc, 'thead');
      thead.append(head);
      table.append(thead);

      const used = new Set<number>();
      for (const entry of items) {
        for (let index = entry.entry.startPeriod; index <= entry.entry.endPeriod; index += 1) used.add(index);
      }
      // 按实际用到的节次排行，缺节次表也照样有行（否则 rowspan 会错位）。
      const maxUsed = used.size ? Math.max(...used) : 0;
      const rows: PeriodSlot[] = [];
      for (let index = 1; index <= maxUsed; index += 1) {
        if (!used.has(index)) continue;
        rows.push(timetable.periods.find((slot) => slot.index === index) ?? { index, start: '', end: '' });
      }
      if (!rows.length) rows.push(...DEFAULT_PERIODS.slice(0, 6));

      // 一次课占几节，就要用 rowspan 真正占住几行；被上面的块盖住的行不再画格子。
      const covered = new Set<string>();
      const tbody = el(doc, 'tbody');
      for (const slot of rows) {
        const tr = el(doc, 'tr');
        const periodCell = el(doc, 'td', 'period');
        periodCell.append(el(doc, 'b', '', `第 ${slot.index} 节`));
        // 节次表还是默认那份时不显示钟点，免得 08:00 这种错时间误导人。
        const tableTrusted = (timetable.periodsOrigin ?? 'default') !== 'default';
        if (tableTrusted && slot.start && slot.end) periodCell.append(el(doc, 'i', '', `${slot.start}-${slot.end}`));
        tr.append(periodCell);
        byDay.forEach((dayItems, index) => {
          const key = `${index}:${slot.index}`;
          if (covered.has(key)) return;
          const dateMs = mondayMs == null ? null : mondayMs + index * 86_400_000;
          const isToday = overview!.todayDate === (dateMs == null ? '' : ymd(dateMs));
          const cell = el(doc, 'td', `slot${isToday ? ' today-col' : ''}`) as HTMLTableCellElement;
          const starting = dayItems.filter((item) => item.entry.startPeriod === slot.index);
          if (!starting.length) {
            tr.append(cell);
            return;
          }
          let span = 1;
          for (const item of starting) {
            const length = Math.max(1, item.entry.endPeriod - item.entry.startPeriod + 1);
            span = Math.max(span, length);
            for (let offset = 1; offset < length; offset += 1) covered.add(`${index}:${slot.index + offset}`);
          }
          cell.rowSpan = span;          for (const item of starting) {
            const block = el(doc, 'div', 'lesson');
            block.style.background = item.entry.color ?? '#2F7CF6';
            block.append(el(doc, 'b', '', item.entry.course + (item.adjusted ? ' ·临时' : '')));
            block.append(el(doc, 'i', '', `${item.start}-${item.end}`));
            const room = item.entry.room ?? '';
            const teacher = item.entry.teacher ?? '';
            if (room || teacher) block.append(el(doc, 'span', '', [room, teacher].filter(Boolean).join(' · ')));
            cell.append(block);
          }
          tr.append(cell);
        });
        tbody.append(tr);
      }
      table.append(tbody);
      scroller.append(table);

      const wide = el(doc, 'div', 'card');
      wide.append(el(doc, 'div', 'sub', '整周课程'));
      const list = el(doc, 'div', 'next');
      const sorted = [...items].sort((a, b) => a.startAt - b.startAt);
      if (!sorted.length) list.append(el(doc, 'div', 'sub', '这周没有课。'));
      for (const item of sorted) {
        const row = el(doc, 'div');
        row.append(
          el(doc, 'i', '', `${WEEKDAYS[item.day - 1] ?? ''} ${item.start}-${item.end}`),
          el(doc, 'span', '', item.entry.course + (item.entry.room ? ` · ${item.entry.room}` : '')),
        );
        list.append(row);
      }
      wide.append(list);

      container.append(scroller, wide);
      return container;
    }

    function renderNext(): HTMLElement {
      const card = el(doc, 'div', 'card');
      const now = Date.now();
      const today = overview!.today;
      // 已经下课的不再占位：只留正在上 和 还没开始的。
      const remaining = today
        .filter((item) => item.endAt > now)
        .sort((a, b) => a.startAt - b.startAt);

      const head = el(doc, 'div', 'today-row');
      head.append(el(doc, 'b', '', `${text.today}（${overview!.todayDate}）`));
      for (const item of remaining) {
        const ongoing = item.startAt <= now;
        head.append(
          el(doc, 'span', 'chip', `${ongoing ? '上课中 ' : ''}${item.start} ${item.entry.course}`),
        );
      }
      card.append(head);

      if (!remaining.length) {
        const done = today.length > 0;
        const line = pickLine(done ? COPY.doneToday : COPY.noClassToday, overview!.todayDate + (done ? 'done' : 'free'));
        const status = el(doc, 'div', 'today-status', line);
        status.dataset.state = done ? 'done' : 'free';
        card.append(status);
        return card;
      }

      const next = remaining.filter((item) => item.startAt > now).slice(0, 3);
      if (next.length) {
        const box = el(doc, 'div', 'next');
        box.append(el(doc, 'div', 'sub', text.nextClass));
        for (const item of next) {
          const row = el(doc, 'div');
          row.append(
            el(doc, 'i', '', `${item.start}-${item.end}`),
            el(doc, 'span', '', item.entry.course + (item.entry.room ? ` · ${item.entry.room}` : '')),
          );
          box.append(row);
        }
        card.append(box);
      }
      return card;
    }

    function renderImport(): HTMLElement {
      const container = el(doc, 'div');
      const bar = el(doc, 'div', 'bar');
      bar.append(
        el(doc, 'h1', '', text.import),
        el(doc, 'div', 'spacer'),
        button(text.back, () => {
          view = 'week';
          pending = null;
          render();
        }, 'ghost'),
      );
      container.append(bar);

      const card = el(doc, 'div', 'card');
      const fileField = el(doc, 'div', 'field');
      fileField.append(el(doc, 'label', '', '.xls / .xlsx / .csv / .ics —— 由教务系统或 WakeUp 导出，只在本机读'));
      const input = doc.createElement('input') as HTMLInputElement;
      input.type = 'file';
      input.accept = '.xls,.xlsx,.csv,.tsv,.txt,.ics';
      input.className = 'hidden-file';
      const picked = el(doc, 'span', 'sub', text.noFile);
      input.addEventListener(
        'change',
        () => {
          const file = input.files?.[0];
          if (!file) return;
          picked.textContent = file.name;
          void readFile(file);
        },
        { signal: ctx.signal },
      );
      const pickRow = el(doc, 'div', 'file-actions');
      pickRow.append(
        button(text.pickFile, () => input.click(), 'primary'),
        picked,
      );
      fileField.append(input, pickRow);
      fileField.append(el(doc, 'div', 'sub', text.templateHint));
      const csvRow = el(doc, 'div', 'file-actions');
      csvRow.append(
        button(text.downloadTemplate, () => {
          download(doc, '课表模板.csv', csvTemplate());
          say(text.templateSaved);
        }),
        overview?.timetable
          ? button(text.exportCsv, () => {
              download(doc, `${overview!.timetable!.name || '课表'}.csv`, toCsv(overview!.timetable as Timetable));
              say(text.csvSaved);
            })
          : el(doc, 'span'),
      );
      csvRow.append(el(doc, 'span', 'sub', text.csvNote));
      fileField.append(csvRow);
      card.append(fileField);

      const pasteField = el(doc, 'div', 'field');
      pasteField.append(el(doc, 'label', '', text.pasteTitle), el(doc, 'div', 'sub', text.pasteHint));
      const area = doc.createElement('textarea');
      area.placeholder = text.pastePlaceholder;
      pasteField.append(area);
      card.append(pasteField);

      card.append(button(text.parse, () => {
        const raw = area.value.trim();
        if (!raw) {
          pending = { result: null, format: '', warnings: [], error: '先粘贴课表内容，或者选一个文件。' };
          render();
          return;
        }
        pending = previewFromText(raw);
        render();
      }, 'primary'));

      container.append(card);

      if (pending) {
        const box = el(doc, 'div', 'card');
        if (pending.error) {
          box.append(el(doc, 'div', 'warn', `${text.parseFailed}：${pending.error}`));
        } else if (pending.result) {
          const draft = pending.result;
          box.append(
            el(doc, 'div', 'ok', `${pending.format} · ${fmt(text.imported, { n: new Set(draft.entries.map((entry) => entry.course)).size, m: draft.entries.length })}`),
          );
          const row2 = el(doc, 'div', 'row2');
          const nameField = el(doc, 'div', 'field');
          nameField.append(el(doc, 'label', '', text.tableName));
          const nameInput = doc.createElement('input') as HTMLInputElement;
          nameInput.type = 'text';
          nameInput.value = draft.name;
          nameInput.addEventListener('input', () => {
            draft.name = nameInput.value;
          }, { signal: ctx.signal });
          nameField.append(nameInput);

          const termField = el(doc, 'div', 'field');
          termField.append(el(doc, 'label', '', text.termStart));
          const termInput = doc.createElement('input') as HTMLInputElement;
          termInput.type = 'date';
          termInput.value = draft.termStartDate;
          termInput.addEventListener('change', () => {
            if (termInput.value) draft.termStartDate = termInput.value;
          }, { signal: ctx.signal });
          termField.append(termInput, el(doc, 'div', 'sub', text.termStartHint));
          row2.append(nameField, termField);
          box.append(row2);

          if (pending.warnings.length) {
            box.append(el(doc, 'div', 'warn', `${text.warnings}\n${pending.warnings.slice(0, 6).join('\n')}`));
          }
          const confirm = button(text.confirm, () => {
            void doImport({ ...draft });
          }, 'primary');
          const cancel = button(text.cancel, () => {
            pending = null;
            view = 'week';
            render();
          }, 'ghost');
          const actions = el(doc, 'div', 'bar');
          actions.append(confirm, cancel);
          box.append(actions);
        }
        container.append(box);
      }
      return container;
    }

    /** 某一天的临时调整：列当天的课，可停课/改时间；下面能临时加课。 */
    function renderAdjust(): HTMLElement {
      const container = el(doc, 'div');
      const bar = el(doc, 'div', 'bar');
      bar.append(
        el(doc, 'h1', '', text.adjust),
        el(doc, 'div', 'spacer'),
        button(text.back, () => {
          view = 'week';
          render();
        }, 'ghost'),
      );
      container.append(bar, el(doc, 'div', 'sub', text.adjustHint));

      const dateCard = el(doc, 'div', 'card');
      const dateField = el(doc, 'div', 'field');
      dateField.append(el(doc, 'label', '', text.date));
      const dateInput = doc.createElement('input') as HTMLInputElement;
      dateInput.type = 'date';
      dateInput.value = adjustDate;
      dateInput.addEventListener('change', () => {
        if (!dateInput.value) return;
        adjustDate = dateInput.value;
        void loadDay(adjustDate);
      }, { signal: ctx.signal });
      dateField.append(dateInput);
      dateCard.append(dateField);

      const items = dayData?.items ?? [];
      if (!items.length) dateCard.append(el(doc, 'div', 'sub', text.noClassThatDay));
      for (const item of items) {
        const row = el(doc, 'div', 'adjust-row');
        const info = el(doc, 'span', 'grow', `${item.start}-${item.end} ${item.course}${item.room ? ` · ${item.room}` : ''}`);
        const start = doc.createElement('input') as HTMLInputElement;
        start.type = 'time';
        start.value = item.start;
        const end = doc.createElement('input') as HTMLInputElement;
        end.type = 'time';
        end.value = item.end;
        row.append(
          info,
          start,
          end,
          button(text.editClass, () => {
            void submitAdjust({ kind: 'override', entryId: item.id, start: start.value, end: end.value });
          }),
          button(text.cancelClass, () => {
            void submitAdjust({ kind: 'cancel', entryId: item.id });
          }),
        );
        dateCard.append(row);
      }
      container.append(dateCard);

      const addCard = el(doc, 'div', 'card');
      const addRow = el(doc, 'div', 'adjust-row');
      const courseInput = doc.createElement('input') as HTMLInputElement;
      courseInput.type = 'text';
      courseInput.placeholder = text.courseName;
      const startInput = doc.createElement('input') as HTMLInputElement;
      startInput.type = 'time';
      startInput.value = '14:00';
      const endInput = doc.createElement('input') as HTMLInputElement;
      endInput.type = 'time';
      endInput.value = '15:40';
      const roomInput = doc.createElement('input') as HTMLInputElement;
      roomInput.type = 'text';
      roomInput.placeholder = text.room;
      addRow.append(
        courseInput,
        startInput,
        endInput,
        roomInput,
        button(text.addClass, () => {
          void submitAdjust({
            kind: 'add',
            course: courseInput.value,
            start: startInput.value,
            end: endInput.value,
            room: roomInput.value,
          });
        }, 'primary'),
      );
      addCard.append(addRow);
      container.append(addCard);

      const listed = dayData?.exceptions ?? [];
      const card = el(doc, 'div', 'card');
      card.append(el(doc, 'div', 'sub', listed.length ? '这天的调整' : text.noAdjust));
      for (const exception of listed) {
        const row = el(doc, 'div', 'adjust-row');
        const label =
          exception.kind === 'cancel'
            ? '停课'
            : exception.kind === 'add'
              ? `加课 ${exception.course ?? ''} ${exception.start ?? ''}`
              : `改时间 ${exception.start ?? ''}-${exception.end ?? ''}`;
        row.append(el(doc, 'span', 'grow', label), button(text.undo, () => void undoAdjust(exception.id)));
        card.append(row);
      }
      container.append(card);
      return container;
    }

    async function loadDay(date: string): Promise<void> {
      try {
        dayData = await ctx.invoke('day', [date]);
      } catch {
        dayData = { date, items: [], exceptions: [] };
      }
      render();
    }

    async function submitAdjust(payload: Record<string, unknown>): Promise<void> {
      try {
        const result = await ctx.invoke<{ ok: boolean; error?: string; overview?: OverviewData; day?: typeof dayData }>('adjust', [
          { date: adjustDate, ...payload },
        ]);
        if (!result.ok) {
          say(result.error ?? text.parseFailed);
          return;
        }
        if (result.overview) overview = result.overview;
        dayData = result.day ?? dayData;
        say(text.adjustDone);
        render();
      } catch (err) {
        say(err instanceof Error ? err.message : String(err));
      }
    }

    async function undoAdjust(id: string): Promise<void> {
      try {
        const result = await ctx.invoke<{ ok: boolean; overview?: OverviewData }>('undoAdjust', [id]);
        if (result.overview) overview = result.overview;
        await loadDay(adjustDate);
      } catch (err) {
        say(err instanceof Error ? err.message : String(err));
      }
    }
    function renderSettings(): HTMLElement {
      const timetable = overview!.timetable as Timetable;
      const container = el(doc, 'div');
      const bar = el(doc, 'div', 'bar');
      bar.append(
        el(doc, 'h1', '', text.settings),
        el(doc, 'div', 'spacer'),
        button(text.back, () => {
          view = 'week';
          render();
        }, 'ghost'),
      );
      container.append(bar);

      const card = el(doc, 'div', 'card');
      const row2 = el(doc, 'div', 'row2');
      const termField = el(doc, 'div', 'field');
      termField.append(el(doc, 'label', '', text.termStart));
      const termInput = doc.createElement('input') as HTMLInputElement;
      termInput.type = 'date';
      termInput.value = timetable.termStartDate;
      termField.append(termInput);
      const weekField = el(doc, 'div', 'field');
      weekField.append(el(doc, 'label', '', text.maxWeek));
      const weekInput = doc.createElement('input') as HTMLInputElement;
      weekInput.type = 'number';
      weekInput.min = '1';
      weekInput.max = '60';
      weekInput.value = String(timetable.maxWeek);
      weekField.append(weekInput);
      row2.append(termField, weekField);
      card.append(row2);

      card.append(el(doc, 'div', 'sub', text.periodsTitle), el(doc, 'div', 'sub', text.periodsHint));
      const grid = el(doc, 'div', 'periods');
      const inputs: Array<{ index: number; start: HTMLInputElement; end: HTMLInputElement }> = [];
      for (const slot of timetable.periods.length ? timetable.periods : DEFAULT_PERIODS) {
        const row = el(doc, 'div', 'p');
        row.append(el(doc, 'b', '', `${slot.index}`));
        const start = doc.createElement('input') as HTMLInputElement;
        start.type = 'time';
        start.value = slot.start;
        const end = doc.createElement('input') as HTMLInputElement;
        end.type = 'time';
        end.value = slot.end;
        row.append(start, end);
        grid.append(row);
        inputs.push({ index: slot.index, start, end });
      }
      card.append(grid);

      const actions = el(doc, 'div', 'bar');
      actions.append(
        button(text.save, () => {
          const periods: PeriodSlot[] = inputs.map((entry) => ({
            index: entry.index,
            start: entry.start.value || '08:00',
            end: entry.end.value || '08:45',
          }));
          void ctx
            .invoke<{ ok: boolean; error?: string; overview?: OverviewData }>('settings', [
              {
                termStartDate: termInput.value || timetable.termStartDate,
                maxWeek: Number(weekInput.value) || timetable.maxWeek,
                periods,
              },
            ])
            .then((result) => {
              if (!result.ok) {
                say(result.error ?? '保存失败');
                return;
              }
              if (result.overview) overview = result.overview;
              say(text.saved);
              view = 'week';
              render();
            })
            .catch((err: unknown) => say(err instanceof Error ? err.message : String(err)));
        }, 'primary'),
        button(text.clear, () => {
          void ctx
            .invoke<OverviewData>('clear')
            .then((result) => {
              overview = result;
              shownWeek = null;
              say(text.cleared);
              render();
            })
            .catch((err: unknown) => say(err instanceof Error ? err.message : String(err)));
        }, 'ghost'),
      );
      card.append(actions);
      container.append(card);
      return container;
    }

    async function doImport(draft: TimetableDraft): Promise<void> {
      if (importing) return;
      importing = true;
      try {
        const result = await ctx.invoke<{ ok: boolean; error?: string; overview?: OverviewData }>('import', [draft]);
        if (!result.ok) {
          say(result.error ?? text.parseFailed);
          return;
        }
        if (result.overview) overview = result.overview;
        shownWeek = overview?.currentWeek ?? 1;
        pending = null;
        view = 'week';
        say(fmt(text.imported, { n: new Set(draft.entries.map((entry) => entry.course)).size, m: draft.entries.length }));
        render();
      } catch (err) {
        say(err instanceof Error ? err.message : String(err));
      } finally {
        importing = false;
      }
    }

    async function readFile(file: File): Promise<void> {
      try {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.ics')) {
          pending = previewFromText(await file.text(), 'ics');
          render();
          return;
        }
        if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
          pending = previewFromText(await file.text());
          render();
          return;
        }
        const buffer = await file.arrayBuffer();
        const book = XLSX.read(buffer, { type: 'array' });
        const sheetName = book.SheetNames[0];
        const sheet = sheetName ? book.Sheets[sheetName] : undefined;
        if (!sheet) {
          pending = { result: null, format: '', warnings: [], error: '这个 Excel 里没有工作表。' };
          render();
          return;
        }
        const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '' }) as string[][];
        const parsed = parseTimetable(rows, { name: file.name.replace(/\.[^.]+$/, ''), ...baseOptions() });
        pending = { result: parsed.draft, format: parsed.format, warnings: parsed.warnings, error: parsed.draft ? '' : parsed.warnings.join('；') };
        render();
      } catch (err) {
        pending = { result: null, format: '', warnings: [], error: err instanceof Error ? err.message : String(err) };
        render();
      }
    }

    /** 重新导入时沿用现有课表的学期起点与节次表，别把用户改过的设置冲掉。 */
    function baseOptions(): { termStartDate?: string; periods?: PeriodSlot[] } {
      const existing = overview?.timetable;
      if (!existing) return {};
      return { periods: existing.periods, termStartDate: existing.termStartDate };
    }

    function previewFromText(raw: string, hint?: 'ics'): { result: TimetableDraft | null; format: string; warnings: string[]; error: string } {
      if (hint === 'ics' || /BEGIN:VCALENDAR/i.test(raw)) {
        const parsed = parseIcs(raw, baseOptions());
        return {
          result: parsed.draft,
          format: parsed.format,
          warnings: parsed.warnings,
          error: parsed.draft ? '' : parsed.warnings.join('；') || '这份日历里没有事件。',
        };
      }
      // CSV 自带元信息（学期开始日、表名、节次表）时以文件为准。
      const document = parseCsvDocument(raw);
      const options = { ...baseOptions() };
      if (document.meta.termStartDate) options.termStartDate = document.meta.termStartDate;
      if (document.meta.periods?.length) options.periods = document.meta.periods;
      const parsed = parseTimetable(document.rows, {
        ...options,
        ...(document.meta.name ? { name: document.meta.name } : {}),
      });
      return {
        result: parsed.draft,
        format: parsed.format,
        warnings: parsed.warnings,
        error: parsed.draft ? '' : parsed.warnings.join('；') || '没认出格式。',
      };
    }

    await load();
  },
};

function ymd(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function mondayOf(termStartDate: string, week: number): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(termStartDate.trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const start = new Date(Number(y), Number(m) - 1, Number(d)).getTime();
  if (Number.isNaN(start)) return null;
  return start + (week - 1) * 7 * 86_400_000;
}

export default timetablePanel;
