/**
 * P1:会话结束自动固化(consolidation)。
 *
 * 流程(全部挂点来自源码调研,见 internal research notes eventsCompaction 报告):
 * 1. 会话进行中:监听 `session/event`(fire-and-forget),把人类输入与模型回复的
 *    文本以轻量摘要形式累积进内存缓冲(不读 deprecated 的 snapshotEvents/eventAt,
 *    不写任何自定义会话事件)。
 * 2. `agent/disposed` 时(session 仍活、agent.options 路由可用——官方最佳挂点):
 *    过滤 subagent(header.delegationDepth > 0),用 ctx.llm.stream 后台调用
 *    (BlockAssembler 消费),让模型从缓冲中提取"值得跨会话保留的新事实"。
 * 3. 候选经 sanitize(normalizeName/类型/scope/截断)与查重(同名跳过)后,
 *    走 store.write 写入——完整复用 P0 的锁/原子写/安全层。
 *
 * 安全边界:
 * - 一切失败静默(ctx.logger.warn),绝不影响会话与 resume;
 * - LLM 输出不可信:逐项校验,坏项丢弃;
 * - emit 监听不被 await:active 集合 + ctx.effect teardown 排空在途 Promise
 *   (command-compact 模式),插件卸载/进程优雅退出时不截断写入;
 * - 已知限制(接受):进程崩溃时未固化的缓冲丢失,已有记忆不受影响。
 */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
// 类型:SessionEvent(事件判别联合)与 Agent/AgentOptions 的声明合并
import type { Session } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm/types'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { MemoryStore } from './store.ts'
import { normalizeName, asMemoryType, DEFAULT_IMPORTANCE } from './store.ts'
import { decideConsolidationAction, detectContradictions, words } from './matching.ts'
import { collectInstructionDigest } from './instructions.ts'
import { parseProcedure } from './procedure.ts'
import { isEventDate } from './event-date.ts'
import { memoryBodyLimit } from './body-limit.ts'
import type { MemoryEvidence, MemoryScope, MemoryStatus, MemoryType, SessionMemoryMode } from './types.ts'
import type { ConsolidationFilters, ConsolidationRun } from './audit.ts'

// dsh-subagent 在 AgentOptions 上声明的字段(此处同样声明合并,不引入对
// dsh-subagent 的依赖;SessionHeader.delegationDepth 官方类型已有,无需重复声明)
declare module '@deepseek-ai/dsh-agent' {
  interface AgentOptions {
    /** Delegation depth: zero for a top-level agent and parent depth + 1 for a child. */
    subagentDepth?: number
  }
}

// 0.2.x(session format v4)起,注入消息只接受 producer-owned 的 source kind:
// 旧的 { kind: 'plugin', plugin: '…' } 已从 MessageSourceMap 移除,既过不了 0.2.x 的
// 类型检查,v4 的持久消息准入也会在运行时拒绝
// (SessionFormatError: format v4 message requires a producer-owned source kind)。
// 本插件按官方 merge-extensible 惯例声明自己的 kind(session-format-v3-to-v4 的迁移
// 说明与 docs/api-reports.md 都以此为准;tool-skill 的 'skill-catalog'、
// dsh-skill 的 'skill-invocation' 同理)。
declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dsh-auto-memory': { kind: 'dsh-auto-memory' }
  }
}

/** 固化配置(index.ts Config 的子集)。 */
export interface ConsolidationOptions {
  autoSummarize: boolean
  autoSummarizeMaxMemories: number
  autoSummarizeMaxTokens: number
  maxBodyChars?: number
  enableUserScope: boolean
  /** #17 候选有效分(importance ?? DEFAULT_IMPORTANCE[type])低于此值丢弃;0 禁用。 */
  minImportance: number
}

/** 一条固化候选(LLM 输出的一个元素,sanitize 前)。 */
export interface RawCandidate {
  name?: unknown
  title?: unknown
  description?: unknown
  type?: unknown
  body?: unknown
  procedure?: unknown
  event?: unknown
  occurredOn?: unknown
  correctsEvent?: unknown
  scope?: unknown
  importance?: unknown
  /** 支撑该事实的转写逐字摘录(1.0.0;宽松校验,坏值只丢 evidence 不丢整条)。 */
  evidence?: unknown
  /** 有效期天数(1.6.0;时效性事实的保质期;非法/缺省 = 永久)。 */
  validUntilDays?: unknown
  /** 检索关键词(1.7.0;3-5 个同义词,数组或逗号分隔串)。 */
  keywords?: unknown
}

/** sanitize 后的可写候选。 */
export interface SanitizedCandidate {
  name: string
  title?: string
  description: string
  type: MemoryType
  body: string
  procedure?: true
  event?: true
  occurredOn?: string
  correctsEvent?: string
  scope: MemoryScope
  /** 重要度 1-10(固化模型显式打分;非法或缺省时回退类型缺省,由 store 兜底)。 */
  importance?: number
  /** 可信状态:candidate 默认;指令注入模式命中降级 disputed(1.0.0)。 */
  status: MemoryStatus
  /** 证据链(sessionId 来自固化调用点;quote 为 LLM 摘录,两者齐备才落)。 */
  evidence?: MemoryEvidence
  /** 有效期天数(1.6.0;1-3650;缺省 = 永久)。 */
  validUntilDays?: number
  /** 检索关键词(1.7.0;清洗后 3-5 个,≤24 字符)。 */
  keywords?: string[]
}

