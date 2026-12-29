# dsh-auto-memory

[![CI](https://github.com/AskTheWay/dsh-auto-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/AskTheWay/dsh-auto-memory/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/dsh-auto-memory)](https://www.npmjs.com/package/dsh-auto-memory)
[![npm downloads](https://img.shields.io/npm/dm/dsh-auto-memory)](https://www.npmjs.com/package/dsh-auto-memory)
[![License: MIT](https://img.shields.io/npm/l/dsh-auto-memory)](LICENSE)
[![Node](https://img.shields.io/node/v/dsh-auto-memory)](package.json)

[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md)

![记忆写入、索引重建、注入提示词与跨会话召回的流程](imgs/memory-overview-zh.png)

| 记忆库 | 注入记录 |
| --- | --- |
| [![按项目浏览记忆，在右栏查看阅读页的版式约定](imgs/memory-library-zh.jpg)](imgs/memory-library-zh.jpg) | [![四次示例注入的体积、预算与选中会话载入的记忆](imgs/memory-activity-zh.jpg)](imgs/memory-activity-zh.jpg) |
| **维护** | **设置** |
| [![待复核队列中的争议记录和候选流程](imgs/memory-maintenance-zh.jpg)](imgs/memory-maintenance-zh.jpg) | [![会话记忆、工作树关联、注入预算和自动固化设置](imgs/memory-settings-zh.jpg)](imgs/memory-settings-zh.jpg) |

实机截图来自 v1.15.0，使用 Atlas 阅读器和 Paper 街角书店两个虚构项目。点击缩略图可查看原图。

> ### 你的 dsh 智能体把你说过的每件事都忘掉。每一次。每一个会话。
> **一条命令修复。** 把 Claude Code 式持久记忆带给
> [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)——原生实现,
> 零服务器、零 embedding、零配置。

```sh
dsh plugin --profile web add dsh-auto-memory
```

今天对它说 *"记住:我是准备面试的 Python 后端工程师"*——
明天开一个全新会话,问 *"你对我有什么了解?"*,它**记得**。

---

## 亮点

**1.8——记忆卫生**:跑过 web/搜索/MCP 工具的会话被标记(宿主工具事件元数据,
无内容嗅探)——其固化加"只固化用户自己陈述的事实"守卫+重要度封顶;索引回执
两级(75% 渐满/90% 逼近上限);已实测 dsh 0.2.2-rc.3。

**1.7——记忆维护**:检索 keywords(无向量的语义泛化)、长期未确认的 aging
降权档、引用纪律+新鲜度标记(引用不会让记忆更真)、死链体检、索引逼近预算
的写入回执、四档能力契约(docs/CONTRACT.md)。

**1.6——记忆也有保质期**:时效性事实(计划/价格/版本)可带有效期,过期停止
注入、体检榜一键续期、主动召回时明示"历史事实";高频召回的记忆在索引中
温和晋升(reads 乘子);写入含密钥时模型会收到明确的"已脱敏"回执而非静默清洗。

**1.5——面板,不是长墙**:tab 化界面(记忆回 C 位/洞察/体检/设置),单色
SVG 图标体系,色觉校验的身份配色;体检行可点直达对应记忆卡片。

**1.4——运行时设置 + 召回漏斗**:设置卡(预设/滑块/单字段重置)改注入
预算、价值门槛、软淘汰**即时生效——下一请求,无需重启**;召回漏斗让
"注入了却从未被真正读取"可见可行动(停用占预算的,置顶被埋没的)。

**1.x——可信记忆 + 端到端实测**:固化产物出生即 `candidate` 并附逐字证据
摘录;`verified` 只能由**你**授予;有争议的记忆永不重新注入;所有写入路径
在存储层检查注入指令模式。评测覆盖工程回归、证据检索、默认注入预算与小样本模型测试。
完整历史:[CHANGELOG.md](CHANGELOG.md) ·
[Releases](https://github.com/AskTheWay/dsh-auto-memory/releases)

## Claude Code 有的东西,dsh 一直没有。现在有了。

DeepSeek Harness 是当下 GitHub 最火的开源智能体框架——模型、工具、沙箱,万物皆插件。
但它**根本没有记忆子系统**。官方的答案是三份*默认关闭*的 MCP 外挂配置,而且官方文档
自己承认局限:不自动注入、无遗忘策略、只做子串搜索。你的智能体是**设计层面的失忆症**。

`dsh-auto-memory` 用原生实现补上这个缺口:

| | MCP 外挂方案 | **dsh-auto-memory** |
|---|---|---|
| 记忆自动注入**每一次**系统提示词 | ✗ | ✓(无记忆时零 token 占用) |
| 类型化记忆:user / feedback / project / reference | ✗ | ✓ |
| 工作区 + 用户双层作用域——跨项目不串扰 | ✗ | ✓ |
| **信任状态机**:candidate / verified / disputed / superseded + 逐字证据链 | ✗ | ✓ |
| **可审计**:每次注入留痕、召回漏斗、体检面板 | — | ✓ |
| 崩溃与并发安全(跨进程锁、孤儿锁自愈) | — | ✓ |
| 需要外部服务 / 数据库 / embedding | ✓✓✓ | **全都不用——纯 Markdown 文件** |

记忆是 `$DSH_HOME/memory/` 下的普通文件——可手改、可 grep、对 git 友好,完全属于你。

### 可信,不只是持久(1.0.0)

模型固化出的记忆可能"自信地错"——而错记忆每个会话都会被重新注入。所以记忆带**可信状态**:固化产物出生即 `candidate`(附转写逐字证据摘录,伪造引用会被对照转写拦下),`verified` 只能由**你**在面板授予,`disputed` / `superseded` 永不注入。所有写入路径在存储单点过注入模式守卫;内容变化自动降级信任并使旧证据失效。`🩺` 体检面板汇总待验证/僵尸/矛盾嫌疑供复核。同样的扁平文件、同样的零服务——现在连"要不要信它"都有审计轨迹。

## 一分钟感受它

```sh
node scripts/demo.mjs   # 不要 API key、不开浏览器:看 写入 → 索引 → 注入 → 召回 → 遗忘
```

或者在真实对话里:告诉智能体值得记住的事。模型调用
`memory_write` / `memory_read` / `memory_list` / `memory_search` /
`memory_delete`,遵循 Claude Code 的写入纪律:**查重更新而非堆积**、
只用绝对日期、`[[name]]` 交叉链接、`feedback` 记忆附 **Why:** /
**How to apply:** 行。

保存或合并的正文超限时，会拒绝操作并保留原条目。默认上限为 2,000 个 UTF-16 代码单元，可在「记忆 → 设置」用 `maxBodyChars` 调高至 16,000。自动固化会跳过超长候选，并在活动面板显示数量。此上限与注入预算无关。

## 记忆面板

v1.14.1 界面 · [记忆库](imgs/img-1-zh.png) · [注入记录](imgs/image-2-zh.png)

整套记忆系统在 dsh Web UI 里只有一个入口:用户级/项目级分组、每条记忆的
读取次数与可信徽章、置顶/停用/编辑/删除、注入统计(逐记忆+按项目+预算截断
榜)、体检面板,以及 Claude Code 导入导出桥。

记忆库支持搜索用户记忆和当前工作区的正文及关键词。详情标出条目是否在当前磁盘索引中。注入记录可按工作区筛选，查看当时预算、截断名单、快照阶段，以及最近一次提炼的结果。

如果没有写入记忆，可在「注入记录 → 最近一次提炼」查看执行的是哪个会话、模型是否返回候选，以及有多少候选低于当时的门槛。自动固化在会话结束时触发，不是每轮回复后触发。在「注入记录 → 立即提炼」选择打开且空闲的会话，不用退出。手动提炼使用会话模型；关闭自动固化时，只提炼当前进程缓冲的用户输入。同一批成功后不会重复发送。

### 会话记忆与同仓 worktree

在 **设置 → 会话与工作区 → 会话记忆** 选择一个已打开的空白会话，在发送第一条消息前选好模式并保存。

| 模式 | 记忆范围 |
| --- | --- |
| 默认 | 自动使用当前工作区及已启用的用户记忆。Agent 可用 `cross_project` 显式查其他项目，也可用 `worktree` 查已关联的同仓工作树。 |
| 仅工作区 | 注入、记忆工具和固化都限定在当前工作区。 |
| 禁用记忆 | 该会话停用本插件的注入、记忆工具和自动固化。 |

如果 B 是与 A 同仓库的本地 Git worktree，在 **设置 → 会话与工作区 → 同仓 worktree** 选择 B 中已打开的会话作为接收方，选择 A 为来源，再点 **保存关联**。这是一条保存在 B 工作区的单向关联。以后 B 的默认模式会话可按需查阅 A 的记忆。A 的记录不会进入 B 的自动注入或普通搜索。

如果 A 和 B 属于不同仓库，B 的默认模式会话也能按需借鉴 A。可以直接对 Agent 说「去 A 项目查一下发布回滚经验」，对应 `memory_search({ query: "发布回滚", scope: "cross_project", project: "project-a" })`。需要看正文时，Agent 用结果返回的项目 ID 读取。两种参考入口都是只读。

## 从 Claude Code 导入,也能撤销

面板里的 **📥 从 Claude Code 导入** 按钮只读扫描 `~/.claude/projects/*/memory`,
按源项目分组列出每条记忆。勾选后应用:字段一一映射(同款四类型、H1 → 标题、
ISO `modified` → 时间戳),同名记忆跳过、绝不覆盖。

导入的记忆在 frontmatter 里带一个 `origin` 块(`kind` / `slug` / `file` /
`imported` / `hash`),所以勾选框是可逆的:取消勾选一条已导入的记忆并应用,
它就从本插件删除——Claude Code 里的源记忆原样保留,随时可以再导。导入后被
编辑过的记忆,内容指纹对不上,会标成**已修改**并保留,绝不会被静默丢掉。
旧版本(0.8.0/0.9.x)导入、没有 `origin` 标记的记忆按内容完全一致识别为
**旧版导入**,同样可以取消勾选撤销。

甚至不用自己盯着:宿主每 5 分钟扫描一次 Claude 记忆目录,只要有可同步的
记忆,列表上方就会出现提示条。

### 导出到 AGENTS.md——桥是双向的

面板一键把**信任态**记忆(verified/未设置——candidate 和有争议的绝不外流)
渲染成 **AGENTS.md** 片段并复制到剪贴板。粘进任何遵循 AGENTS.md 惯例的
工具——Claude Code、Codex、Cursor——这个插件学到的东西就跟着你走。
同样的扁平文件,两个方向。

## 模型实际看到什么

每个请求,一个系统提示词段(order 4000)携带索引——每步重新求值、字节预算控制、
存储为空时**整段消失**:

1.9.0 起索引是**会话快照**:首条消息后的那次组装定格整个会话的选择——写入
立即落盘(工具即刻可读),注入在**下一会话**生效,会话内提示词前缀绝对稳定
(与 Claude Code 官方 auto-memory 同语义)。索引超预算时,当前工作区的记忆
保底 60% 配额。完整设计见 [docs/injection-design.md](docs/injection-design.md)。

```
# Persistent memory index
## Project memories
- [压测过 PostgreSQL](id-generator-benchmark.md) — psycopg2 连接池有踩坑经验 (2026-09)
- [用户是 Python 后端工程师](user-prefers-python.md) — 正在准备面试; 偏好中文交流
```

中文标题、YAML frontmatter、一条记忆一个文件——完整的 Claude Code `MEMORY.md`
模型,在 dsh 的提示词组装管线上原生重建。

## 首发之前就被锤炼过

这个插件在 v0.1.0 发布前经受了一次 **12 个智能体的对抗性代码审查**
(68 万 token 的源码级拷问)。五个生产级陷阱被抓出并修复——全部带回归测试——
其中两个若上线就是事故:

- **NTFS 静默毁数据**:名为 `memory` 的记忆会在大小写不敏感文件系统上撞上
  `MEMORY.md`——写入*报告成功*,实际销毁记录。保留字守卫拦截。
- **毒提示炸弹**:任何记忆里三个字面 `{{{ }}}` 花括号,就能炸掉工作区的
  *每一个*模型请求——且模型无法自救。收敛式消毒器中和。

还有:孤儿锁自愈(Ctrl+C 砸不坏你的记忆库)、symlink 读取防护、坏文件容错、
稳定的索引排序(保住 KV 前缀缓存)、严格不写自定义会话事件(那会让 dsh 会话
拒绝 resume)。

## 记忆评测

- 当前产品注入预算为 **16 KiB**。CI 验证整段字节上限，并在混合用户/项目记忆库中测量条目保留和查询引导的效果。
- 12 道仓库维护题经过 DSH 原生工具和本地会话归档回放。按时间读取并筛选当前版本后，固定读取策略从 7/12 提高到 12/12，三道当前事实题误读旧值的次数降到 0。
- 小样本模型测试最多 8 次调用，独立检查两条会话的固化与三题带记忆/空库对照。离线测试可直接运行，无需模型密钥。

指标定义、复现命令和历史 4 KiB 结果分别收录在评测手册和归档。 [评测](evals/README.md) · [历史结果](evals/archive/README.md)

**已实测平台矩阵**(手动验证,非纸面声明):

| | CLI | 桌面端 | Web profile | Web profile |
|---|---|---|---|---|
| dsh 版本 | 0.1.5-rc.2 | 0.2.0-rc.2 | 0.2.2-rc.3 | 0.4.0-rc.1 |
| 状态 | ✓ 工具/注入/固化 | ✓ 面板 + 导入 + 审计 | ✓ 面板 + 设置中心 + 体检五榜 | ✓ 记忆库、设置接口、按会话隐藏工具 |

**运行 `npm test` 查看当前回归结果。**

## 安装

包发布在 npm([dsh-auto-memory](https://www.npmjs.com/package/dsh-auto-memory))——
`dsh plugin add` 直接从 registry 拉取,无需手动下载:

```sh
# 1) 装进某个 profile(web 是默认的图形 profile;
#    用别的 profile 就换成你自己的名字)
dsh plugin --profile web add dsh-auto-memory

# 2) 重启 profile —— 完成
dsh web
```

**用桌面端?** 打开内置插件管理器(Plugins 页),搜索 `dsh-auto-memory`
点安装——同一个包、同版本号。

源码安装:`npm install && npm run build && dsh plugin --profile web add /绝对路径`。
要求 `@deepseek-ai/dsh >= 0.1.5-rc.2`(Node `^22.19 || >=24`)。
兼容官方桌面端——已在 0.2.0-rc.2 实测。

装完就能用:对智能体说 *"记住:代码注释用中文"*;在 Web UI 打开「记忆」
面板管理;聊几个会话后回来看注入统计。

### 与 Research Graph 一起使用

[DSH Research Graph](https://github.com/benz-ai-x/dsh-research-graph) 整理会话和带来源的知识卡片，Memory 为智能体提供跨会话记忆。对方维护者[验证过](https://github.com/AskTheWay/dsh-auto-memory/issues/25)在 DSH Web `0.2.3-alpha.3` 中同时安装 Research Graph `0.2.3-alpha.3` 和 Memory `1.12.0`，宿主能启动和退出；该验证不包含日常操作。两个插件不互相同步数据。

## 配置

默认注入预算为 **16 KiB（16,384 字节）**，包含索引、写入指导和协议外壳。已有 profile 或面板覆盖仍按其设置生效。

在 profile 的 `cordis.patch.yml` 覆盖(config 整表替换):

```yaml
- id: auto-memory
  config:
    maxBytes: 16384         # 注入预算(索引+指导文本+协议壳;默认值,对标 Claude Code 量级)
    memoryDir: D:/memories  # 默认: $DSH_HOME/memory
    enableUserScope: true   # false: 用户层在所有路径禁用
    autoSummarize: false         # true: 根会话结束时后台 LLM 提取持久事实写入
    autoSummarizeMaxMemories: 5  # 单次固化上限
    autoSummarizeMaxTokens: 2048 # 固化输出 token 上限
    staleAfterDays: 0            # >0: 软隐藏超 N 天零引用记忆(文件保留)
```

## 工作原理(60 秒)

- **写入**:工具 `execute` → name 归一化为 `[a-z0-9-]`(保留字拒绝)→
  跨进程文件锁(官方 `dsh-atomic-write`)→ 原子写 → 锁内全量重建索引。
- **注入**:单个动态段,每步组装重新求值;同步读索引、执行字节预算、中和 `{{`。
  工具写入在**下一个请求**即生效——永远不需要重启。
- **审计**:不写自定义会话事件(第三方事件类型会让 dsh 拒绝 resume);
  一切走标准 `tool/call` / `tool/result`。1.0 起每次注入还会落
  `audit.jsonl`(哪些记忆/哪个会话/预算截了谁)并聚合进面板统计——
  记忆带纸质轨迹。

深度内容:[设计决策](docs/design.md) ·
[复盘:向 awesome-dsh-plugin 提 PR](docs/postmortem-pr-5696.md)

## 路线图

- [x] P0——类型化存储、四工具、提示词注入、分层作用域、崩溃安全
- [x] P1——会话结束自动固化、遗忘与淘汰、召回展开、人工审批的批量删除
- [x] P2——Web UI 记忆面板、token 成本/召回质量评测
- [x] P3——更新替换语义、匹配核心与评测共用
- [x] 0.8–1.0——Claude Code 导入桥(可撤销)、注入审计+统计、可信记忆(状态/证据/守卫/体检)
- [x] 1.1–1.2——L2 端到端 + LongMemEval 对齐、memory_search、导入 watcher、反向 AGENTS.md 导出
- [ ] 按需检索质量与社区反馈

## 更新日志

逐版本说明:[CHANGELOG.md](CHANGELOG.md) ·
[GitHub Releases](https://github.com/AskTheWay/dsh-auto-memory/releases)

## 许可

MIT
