# 家长助手的执行链路

2026-12-07 · 本地整合版。模型固定为 DeepSeek Flash。历史方案见[设计讨论](assistant-design-review.md)，业务场景见[验收集](assistant-acceptance-cases.json)。

## 一句话怎样变成一个结果

```mermaid
flowchart TD
  A[文字聊天或语音定稿] --> B[会话服务 · 账号及家庭隔离]
  C[旧指令或表单] --> D[限定表单范围]
  B --> E[脱敏 · 最近对话 · 草稿状态 · 活动表单]
  D --> E
  E --> F[DeepSeek Flash]
  F -->|普通回答或澄清| G[回复家长]
  F -->|load_skill| H[按模型选择提供技能说明和工具]
  H --> F
  F -->|核对模板、日程、报价或统计| I[从当前家庭投影所需字段]
  I -->|观察结果| F
  F -->|最终调用| J[校验本批调用和业务数据]
  J -->|查询、选择或导航| G
  J -->|变更| K[核对卡或可编辑表单]
  K -->|取消| L[不写业务数据]
  K -->|家长确认| M[权限 · 版本 · 一次性授权 · 幂等]
  M --> N[SQLite 事务保存并生成回执]
  N --> O[按实际结果更新卡片和后续查询]
  F -->|超时或协议无效| P[本轮失败 · 保留手动入口和重试]
```

一次消息可以有多次模型请求。服务端不根据用户文字选工具或猜参数。模型负责理解请求、决定查什么、如何接续、什么时候追问。应用负责限定可用工具、读取本家记录、计算金额、拒绝无效参数和完成已授权的写入。模型没有写库工具。

## 代码分工

| 入口或能力 | 实现和边界 |
| --- | --- |
| 聊天和语音 | 语音定稿沿用聊天 API。SaaS 的 `saas/assistant-chat.cjs` 按账号、家庭、会话代次和消息 ID 管理历史、重试及清空。近期八轮之外可补入当前草稿所属轮次。 |
| 旧指令和表单 | `assistant-service.cjs` 的 interpret 使用同一个 chat，旧编辑器只能接收一项兼容草稿。新建常用行为只发送分类和当前说明，不携带历史、旧草稿或已有模板 ID。 |
| 模型边界 | `assistant-chat.cjs` 检查输入格式、脱敏、裁剪历史，传递草稿和已提交状态。`assistant-agent.cjs` 使用 AI SDK ToolLoopAgent 和 DeepSeek 适配器。 |
| 公共能力 | `config/assistant/system.md` 约定身份、对话和确认边界。普通聊天无需加载技能。模型可以选择加载技能、查看余额、导航、澄清、回答或撤回草稿。可改数量的有效兑换卡额外提供数量修改工具。 |
| 积分与行为 | `points.md` 与 `assistant-agent-points.cjs` 核对模板、分类和分值来源。模型将分值标为明确、沿用模板或不确定。不确定时返回澄清。分类建议由家长核对。 |
| 账本与成长 | `analysis.md` 说明流水、周小结和分类比较。建议前可按范围核对真实合计。查询显示多少行不影响期间总计。 |
| 礼品与设置 | `gifts.md` 与 `assistant-agent-gifts.cjs` 核对全名、单价、数量、合计和资格。批准使用待审批申请及实际回执。申请不扣分。设置变更仍须家长确认。 |
| 日历与通知 | `calendar.md` 与 `assistant-agent-calendar.cjs` 核对来源日期、时间和目标。重名时保留显示顺序和快照，已变更的候选需要重新查找。通知权限由设备控制。 |
| 业务执行 | `config/assistant/tools.json` 定义基础工具。`assistant-tools.cjs` 准备结果和依赖，`saas/business.cjs` 执行已授权事务。后续查询使用实际提交记录，即使家长在表单中改过分数。 |

技能说明均位于 `config/assistant/`。新增工具需要有明确的可见范围、参数合同和稳定的返回类型。只读观察结果可供模型继续决策，最终结果交给界面。不要把模型产生的普通文字或 JSON 示例当作业务命令。

## 组合任务和事实依据

已声明的加分前后余额、礼品和日历操作必须有工具结果。仅返回说明文字时本轮失败并可重试，工具附带的自由文字不能替代确认卡或回执。常用行为表单与说明、查询卡同时出现时，补全工具按保存的操作下标找到唯一待确认的表单。失效的日程草稿不能作为后续修改依据。

