<p align="center">
  <img src="./apps/web/src/assets/brand-logo.png" alt="SubTracker Logo" width="112" />
</p>

<h1 align="center">SubTracker</h1>

<p align="center">
  一个现代化的自托管订阅管理工具，用来统一管理订阅、提醒、预算、Logo 资源和 Wallos 数据迁移。
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#部署">部署</a> ·
  <a href="./DEPLOYMENT.md">部署文档</a>
</p>

> 当前 `main` 分支提供 **Docker / Docker Compose** 部署；如果你需要 **Cloudflare Worker 无服务器部署**，请前往 [`lite`](https://github.com/Smile-QWQ/SubTracker/tree/lite) 分支，对应的部署说明、工作流与 Worker 适配实现都维护在该分支。

## 功能亮点

- **订阅管理**：支持新增、编辑、续订、暂停、停用、恢复和续订记录查看，并提供标签分类、多标签筛选、自定义排序、搜索、批量状态调整和批量删除。
- **提醒规则**：支持到期前、到期当天和过期提醒，使用 `天数&时间;` 格式配置；可按订阅覆盖默认规则，并提供提醒规则预览。
- **独立通知计划**：一个订阅可配置多个互不影响的通知计划，每个计划拥有独立的周期、金额、下次日期、通知时间和标题/正文模板；适合同时管理“每月付款”和“每三个月合租收款”。
- **统计与预算**：支持多币种统一换算到基准货币，提供费用统计、趋势图表、标签统计、未来 30 天续订分布、状态分布和自动续订占比，并支持月预算、年预算和标签预算。
- **AI 能力**：支持通过文本或图片识别订阅信息并回填表单，统计页支持生成 AI 总结。
- **日历与总览**：提供订阅日历、即将续订列表和仪表盘总览。
- **通知通道**：支持 Webhook、SMTP / Resend 邮件、PushPlus、Telegram Bot、Server 酱、Gotify、Bark、NotifyX 和 Apprise。
- **Logo 与资源管理**：支持 Logo 上传、本地复用、网络搜索，并在导入 Wallos ZIP 时尽量匹配已有 Logo。
- **备份与迁移**：支持导入 Wallos 的 JSON、SQLite、ZIP 数据，并提供 SubTracker 原生 ZIP 备份的导出、检查、导入和恢复。
- **多币种工具**：提供汇率数据管理、基准货币换算和内置货币转换器。
- **登录与会话控制**支持记住我、登录保留时长、默认密码修改提醒和登录失败限流。浏览器禁用持久存储时，勾选“记住我”也只在当前标签页保留登录状态。如果标签页存储也被禁用，刷新页面后需重新登录。登录成功时会提示当前限制。
- **界面体验**：支持简体中文和英文，以及浅色、深色和跟随系统主题，桌面端提供固定侧边栏和独立内容滚动。

## 续订与付款记录

续订按应用时区的日历日期推进。每月从 1 月 31 日开始的订阅，在平年会依次推进到 2 月 28 日、3 月 28 日。夏令时切换不会额外增加一个付款周期。

续订和写入付款记录在同一笔事务中完成。若另一个页面或后台任务先修改了订阅，本次续订会提示冲突。请先核对新日期与付款记录。批量操作中已成功的项目会取消选中，方便只重试失败项。

本币付款无需请求汇率。同一批次的外币付款共用一份报价。如刷新失败，系统保留上次有效快照并标记过期。若仍缺少所需报价，手动续订会提示原因，自动续订会保留该条到期日并在后续扫描重试，其他有报价的订阅可以继续。此时详情以原币显示剩余价值。付款汇率按报价保存，付款折算金额单独保留两位小数。

自定义汇率源需返回以大写币种代码为键、正有限数为值的 `rates` 对象，至少包含一个外币。如果声明 `base` 或 `base_code`，必须与请求的本位币相符。本位币报价可省略，提供时应为 1。换算器可使用 USDT 等额外代码，订阅和本位币设置仍使用三字母代码。

自建客户端可在单笔续订请求里发送 `expected`，包含刚读取的 `nextRenewalDate` 和 `updatedAt` 两个完整时间戳。批量续订的 `expected` 为数组，每项再加上对应 `id`。旧客户端可以省略这个字段，此时服务器只能检查本次请求读取订阅之后发生的并发修改。请求超时后请先查询记录再重试。

## 从 Wallos 导入

选择文件和来源时区后生成预览。更换文件或时区会清除旧预览。每份预览在 15 分钟内只能成功提交一次，数据库回滚后可在过期前重试。再次生成新预览并导入同一份文件仍可能产生重复订阅。

标签、订阅、标签关联和列表排序会一起提交。同一批次共用的 ZIP 图标只保存一次。导入失败时会尝试删除本次新建的图标。进程异常退出或文件被锁定时，图标库中可能留下闲置文件。

预览保留原始日历日期，按来源时区换算带偏移量的时间和 Unix 秒数。自动续订只补算至今天或之后的首次到期日。导入后沿用预览日期，按本应用时区保存。

JSON 支持 `12,99 €`、`1.234,56 EUR` 和 `USD 1,234.56` 等格式。单个逗号后有三位数字时，`1,234` 按 1234 处理，`1.234` 按小数处理。缺少币种时使用本位币并提示。建议明确写出三字母币种代码。无效的付款日期、无法识别的价格或不支持的币种会跳过，请在导入前查看警告。

## 预算和使用率

统计会先按周期折算并累加，再把各项合计四舍五入到分。预警从 80% 开始，已用金额超过限额时显示超支。月预算和年预算填 0 表示停用。标签预算留空表示不设限额，明确填 0 表示有支出就超支，此时没有可计算的使用率，接口返回 `ratio: null`。这些计算不会改写历史付款记录。

## 日历、统计和汇率

请同步更新前端和 API。日历接口 `GET /api/v1/calendar/events` 保留每笔原始金额 `amount` 和币种 `currency`，并返回本位币 `baseCurrency`、是否沿用旧报价 `rateIsStale` 和换算金额 `convertedAmount`。缺少可用汇率时换算金额为 `null`，旧版前端只接受数字。新版日历会隐藏受影响的日合计和月合计，并提示沿用的旧报价。汇率服务恢复后，可到系统设置中刷新汇率。

`GET /api/v1/statistics/overview` 和 `GET /api/v1/statistics/budgets` 返回本位币 `baseCurrency`、缺失币种 `missingCurrencies`、旧报价标记 `rateIsStale` 和无法估算的标签预算 `unpricedTagBudgets`。缺少报价时，相关估算、告警数量、折算金额和时段合计可能为 `null`。生效中的订阅缺少报价时，`budgetSummary` 为 `null`，不显示不完整的支出排名。订阅数量、原币金额和可计算的标签预算仍保留。已过期项目缺报价只影响相关预测。

生成总结需要同时开启「启用 AI 能力」和「AI 总结」。关闭 AI 后仍保留子开关偏好。汇率缺失或已过期时暂停生成。生成途中更换模型或关闭 AI，已经发出的请求无法撤回。应用在请求预览和展示新结果前会再次核对设置。

## 恢复原生 ZIP 备份

ZIP 可能含有通知渠道和 AI 服务的密钥，请妥善保管。预览会检查清单、通知计划、记录关联和本地图标文件，检查通过后才生成恢复令牌。兼容没有独立计划的旧版 v1 备份。

覆盖模式会恢复业务数据、设置和图标库中的闲置图标，保留本机的登录凭据、会话密钥和界面语言。追加模式按 ID 跳过已存在的订阅和付款记录，按名称复用标签。若本机已有同 ID 不同名的标签，导入的标签使用新 ID，关联订阅和随备份恢复的标签预算也会指向新 ID。选择保留当前设置时，导入的日历日期按当前时区解析。

数据库改动在同一个事务中提交。新图标使用独立文件名，提交成功后才清理旧图标。进程异常退出或清理失败时可能留下闲置文件，可在图标库中检查。恢复期间请只运行一个 API 实例，并避免同时编辑。

## 独立通知计划的保存与重试

Web 表单保留计划 ID 和打开时的版本。若后台已顺延计划，或其他窗口已增删或修改计划，保存会返回 HTTP 409 并保留表单输入。先复制需要保留的编辑，再刷新页面重新打开订阅。

- 使用 `PATCH /api/v1/subscriptions/:id` 时，省略 `notificationPlans` 保持原计划，传空数组清空计划。传入数组时包含所有要保留的计划，已有计划带原 `id`，新计划省略 `id`。
- 同时提交 `expectedNotificationPlans`，内容是打开时所有计划的 `{ id, updatedAt }`，包括准备删除的行。旧客户端省略快照时仍支持全量替换，无法检测并发修改。完全不传 ID 的旧表单只对内容与数量均未变的计划复用原 ID。
- 同一计划按日期、时间和渠道去重。某个渠道失败时，本期重试会跳过已成功的渠道。即使计划暂停超过 30 天，只要计划 ID、日期和时间保持不变，恢复时也会保留本期记录。自动推进按业务时区计算，补发时保留今天尚未到点的期次。
- 订阅提醒和独立计划都在同一 API 进程内避免定时扫描与手动扫描重复发送。每个数据库请只运行一个调度实例。若回执丢失或进程在保存结果前中断，重试仍可能重复送达。
- Webhook 需要在 15 秒内返回 2xx。请直接填写最终地址，重定向会记为失败。模板使用 `{{subscription_amount}}` 或 `{{subscription_currency}}` 时，合并提醒按币种分别发送。将内容类型设为 JSON 后，程序会自动转义 JSON 字符串中的订阅信息。

每个订阅最多 20 条独立通知计划。保存时若计划填写不完整，页面会定位到出错的那条计划，并指出需要检查的字段。

向 `POST /api/v1/notifications/scan-debug` 提交 `{"dryRun":true}`，可在同一时刻预览续费提醒和独立计划。预演不发送消息，`channelResults` 为空数组。到期计划的 `nextDateAfterDelivery` 表示成功发送后的预计日期，为空表示发送成功后停用。无效周期见 `notificationPlans.failures`。

运行 `npm run prisma:generate`、`npm run build -w packages/shared` 后，可用 `npm test` 运行回归测试。计划集成测试使用临时 SQLite 数据库和模拟邮件传输，不需要业务库或真实通知凭据。

## 快速开始

### 直接部署

```bash
curl -fsSL https://raw.githubusercontent.com/Smile-QWQ/SubTracker/main/scripts/install.sh | bash
```

- 安装脚本启动后会先询问使用 **中文** 还是 **English**，也可以通过 `--lang zh` 或 `--lang en` 直接指定。

### 本地开发

```bash
npm install
npm run prisma:generate
npm run prisma:push
npm run prisma:seed
npm run dev
```

默认地址：

- Web：`http://127.0.0.1:5173`
- API：`http://127.0.0.1:3001`

默认账户：

- 用户名：`admin`
- 密码：`admin`

## 本地开发

### 1. 安装依赖

```bash
npm install
```

### 2. 复制环境变量

```bash
cp apps/api/.env.example apps/api/.env
```

### 3. 初始化数据库

```bash
npm run prisma:generate
npm run prisma:push
npm run prisma:seed
```

### 4. 启动开发环境

```bash
npm run dev
```

首次登录后建议尽快修改默认密码；登录失败过多时会触发限流保护。

## 常用命令

```bash
npm run dev
npm run build
npm run lint
npm test
```

## 部署

推荐直接使用安装脚本：

```bash
curl -fsSL https://raw.githubusercontent.com/Smile-QWQ/SubTracker/main/scripts/install.sh | bash
```

可选模式：

- **完整部署（full）**：前端 + 后端一起部署
- **仅后端部署（api）**：只部署 API，前端静态文件自行托管

推荐优先使用**完整部署**。更多细节见 [`DEPLOYMENT.md`](./DEPLOYMENT.md)。

如果你要用 **Apprise**，请额外部署一个 **Apprise API** 服务，然后在 **系统设置 → 通知设置 → Apprise** 里接入。SubTracker 默认提供的 compose 文件**不会**把 Apprise 作为强依赖一起拉起。

### 独立通知计划

打开订阅编辑窗口，在“独立通知计划”区域添加多个计划。以合租场景为例：

- “本月付款”：周期 `1 月`，填写每月付费日期和付款金额。
- “合租收款”：周期 `3 月`，填写下一次收款日期、应收金额和单独的收款模板。

标题和正文支持这些变量：`{{subscription.name}}`、`{{subscription.amountWithCurrency}}`、`{{plan.name}}`、`{{plan.amountWithCurrency}}`、`{{plan.nextDate}}`、`{{plan.intervalCount}}`、`{{plan.intervalUnit}}`、`{{plan.notes}}`。计划通知沿用系统已配置的通知渠道，并按“计划 + 日期”去重；启用“通知后自动顺延”后，发送成功会自动计算下一次日期。

## 技术栈

- **前端**：Vue 3、Vite、TypeScript、Naive UI、Pinia、TanStack Query、ECharts
- **后端**：Fastify、Prisma、SQLite、Zod、node-cron

## 许可证

本项目采用 **GNU General Public License v3.0（GPLv3）** 许可证发布。
