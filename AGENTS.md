# TTJF 项目约定

## 主动建议与版本交接

- 在方案选择、阶段验收、切换会话或工作树、合并和发布前，主动判断用户可能忽略的风险。用直白的话先给出推荐做法，说明现在为什么要做、跳过有什么后果。已获授权且可逆的常规工作直接完成，需要用户取舍时再列出选项和推荐理由。
- 每完成一个可独立验证的阶段，尤其在交接或开始高风险改动前，核对工作树、分支、已暂存和未跟踪文件，检查差异并运行相关验证。除非用户明确要求暂不提交，默认将验证通过且归属明确的本次成果做成可恢复的本地 Git 提交。只暂存本次内容，排除无关改动、凭据和家庭数据。
- 提交后核对提交内容和剩余改动。交接写明工作树、分支、提交号、验证范围和下一步。若暂时无法安全提交，先说明原因、未保存范围和保护办法，不能把文件清单当作备份。区分本地提交、远端备份、合并和部署，后续操作按各自授权执行。

## 工作方式

- 默认维护模式。修改保持在当前任务范围；公开接口、持久化和业务行为的变化需有明确任务依据。
- 子 agent 显式使用 `gpt-6.2-astra` / `max` 和 `fork_turns="none"`。研发独立会话默认 `gpt-6.2-astra` / `max`，其他新建独立会话默认 `gpt-6-astra` / `xhigh`。没有用户请求不新建独立会话。
- 长任务遵循用户全局规范。进度与结果写入文件；不得起依赖当前会话存活的裸后台任务。可按文件或场景拆分短验证，分别保存输出，不将未跑项目记为通过。
- 家长助手的输入区遵循[自解释界面约定](docs/self-explanatory-ui.md)。底部不设常驻说明行或教学气泡。语音厂商和技术细节写在文档，手势说明供读屏使用。录音时显示转写和当前状态；按需显示字数、权限或错误反馈。

## 家长助手硬约束（2026-12-04）

- 聊天、语音转写、旧指令与表单填充共用大模型理解入口。意图、分句、对象、数量、时间、分类、上下文承接和操作顺序只由模型解释。禁止在模型调用前后用关键词、正则、句式表、同义词、打分或其他手写规则替代、修补或覆盖模型理解。禁止按个案堆砌规则或保留备用解析器。
- 未启用、缺少配置、超时或模型输出无效时，明确提示不可用或重试，不生成替代操作。保留手动表单。服务端只按结构化字段执行工具，负责输入格式、数据最小化、权限、家庭范围、价格余额、日期有效性、歧义、版本、确认和幂等校验。模型没有直接写库权限。
- 修改助手必须验证每个自然语言入口确实调用模型，失败不会回退或写入，并通过隔离家庭验收。自动测试可注入模型响应，不得把模拟解析器接入产品。新增能力用结构化工具合同与业务校验，禁止靠追加特殊说法过关。

## 已核实项目事实

- `npm start` 启动 `saas-server.cjs`；浏览器主要入口为 `index.html`、`app.js`、`saas-client.js`，业务计算在 `model.js`。
- `saas/` 管理账号、家庭、生命周期、业务授权、邮件、网络与临时记录清理。当前持久化由 `saas/store.cjs`、`saas/sqlite.cjs` 和 `saas/migrations/` 提供。
- 初始账号由 `saas/initial-account.cjs` 按私有环境配置幂等创建；已有账号的密码、验证状态和家庭数据保持不变。私有 `data/initialize-private.ps1` 可恢复缺失的运行配置，真实凭据不提交。普通启动要求配置 SMTP，不自动回退到文件邮件；本机回环 HTTP 与公网生产 HTTPS 使用相同业务流程。
- 目标为一个 Node 服务进程和本机 SQLite。`data/`、环境文件、开发邮件、数据库及备份不得提交或暴露为静态资源。旧 `server.cjs` 单户 JSON 服务独立保留，不与 SaaS 自动合并。
- 一个家庭一个孩子、一套账本。所有者/家长是成员角色；家庭必须恰有一个 owner。权限校验、版本判断、业务状态、一次性授权和回执须原子提交，重试不能重复记账。
- SaaS 不在浏览器持久化业务数据或凭据；上海家庭日期和作物实际生长时长属于不同时间规则。
- 家长助手的会话按账号和家庭存入 SQLite。四个自然语言入口经 `assistant-service.cjs`、`assistant-chat.cjs` 进入 `assistant-agent.cjs`。DeepSeek Flash 按需加载 `config/assistant/` 的 points、analysis、gifts 和 calendar。基础工具在 `tools.json`，技能工具在 `assistant-agent-*.cjs`。业务变更走原有表单和家长授权流程。通用模型聊天由 `AI_CHAT_ENABLED` 控制。
- 家长助手的本地体验预览默认接入项目已配置的真实模型。凡改动助手意图识别、分类推荐、工具调用或草稿流程，本地验收必须使用隔离的测试家庭，从用户实际入口发送至少一条本次需求的代表性原话，同时核对真实模型请求、本轮回复来源及业务结果。模型配置缺失、请求失败或回落到本地时，将真实模型验收记为未通过或未运行，并说明原因。模拟模型继续用于可重复的回归测试，结果单列。
- 当前需求与范围以 `docs/sqlite-migration.md`、`docs/saas-completion.md` 和各业务设计决定为准。后者中的 PG 运行方案与历史验收由 SQLite 决定覆盖。
- `farm/` 是 3D 场景源，`farm-scene.js` 是生成产物。存储改动不重建无关视觉资源。旧 `export/` 与历史 `artifacts/` 不代表当前 SaaS 交付。
- `world-ui.js` 按业务表单/账号视图切换 Three.js 功能地点，`farm/world-stations.js` 定义地点实物，`farm-world.css` 统一全站呈现。功能场景不写业务数据；账号只使用匿名投影。农场与功能地点同时最多保留一个 WebGL 实例，家庭边界清理时释放视图状态。