- 只看统计时，应用直接展示查询卡。需要基于事实作答时，模型用 `load_skill` 选择 `analysis` 和 `synthesis=parent` 或 `synthesis=child_message`。可先核对分类、常用行为，再同批读取统计。流水仅回传合计，分类对比回传分类数值。收到统计后，`conclusion.md` 约束回答，工具只剩回答和澄清。家长同时看到原始查询卡和文字结论。只有辅助合计的查询可仅返回文字。
- 普通聊天不发送面板后面的导航页名。已打开的业务表单保留表单上下文。模型加载积分或礼品技能时可用 `subject` 提供名称。应用只返回本家礼品和常用行为中是否有同名项。即使两边都命中，仍由模型判断要办理哪件事。限定积分表单不提供跨目录核对。
- 模型可以用 `giftPurpose` 声明只核价、提交申请或直接兑换。资格校验适用于所有方式。提交审批用 `submit_for_approval`，直接兑换用 `direct`。普通聊天只提供目录查询入口和结算单位，不提前发送礼品清单。单项计划尚无名称时，模型须先用 `inspect_gift_name` 核对一个候选名称。工具只报告该名称的匹配数、结算单位和当前计划，未提供名称时向家长追问。报价必须保留计划用途和已明确的名称，冲突时整轮可重试。换名需要发起新一轮。
- 礼品计划同时加载日历表示要新增提醒。此时无需查看已有日程。报价后只能准备对应的确认卡和一条新增提醒，或者追问。遗漏、重复或夹带其他操作都不能发布草稿。模型没有声明计划时，仍可独立查询和加载其他技能。
- 申请和新增提醒可在报价时或确认报价后同批准备。模型用 `withReminder` 声明关联提醒。报价通过后若漏掉已声明的提醒，本轮失败，可重试。报价未通过或需要追问时，界面说明提醒未创建。报价流程只允许附带新增提醒或独立加分，旧兑换工具同样不得附带修改或删除日程。成功时保留原顺序，分别确认。
- 模型选择 `balance=before_and_after` 后，积分技能只提供核对分类、查模板、加分和追问。应用标明加分前的余额，等全部加分确认后再查。其他组合按草稿下标保留不同的查询依赖。已查出的余额保留当时的数值，重放同一笔确认不会重复计入。
- 模型单独办理日历改期或取消时可在加载技能时指定 `calendarOperation`。本轮只开放查找、选择和追问。上一轮仍待选择的日程不能通过编辑提醒或更新状态绕过核对。
- 日历编辑工具用事项 ID 和 `base` 区分存档与待确认草稿。以存档为基础时只应用本轮指定的字段。继续草稿时继承同一事项仍有效的修改。换到另一事项的表单后，草稿引用仍指向原事项。家长可以在 PIN 确认前检查最终表单。
- 普通兑换查不到已有礼品就追问。只有模型明确选择 `draft_new_gift_redemption` 才可准备新增并兑换，仍须家长确认。日历跨轮选择还会核对原操作、目标时间和候选快照。

场景与风险见[验收合同](assistant-tdd.md)。

## 运行边界

- 启动前设置 `AI_CHAT_ENABLED=1`、`AI_BASE_URL=https://api.deepseek.com` 和私有 `AI_API_KEY`。`AI_MODEL` 可省略，若设置则须为 `deepseek-flash`。修改提示或工具后重启服务。
- 一轮默认共用 12 秒、最多 6 步、每步最多 6 个调用。SDK 不自动重试。服务端限制响应大小和活动工具，重复上一步的同一查询会失败。失败不发布部分结果，不启用其他模型或本地解析。
- 助手能验证结构化字段是否一致，无法证明模型对自然语言的每次理解都正确。家长要核对操作类型、对象、金额和时间。过期卡不能提交，清空会话不撤销已保存记录。
- 模型请求可能产生费用。真实验收只使用新建的隔离家庭和临时 SQLite。日志不得写入密钥、授权头、家长凭据或真实家庭数据。

## 复验入口

在项目根目录执行。下面的真实模型命令以当前整合工作树的位置为例。

```powershell
node --test test/agent-*.test.cjs
node --test test/saas-assistant-chat.test.cjs test/saas-package.test.cjs
node test/assistant-voice-failure-browser.cjs timeout
node test/agent-acceptance.test.cjs --live history-range
node tools/agent-lab/live.mjs product short-composite ../../.env.saas.local
node tools/agent-lab/live.mjs product balance-stages ../../.env.saas.local
node tools/agent-lab/live.mjs product future ../../.env.saas.local
node tools/agent-lab/flow.mjs product approve ../../.env.saas.local
$env:POINT_CATEGORY_CASE='live-chinese'
node test/point-categories-browser.cjs ../../.env.saas.local
```

语音故障可选 disabled、missing、timeout、invalid。真实浏览器单轮可选 gift、short、ask、reminder、future、invalid、unit、conflict、composite、short-composite、balance-stages。用 item-request、item-award、item-pair、item-short 分别检查同一物品相关的申请、行为加分、申请加提醒和差额查询。用 item-direct、item-spend 检查积分足够时直接兑换的确认卡，和 item-short 对照检查资格变化。多轮可选 approve、edit、direct。使用 `TEST_ARTIFACT_DIR` 隔离报告和截图。`product` 走正式服务，历史选型原型的成绩不能用作产品验收结果。模拟语音只证明识别定稿后的行为。

[陌生表达评测](../tools/agent-lab/holdout.md)分开记录首轮、澄清、错误草稿和中断恢复。评测不确认草稿。用 `node test/agent-composite.test.cjs --live` 单独核对真实模型、隔离家庭的申请和提醒回执，以及重放后的账本。
