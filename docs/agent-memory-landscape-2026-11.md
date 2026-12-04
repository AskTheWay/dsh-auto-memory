# Agent 记忆系统调研与 dsh-auto-memory 扩展路线

2026-11-23。面向 DeepSeek Harness 的个人编码场景，当前优先级是**让用户和 Agent 找得到相关记忆，并看得出证据能否直接使用**。`dsh-auto-memory` 已有细粒度的信任状态、来源摘录、项目隔离、注入记录和维护建议。后续优先把这些能力串成可诊断的召回过程，沿用本地 Markdown 和会话快照。

## 近期项目与实践

| 项目 | 已公开的机制 | 可以迁移到本插件的做法 |
| --- | --- | --- |
| Claude Code Auto Memory | 项目按仓库共享主题文件。`MEMORY.md` 在会话开始读入前 200 行或 25 KB，达到任一限制即截断。主题正文按需读取。 | 保留精简目录、主题正文和预算提示。共享工作树的做法适合将来纳入显式工作区映射。 [Claude Code 官方文档](https://code.claude.com/docs/en/memory) |
| Claude-Mem | 将简短搜索结果、时间线和完整观察分成三层。官方发布页已有 v16.0.3。 | 搜索摘要给出足够线索，让 Agent 据此选择少数 `memory_read`。使用阶段消耗应实测。 [搜索文档](https://docs.claude-mem.ai/usage/search-tools) · [v16.0.3](https://github.com/thedotmack/claude-mem/releases/tag/v16.0.3) |
| `@restregular/dsh-memory` | DSH 社区插件，区分启动概览和按轮召回。提供输入框旁的会话级作用域选择与注入审计。 | 借鉴作用域选择和审计入口。接入前在当前宿主验证该选择能覆盖注入、工具检索和自动固化。 [项目公告](https://github.com/deepseek-ai/deepseek-harness/discussions/10872) · [源码](https://github.com/RestRegular/dsh-memory) |
| `haitang1/dsh-memory` | 编码 Agent 的 Markdown 摘要和会话 rollout。已记录宿主重载后注入注册被跳过、固化输出上限过低但界面未能反映的实际故障。 | 增加最近一次自动固化尝试及结果。为宿主重载和插件禁用重启做真实挂载检查。 [更新记录](https://github.com/haitang1/dsh-memory/blob/main/CHANGELOG.md) |
| `dsh-memory-rag` 与 memsearch | 前者支持离线 BM25、Ollama 和云 embedding。后者用 Markdown 保存原文，派生 Milvus 混合索引。memsearch v0.4.25（11 月 19 日）修复了 Windows 路径与维护进程问题。 | 先把词法检索和中英文夹杂的语料做成可复现基线。规模足够大时再试可重建索引，安装和升级纳入 Windows 验收。 [DSH RAG Releases](https://github.com/Aonysen/dsh-memory-rag/releases) · [memsearch DSH 文档](https://github.com/zilliztech/memsearch/blob/main/plugins/dsh/README.md) · [v0.4.25](https://github.com/zilliztech/memsearch/releases/tag/v0.4.25) |
| OpenClaw Memory Core | 区分人工指令、精选长期记忆、会话或日志和维护纪要。晋升依赖来源、召回次数和查询多样性。支持来源引用。 | 维护建议给出对象、证据及拟改字段。对跨会话信号同时检查来源和多样性，避免重复搜索抬高同一条记忆。 [记忆架构](https://docs.openclaw.ai/concepts/memory-architecture) · [配置参考](https://docs.openclaw.ai/reference/memory-config) |
| Hindsight | 结构化 retain、recall、reflect。v1.2.3 修复了异常文件摄入，并让 Hermes 的看板 worker 只读取记忆。 | 将读、写、固化和生命周期可观测性分开，按场景验证读取和写入。 [论文](https://aclanthology.org/2026.acl-demo.27/) · [v1.2.3](https://github.com/vectorize-io/hindsight/releases/tag/v1.2.3) |
| Memorable | 作者白皮书用工具轨迹总结可复用流程，记录步骤、输入输出及验证动作，并用任务是否完成等指标对照。 | 从已验证的排障或发布记录中形成手册候选。记录适用范围、失败信号和验证方法，经确认再给后续任务引用。 [2026 年 10 月白皮书](https://www.memorable.sh/whitepaper/memorable-whitepaper-oct-2026.pdf) |

公开项目的性能数字随任务、模型和预算变化。近期《Memory Tax》论文用原始历史检索作对照，报告了专用记忆系统在多种情形下反而丢失证据。对本插件，改进门槛应包含较轻方案、定量质量指标和实际任务成本。 [论文](https://arxiv.org/abs/2610.34073)

## 2026-12-04 · 事件时间线与证据

Agent Zero Memory 将事件时间线与长期事实分别组织，并为条目保留来源指针。近期《Time and Space》预印本进一步区分事件发生、事实生效和系统记录的时间。OpenClaw 的固化流程从证据构建记录并保留来源。对本插件，这些设计对应一个直接需求：能按真实发生日期找事件，再打开同一条记忆的来源摘录。日期未知的事件在单独的筛选中可见。 [Agent Zero Memory](https://arxiv.org/abs/2608.29606) · [Time and Space](https://arxiv.org/abs/2611.16492) · [OpenClaw 发布说明](https://docs.openclaw.ai/releases/2026.9.2)

记忆库的类型筛选加入「事件时间线」。月份按钮显示当前筛选下的事件数，点选后保留工作区分组并按发生日期倒序排列。详情独立显示发生日期、最后更新与生效时间。实现复用现有 Markdown 字段和来源摘录。 [面板实现](../src/client/MemoryLibrary.tsx)

LongMemEval-V2 涉及真实 Agent 轨迹中的环境知识和跨任务复用。后续验证可以从少量有金标的编码工作会话开始，逐项检查能否回到来源、正确解释时间并完成复用任务。现有 LongMemEval-S 六题分数以其原有评测协议为准。 [LongMemEval-V2](https://github.com/xiaowu0162/LongMemEval-V2)

## 已落地 · 搜索摘录和召回状态

搜索曾按查询第一个空白分隔词找正文摘录。第一个词在无关段落、中文问法与正文略有差异时，即使结果命中了相关信息，也可能只显示开头。现在先沿用词覆盖率选出最多 8 条，再为这些结果选择覆盖最多不同查询词的正文窗口。中文二元组和英文词都参与定位，摘录有 120 个 UTF-16 码元上限。同名结果仍带各自的作用域。 [实现](../src/recall.ts)

显式搜索、读取正文和一层链接都带可信状态及生命周期提示。例如 `DISPUTED` 提示依赖前重核，`SUPERSEDED` 标出历史版本和已知的后继名称，`EXPIRED` 提示时效已失。停用记忆仍可主动查阅。这个改动使用已存的状态，沿用首条用户消息后的注入快照和现有 Markdown 格式。 [Agent 工具](../src/tools.ts) · [回归用例](../tests/recall.spec.ts)

用一个中文和一个英文的回滚脚本查询做定向对照。两个查询在旧排序和新排序下都命中原记录，含正确脚本路径的摘录由 0/2 变为 2/2，每条 119 个 UTF-16 码元。结果衡量这两种摘要回归，端到端任务正确率仍需在代表性任务上测量。 [测试样例](../tests/recall.spec.ts)

## 2026-11-28 · 提升按需召回的排序

DSH 社区的 `@restregular/dsh-memory` 提供本地向量后端、模型与硬件配置。`dsh-memory-rag` 同时提供离线 BM25 和向量路线。memsearch 将检索、展开和回看来源分为三步。AgentMemory 公布的组件评测还记录了前缀匹配过度加分的修复，说明词法排序也需要用相邻版本和标识符做针对性验证。 [dsh-memory](https://github.com/RestRegular/dsh-memory#向量后端与硬件) · [dsh-memory-rag](https://github.com/Aonysen/dsh-memory-rag/releases) · [memsearch](https://github.com/zilliztech/memsearch/tree/main/plugins/dsh) · [AgentMemory 评测](https://github.com/rohitg00/agentmemory/blob/main/docs/benchmarks/2026-10-09-evaluation-baseline.md)

11 月 23 日的一项预印本分别训练记忆写入和检索策略，消融显示组件收益取决于搭配方式。结合《Memory Tax》对原始历史检索的对照，本轮先固定记忆内容，衡量查询排序和摘录的表现。 [策略组合研究](https://arxiv.org/abs/2611.30230) · [Memory Tax](https://arxiv.org/abs/2610.34073)

`memory_search` 使用 Node 的 `Intl.Segmenter` 切分中文，保留完整路径、文件名和版本标识符，辅以低权重中文二元组。排名按名称、标题、摘要、别名、正文加权，并在允许访问的记录集合内统计词频和文档频率。只给前八条生成摘录，窗口优先保留区分度高的命中。用 `node evals/runners/recall-ranking.mjs` 在相同记录上比较旧版覆盖率和新版排序。 [实现](../src/recall-ranking.ts) · [对照脚本](../evals/runners/recall-ranking.mjs)

8 个定向查询的 Recall@8 从 6/8 到 8/8，MRR@8 从 0.50 到 1.00。新摘录包含全部 5 段已标注证据。Windows 本机上，1,000 条已载入记录的排序 P95 从 17.6 ms 到 13.2 ms。这个排序对照使用合成记忆，后续维护回放覆盖了真实版本变更下的搜索和读取。

## 后续优先级

插件以低依赖为设计原则。默认检索复用 DSH 的 Node 运行时和本地 Markdown。遇到换说法的漏召回，优先复用现有关键词与别名字段，补充必要的中英术语映射。向量召回列为外部评测对照。

首轮术语优化已复用 `keywords` 识别完整短语，并加入「回滚 / 切回上一版」「连接池 / connection pool」「断线重连 / 掉线重连」三组检索别名。11 条定向查询里，完整短语和别名把 Recall@8 从 10/11 提升到 11/11，MRR@8 从 0.864 到 0.894。等条件换成 Jieba 后，11 条查询的正确记录排名相同。维护回放另外覆盖旧预算复现、撤销 Claude Code 导入和恢复记忆版本，三种相似回滚问题均正确命中。 [离线对照](../evals/runners/recall-ranking.mjs) · [维护回放](../evals/README.md#dsh-维护任务回放)

### 作用域、证据与使用信号

近期 DSH 社区插件对工作区归属有两种可取做法。douglarek 的插件让同一 Git 仓库的克隆和 worktree 共享记忆。dsh-file-memory 先从 DSH 的工作区注册关系确认会话归属。这两种设计分别解决了复用和归属。本插件按项目保存和注入记忆，在任务需要参考经验时再通过工具检索其他项目。 [douglarek/dsh-memory](https://github.com/douglarek/dsh-memory#workspace-identity) · [dsh-file-memory](https://github.com/aqsk-BLG/dsh-memory#workspace-authority)

memsearch 将搜索、展开与回看转写分成三步，zhbcher 的插件通过会话 ID 按需读取有界快照。dsh-project-memory 给可核查的代码记忆提供文件与行号。《LEDGER》用来源和有效区间区分当前事实与历史事实，OpenClaw 从现有带日期的来源生成时间线。Leto 用任务结果衡量记忆是否有用。上述方向可以在本地 Markdown 上逐项验证。 [memsearch](https://github.com/zilliztech/memsearch/tree/main/plugins/dsh) · [zhbcher/dsh-memory](https://github.com/zhbcher/dsh-memory#session_recall) · [dsh-project-memory](https://github.com/00080000/dsh-project-memory#how-it-works) · [LEDGER](https://arxiv.org/abs/2611.20927) · [OpenClaw](https://docs.openclaw.ai/releases/2026.11.10#memory) · [Leto](https://arxiv.org/abs/2611.33005)

制定路线图时，用同一份临时合成记录和相应版本的 DSH 工具复现了三个问题。

- 形如 repo-docs 和 repo/docs 的两个工作区曾得到同一个项目记忆键，导致前者写入的记录能从后者读取。旧键编码还有路径截断边界。 [存储实现](../src/store.ts)
- 固化会核对来源摘录是否出现在转写中。来源会话 ID 和摘录可以落盘，但早期只有 Web 详情能查看证据。 [读取工具](../src/tools.ts) · [Web 证据区](../src/client/MemoryLibrary.tsx)
- 早期只重复搜索三次就让记录的 `reads` 增加 3，在该样例中索引排序分数变为原来的 1.45 倍。开启陈旧记忆软淘汰时，搜索命中还可能让该记录恢复可见。 [搜索实现](../src/tools.ts) · [评分与计数](../src/store.ts)

| 优先级 | 方向 | 交付和验收 |
| --- | --- | --- |
| P0 · 已实现 | 项目作用域身份与旧库迁移 | 完整路径摘要区分连字符、嵌套和长路径。Web 由用户确认旧目录归属后复制记录，保留原文件及现有同名记录。已覆盖写入、读取、搜索、索引与并发确认的回归。 |
| P1 · 已实现 | 让 Agent 查看已存证据 | `memory_read` 返回保存的会话 ID 与摘录。显式请求时，通过 DSH 只读存储定位同工作区的相关原文，覆盖缺失、歧义、跨工作区与分支继承边界。 |
| P1 · 已实现 | 区分搜索展示与主动读取 | 注入记录按记忆显示独立的搜索展示与主动读取数。旧版混合计数保留在历史字段，只有主动读取影响排序和陈旧状态。 |
| P1 · 已验证 | 任务召回评测 | 30 道编码探针对照 Markdown、原始会话与组合召回。另用 12 道真实变更衍生的维护题，经 DSH 原生执行器与 JSONL 归档测量读取链路。固定首条读取的 7/12 提升到 12/12，当前题的旧版摘录从 3/3 降为 0/3。 [评测说明](../evals/README.md#dsh-维护任务回放) |
| P2 · 已实现 | 当前事实与历史版本 | Web 双栏对比版本状态、有效期及来源证据。用户在编辑记忆时确认事实生效时间，可在版本历史中选择查询时刻。Agent 用带时区的 `memory_read(at: "...")`，或用 `includeHistory: true` 查看同作用域版本链。测试覆盖切换时刻、空档、争议、撤销和跨项目同名隔离。 |
| P2 · 已实现 | 会话控制与跨项目检索 | Web 支持默认、仅工作区和禁用记忆，首次运行后锁定选择，恢复同一会话与托管子会话沿用模式。默认模式可按需搜索其他项目的经验，命中带来源标识。同仓 worktree 也可关联为快捷入口。 |
| P3 · 已实现 | 复用已验证的流程 | 用带 `procedure: true` 的反馈记忆记录前置条件、步骤、验证和来源。用户复核后可用 `procedureOnly: true` 搜索。三项重复维护任务的固定回放测量了完成率和调用量。 |


全文检索和按工作区的注入诊断已落地。旧日志没有保存具体作用域，面板保留名称记录，新的条目可追溯到确切作用域、工作区与文件名。最近一次自动固化仅记录结果、时间与计数。

会话模式保存在记忆目录的本地文件中，使用 DSH 会话标识关联。打开会话后、首次发送前，在记忆库的「会话记忆」保存模式。首次运行锁定避免将既有上下文误认为已清除。模式适用于本插件，普通分支会话是独立会话。

任务需要借鉴时，Agent 可用 `memory_search(scope: "cross_project")` 搜索其他工作区。指定 `project` 可直查一个来源。选中条目后，将返回的项目 ID 和名称用于 `memory_read`，正文中的链接与版本历史在来源工作区内解析。其他项目材料按来源标注，本工作区事实由本地配置和证据确认。

「同仓 worktree」可将一个同仓工作树保存为快捷查阅对象。关联写在插件记忆目录，按接收工作区单向生效。Agent 以 `scope: "worktree"` 显式搜索，再用同一作用域读取。验证复用本机 Git 的共同目录和 worktree 登记列表，避免把独立克隆或远程地址相同的仓库视作共享。

2026-11-29 的离线对照中，Markdown、原始会话和组合检索分别为 20/24、21/24、23/24 道可答题提供完整证据。三组都向可答题展示了两次旧版本证据，版本判定值得单独优化。原文可解决摘要省略具体值的情况，例如仅记着「Grafana 面板 URL」却丢掉地址。组合仍漏掉「我的深度工作时段」，说明该问法和记录词面有落差。 [评测脚本](../evals/runners/evidence-recall.mjs)

按时间查询用用户确认的生效时间、后继生效时间和本条有效期计算区间，开始包含、结束排除。旧文件的创建和修改日期仅用于文件生命周期。文本或有效期被修改、被替代版本被恢复时，原生效时间需要重新确认。单纯查看历史不会增加读取权重。

流程获批后才可复用。用刷新索引、确认迁移旧库和关联同仓 worktree 三项任务做固定回放，两组均完成 3/3，调用量为 14 和 12。每项最多四次调用时，通过最后核验的任务为 1/3 和 3/3。实验衡量脚本化的操作路径。 [流程评测](../evals/runners/procedure-reuse.mjs)

当前主评测直接使用应用的 16 KiB 默认值。早期 4 KiB、256 KiB 与 LongMemEval 指标保留在历史归档。 [当前评测](../evals/README.md) · [历史归档](../evals/archive/README.md)