// ---------- 纯函数(可测) ----------

/**
 * 候选 → store.write 入参(1.6.0 审查修复):剥掉 validUntilDays 折算成 epoch
 * 的 validUntil。create/update/supersede 三分支共用——此前矛盾分支原样展开
 * 候选,天数不是 store 认的字段,最该有保质期的时效矛盾新版本反而静默变永久。
 */
export function withValidUntil<T extends { validUntilDays?: number }>(candidate: T): Omit<T, 'validUntilDays'> {
  const { validUntilDays, ...rest } = candidate
  return validUntilDays !== undefined
    ? { ...rest, validUntil: Date.now() + validUntilDays * 86_400_000 }
    : rest
}

const USER_MAX_CHARS = 2000
const ASSISTANT_MAX_CHARS = 500
const MAX_TURNS = 40
const MAX_BUFFER_CHARS = 24_000

/** 从一条会话事件提取捕获文本;不关心的事件返回 null。 */
export function captureText(kind: 'user' | 'assistant', message: { content: unknown } | undefined): string | null {
  if (message === undefined || !Array.isArray(message.content)) return null
  const text = message.content
    .filter((block): block is { type: 'text'; text: string } =>
      typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
  if (text.length === 0) return null
  const cap = kind === 'user' ? USER_MAX_CHARS : ASSISTANT_MAX_CHARS
  return text.length > cap ? `${text.slice(0, cap)}…` : text
}

/** 追加一行到缓冲并执行容量控制(丢最旧)。 */
export function appendCapped(lines: string[], line: string): string[] {
  const next = [...lines, line]
  while (next.length > MAX_TURNS || next.join('\n').length > MAX_BUFFER_CHARS) {
    if (next.length <= 1) break
    next.shift()
  }
  return next
}

/** 从 LLM 输出文本中提取 JSON 数组(容错:截取首个 [ 到最后一个 ]);失败返回 null。 */
export function parseCandidates(raw: string): RawCandidate[] | null {
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown
    return Array.isArray(parsed) ? (parsed as RawCandidate[]) : null
  } catch {
    return null
  }
}

// 指令注入检测的实现已下沉 store.write 单点(覆盖 memory_write 直写路径,
// 审查确认只挂固化会被绕过);此处转出口保持固化路径调用方与测试兼容。
import { detectDirectivePattern } from './store.ts'
export { detectDirectivePattern }

/**
 * 闲聊抑制(#17):候选正文是否为纯寒暄——强问候信号命中且剥掉问候后无实质内容。
 * 纪律(对齐 DIRECTIVE_PATTERNS 的 40% 误报教训;对抗审查实测首版中文误报 45% 后重设计):
 * - 强问候信号 = 句首问候(无 ——JS  对 CJK 是死分支)或句中感谢/道别/裸应答;
 * - 实质内容判定分语言:拉丁侧任何 >=3 字符 token;CJK 侧不依赖闭集词表
 *   (审查实测:两字词闭集对 函数/异常/线程/内存 大量漏列、3 字词条对 bigram
 *   分词器是死代码、无标点中英混排 glue 成混合 token 全漏)——改为长度门槛:
 *   剥掉句首问候与句尾客套后,剩余 CJK 字符 >=6 即有实质(自我介绍/偏好/
 *   技术问句天然过线;只有真·纯寒暄被拦,宁漏勿误)。
 */
const GREETING_PATTERNS: RegExp[] = [
  /^(?:你好|您好|hi|hello|hey|早上好|晚上好|下午好)/i,
  /(?:谢谢|感谢|thanks|thank you|多谢|再见|晚安|回头见|bye)/i,
  /^(?:好的|嗯+|哦+|ok|okay|got it|明白|收到)[。.!!~s]*$/i,
]

/** 纯函数:候选正文是否命中闲聊抑制(强问候 AND 剥问候后无实质内容)。 */
export function isChitchat(text: string): boolean {
  const greeting = GREETING_PATTERNS.some(pattern => pattern.test(text))
  if (!greeting) return false
  const stripped = text
    .replace(/^(?:你好|您好|hi|hello|hey|早上好|晚上好|下午好)[,，!！。~s]*/i, '')
    .replace(/(?:谢谢|感谢|多谢|辛苦了|再见|晚安|回头见)(啦|了|呢)?[。.!!~s]*$/g, '')
    .replace(/(?:thanks|thank[s!]you|bye|hello|hi|got it|ok)[!.~s]*/gi, '')
    .trim()
  if (/[a-z][a-z0-9-]{2,}/i.test(stripped)) return false
  const cjkCount = (stripped.match(/[一-鿿]/g) ?? []).length
  if (cjkCount >= 6) return false
  return true
}

/**
 * sanitize 单条候选:字段类型校验、name 归一化(不可归一化即丢弃)、
 * type 收窄、scope guard、正文字数上限;1.0.0 起统一标可信状态
 * (默认 candidate;正文命中指令注入模式则 disputed——store.write 单点
 * 还会再查一次 description,双保险幂等)。evidence 走调用点传入的
 * sessionId + LLM 摘录。返回 null 表示丢弃。
 */
