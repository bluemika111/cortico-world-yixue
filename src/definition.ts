import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { YIXUE_DEFAULTS, type YixueConfigSection } from './config.ts';
import { YIXUE_TOOL_DECLS, YixueWorld } from './world.ts';

export const YIXUE: WorldDefinition<YixueConfigSection> = {
  id: 'yixue',
  label: '一起学',
  defaults: () => ({ ...YIXUE_DEFAULTS }),
  create: (ctx) =>
    new YixueWorld({
      cfg: ctx.cfg,
      timezone: ctx.timezone,
      dataDir: ctx.dataDir,
      packageDir: ctx.packageDir,
      secret: ctx.secret,
      storeSecret: ctx.storeSecret,
    }),
  describe: {
    tools: describeTools(YIXUE_TOOL_DECLS, {
      yixue_check: {
        zh: '立刻拉一轮雨课堂与学习通的课程活动，列出未完成且带截止时间的作业与考试，按截止先后排序。',
        en: 'Pulls Rain Classroom and Chaoxing course activities right now and lists unfinished homework and exams with deadlines, soonest first.',
      },
      yixue_status: {
        zh: '查看登录了哪些平台、上次检查时间、提醒窗口与上次失败原因。',
        en: 'Reports which platforms are logged in, the last check time, the reminder windows and the last failure.',
      },
      yixue_set_session: {
        zh: '保存操作者提供的长江雨课堂网页端 Cookie，之后用它继续检查。',
        en: 'Saves the operator-supplied Rain Classroom web session cookie for later checks.',
      },
      yixue_timetable: {
        zh: '读已导入的课表：今天、明天、本周或某一周有什么课，带节次时间、地点与老师。只读。',
        en: 'Reads the imported class timetable: today, tomorrow, this week or a given week, with time, room and teacher. Read-only.',
      },
    }),
    events: [
      {
        type: 'yixue.new_item',
        description: {
          zh: '第一次发现一条未完成、带截止时间的作业或考试；正文说明来自雨课堂还是学习通，并给出课程、标题、截止时间与剩余时间。',
          en: 'A homework or exam with a deadline was seen for the first time; the text names the platform (Rain Classroom or Chaoxing), the course, the title, the deadline and the time left.',
        },
      },
      {
        type: 'yixue.due_soon',
        description: {
          zh: '一条未完成的作业或考试进入提前提醒窗口，或到了最后提醒窗口；正文标明平台。',
          en: 'An unfinished homework or exam entered the early reminder window or the final one; the text names the platform.',
        },
      },
      {
        type: 'yixue.session_expired',
        description: {
          zh: '某个平台的登录态缺失或失效，那边的检查暂停；正文说明是哪一边、为什么。',
          en: 'A platform login is missing or expired and checks for it are paused; the text says which one and why.',
        },
      },
      {
        type: 'yixue.class_soon',
        description: {
          zh: '课表里的一节课快开始（默认提前 15 分钟）；正文给课程、节次时间、地点、老师与还剩几分钟。',
          en: 'A class from the imported timetable is about to start (15 minutes ahead by default); the text gives the course, its time, room, teacher and how many minutes are left.',
        },
      },
      {
        type: 'yixue.stage_report',
        description: {
          zh: '课表的下一阶段（上午 / 下午 / 晚上）快开始了：上一阶段最后一节课下课后，或到设定的固定时间播报；正文列出该阶段有哪些课与开始时间。',
          en: 'The next stage of the day (morning / afternoon / evening) is coming up, reported after the previous stage ends or at a fixed time; the text lists that stage\'s courses and start times.',
        },
      },
      {
        type: 'yixue.tomorrow_report',
        description: {
          zh: '每晚固定时间播报明天的课：有没有早八（第一节课 09:00 前开始），以及上午 / 下午 / 晚上各有哪些课；只说课程名，不带时间地点老师。',
          en: 'A nightly report of tomorrow\'s timetable: whether there is an early class (first class before 09:00) and which courses fall in the morning, afternoon and evening, by course name only.',
        },
      },
    ],
  },
};
