# cortico-world-yixue（一起学）

Owner: `src/definition.ts`

Cortico World：盯住雨课堂与学习通里学生自己的课程活动，把未完成作业与考试的截止时间递给她；
再管一份学生自己导入的课表，上课前说一声。
新作业出现时说一声，进入提醒窗口（默认距截止 24 小时、6 小时）再来一次；登录 Cookie 失效时也会说一声。

这是只读扩展：它只调网页端的查询接口，不提交、不改动任何课程数据。

## 事件

| `type` | 什么时候 | 正文 |
|---|---|---|
| `yixue.new_item` | 第一次发现一条未完成、带截止时间的作业或考试 | 平台、课程（含班级）、标题、截止时间、剩余时间 |
| `yixue.due_soon` | 进入提前提醒或最后提醒窗口 | 同上 |
| `yixue.class_soon` | 课表里的一节课快开始（默认提前 15 分钟） | 课程、节次时间、地点、老师、还剩几分钟 |
| `yixue.session_expired` | 某个平台的 Cookie 缺失或失效，那边的检查暂停 | 哪一边、原因与恢复办法；同类提醒最多 12 小时一次 |

提醒按「平台 + 课程 + 活动」去重：同一条作业每个截止时刻只提前报一次、最后报一次。
老师改了截止时间，会按新时间重新提醒。已提交（雨课堂 `status === 2`；学习通「已完成/待批阅」）或已截止的不再提醒。
上课提醒按「时段 + 日期」去重，同一节课只报一遍。

## 面板

World 页上有三个页签，与「配置」「提示词」同级：

| 页签 | 内容 |
|---|---|
| 课表 | 导入课表、周视图（节次 × 星期）、今天与接下来几节课、学期与节次设置 |
| 雨课堂 | 四个服务器（雨课堂 / 荷塘 / 长江 / 黄河）的登录、课程大栏、课程详情五类动态 |
| 学习通 | 学习通登录、已选课程（带班级）、点进课程看作业与考试的截止与状态 |

登录不用再复制 Cookie：点登录会在本机打开一个独立的 Edge/Chrome 窗口（专用 profile，
`data/login-profiles/<平台>/`），扫码或输入账号完成后自动读取 Cookie 并保存到
`data/accounts.json`（学习通存 `data/chaoxing-account.json`），随后窗口自动关闭。
多个平台可以同时登录，提醒会分别检查、正文带平台名。

长江雨课堂与雨课堂官服（www.yuketang.cn）已用真实账号验证过课程与作业字段；其余服务器（荷塘、黄河）
在卡片和课程大栏上标注「！通用抓取，不保证准确性」：接口族相同，但字段细节没有逐一验证。
学习通用真实账号验证过课程、作业与考试字段：作业页每页 12 条、按 `page.showPage` 翻页，
待做的作业靠标题 `<a>` 上的 `data` 取 id（已提交的靠链接里的 `workId`），考试页只有标题、没有 id。
登录窗口默认找 Edge，其次 Chrome；可用环境变量 `YIXUE_BROWSER`（旧名 `YUKETANG_BROWSER` 仍认）指定浏览器程序路径。

## 工具

| 工具 | 作用 |
|---|---|
| `yixue_check` | 立刻拉一轮，列出未完成且带截止时间的作业/考试，按截止先后排序 |
| `yixue_status` | 各平台登录状态、上次检查、提醒窗口、上次失败原因 |
| `yixue_set_session` | 手动保存长江服务器的网页端 Cookie（面板登录不可用时的后备） |
| `yixue_timetable` | 读课表：今天 / 明天 / 本周 / 某一周的课，带节次时间、地点、老师 |

## 配置（`worlds.yixue.*`）

| 键 | 默认 | 含义 |
|---|---|---|
| `enabled` | `false` | 装好后在「World 总览」启用 |
| `universityId` | 空 | 请求头 `university-id`；留空时从 Cookie 的 `university_id` 读 |
| `platformId` | 空 | 请求头 `platform-id`；留空时从 Cookie 的 `platform_id` 读 |
| `pollMinutes` | `30` | 检查间隔，10–240 分钟 |
| `leadHours` | `24` | 距截止多少小时开始提前提醒 |
| `finalHours` | `6` | 最后提醒窗口；大于 `leadHours` 时按 `leadHours` 算 |
| `includeCourseware` | `false` | 把课件（type 2）的结束时间也算作截止（只影响雨课堂） |
| `maxPages` | `5` | 每门课最多翻多少页活动 / 作业列表 |
| `timeoutMs` | `20000` | 单次请求超时 |
| `wakeOnDueSoon` | `true` | 临期时叫醒她；关着时只排队 |
| `wakeOnNewItem` | `false` | 新作业叫醒她；关着时只排队 |
| `classRemindMinutes` | `15` | 上课前多少分钟提醒；填 `0` 关掉上课提醒 |
| `wakeOnClass` | `false` | 上课提醒叫醒她；关着时只排队（一天响好几次，默认不叫醒） |

登录态不在配置里：在对应页签点登录，窗口里完成后自动保存。

旧版写在部署 `.env` 的 `YUKETANG_COOKIE` 只在第一次挂载时导入 `data/accounts.json`，之后不再读取；
因此退出登录删掉账号后，重启也不会被这个环境变量带回登录态。

## 接口

### 雨课堂

用学生自己的登录态调网页端接口（`changjiang.yuketang.cn`）：

1. `GET /v2/api/web/courses/list?identity=2` → 课程与 `classroom_id`。
2. `GET /v2/api/web/logs/learn/{classroom_id}?actype=-1&page=…&offset=50&sort=-1` → 课程活动。
   考试行（type 5/20）带 `deadline`、`status`（0 未开始、1 进行中、2 已提交、3 已批改）；
   作业行（type 19）没有这两个字段，截止时间在 `content.score_d`（毫秒）。
   截止时间按 `deadline → score_deadline → score_deadline_ts → end_time → content.score_d` 取，秒与毫秒都兼容。
