import { describe, expect, it } from 'vitest';
import {
  ChaoxingClient,
  dateToMs,
  parseExamPage,
  parseHomeworkPage,
  type ChaoxingCourse,
} from '../src/chaoxing/client.ts';

const course: ChaoxingCourse = {
  courseId: '1000001',
  classId: '2000001',
  name: '示例英语A班',
  className: '2026级1班',
  cpi: '3000001',
};

// 结构照抄学习通 `/work/getAllWork` 的真实分块（已脱敏，只留解析要用的片段）：
// - 每块开头都有 `<div class="titTxt" data="0">`，抓到它就会让所有作业共用一把键；
// - 待做/已过期的作业是 JS 按钮，id 在标题 `<a>` 的 `data` 上；
// - 已提交/待批阅的作业是链接，id 在 `workId=` 上。
const homeworkHtml = `
<ul class="ulDiv">
  <li style="padding:30px 0">
    <div class="titTxt" data="0">
      <p class="clearfix" style="padding-top:11px;">
        <a href="javascript:void(0);" class="inspectTask" style="float: left" data="59037689" data2="55816863" data3="0" title="示例作业2">示例作业2</a>
      </p>
      <span title="" class="pt5"><span class="fl">开始时间：</span>2026-11-29 20:17</span>
      <span title="" class="pt5"><span class="fl">截止时间：</span>2026-12-10 23:17</span>
      <span title="" class="pt5"><span class="fl">作业状态：</span> <strong> 待做 </strong></span>
    </div>
  </li>
  <li style="padding:30px 0">
    <div class="titTxt" data="0">
      <p class="clearfix">
        <a href="javascript:void(0);" class="inspectTask" data="59160774" data2="55834289" data3="0" title="示例作业5">示例作业5</a>
      </p>
      <span title="" class="pt5"><span class="fl">开始时间：</span>2026-11-30 17:25</span>
      <span title="" class="pt5"><span class="fl">截止时间：</span>2026-12-30 18:25</span>
      <span title="" class="pt5"><span class="fl">作业状态：</span> <strong> 待做 </strong></span>
    </div>
  </li>
  <li class="lookLi" style="padding:30px 0">
    <div class="titTxt" data="0">
      <p class="clearfix">
        <a href="/mooc-ans/work/selectWorkQuestionYiPiYue?courseId=1000001&amp;classId=2000001&amp;workId=58536865&amp;workAnswerId=55741342&amp;enc=80bd&amp;cpi=3000001" title="示例作业3">示例作业3</a>
      </p>
      <span title="" class="pt5"><span class="fl">开始时间：</span>2026-11-16 16:29</span>
      <span title="" class="pt5"><span class="fl">截止时间：</span>2026-12-16 17:29</span>
      <span title="" class="pt5"><span class="fl">作业状态：</span> <strong> 已完成 </strong></span>
    </div>
  </li>
  <li style="padding:30px 0">
    <div class="titTxt" data="0">
      <p class="clearfix">
        <a href="javascript:void(0);" class="inspectTask" data="59037688" title="示例作业7">示例作业7</a>
      </p>
      <span title="" class="pt5"><span class="fl">开始时间：</span>2026-11-08 21:47</span>
      <span title="" class="pt5"><span class="fl">截止时间：</span>2026-11-30 23:47</span>
      <span title="" class="pt5"><span class="fl">作业状态：</span> <strong> 已过期 </strong></span>
    </div>
  </li>
  <li style="padding:30px 0">
    <div class="titTxt" data="0">
      <p class="clearfix">
        <a href="javascript:void(0);" class="inspectTask" data="58036843" data2="55777078" data3="1" title="示例作业6">示例作业6</a>
      </p>
      <span title="" class="pt5"><span class="fl">开始时间：</span>2026-11-04 20:55</span>
      <span title="" class="pt5"><span class="fl">截止时间：</span>2026-12-15 23:55</span>
      <span title="" class="pt5"><span class="fl">作业状态：</span> <strong> 待批阅&nbsp; </strong></span>
    </div>
  </li>
  <li>
    <div class="titTxt" data="0">
      <p class="clearfix"><a href="javascript:void(0);" title="没有截止时间的作业">没有截止时间的作业</a></p>
      <span title="" class="pt5"><span class="fl">作业状态：</span> <strong> 待做 </strong></span>
    </div>
  </li>
</ul>
`;

// 考试页的真实分块：标题 `<a>` 上没有 id，只能按标题区分。
const examHtml = `
<ul class="ulDiv">
  <li class="lookLi">
    <div class="titTxt" style="height:128px;">
      <p><a href="javascript:void(0)" onclick="WAY.box.show({'divid':'notAllowLookPaperWin'});" title="期末试卷-地规学院-B">期末试卷-地规学院-B</a></p>
      <span title="" class="pt5"><span class="fl">考试时间：</span>2026-12-28 10:10 至 2026-12-28 10:40</span>
      <span title="" class="pt5"><span class="fl">考试状态：</span> <strong> 待考 </strong></span>
    </div>
  </li>
  <li class="lookLi">
    <div class="titTxt" style="height:128px;">
      <p><a href="javascript:void(0)" title="期中测验">期中测验</a></p>
      <span title="" class="pt5"><span class="fl">考试时间：</span>2026-11-04 10:10 至 2026-11-04 10:40</span>
      <span title="" class="pt5"><span class="fl">考试状态：</span> <strong> 已完成&nbsp; </strong></span>
    </div>
  </li>
</ul>
`;