## 验证入口

- `npm run test:assistant:live` 使用真实模型、手机尺寸的 Edge/Chrome 和临时家庭，验证「洗澡很快加5分」的回复来源、加分分类和确认前账本。工作树可用 `npm run test:assistant:live -- ../../.env.saas.local` 指定仓库根的私有配置。用 `TEST_ARTIFACT_DIR` 保存本轮报告和截图。其他助手改动还需覆盖本次涉及的原话和结果。
- 同一入口设 `ASSISTANT_LIVE_CASE=book-balance`，验证真实模型从页面收到两本书的资格问题，回复总价 4 分、还差 2 分，且家庭账本和待审申请保持原状。

- 积分分类通过既有家庭账本保存。更改分类只影响记录归类。用 `npm run test:point-categories:browser` 验证真实界面和 SQLite，`POINT_CATEGORY_CASE=history|assistant|template|matching` 覆盖补选与七日对比、助手建议与纠正、模板保留家长选择、新建分类后的建议及同名模板选择。`assistant-replace` 验证在同一表单更换加分行为，`template-edit` 验证旧模板的自动匹配与手选未分类。
- SaaS 手机提醒使用 Web Push。设备订阅绑定登录会话和家庭；服务端从已持久化的定时事项计算到期时间，投递记录保存在 SQLite。配置与设备验收见 `docs/saas-operations.md` 的「手机系统通知」。
- `npm run test:web-push:browser` 检查设置订阅、关闭页面后由 Service Worker 显示通知、打开目标事项。公网推送商和手机锁屏需另行验收。订阅、发送权限、重试和加密已纳入 `test:saas`。

