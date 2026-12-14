import type { ConfigGroup } from 'cortico/core/types.ts';

/**
 * config.json 的 worlds.yixue 段；键扁平，WebUI 的配置接口写不了对象。
 * 登录态不在这里：它由面板登录窗口或 `yixue_set_session` 写进部署的账号文件。
 */
export interface YixueConfigSection {
  enabled: boolean;
  /** 请求头 university-id；留空时从 Cookie 里的 university_id 读。 */
  universityId: string;
  /** 请求头 platform-id；留空时从 Cookie 里的 platform_id 读。 */
  platformId: string;
  /** 多久检查一次，分钟。 */
  pollMinutes: number;
  /** 距截止多少小时开始提前提醒。 */
  leadHours: number;
  /** 距截止多少小时再提醒一次；不会大于 leadHours。 */
  finalHours: number;
  /** 是否把课件（type 2）的结束时间也当截止时间。 */
  includeCourseware: boolean;
  /** 每门课最多翻多少页。 */
  maxPages: number;
  /** 单次请求超时，毫秒。 */
  timeoutMs: number;
  /** 进入提醒窗口时叫醒她；关着时只排队。 */
  wakeOnDueSoon: boolean;
  /** 第一次发现新作业时叫醒她；关着时只排队。 */
  wakeOnNewItem: boolean;
  /** 上课前多少分钟提醒；0 表示不提醒。 */
  classRemindMinutes: number;
  /** 上课提醒叫醒她；关着时只排队。 */
  wakeOnClass: boolean;
  /** 下阶段课程预报。 */
  stageReport: boolean;
  /** after=上一阶段下课后播报；fixed=每天固定时间播报。 */
  stageMode: 'after' | 'fixed';
  /** fixed 模式的播报时间 HH:mm。 */
  stageFixedTime: string;
  /** 明日课程播报。 */
  tomorrowReport: boolean;
  /** 明日播报时间 HH:mm（20:00 起）。 */
  tomorrowTime: string;
}

export const YIXUE_DEFAULTS: YixueConfigSection = {
  enabled: false,
  universityId: '',
  platformId: '',
  pollMinutes: 30,
  leadHours: 24,
  finalHours: 6,
  includeCourseware: false,
  maxPages: 5,
  timeoutMs: 20_000,
  wakeOnDueSoon: true,
  wakeOnNewItem: false,
  classRemindMinutes: 15,
  wakeOnClass: false,
  stageReport: true,
  stageMode: 'after',
  stageFixedTime: '12:30',
  tomorrowReport: true,
  tomorrowTime: '22:30',
};

export const YIXUE_CONFIG_GROUP: ConfigGroup = {
  id: 'world:yixue',
  owner: 'world:yixue',
  schema: {
    type: 'object',
    title: '一起学',
    properties: {
      'worlds.yixue.universityId': {
        type: 'string',
        title: 'university-id',
        description: '网页端请求头里的 university-id。留空时从 Cookie 里的 university_id 读。',
        'x-hot': true,
      },
      'worlds.yixue.platformId': {
        type: 'string',
        title: 'platform-id',
        description: '网页端请求头里的 platform-id，一般不用填。留空时从 Cookie 里的 platform_id 读。',
        'x-hot': true,
      },
      'worlds.yixue.pollMinutes': {
        type: 'integer',
        title: '检查间隔（分钟）',
        description: '多久拉一次课程活动。太短会给雨课堂和学习通的服务器添麻烦，也会让登录态更早被风控盯上。',
        minimum: 10,
        maximum: 240,
        'x-hot': true,
      },
      'worlds.yixue.leadHours': {
        type: 'integer',
        title: '提前提醒（小时）',
        description: '距截止还剩这么多小时时提醒一次。',
        minimum: 1,
        maximum: 720,
        'x-hot': true,
      },
      'worlds.yixue.finalHours': {
        type: 'integer',
        title: '最后提醒（小时）',
        description: '距截止还剩这么多小时时再提醒一次；大于「提前提醒」时按「提前提醒」算。',
        minimum: 1,
        maximum: 168,
        'x-hot': true,
      },
      'worlds.yixue.includeCourseware': {
        type: 'boolean',
        title: '把课件结束时间也算作截止',
        description: '开着时，带结束时间的课件也会进入提醒（只影响雨课堂）。默认只看作业与考试。',
        'x-hot': true,
      },
      'worlds.yixue.maxPages': {
        type: 'integer',
        title: '每门课最多翻页数',
        description: '课程活动与作业列表按页拉取。作业多的课可以调大。',
        minimum: 1,
        maximum: 20,
        'x-hot': true,
      },
      'worlds.yixue.timeoutMs': {
        type: 'integer',
        title: '请求超时（毫秒）',
        description: '单次接口请求的超时时间，默认 20000。',
        minimum: 3000,
        maximum: 120000,
        'x-hot': true,
      },
      'worlds.yixue.wakeOnDueSoon': {
        type: 'boolean',
        title: '临近截止叫醒她',
        description: '进入提醒窗口时叫醒她，她可以顺势提醒你。关着时只排队，等她下次活动一并知道。',
        'x-hot': true,
      },
      'worlds.yixue.wakeOnNewItem': {
        type: 'boolean',
        title: '新作业叫醒她',
        description: '第一次发现新作业或考试时叫醒她。关着时只排队。',
        'x-hot': true,
      },
      'worlds.yixue.classRemindMinutes': {
        type: 'integer',
        title: '上课前提醒（分钟）',
        description: '课表里的课开始前多少分钟说一声。填 0 关掉上课提醒。',
        minimum: 0,
        maximum: 120,
        'x-hot': true,
      },
      'worlds.yixue.wakeOnClass': {
        type: 'boolean',
        title: '上课提醒叫醒她',
        description: '开着时上课提醒会把她叫醒，关着时只排队等下次活动。一天响好几次，默认关。',
        'x-hot': true,
      },
      'worlds.yixue.stageReport': {
        type: 'boolean',
        title: '下阶段课程预报',
        description: '按上午 / 下午 / 晚上分段，在上一阶段结束时（或固定时间）说一声下一阶段有什么课。',
        'x-hot': true,
      },
      'worlds.yixue.stageMode': {
        type: 'string',
        title: '阶段预报时机',
        description: 'after = 上一阶段最后一节课下课后播报；fixed = 每天在下方时间播报。',
        enum: ['after', 'fixed'],
        'x-hot': true,
      },
      'worlds.yixue.stageFixedTime': {
        type: 'string',
        title: '阶段预报固定时间',
        description: 'HH:mm，只在「固定时间」模式下使用，默认 12:30。',
        'x-hot': true,
      },
      'worlds.yixue.tomorrowReport': {
        type: 'boolean',
        title: '明日课程播报',
        description: '每晚固定时间播报明天的课：有没有早八、上午 / 下午 / 晚上各有哪些课（只报课程名）。',
        'x-hot': true,
      },
      'worlds.yixue.tomorrowTime': {
        type: 'string',
        title: '明日播报时间',
        description: 'HH:mm，建议 20:00–23:59，默认 22:30。',
        'x-hot': true,
      },
    },
  },
};
