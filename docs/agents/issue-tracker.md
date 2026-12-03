# Issue tracker: GitHub

本仓库的需求、问题和规格记录在 [zhangjunjesse/TTJF 的 GitHub Issues](https://github.com/zhangjunjesse/TTJF/issues)。可使用 GitHub CLI（`gh`）、GitHub API 或已连接的 GitHub 工具，遵循相同规则。

## 日常操作

- 首次创建前核对目标仓库。使用 CLI 时可运行 `gh repo view --json nameWithOwner`，操作时显式指定 `--repo zhangjunjesse/TTJF`，避免写入 fork 的上游或技能来源仓库。
- “发布到 issue tracker”表示创建 GitHub Issue；“读取相关 ticket”表示读取该 Issue 的标题、正文、标签和评论。列举工作时按状态和标签筛选。
- CLI 创建示例：`gh issue create --repo zhangjunjesse/TTJF --title "标题" --body-file <正文文件>`。多行正文先写入 UTF-8 文件，再传给 CLI，保留真实换行。
- 评论、修改标签和关闭操作都针对已核实的 Issue。标签角色按 [triage-labels.md](triage-labels.md) 映射。
- 关闭前先单独发表评论说明结果，再关闭。即使 Issue 已关闭，也保留说明；不要依赖“关闭并评论”的组合操作。

## 父子关系和阻塞

- 优先使用 GitHub 原生 sub-issue 表达父子关系。不可用时，在父 Issue 的任务清单中链接子 Issue，并在子正文顶部写 `Part of #<父编号>`。
- 优先使用 GitHub 原生 issue dependencies 表达阻塞。不可用时，在被阻塞 Issue 的正文顶部写 `Blocked by: #<编号>, #<编号>`。
- 所有阻塞项都关闭后，任务才可开始；统计阻塞项时只计算仍打开的 Issue。API 若要求依赖项的数据库 ID，应读取其 `id`，不能使用 `#编号` 或 `node_id` 替代。

## PR 作为分流入口

PRs as a request surface: no.

PR 不进入需求分流队列。用户以后明确启用时，可将上面的标志改为 `yes`，并对 PR 使用同样的标签和状态规则。GitHub 的 Issue 与 PR 共用编号，遇到裸 `#编号` 时先核实类型。

## Wayfinder

- 一张带 `wayfinder:map` 标签的 Issue 作为地图，正文保留 Notes、Decisions-so-far、Fog。子任务关联到该地图，使用 `wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling` 或 `wayfinder:task` 标签。
- 候选任务只取地图中的打开子任务，排除仍有打开阻塞项或已有负责人的任务，按地图顺序选择第一个。
- 认领时把任务分配给实际推进者；这是该次工作会话的首次写入。
- 完成时先评论答案，再关闭任务，最后把简述和链接写回地图的 Decisions-so-far。