- `npm test`：领域、旧服务、客户端、家庭日期回归，包含真实 Edge/Chrome 的客户端用例。
- `npm run test:saas`：真实临时 SQLite 文件、账号/家庭/业务/生命周期/清理及备份恢复。
- SaaS 主入口按上海日期自动备份 SQLite，保留最近 7 个成功日期。日程和恢复回归见 `test/backup-schedule.test.cjs`、`test/daily-backup.test.cjs` 和 `test/saas-startup.test.cjs`。目录、重试与恢复步骤见 `docs/saas-operations.md`。
- `test/saas-package.test.cjs` 已纳入 `test:saas`：验证 Docker 显式 COPY 和默认拒绝清单包含 HTML 资源，并通过真实 SaaS HTTP 检查临时打包静态根；不等于实际镜像构建。
- `npm run test:browser`、`npm run test:browser:full`：真实 SaaS 浏览器消费链；需要 Edge/Chrome，可通过 `BROWSER_PATH` 指定。
- `npm run test:parent-device:browser` 使用独立的 SaaS 和 SQLite 验证本机日常免验证。用 `PARENT_DEVICE_CASE=pin|math|award|redeem|gift|management|scope|stale` 选择开启方式、加分、兑换、编辑礼品、常用行为与提醒管理、会话隔离或撤销后仍打开的确认页。`management` 还覆盖已打开的页面收到当前登录的新设置。
- `npm run build:farm`、`npm run test:farm-renderer`：场景源码实质变化时使用；不要把旧 renderer 的检查结果冒充当前 SaaS 验证。
- `npm run test:world`：场景宿主路由、匿名投影、生命周期与降级回归；已纳入 `npm test`。`npm run test:world:browser` 默认运行 points 组，通过 `WORLD_TEST_CASE` 选择各独立短组，范围见 `docs/threejs-farm-world.md`。组件 renderer 支持 `TEST_CASE_PATTERN` 分组及 `TEST_ARTIFACT_DIR`，未选择项明确报告，不覆盖历史图像。
- `npm run test:world:contrast`：真实控件渐变、交互状态和禁用状态；`npm run test:farm-context:browser`：真实 WebGL 丢失/恢复，`FARM_CONTEXT_CASE` 分别选 `switching`（默认）、`loading-first`、`restoring-first`、`dispose`。各组独立执行并落盘。
- `npm run test:ui:flows`：真实临时 SQLite 的加分确认、常用模板、兑换记录、指令和重试；`UI_REFINEMENT_CASE` 分别选 `award`（默认）、`template`、`history`、`voice`、`retry`、`balance`（空原因加分、保存常用、刷新与历史总积分/可兑换积分）。`npm run test:ui:layout` 用 `UI_LAYOUT_WIDTH`、`UI_LAYOUT_HEIGHT` 指定视口，检查首页占屏、触控命中、卡片、输入和弹框，`UI_LAYOUT_CASE=long` 运行长积分布局。`npm run test:ui:credit` 检查共用渲染器的积分宝箱、降级及资源释放。各入口使用 `TEST_ARTIFACT_DIR` 保存独立证据。
- `npm run test:award-photos:browser` 使用真实浏览器及临时 SQLite 验证加分照片。通过 `AWARD_PHOTO_CASE=custom|preset|retry|skip|scope|picker-return|preset-return|overlap|expired|retake|discard-race` 选取自定义加分、常用行为、重试、只记积分、家庭切换、自定义选图返回、常用行为拍照返回、连续选图、暂存过期、满额重拍或上传中移除。实体手机相机和系统相册需真机验收。
- 同一入口用 `AWARD_PHOTO_CASE=resume-committed|resume-uncommitted|resume-late` 验证家长提交后切走再返回。分别检查已入账时显示回执并清空草稿、未入账时保留照片并重新确认，以及原请求迟到时仍只入账一次。
- `AWARD_PHOTO_CASE=resume-midnight` 验证次日修改时间后，未入账的草稿能带着原照片提交。`AWARD_PHOTO_CASE=resume-chooser` 验证上一笔回执到达时，新草稿仍能接收所选照片。
- `AWARD_PHOTO_CASE=resume-avatar` 验证在资料页选头像时收到上一笔加分回执，头像仍可保存，原加分只入账一次。
- `AWARD_PHOTO_CASE=controls` 验证触屏添加照片、选满三张和重拍。`AWARD_PHOTO_CASE=detail` 验证从首页、积分记录和七日小结进入详情，从指定缩略图看大图，再返回原位置。用 `AWARD_PHOTO_WIDTH` 设置手机视口宽度。
- `npm run test:ui:keyboard` 在真实 SaaS 表单上模拟手机键盘压缩、移动可见区域。用 `MOBILE_KEYBOARD_CASE=award|template|reminder|pin|pin-landscape` 分别检查立即加分（默认）、常用行为、提醒和竖屏/横屏家长 PIN。系统输入法和 Safari 真机需单独验收。
- `npm run test:assistant:flow` 使用真实 SaaS 和临时 SQLite，按 `ASSISTANT_FLOW_CASE=phone|template|tablet|landscape|greeting` 验证助手交接、记账、清空、布局和问候回复来源。`launcher-phone` 和 `launcher-tablet` 检查底栏居中、导航触控、减少动态效果和焦点恢复。`voice-award` 使用模拟识别结果验证长按发消息、核对分数、家长授权到最终入账。
- `ASSISTANT_FLOW_CASE=redeem-books` 用手机尺寸浏览器验证「兑换书扣1分」、复用礼品兑换两本、追问「申请」和本机免 PIN 确认，并核对 SQLite 余额和兑换记录。
- 同一入口设 `ASSISTANT_FLOW_CASE=request-two-books`，验证每本 2 分的书申请两本时保留数量、申请不扣分、家长验证后扣 4 分，以及历史回执的数量与总额。
- 同一入口设 `ASSISTANT_FLOW_CASE=redeem-price`，验证礼品缺价时追问、补价后确认，以及实际账本只扣一笔。
- `npm run test:assistant:redemption` 使用合成家庭检查兑换意图、多轮追问和 SQLite 回执。在修改模型、提示词、工具和账本时使用相同的测试。发现新的误识别时，把原句和必要的前一轮改写成去标识的测试数据，并断言礼品、数量、扣分或需要追问的字段。
- `npm run test:assistant:panel` 按 `ASSISTANT_PANEL_CASE=layout|lifecycle|drafts|voice|hold|hold-touch|history` 独立验证面板交互。`hold` 测松手发送和听不清时留稿，`hold-touch` 测触屏滑动取消与转文字。面板和集成测试均支持 `TEST_ARTIFACT_DIR`。嘈杂环境的转写准确率需用真机录音另测。
- 助手草稿进入首次家长验证时，用 `ASSISTANT_FLOW_CASE=first-pin|first-pin-retry|first-pin-conflict|first-pin-concurrent` 分别验证正常续办、响应丢失后重试、并发设置 PIN 和独立记账导致草稿过期。
- `ASSISTANT_PANEL_CASE=receipts|mixed-notes` 分别验证历史卡片的逐项办理状态，以及含办理步骤的历史消息能显示当时的查询答复和追问。
- `npm run test:home:award` 按 `HOME_AWARD_CASE=empty|presets|two-taps|two-taps-pin|pin|setup|retry` 验证首页加分。
- `npm run test:home:trend` 从实际账本核对折线和分类明细。
- `npm run test:home:gifts` 按 `GIFT_ROUND_CASE=direct|direct-trusted|direct-pending|direct-race|celebration` 验证直接兑换、已有申请、并发及庆祝反馈。
- `npm run test:home:views` 使用隔离的家庭和 SQLite 测试首页。用 `DEVICE_HOME_CASE=phone|phone-landscape|desktop-screen|tablet|preferences|storage|sync` 选择手机、横屏、桌面窄窗口、平板、本机偏好、存储不可用或打开七日小结时收到家庭账本更新的场景。家庭版首次打开时进入积分首页。用户显式保存的本机首页偏好优先。
- `TEST_ARTIFACT_DIR` 可把本轮证据写到独立目录；避免覆盖历史验收。详细范围和本次已知失败基线见 `docs/sqlite-verification.md`。
- `npm run test:pet-home:browser` 通过隔离的 SaaS/SQLite 测试伙伴首页。`PET_HOME_CASE=home|preview|rotation|scope|touch|portraits` 选择场景，`PET_HOME_WIDTH`、`PET_HOME_HEIGHT` 选择手机或平板视口。`portraits` 检查 WebGL 不可用时的十套形态、成长足迹和伙伴设置。实体 iPad/Safari 需单独验收。
- `farm/forest-bud/` 提供晶叶龙的模型、动作和成长装扮。改动形象后运行 `npm run build:farm` 和 `node tools/render-dragon-portraits.cjs`，同步实时模型与 `assets/farm/portraits/` 的静态图。
- `.github/workflows/assistant-redemption.yml` 在 PR 和推送到 main 时运行兑换对话、SQLite 和 Edge 场景。远端执行结果及是否被设为合并必需检查，以对应 PR 和分支规则为准。

