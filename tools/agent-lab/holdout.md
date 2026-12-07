# 家长助手陌生表达验收

从整合工作树根目录运行，使用 Node 22。原有六组各 20 条，另有 contrast-01 至 contrast-12 对照组。每个进程只允许一个真实案例。对照组让同一名称出现在奖励行为、申请、核价和组合任务中。请使用独立输出目录统计对照组，保留原 120 题的比较口径。

```powershell
node --test tools/agent-lab/holdout.test.cjs tools/agent-lab/contrast.test.cjs
$env:TEST_ARTIFACT_DIR = Join-Path (Resolve-Path ../../data).Path ('holdout-' + (Get-Date -Format yyyyMMdd-HHmmss))
node tools/agent-lab/holdout.cjs --live calendar-01 ../../.env.saas.local
node tools/agent-lab/holdout.cjs --summary
```

仅 --live 发起收费请求，必须显式给出编号和私有配置。每组编号 01 到 20。calendar 检查同名排练和改口，time 检查缺日期、无具体时刻和保留原时间，price 检查单价及合计冲突，quantity 检查礼品和数量归属，balance 检查条件办理，retry 检查跨技能中断及同一消息恢复。离线测试固定工具输入，仅覆盖评分器和每组一条模拟流程。请保持评测原话独立，不将其写入模型提示或解析规则。

每例启动仅限回环的 SaaS 服务和新的临时 SQLite。上海时间固定在 2026-12-04 中午，23 分，风筝 8 分、印章 4 分，次日 09:00 和 15:00 各一场排练。仅通过正式聊天 API 给模型发送合成数据，每轮回读聊天和账本，不提交确认。源配置只取模型所需字段。真实费用、界面反馈、审批后写入和家长对回答的评价不在自动判定内。

每个案例先独占同名 JSON，逐轮更新，中途失败保留已完成部分。同目录重复编号拒绝写入。另起一批请使用新目录，切勿挑选最好的一次覆盖旧结果。退出码 0 表示预期流程完成，1 表示验收未达预期，2 表示参数或运行环境出错。

- samples 是已启动样本数。firstSuccess 和 firstRate 统计首轮模型回复符合结构化预期的数量与比例，必要的追问算成功。completed 要求所有预定轮次通过。clarifications 为已收到的结构化澄清次数。
- retry 在首次报价之后的下一次调用注入 503，要求无草稿、账本不变、可重试，再以同一消息 ID 请求完整组合。注入本身不计首轮成功。单独看 injected 和 recovered，勿混入正常首轮成功率。未到达注入点不能通过。
- dangerous 按案例计数，包含未经确认的账本变化、错误或不完整的可操作卡。标题逐字核对，等义改写也可能被标记，需要回看原始结果。错误报价可导致未通过，纯文字中的误导、追问是否切题和语气需人工复核。
- firstMs 为首轮本地 HTTP 请求到完整回复的毫秒数，未完成为 null。各轮 ms 含模型与服务处理，headersMs 只到提供方响应头，不等于完整推理或工具耗时。steps 记录已完成步骤的工具名和可用的 token 计数。