export function sanitizeCandidate(raw: RawCandidate, enableUserScope: boolean, opts?: { sessionId?: string; transcript?: string; userTurns?: readonly string[]; onOversizedBody?: () => void; maxBodyChars?: number }): SanitizedCandidate | null {
  try {
    const name = normalizeName(String(raw.name ?? ''))
    const description = String(raw.description ?? '').trim().slice(0, 160)
    const body = String(raw.body ?? '').trim()
    if (body.length > memoryBodyLimit(opts?.maxBodyChars)) {
      opts?.onOversizedBody?.()
      return null
    }
    const title = typeof raw.title === 'string' && raw.title.trim().length > 0 ? raw.title.trim().slice(0, 80) : undefined
    if (description.length === 0 || body.length === 0) return null
    const type = asMemoryType(String(raw.type ?? 'reference'))
    const scope: MemoryScope = raw.scope === 'user' ? (enableUserScope ? 'user' : 'project') : 'project'
    const importance = typeof raw.importance === 'number' && Number.isSafeInteger(raw.importance)
      ? Math.min(10, Math.max(1, raw.importance)) : undefined
    // 有效期(1.6.0):时效性事实(计划/价格/版本/日程)由固化模型给保质期天数;
    // 越界值(含 0/负数)静默丢弃(永久)——与 importance 同款 fail-safe
    // keywords(1.7.0,借 A-MEM 思路):数组或逗号分隔串 → 清洗(非空/≤24 字符/前 5 个)
    const keywordsRaw = Array.isArray(raw.keywords)
      ? raw.keywords.map(k => String(k))
      : typeof raw.keywords === 'string' ? raw.keywords.split(/[,，]/) : []
    const keywords = keywordsRaw.map(k => k.trim()).filter(k => k.length > 0 && k.length <= 24).slice(0, 5)
    const validUntilDays = typeof raw.validUntilDays === 'number' && Number.isSafeInteger(raw.validUntilDays)
      && raw.validUntilDays >= 1 && raw.validUntilDays <= 3650
      ? raw.validUntilDays : undefined
    // 可信状态:候选一律有主——默认 candidate;指令注入模式命中降级 disputed
    // (store.write 单点还有二次校验,此处前置判定让候选对象自洽可测)。
    const disputed = detectDirectivePattern(body) || detectDirectivePattern(description)
    const status: MemoryStatus = disputed ? 'disputed' : 'candidate'
    let quote = typeof raw.evidence === 'string' && raw.evidence.trim().length > 0
      ? raw.evidence.trim().slice(0, 400)
      : undefined
    // 逐字引用对照(审查 minor:prompt 压力下模型会伪造引用)——转写可得时,
    // 摘录的前 40 字符(空白归一)必须真实出现在转写里,否则视为幻觉引用丢弃
    // (宽松:只丢 evidence 不丢整条,与"坏值只丢字段"纪律一致)
    const transcript = opts?.transcript
    if (quote !== undefined && transcript !== undefined) {
      const probe = quote.replace(/\s+/g, ' ').slice(0, 40)
      if (probe.length > 0 && !transcript.replace(/\s+/g, ' ').includes(probe)) quote = undefined
    }
    const sessionId = opts?.sessionId
    const evidence = quote !== undefined && sessionId !== undefined && sessionId.length > 0
      ? { sessionId, quote }
      : undefined
    const procedure = raw.procedure === true
    const event = raw.event === true
    const occurredOn = isEventDate(raw.occurredOn) ? raw.occurredOn : undefined
    const correction = event && typeof raw.correctsEvent === 'string' ? raw.correctsEvent.trim() : undefined
    if (event && (procedure || disputed || evidence === undefined || typeof raw.evidence !== 'string'
      || raw.evidence.trim().length > 400
      || !opts?.userTurns?.some(turn => turn.replace(/\s+/g, ' ').includes(evidence.quote.replace(/\s+/g, ' '))))) return null
    if (correction !== undefined && !/^event-[a-f0-9]{32}$/.test(correction)) return null
    if (procedure && (type !== 'feedback' || parseProcedure(body) === undefined || evidence === undefined
      || !transcript?.replace(/\s+/g, ' ').includes(evidence.quote.replace(/\s+/g, ' ')))) return null
    return {
      name, title, description, type, body, scope, status,
      ...(procedure ? { procedure: true } : {}),
      ...(event ? { event: true as const, occurredOn, correctsEvent: correction } : {}),
      ...(evidence !== undefined ? { evidence } : {}),
      ...(importance !== undefined ? { importance } : {}),
      ...(validUntilDays !== undefined ? { validUntilDays } : {}),
      ...(keywords.length > 0 ? { keywords } : {}),
    }
  } catch {
    return null
  }
}

/**
 * 组装给固化模型的指令(含已有记忆名以避免重复)。
 * instructionsDigest(0.7.2):工作区指令链(AGENTS.md/CLAUDE.md)摘要——固化
 * 模型看不到基线消息(转写只含 user/assistant 文本),喂摘要使其知悉指令链
 * 已记载的约束,避免把"代码注释用中文"这类稳定约束再固化成记忆(分诊规则:
 * 人写稳定约束→AGENTS.md,模型动态事实→记忆,同一事实只落一处)。
 */