3. 活动类型：`6/19` 作业，`5/20` 考试，`2` 课件；其余类型带截止时间时记为「任务」。

请求头需要 `Cookie`、`x-csrftoken`（取自 Cookie 里的 `csrftoken`）、`xtbz: cloud`，
以及可选的 `university-id` / `platform-id`。返回 401/403、登录页或含「登录」的错误码时，
当作登录态失效处理。

### 学习通

1. `GET sso.chaoxing.com/apis/login/userLogin4Uname.do` → 姓名 / 学校 / `fid`。
2. `GET mooc1-api.chaoxing.com/mycourse/backclazzdata?view=json&rss=1` → `channelList[].content`：
   `id` 是教学班，`course.data[]` 是课程，`cpi` 后面要用。
3. `GET mooc1.chaoxing.com/visit/stucoursemiddle?courseid=&clazzid=&cpi=` → 课程中间页。
   别加 `ismooc2=1&v=2`，那会渲染成登录页；中间页里有签名过的 `/work/getAllWork?…` 与 `/exam/test?…`。
4. 这两个列表页是服务端渲染的 `<li>` 块：
   - 作业：标题 `<a title>`、`开始时间/截止时间`（`YYYY-MM-DD HH:MM`，北京时间）、`作业状态`
     （待做 / 已过期 / 待批阅 / 已完成）。id 在待做作业标题 `<a>` 的 `data` 上，已提交作业在链接的 `workId=` 上；
   - 考试：标题、`考试时间：起 至 止`（截止取止）、`考试状态`；没有 id，按标题哈希区分。
   - 两个列表都是每页 12 条，按 `page.showPage(当前页, 总页数)` 加 `&pageNum=N` 翻页。

## 课表

课表由学生自己导入，不做教务系统直连。三种来源自动识别（`src/timetable/parse.ts`）：

| 来源 | 长什么样 | 说明 |
|---|---|---|
| 教务导出的 `.xls` / `.xlsx` | 「第 N 大节 × 星期」网格，格子里 `课程 / 教师(职称) / 周次([周])[节次] / 教室`，多门课用**空行**分开 | 也已实测（示例大学导出表）。`.xls` 是 BIFF8，靠 WebUI 端的 SheetJS 读 |
| WakeUp 课程表 CSV | `课程名称,星期,开始节数,结束节数,老师,地点,周数`，周数写 `1-5、7-11单` | 也认 Tab 分隔、`课程/周次/星期/开始节` 这类自定义列名 |
| `.ics` 日历 | `VEVENT` + `RRULE` | 从最早的课反推学期第 1 周；`UNTIL` 只写日期时按「含当天」算 |

解析全在浏览器里做，文件不出本机；导入前给预览与逐行警告，确认后落盘到 `data/timetable.json`。
导入页还能「下载 CSV 模板」和「把当前课表导出成 CSV」——导出的列顺序与 WakeUp 一致，改完能再导回来。
学期第 1 周周一与节次时间都在「课表」面板里改——各校「第几节几点」不一样，这个不能写死。

`xlsx`（SheetJS）只进 WebUI 包，服务端仍然零依赖。

## 安装

### 从 npm

```bash
pnpm add cortico-world-yixue
# 或装进 Coopanion 的扩展目录
cd "<Coopanion>/data/extensions" && pnpm add cortico-world-yixue && pnpm install
```

### 从 GitHub

```bash
pnpm add github:bluemika111/cortico-world-yixue
```

`dist/webui.js` 是提交进仓库的构建产物，所以 clone 下来就能直接挂载，不用先构建。

### 从本机目录（开发用）

```bash
corepack pnpm install
corepack pnpm run typecheck && corepack pnpm test
corepack pnpm run build          # gen:describe + build:webui
```

在 Coopanion 里：高级模式 →「扩展」→ 手动安装 → 填本目录绝对路径（或 npm 包名）→ 重启进程 →
「World 总览」启用「一起学」→ 分别在「课表」导入课表、「雨课堂」「学习通」页签完成一次登录。

从旧名 `cortico-world-yuketang` 迁过来时：配置段从 `worlds.yuketang` 改名为 `worlds.yixue`，
存档文件名从 `yuketang-state.json` 变为 `yixue-state.json`（第一次启动会读旧文件，随后写到新名字），
账号文件与登录 profile 位置不变，所以登录态不用重做。

## 隐私

仓库里的课表夹具（`tests/fixtures/*`）与文档示例都已脱敏：课程名、教师、教室、班级、学号、站点 ID 全换成占位符，
只保留结构（周次、单双周、节次、跨大节合并）。登录态与 Cookie 从不落进仓库——它们只写部署数据目录下的
`accounts.json` / `chaoxing-account.json`，这两个文件在 `.gitignore` 里。

## 许可

MIT，见 [LICENSE](LICENSE)。

## 边界

- 只读；不做登录模拟，Cookie 由登录窗口取回，过期后需要人重新登录一次。
- 登录窗口是本机的一个独立浏览器实例（远程调试端口只监听 127.0.0.1）；profile 与账号文件都放在部署数据目录。
- 接口是网页端内部接口，改版会失效；解析集中在 `src/client.ts` 与 `src/chaoxing/client.ts`，字段变化时只改那里。
- 轮询默认 30 分钟；调得太短既给服务器添麻烦，也更容易被风控。
- 时间是接口/页面里的时间；页面显示与提醒都按 Core 配置的时区换算。