- [桃溪物语家庭版](docs/family-games.md)由天天积分的孩子端载入。运行 `npm run test:family-game` 核对时长、兑换、会话、存档和备份恢复，`npm run test:family-game:browser` 用临时家庭和真实浏览器验证孩子、家长及游戏。更新游戏时从已提交的桃溪源码运行 `npm run build:grove -- ../games/taoxi-grove`，仅提交版本清单。压缩页面和服务端存档模块属于私有发布产物，禁止提交到公开仓库；发布前和部署后运行 `npm run verify:family-game-release`（`--target`、`--tar` 或 `--url`）确认私有产物在包内、摘要与 `version.json` 一致且 `/runtime.js` 输出 `__TTJF_GROVE__=true`，并保留 JSON 报告。
- `npm run test:partner-game:browser` 针对旧伙伴页。基线 `8ebd4b3` 已停用家长端伙伴切换，默认用例仍等待旧按钮，不能用于验收孩子端桃溪。
- `npm run test:partner-game:operator` 验证运营页空目录；`PARTNER_OPERATOR_CASE=catalog` 使用临时目录验证游戏预览与发布。

## 边界与遗留热点

- `app.js`、`model.js` 和历史浏览器测试较大；只整理与当前行为有关的职责，不借本次任务做全仓重构。
- `sqlite.cjs` 只负责本项目 SQLite 连接、值转换、事务和文件生命周期，不添加 PG 语法模拟或通用多数据库框架。
- 原生 iPad/Safari、外部 SMTP/HTTPS、生产恢复和长期负载需对应环境验收；桌面自动化不替代这些检查。

## Agent skills

### Issue tracker

需求、问题和规格记录在 [zhangjunjesse/TTJF 的 GitHub Issues](https://github.com/zhangjunjesse/TTJF/issues)。具体规则见 [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)。

### Triage labels

使用五个默认分流角色：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。含义见 [docs/agents/triage-labels.md](docs/agents/triage-labels.md)。

### Domain docs

采用单一上下文：根目录 `GLOSSARY.md` 和 `docs/adr/` 按需创建。读取规则见 [docs/agents/domain.md](docs/agents/domain.md)；已有项目事实、验证依据和历史决定继续沿用本文件上文的指引。