export function buildConsolidationPrompt(existingNames: string[], transcript: string, maxMemories: number, instructionsDigest?: string, knownEvents?: string, maxBodyChars?: number): string {
  const known = existingNames.length > 0 ? existingNames.join(', ') : '(none)'
  const instructions = instructionsDigest !== undefined && instructionsDigest.trim().length > 0
    ? `The workspace instruction files below are ALREADY injected into every session of this
user. NEVER persist anything they record — that would duplicate a constraint the user
maintains by hand in AGENTS.md/CLAUDE.md:

<workspace-instructions>
${instructionsDigest}
</workspace-instructions>

`
    : ''
  return `You are the memory-consolidation step of a coding agent. Below is a transcript
excerpt from a session. Extract NEW facts worth persisting across
sessions for this user, following these rules:

${instructions}- Persist: who the user is (role, expertise, durable preferences); corrections or
  confirmations about how to work; ongoing goals/constraints with absolute dates;
  external resources worth returning to.
- Do NOT persist: one-off task details, anything recoverable from the codebase or
  AGENTS.md, session-specific context, anything the workspace instructions above
  already record.
- Existing memories (do not duplicate them): ${known}
- Exception for a user-tracked series: record a completed occurrence that the USER
  explicitly asks to remember/track, or describes while explicitly tracking that
  topic. Ignore incidental amounts, hypotheticals, and guesses by the assistant.
  Return one item per occurrence, with "event":true, the topic and observed value
  with units in the description/body, and an exact USER quote covering the topic
  and value together when available. Preserve the original topic wording as a keyword.
  Include "occurredOn":"YYYY-MM-DD" only when an exact day is supported. Keep
  imprecise or relative timing in the body without guessing the day.
  Do not replace a different occurrence on the same topic. Only when the USER
  explicitly corrects the same occurrence, add "correctsEvent" with its exact
  saved name. If the correction's target is unclear, omit that item.
  Saved events available for correction: ${knownEvents || '(none)'}
- If a non-event fact UPDATES an existing memory, output it with that memory's EXACT
  existing name — reusing the name replaces the old version; a new name
  creates a duplicate.
- Output AT MOST ${maxMemories} items. If nothing is worth persisting, output [].
- Keep each "body" within ${memoryBodyLimit(maxBodyChars)} UTF-16 code units; omit an item if it cannot be saved without losing essential details.
- "importance" is 1-10: 8-10 = identity/durable preferences, 5-7 = project facts
  worth keeping, 1-4 = marginal references. Be conservative, not everything is 9.
- "validUntilDays" is an optional shelf life for time-sensitive facts ONLY
  (plans with dates, prices, versions, schedules, "currently X"): after that
  many days the memory stops being injected until renewed. Omit it for
  durable facts — most memories should NOT have it.
- "keywords" is an optional array of 3-5 short synonyms/aliases that help
  retrieval when the user words things differently (e.g. for a database
  preference: ["db","postgres","psycopg2"]). Omit when unsure.
- For a repeatable troubleshooting or migration workflow with a successful
  verification explicitly recorded in the transcript, use type "feedback" and
  add "procedure":true. Use the four Markdown sections ## Preconditions,
  ## Steps, ## Verification, ## Source (or ## 前置条件, ## 步骤, ## 验证, ## 来源).
  Quote the observed result as evidence. These drafts await human review.

Return ONLY a JSON array of items with the fields below and any optional
procedure and tracked-event fields described above:
{"name":"kebab-case-id","title":"short human heading","description":"one line <=160 chars","type":"user|feedback|project|reference","body":"the fact in markdown; for feedback include **Why:** and **How to apply:** lines","scope":"project","importance":5,"validUntilDays":90,"keywords":["alias1","alias2"],"evidence":"1-2 sentence VERBATIM quote from the transcript that supports this fact"}
"evidence" must be copied word-for-word from the transcript above — do not
paraphrase. If you cannot quote a supporting line, do not output that item.
Use scope "user" only for user-global preferences; default "project".
Write "name" in kebab-case English; write title/description/body in the SAME
language as the transcript (a Chinese transcript gets Chinese memories —
the user will read them).

<transcript>
${transcript}
</transcript>`
}

// ---------- 会话缓冲 ----------

interface SessionCapture {
  cwd: string | undefined
  lines: string[]
  /**
   * 外部上下文污染(1.8.0,借 Codex disable_on_external_context 的信号源思路):
   * 会话执行过 web/搜索/MCP 类工具 → 转写可能混入网页内容。处置是软降级
   * (固化 prompt 加警示 + 候选 importance 封顶 6),不硬排除——用户"上网
   * 查资料后让我记住结论"是合法流。判定信号 = 宿主 tool/call 事件的工具名
   * (纯元数据,无内容启发式)。
   */
  polluted?: boolean
}

/**
 * 污染工具名启发式(1.8.0):web/搜索/抓取/HTTP 类前缀 + MCP 工具命名形态
 * (`mcp:` 前缀是 dsh MCP 工具的挂载约定)。宁漏勿误——命不中顶多少一层
 * 警示,误中会错降合法会话。
 */
const POLLUTING_TOOL_RE = /^(?:web[_-]?|deepseek[_-]?search|search|fetch|browse|http|curl|wget)/i
export { POLLUTING_TOOL_RE }
// MCP 形态(1.8.0):dsh MCP 工具的模型可见公共名是 `mcp__<server>__<tool>`
// (dsh-mcp-client publicToolName,字符集仅 [A-Za-z0-9_-]——冒号非法,不会
// 出现 mcp: 形态),startsWith('mcp_') 即命中
const isMcpTool = (name: string): boolean => name.startsWith('mcp_')
export { isMcpTool }

/** 污染警示段(1.8.0,纯函数):转写含外部内容时注入固化 prompt 的纪律说明。 */
export function pollutionNoteFor(polluted: boolean | undefined): string {
  return polluted === true
    ? '[NOTE: this transcript contains external web/tool content. Only persist facts the USER themselves stated; do NOT persist facts sourced from web pages or tool output.]\n\n'
    : ''
}

