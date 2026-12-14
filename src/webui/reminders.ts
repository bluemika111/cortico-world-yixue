/**
 * 「提醒设置」页签：把这几个开关和时间集中起来，不用去「扩展配置」里翻。
 * 读的是 World 当前生效的配置；写走框架的配置面（热更新）。
 */
import type { WebUiPanel, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';

const GROUP = 'world:yixue';

interface Config {
  leadHours: number;
  finalHours: number;
  wakeOnDueSoon: boolean;
  wakeOnNewItem: boolean;
  classRemindMinutes: number;
  wakeOnClass: boolean;
  stageReport: boolean;
  stageMode: 'after' | 'fixed';
  stageFixedTime: string;
  tomorrowReport: boolean;
  tomorrowTime: string;
}

const copy = {
  title: '提醒设置',
  desc: '改完点保存，立刻生效（同时写进扩展配置，面板和配置页看到的是同一份）。',
  homework: '作业与考试',
  leadHours: '提前提醒（小时）',
  finalHours: '最后提醒（小时）',
  wakeDue: '临期叫醒她',
  wakeNew: '新作业叫醒她',
  classSection: '上课提醒',
  classMinutes: '课前多少分钟提醒（0 = 关闭）',
  wakeClass: '上课提醒叫醒她',
  stageSection: '下阶段课程预报',
  stageOn: '开启阶段预报',
  stageMode: '播报时机',
  stageAfter: '上一阶段下课后',
  stageFixed: '固定时间',
  stageTime: '固定时间（HH:mm）',
  tomorrowSection: '明日课程播报',
  tomorrowOn: '开启明日播报',
  tomorrowTime: '播报时间（20:00 之后）',
  save: '保存',
  saved: '已保存',
  failed: '保存失败',
  loading: '正在读取…',
};

const CSS = `
.rem { color:var(--ink,#1b1a1e); }
.rem .wrap { display:flex; flex-direction:column; gap:14px; padding:8px 20px 32px; max-width:820px; }
.rem h1 { font-size:18px; margin:0; font-weight:650; }
.rem .sub { color:var(--ink-dim,#8b8b8f); font-size:12px; }
.rem .card { border:1px solid var(--line,#e3e4e3); border-radius:12px; padding:14px; background:var(--sheet,#fbfbfb); }
.rem .card h2 { font-size:13px; margin:0 0 10px; font-weight:600; }
.rem .row { display:flex; align-items:center; gap:10px; padding:7px 0; font-size:13px; flex-wrap:wrap; }
.rem .row label { flex:1; min-width:180px; }
.rem .row input[type=number], .rem .row input[type=time], .rem .row select {
  font:inherit; font-size:13px; padding:5px 8px; border:1px solid var(--line-2,#d0d2d0); border-radius:7px;
  background:var(--sheet-2,#f2f3f2); color:inherit; width:110px;
}
.rem .row input[type=checkbox] { width:16px; height:16px; accent-color:var(--accent,#00a870); }
.rem button { font:inherit; border:1px solid var(--line-2,#d0d2d0); background:var(--sheet-2,#f2f3f2); color:inherit;
  border-radius:8px; padding:7px 14px; cursor:pointer; }
.rem button.primary { background:var(--accent,#00a870); border-color:var(--accent,#00a870); color:var(--on-accent,#fff); font-weight:600; }
.rem .actions { display:flex; gap:10px; align-items:center; }
`;

export default (): WebUiPanel => ({
  mount: async (ctx: WebUiPanelContext) => {
    const doc = ctx.root.ownerDocument;
    ctx.root.classList.add('rem');
    const style = doc.createElement('style');
    style.textContent = CSS;
    const wrap = doc.createElement('div');
    wrap.className = 'wrap';
    ctx.root.append(style, wrap);

    const el = (tag: string, className = '', content?: string): HTMLElement => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (content != null) node.textContent = content;
      return node;
    };
    const toast = el('div', 'sub');
    let current: Config | null = null;
    try {
      current = await ctx.invoke<Config>('get');
    } catch {
      current = null;
    }
    if (!current) {
      wrap.append(el('div', 'sub', copy.loading));
      return;
    }

    const settings = { ...current };
    const render = (): void => {
      wrap.innerHTML = '';
      wrap.append(el('h1', '', copy.title), el('div', 'sub', copy.desc));

      const numberRow = (label: string, key: 'leadHours' | 'finalHours' | 'classRemindMinutes', min: number, max: number): HTMLElement => {
        const row = el('div', 'row');
        row.append(el('label', '', label));
        const input = doc.createElement('input') as HTMLInputElement;
        input.type = 'number';
        input.min = String(min);
        input.max = String(max);
        input.value = String(settings[key] ?? 0);
        input.addEventListener('input', () => {
          settings[key] = Number(input.value) || 0;
        }, { signal: ctx.signal });
        row.append(input);
        return row;
      };
      const boolRow = (label: string, key: 'wakeOnDueSoon' | 'wakeOnNewItem' | 'wakeOnClass' | 'stageReport' | 'tomorrowReport'): HTMLElement => {
        const row = el('div', 'row');
        row.append(el('label', '', label));
        const input = doc.createElement('input') as HTMLInputElement;
        input.type = 'checkbox';
        input.checked = Boolean(settings[key]);
        input.addEventListener('change', () => {
          settings[key] = input.checked;
          render();
        }, { signal: ctx.signal });
        row.append(input);
        return row;
      };
      const timeRow = (label: string, key: 'stageFixedTime' | 'tomorrowTime'): HTMLElement => {
        const row = el('div', 'row');
        row.append(el('label', '', label));
        const input = doc.createElement('input') as HTMLInputElement;
        input.type = 'time';
        input.value = settings[key] ?? '';
        input.addEventListener('change', () => {
          settings[key] = input.value;
        }, { signal: ctx.signal });
        row.append(input);
        return row;
      };

      const homework = el('div', 'card');
      homework.append(el('h2', '', copy.homework));
      homework.append(
        numberRow(copy.leadHours, 'leadHours', 1, 720),
        numberRow(copy.finalHours, 'finalHours', 1, 168),
        boolRow(copy.wakeDue, 'wakeOnDueSoon'),
        boolRow(copy.wakeNew, 'wakeOnNewItem'),
      );
      wrap.append(homework);

      const classCard = el('div', 'card');
      classCard.append(el('h2', '', copy.classSection), numberRow(copy.classMinutes, 'classRemindMinutes', 0, 120), boolRow(copy.wakeClass, 'wakeOnClass'));
      wrap.append(classCard);

      const stage = el('div', 'card');
      stage.append(el('h2', '', copy.stageSection), boolRow(copy.stageOn, 'stageReport'));
      if (settings.stageReport) {
        const row = el('div', 'row');
        row.append(el('label', '', copy.stageMode));
        const select = doc.createElement('select') as HTMLSelectElement;
        for (const [value, label] of [['after', copy.stageAfter], ['fixed', copy.stageFixed]] as const) {
          const option = doc.createElement('option');
          option.value = value;
          option.textContent = label;
          if (settings.stageMode === value) option.selected = true;
          select.append(option);
        }
        select.addEventListener('change', () => {
          settings.stageMode = select.value === 'fixed' ? 'fixed' : 'after';
          render();
        }, { signal: ctx.signal });
        row.append(select);
        stage.append(row);
        if (settings.stageMode === 'fixed') stage.append(timeRow(copy.stageTime, 'stageFixedTime'));
      }
      wrap.append(stage);

      const tomorrow = el('div', 'card');
      tomorrow.append(el('h2', '', copy.tomorrowSection), boolRow(copy.tomorrowOn, 'tomorrowReport'));
      if (settings.tomorrowReport) tomorrow.append(timeRow(copy.tomorrowTime, 'tomorrowTime'));
      wrap.append(tomorrow);

      const actions = el('div', 'actions');
      const save = el('button', 'primary', copy.save) as HTMLButtonElement;
      save.addEventListener('click', () => {
        void ctx
          .setConfig(GROUP, {
            'worlds.yixue.leadHours': settings.leadHours,
            'worlds.yixue.finalHours': settings.finalHours,
            'worlds.yixue.wakeOnDueSoon': settings.wakeOnDueSoon,
            'worlds.yixue.wakeOnNewItem': settings.wakeOnNewItem,
            'worlds.yixue.classRemindMinutes': settings.classRemindMinutes,
            'worlds.yixue.wakeOnClass': settings.wakeOnClass,
            'worlds.yixue.stageReport': settings.stageReport,
            'worlds.yixue.stageMode': settings.stageMode,
            'worlds.yixue.stageFixedTime': settings.stageFixedTime,
            'worlds.yixue.tomorrowReport': settings.tomorrowReport,
            'worlds.yixue.tomorrowTime': settings.tomorrowTime,
          })
          .then(() => {
            toast.textContent = copy.saved;
          })
          .catch((error: unknown) => {
            toast.textContent = `${copy.failed}：${error instanceof Error ? error.message : String(error)}`;
          });
      }, { signal: ctx.signal });
      actions.append(save, toast);
      wrap.append(actions);
    };

    render();
  },
});