describe('dateToMs', () => {
  it('按北京时间换算成毫秒', () => {
    // 2026-12-08 18:25 北京时间 = 10:25 UTC
    expect(dateToMs('2026-12-08 18:25')).toBe(Date.UTC(2026, 11, 8, 10, 25));
  });

  it('接受 T 分隔并忽略额外空白', () => {
    expect(dateToMs('  2026-12-08T18:25 ')).toBe(Date.UTC(2026, 11, 8, 10, 25));
  });

  it('无法解析时返回 null', () => {
    expect(dateToMs('待定')).toBeNull();
    expect(dateToMs(null)).toBeNull();
    expect(dateToMs(undefined)).toBeNull();
  });
});

describe('parseHomeworkPage', () => {
  it('待做的作业也要解析出来（标题、截止时间、状态）', () => {
    const items = parseHomeworkPage(homeworkHtml, course);
    const listening = items.find((item) => item.title === '示例作业2')!;
    expect(listening).toBeDefined();
    expect(listening.kind).toBe('homework');
    expect(listening.dueAt).toBe(Date.UTC(2026, 11, 10, 15, 17)); // 23:17 北京时间
    expect(listening.status).toBe('待做');
    expect(listening.finished).toBe(false);
    expect(listening.courseName).toBe('示例英语A班 · 2026级1班');
  });

  it('每条作业的键互不相同（regression：曾全被 div[data="0"] 顶成同一把键）', () => {
    const items = parseHomeworkPage(homeworkHtml, course);
    const keys = items.map((item) => item.key);
    expect(keys).toHaveLength(5);
    expect(new Set(keys).size).toBe(5);
  });

  it('待做用标题 <a> 的 data，已完成用链接里的 workId', () => {
    const items = parseHomeworkPage(homeworkHtml, course);
    expect(items.find((item) => item.title === '示例作业2')!.key).toBe('1000001:work:59037689');
    expect(items.find((item) => item.title === '示例作业3')!.key).toBe('1000001:work:58536865');
  });

  it('已提交/待批阅/已过期按状态判定', () => {
    const items = parseHomeworkPage(homeworkHtml, course);
    expect(items.find((item) => item.title === '示例作业3')!.finished).toBe(true);
    expect(items.find((item) => item.title === '示例作业6')!.finished).toBe(true);
    expect(items.find((item) => item.title === '示例作业7')!.finished).toBe(false);
  });

  it('没有截止时间的作业不收录', () => {
    const items = parseHomeworkPage(homeworkHtml, course);
    expect(items.some((item) => item.title === '没有截止时间的作业')).toBe(false);
  });
});

describe('parseExamPage', () => {
  it('用考试结束时间作为截止，标题不同则键不同', () => {
    const items = parseExamPage(examHtml, course);
    expect(items).toHaveLength(2);
    const exam = items.find((item) => item.title === '期末试卷-地规学院-B')!;
    expect(exam.kind).toBe('exam');
    expect(exam.dueAt).toBe(Date.UTC(2026, 11, 28, 2, 40)); // 10:40 北京时间
    expect(exam.status).toBe('待考');
    expect(exam.finished).toBe(false);
    expect(new Set(items.map((item) => item.key)).size).toBe(2);
  });

  it('已完成的考试标记为 finished', () => {
    const items = parseExamPage(examHtml, course);
    expect(items.find((item) => item.title === '期中测验')!.finished).toBe(true);
  });
});

describe('ChaoxingClient 翻页', () => {
  it('按 showPage 的总页数把第二页也拉下来', async () => {
    const middle = '<a href="/work/getAllWork?classId=2000001&courseId=1000001&enc=abc">作业</a>';
    const pageOne = `${homeworkHtml}<script>page.showPage(1, 2, "changePage", "首页", "尾页");</script>`;
    const pageTwo = `
      <ul>
        <li>
          <div class="titTxt" data="0">
            <p><a href="javascript:void(0);" class="inspectTask" data="60000001" title="第二页的作业">第二页的作业</a></p>
            <span><span class="fl">截止时间：</span>2026-12-20 12:00</span>
            <span><span class="fl">作业状态：</span> <strong> 待做 </strong></span>
          </div>
        </li>
      </ul>
      <script>page.showPage(2, 2, "changePage", "首页", "尾页");</script>`;
    const seen: string[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      seen.push(url);
      if (url.includes('stucoursemiddle')) return new Response(middle, { status: 200 });
      if (url.includes('pageNum=2')) return new Response(pageTwo, { status: 200 });
      if (url.includes('getAllWork')) return new Response(pageOne, { status: 200 });
      return new Response('', { status: 200 });
    }) as typeof fetch;

    const client = new ChaoxingClient({ cookie: 'x=1', fetchImpl, maxPages: 5 });
    const items = await client.listCourseItems(course);
    expect(items.some((item) => item.title === '第二页的作业')).toBe(true);
    expect(items.find((item) => item.title === '第二页的作业')!.key).toBe('1000001:work:60000001');
    expect(seen.some((url) => url.includes('pageNum=2'))).toBe(true);
    expect(items).toHaveLength(6);
  });
});