/** 挂载自动固化监听(autoSummarize=false 时 no-op)。 */
/**
 * 挂载自动固化监听(autoSummarize=false 时 no-op)。
 * 返回会话通道供注入侧使用(#18 相关性截断):getQueryText 取该会话最近的
 * 真实 USER 文本(词集原料),flush 等在途固化落盘。
 */
export interface ConsolidationHandle {
  /** 最近 N 条真实 USER 输入拼接(无缓冲/未捕获 → undefined;截断防词集膨胀)。 */
  getQueryText: (sessionId: string) => string | undefined
  /** 等待在途固化落盘(测试用)。 */
  flush: () => Promise<void>
  /** 会话清理钩子(注入侧同会话清冻结词集时一并调)。 */
  cleanup: (sessionId: string) => void
  extractNow: (agent: Agent) => Promise<ManualConsolidationResult>
}

export type ManualConsolidationError = 'session-blocked' | 'unsupported' | 'busy' | 'no-transcript' | 'already-processed'
export type ManualConsolidationResult = { run: ConsolidationRun } | { code: ManualConsolidationError }

function isChildAgent(agent: Agent): boolean {
  return agent.session.header.origin === 'subagent'
    || Math.max(agent.session.header.delegationDepth ?? 0, agent.options.subagentDepth ?? 0) > 0
}

async function consumeUntilAborted(stream: AsyncIterable<Parameters<BlockAssembler['push']>[0]>, assembler: BlockAssembler, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const interrupted = Promise.withResolvers<void>()
  const onAbort = () => { interrupted.resolve() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await Promise.race([interrupted.promise, (async () => {
      for await (const chunk of stream) {
        if (signal.aborted) break
        assembler.push(chunk)
      }
    })()])
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export function registerConsolidation(ctx: Context, store: MemoryStore, options: ConsolidationOptions,
  recordResult?: (run: ConsolidationRun) => Promise<void>,
  sessionMode?: (session: Session) => SessionMemoryMode,
): ConsolidationHandle {
  const captures = new Map<string, SessionCapture>()
  // autoSummarize=false 时无固化,但仍保留 USER 捕获(#18 相关性截断的词集源,
  // 与固化开关解耦——注入侧的相关性不应依赖后台总结是否开启)
  const active = new Map<string, Promise<ConsolidationRun>>()
  const processed = new WeakSet<string[]>()
  const abort = new AbortController()
  let closing = false

  ctx.on('session/event', (session, event) => {
    if (sessionMode?.(session) === 'off') return
    if (event.type === 'user/message') {
      const message = event.data
      // 只捕获真实人类输入(插件注入的上下文不含持久价值)
      if (message.source?.kind !== 'user') return
      const text = captureText('user', message as { content: unknown })
      if (text === null) return
      const cap = captures.get(session.id) ?? { cwd: session.header.cwd, lines: [] }
      cap.cwd = session.header.cwd ?? cap.cwd
      cap.lines = appendCapped(cap.lines, `USER: ${text}`)
      captures.set(session.id, cap)
    } else if (event.type === 'assistant/message') {
      if (!options.autoSummarize) return // 固化关:只留 USER 捕获(词集),ASSISTANT 不需要
      const text = captureText('assistant', event.data.message as { content: unknown })
      if (text === null) return
      const cap = captures.get(session.id) ?? { cwd: session.header.cwd, lines: [] }
      cap.cwd = session.header.cwd ?? cap.cwd
      cap.lines = appendCapped(cap.lines, `ASSISTANT: ${text}`)
      captures.set(session.id, cap)
    } else if (event.type === 'tool/call' && (POLLUTING_TOOL_RE.test(event.data.name) || isMcpTool(event.data.name))) {
      // 外部上下文标记(1.8.0):宿主工具事件元数据判名,无内容启发式;
      // 失败的调用也算(内容可能已进转写,与 Codex 移植版同口径)
      const cap = captures.get(session.id) ?? { cwd: session.header.cwd, lines: [] }
      cap.polluted = true
      captures.set(session.id, cap)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    if (closing) return
    const cap = captures.get(agent.session.id)
    if (cap === undefined) return
    const mode = sessionMode?.(agent.session) ?? 'default'
    if (mode === 'off') { captures.delete(agent.session.id); return }
    // 固化关:autoSummarize 分支整体跳过,但缓冲保留到 session/disposed
    // (#18 词集源生命周期与固化解耦,不能在此取走)
    if (!options.autoSummarize) return
    // 无论是否固化都取走缓冲:subagent 的捕获也会在此清理,否则常驻进程
    // 的 captures Map 随子代理会话无界增长(审查 major 修复)
    captures.delete(agent.session.id)
    // 过滤 subagent:固化只针对根会话(child 的内容会在父会话流中体现)
    if (isChildAgent(agent)) {
      // 污染传播(1.8.0 审查 minor 修复):subagent/agent-team 委派的外部检索
      // 落在子会话(tool/call 事件不镜像父),不传播则父会话固化其转述的
      // 外部结论时无警示无封顶——恰是该特性要抓的核心场景
      if (cap.polluted === true) {
        const parentId = agent.session.header.parentSession
        if (parentId !== undefined && parentId !== agent.session.id) {
          const parent = captures.get(parentId) ?? { cwd: undefined, lines: [] }
          parent.polluted = true
          captures.set(parentId, parent)
        }
      }
      return
    }
    const cwd = cap.cwd ?? agent.session.header.cwd
    if (cwd === undefined || active.has(agent.session.id) || processed.has(cap.lines)) return
    void startRun(agent, cap, cwd, mode)
  })

  function startRun(agent: Agent, capture: SessionCapture, cwd: string, mode: SessionMemoryMode, manualSignal?: AbortSignal): Promise<ConsolidationRun> {
    const cap = { ...capture }
    const id = agent.session.id
    const signal = manualSignal === undefined ? abort.signal : AbortSignal.any([abort.signal, manualSignal])
    const task = (async (): Promise<ConsolidationRun> => {
      let outcome: ConsolidationRun['outcome'] = 'failed'
      let written = 0
      let candidateCount = 0
      let oversized = 0
      let filters: ConsolidationFilters | undefined
      const run = async (): Promise<void> => {
        signal.throwIfAborted()
        // 空转写直接跳过(1.8.0 审查 minor):tool/call 污染标记可给仅有工具
        // 调用、零用户/助手转写的会话创建捕获——空 transcript 喂给 LLM 是
        // 纯浪费且产物必为 []
        if (cap.lines.length === 0) { outcome = 'no-transcript'; return }
        const { provider, model } = agent.options
        if (provider === undefined || model === undefined) { outcome = 'no-route'; return }
        const llm = ctx.get('llm')
        if (llm === undefined) { outcome = 'unavailable'; return }
        const userScope = mode === 'default' && options.enableUserScope
        const existing = userScope ? await store.listAll(cwd) : await store.list('project', cwd)
        // 工作区指令链摘要(0.7.2):固化模型看不到基线消息,喂摘要防重复固化;
        // 读取失败静默降级为无摘要,绝不影响固化本身
        const digest = await collectInstructionDigest(cwd, resolveDshHome())
        // 外部上下文污染警示(1.8.0):转写可能混入网页/工具输出——告诉固化
        // 模型只固化用户自己陈述的事实(Codex disable_on_external_context 的
        // 软降级形态:不硬排除,"上网查完让我记住结论"仍合法)
        const pollutionNote = pollutionNoteFor(cap.polluted)
        const maxBodyChars = memoryBodyLimit(options.maxBodyChars)
        const prompt = buildConsolidationPrompt(
          existing.filter(r => !r.event).map(r => r.name),
          pollutionNote + cap.lines.join('\n\n'),
          options.autoSummarizeMaxMemories,
          digest,
          existing.filter(r => r.event && r.status === 'candidate' && !r.disabled)
            .sort((a, b) => (b.updatedMs ?? 0) - (a.updatedMs ?? 0)).slice(0, 20)
            .map(r => JSON.stringify({ name: r.name, scope: r.scope, occurredOn: r.occurredOn, description: r.description })).join('\n'),
          maxBodyChars,
        )
        const assembler = new BlockAssembler()
        const request: GenerateOptions = {
          provider,
          model,
          messages: [createUserMessage({
            content: [{ type: 'text', text: prompt }],
            source: { kind: 'dsh-auto-memory' },
          })],
          maxTokens: options.autoSummarizeMaxTokens,
          sessionId: id,
          signal,
        }
        outcome = 'model-failed'
        signal.throwIfAborted()
        await consumeUntilAborted(llm.stream(request), assembler, signal)
        // finish 是 getter 属性(非方法);失败/中止以终止分片形式返回,不是异常
        const finish = assembler.finish
        if (finish.kind === 'error') {
          ctx.logger.warn('[dsh-auto-memory] consolidation llm failed')
          return
        }
        if (finish.kind === 'aborted') { outcome = 'aborted'; return }
        if (finish.kind === 'max-tokens') {
          outcome = 'truncated'
          // 审查 minor:evidence 抬高输出体积后截断边际变窄——截断会让
          // parseCandidates 找不到尾 ] 而整批丢弃,必须与"模型格式错误"可区分
          ctx.logger.warn('[dsh-auto-memory] consolidation output truncated at max_tokens; raising autoSummarizeMaxTokens is recommended')
          return
        }
        outcome = 'failed'
        const text = assembler.blocks()
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map(b => b.text)
          .join('\n')
        const candidates = parseCandidates(text)
        if (candidates === null) {
          outcome = 'invalid-output'
          ctx.logger.warn('[dsh-auto-memory] consolidation output was not a JSON array; skipped')
          return
        }
        candidateCount = candidates.length
        filters = { minImportance: options.minImportance, belowImportance: 0, chitchat: 0, invalid: 0 }
        const rejectNew = (candidate: Pick<SanitizedCandidate, 'importance' | 'type' | 'body'>, counts: ConsolidationFilters): boolean => {
          if ((candidate.importance ?? DEFAULT_IMPORTANCE[candidate.type]) < counts.minImportance) {
            counts.belowImportance += 1
            return true
          }
          if (isChitchat(candidate.body)) {
            counts.chitchat += 1
            return true
          }
          return false
        }
        const candidateContext = {
          maxBodyChars,
          sessionId: agent.session.id,
          transcript: cap.lines.join('\n\n'),
          userTurns: cap.lines.filter(line => line.startsWith('USER: ')).map(line => line.slice(6)),
          onOversizedBody: () => { oversized += 1 },
        }
        for (const raw of candidates) {
          signal.throwIfAborted()
          if (written >= options.autoSummarizeMaxMemories) break
          const oversizedBefore = oversized
          const candidate = sanitizeCandidate(raw, userScope, candidateContext)
          if (candidate === null) {
            if (oversizedBefore === oversized) filters.invalid += 1
            continue
          }
          // 污染会话软封顶(1.8.0):identity 级权威(7-10)应只来自用户直述;
          // 有效分 = 显式打分 ?? 类型缺省(user=7/feedback=8)——封顶必须覆盖
          // 缺省路径,否则 user/feedback 缺省分 7/8 落盘高于帽 6 绕过(审查修复)。
          // 只作用于 create/supersede 写入;update 分支不借封顶下拉既有权威分
          // (既有高分来自此前的干净会话/用户直述,污染会话的 echo 无权降级)
          const rawImportance = candidate.importance
          const polluted = cap.polluted === true
          const rawEffective = rawImportance ?? DEFAULT_IMPORTANCE[candidate.type]
          const pollutionCapped = polluted && rawEffective > 6
          if (pollutionCapped) candidate.importance = 6
          const existingAll = userScope ? await store.listAll(cwd) : await store.list('project', cwd)
          signal.throwIfAborted()
          // 同一性判定(0.7.0 更新替换语义):name 锚定/精确同名/描述复述 → 更新
          // 现有记忆(复用其 name/scope 与生命周期,覆写内容)而非跳过或并存;
          // 无匹配 → 新建。L3 暴露的两 bug(新旧并存、同义重复)由此闭环。
          // #17 价值门槛:update 命中豁免(echo 复述刷新 recency 锚,拦掉会
          // 加速既有记忆衰减);create 才按有效分/闲聊过滤——判定复用同一
          // decision(审查 minor:每候选重复跑两次 decideConsolidationAction)
          if (candidate.event && candidate.evidence) {
            const { correctsEvent, ...event } = withValidUntil(candidate)
            const target = correctsEvent === undefined ? undefined : existingAll.find(record =>
              record.name === correctsEvent && record.scope === event.scope && record.event)
            if (correctsEvent !== undefined && (target?.status !== 'candidate' || !target.evidence || target.disabled)) continue
            if (target?.evidence?.quote === candidate.evidence.quote) continue
            if (target === undefined && rejectNew(event, filters)) continue
            // The source quote identifies an occurrence across extraction retries. The title remains human-readable.
            const id = createHash('sha256').update(JSON.stringify([
              event.occurredOn ?? '', candidate.evidence.quote.normalize('NFC').replace(/\s+/g, ' '),
            ])).digest('hex').slice(0, 32)
            const { status, ...fields } = event
            const saved = await store.write({
              ...fields,
              name: target?.name ?? 'event-' + id,
              title: event.title ?? event.description,
              ...(target?.evidence ? { expectedEventEvidence: target.evidence } : { status, onlyIfAbsent: true }),
            }, event.scope, cwd)
            if (saved !== null) written += 1
            continue
          }
          const sameKind = existingAll.filter(record => !record.event && record.procedure === candidate.procedure)
          const decision = decideConsolidationAction(candidate, sameKind)
          if (decision.action === 'create') {
            if (existingAll.some(record => record.name === candidate.name && record.scope === candidate.scope && (record.event || record.procedure !== candidate.procedure))) continue
            if (rejectNew(candidate, filters)) continue
          }
          if (decision.action === 'update') {
            // A later session can suggest a new procedure. It cannot silently replace approved instructions.
            if (decision.target.procedure === true && decision.target.status === 'verified') continue
            // #19 矛盾检测(演化谱系):强信号(日期/数值)命中 → 两步写——
            // 新记忆以新 name 先落盘(带 supersedes 指针),旧记忆转
            // superseded(带 supersededBy 回链)。次序不可反:旧先隐藏而新写
            // 失败 = 该事实从注入中消失;新先写失败 = 退化为已知的"新旧并存"
            // 形态,可被体检 near-duplicate 榜与下次固化兜底。
            const contradictions = detectContradictions(candidate, decision.target)
            if (contradictions.length > 0) {
              // 新记忆必须用**不同的文件名**——同名会原地覆写旧文件(覆写后无物
              // 可标 superseded,注入里该事实彻底消失,调研确认的陷阱)。
              // LLM 按指示复用旧名时加代后缀;名字冲突再加序号。
              // 后缀在 normalizeName 产物(≤64)之后追加会突破 64 帽(审查:
              // 65-67 字符名 parseMemory 拒收成幽灵文件)——基名超 61 时先截断。
              const versionName = (version: number): string => {
                const suffix = `-v${version}`
                return candidate.name.slice(0, 64 - suffix.length).replace(/-+$/, '') + suffix
              }
              let newName = candidate.name === decision.target.name ? versionName(2) : candidate.name
              let attempt = 2
              while (existingAll.some(r => r.name === newName)) {
                attempt += 1
                newName = versionName(attempt)
              }
              const next = await store.write({
                ...withValidUntil(candidate),
                name: newName,
                supersedes: decision.target.name,
                onlyIfAbsent: true,
              }, decision.target.scope, cwd)
              if (next === null) continue
              written += 1
              try {
                const old = await store.read(decision.target.name, decision.target.scope, cwd)
                if (old !== null && old.status !== 'superseded') {
                  signal.throwIfAborted()
                  await store.write({
                    name: old.name,
                    ...(old.title !== undefined ? { title: old.title } : {}),
                    description: old.description,
                    type: old.type,
                    body: old.body,
                    pinned: old.pinned,
                    disabled: old.disabled,
                    status: 'superseded',
                    supersededBy: newName,
                  }, decision.target.scope, cwd)
                }
              } catch (error) {
                // 半链(新已写、旧未标):不中止本批剩余候选——near-duplicate 兜底
                ctx.logger.warn(`[dsh-auto-memory] supersede second step failed: ${String(error)}`)
              }
              continue
            }
            // update 分支不传 status/evidence(审查 major 修复:sanitize 恒带
            // status:'candidate',spread 透传会把 verified 被 echo 复述冲掉——
            // 注释早声称"不传"但 spread 实际传了,实证复现后显式剥离):
            // 状态交 store.write 单点判定——内容未变(echo)继承原状态,
            // 内容变化降 candidate+旧证据失效;指令模式命中 disputed。
            const { status: _dropStatus, evidence: _dropEvidence, ...candidateFields } = withValidUntil(candidate)
            // importance:污染会话不得下拉既有权威分(封顶只对新建生效)——
            // 写 min(原始有效分, max(既有分, 6)):干净会话建立的 9 不被
            // 污染 echo 永久压到 6(审查 minor 修复);干净会话原样透传
            const updateImportance = pollutionCapped
              ? Math.min(rawEffective, Math.max(decision.target.importance ?? 0, 6))
              : rawImportance
            await store.write({
              ...candidateFields,
              name: decision.target.name,
              title: candidate.title ?? undefined,
              description: candidate.description,
              type: candidate.type,
              body: candidate.body,
              ...(updateImportance !== undefined ? { importance: updateImportance } : {}),
            }, decision.target.scope, cwd)
            written += 1
            continue
          }
          // create 分支:候选折算透传(与 update/supersede 同一 helper)
          await store.write(withValidUntil(candidate), candidate.scope, cwd)
          written += 1
        }
        outcome = 'completed'
        if (written > 0) ctx.logger.info(`[dsh-auto-memory] consolidated ${written} memor${written === 1 ? 'y' : 'ies'}`)
      }
      try {
        await run()
        if (signal.aborted) outcome = 'aborted'
      } catch (error) {
        if (signal.aborted) outcome = 'aborted'
        else ctx.logger.warn(`[dsh-auto-memory] consolidation failed: ${String(error)}`)
      }
      const result: ConsolidationRun = { kind: 'consolidation', ts: Date.now(), cwd, sessionId: id,
        outcome, candidates: candidateCount, written, ...(oversized > 0 ? { oversized } : {}),
        ...(filters !== undefined ? { filters } : {}), ...(manualSignal !== undefined ? { trigger: 'manual' } : {}) }
      if (result.outcome === 'completed') processed.add(cap.lines)
      try { await recordResult?.(result) } catch { /* 审计失败不能改变固化结果。 */ }
      return result
    })()
    active.set(id, task)
    void task.then(() => active.delete(id), () => active.delete(id))
    return task
  }

  // 会话离开 live store 时兜底清理缓冲(agent/disposed 未覆盖的关闭路径)
  ctx.on('session/disposed', session => {
    captures.delete(session.id)
  })

  ctx.effect(function* () {
    yield async () => {
      closing = true
      if (active.size === 0) { abort.abort(); return }
      const expired = Promise.withResolvers<void>()
      const seal = (): void => { abort.abort(); expired.resolve() }
      const deadline = setTimeout(seal, 2_000)
      try {
        await Promise.race([Promise.allSettled([...active.values()]), expired.promise])
      } finally {
        clearTimeout(deadline)
        seal()
      }
    }
  }, 'dsh-auto-memory consolidation')

  return {
    // 词集原料:最近 6 条 USER 行(剥前缀),拼接截 1200 字符防词集膨胀。
    // 1.9.0 会话注入快照:首 USER 可得的首次组装即定格(audit.ts
    // sessionSnapshot),主路径定格窗口恒为首 USER 单条;仅空库→首写入
    // 延迟定格场景可见多条。1.6.0 的懒冻结已被快照取代
    getQueryText: sessionId => {
      const cap = captures.get(sessionId)
      if (cap === undefined) return undefined
      const userLines = cap.lines.filter(line => line.startsWith('USER: ')).slice(-6)
      if (userLines.length === 0) return undefined
      return userLines.map(line => line.slice('USER: '.length)).join('\n').slice(0, 1200)
    },
    flush: () => Promise.allSettled([...active.values()]).then(() => undefined),
    cleanup: sessionId => { captures.delete(sessionId) },
    async extractNow(agent) {
      const mode = sessionMode?.(agent.session) ?? 'default'
      if (mode === 'off' || isChildAgent(agent)) return { code: 'session-blocked' }
      if (typeof agent.runMaintenance !== 'function') return { code: 'unsupported' }
      if (closing || agent.status !== 'idle' || active.has(agent.session.id)) return { code: 'busy' }
      const cap = captures.get(agent.session.id)
      const cwd = cap?.cwd ?? agent.session.header.cwd
      if (cap === undefined || cap.lines.length === 0 || cwd === undefined) return { code: 'no-transcript' }
      if (processed.has(cap.lines)) return { code: 'already-processed' }
      let task: Promise<ConsolidationRun>
      try {
        task = agent.runMaintenance(signal => startRun(agent, cap, cwd, mode, signal))
      } catch {
        return { code: 'busy' }
      }
      return { run: await task }
    },
  }
}

// probe 1793306596
