/**
 * 模型可见的记忆工具面:memory_write / memory_read / memory_list / memory_delete。
 * 语义对齐 Claude Code 的 Memory 工具。
 *
 * 审查修复后的统一规则:
 * - 所有需要 project 作用域的工具在无 owning agent(无可信 cwd)时一律拒绝,
 *   与 memory_write 一致——绝不静默落到 process.cwd() 派生的错误项目目录。
 * - enableUserScope=false 时,user 层从一切路径(读/列/删的默认搜索、显式指定)
 *   一并剔除,不只挡写入——"跨项目不串扰"对全部工具成立。
 * - memory_write 未指定 scope 时先全层查重:已有同名记忆在哪个层就更新哪个层
 *   (查重更新优先于新建,避免跨层同名分叉)。
 * - 不追加自定义会话事件(第三方事件类型会导致 resume 拒读);审计走 tool/result。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MemoryStore } from './store.ts'
import { normalizeName, memoryScore, DEFAULT_IMPORTANCE, detectSecrets, isCurrentMemory } from './store.ts'
import { indexByteBudget } from './prompt.ts'
import { supersessionDate } from './memory-history.ts'
import { LIBRARY_QUERY_LIMIT, recallState, recallNotes, searchRecall } from './recall.ts'
import { availableForRecall } from './procedure.ts'
import type { SearchExposure } from './audit.ts'
import { crossProjectSources, loadCrossProjectMemories } from './cross-project.ts'
import type { WorktreeReferences } from './worktree-references.ts'
import { readSourceContext, SOURCE_CONTEXT_STATES } from './source-context.ts'
import { buildMemoryHistory, HISTORY_ISSUES, parseMemoryInstant, resolveMemoryAt, type MemoryAtFailure } from './memory-history.ts'
import { projectKey } from './store.ts'
import { expandLinks } from './links.ts'
import { isEventDate } from './event-date.ts'
import { memoryBodyLengthError } from './body-limit.ts'
import type { MemoryScope, SessionMemoryMode } from './types.ts'

const recallFields = {
  event: { type: 'boolean', description: 'This memory is one distinct tracked occurrence' },
  occurredOn: { type: 'string', description: 'Known occurrence date in YYYY-MM-DD form' },
  status: { type: 'string', enum: ['candidate', 'verified', 'disputed', 'superseded'] },
  disabled: { type: 'boolean', description: 'Present when this memory is excluded from automatic injection by the user' },
  expired: { type: 'boolean', description: 'Present when this memory passed its shelf life (validUntil)' },
  supersededBy: { type: 'string', description: 'The name of this memory’s successor, when known' },
} as const

const memoryAtErrors: Record<MemoryAtFailure, string> = {
  'invalid-time': 'Use a past or present ISO timestamp with a timezone offset.',
  'incomplete-history': 'Version history has broken or conflicting links; the version at this time is unknown.',
  'unconfirmed-time': 'A required effective time has not been confirmed in the Memory Library.',
  'conflicting-dates': 'Saved validity dates conflict; review them in the Memory Library.',
  'outside-interval': 'No saved version was effective at the requested time.',
  disputed: 'The version at the requested time is disputed; verify its source before relying on it.',
}

/**
 * 索引占用分档(1.8.0,纯函数):75%/90% 两级(受 Claude Code 官方 auto-memory
 * 近限提示启发;官方为行数/字节硬顶的提醒+报错,我们折成净预算占用比)。
 */
export function indexLevelFor(usageRatio: number): 'getting-full' | 'near-cap' | undefined {
  return usageRatio >= 0.9 ? 'near-cap' : usageRatio >= 0.75 ? 'getting-full' : undefined
}

/** 解析可选 scope 参数;未指定时返回 undefined(由调用方按查重/配置语义决定)。 */
function parseExplicitScope(raw: string | undefined): MemoryScope | undefined {
  if (raw === undefined) return undefined
  if (raw === 'user' || raw === 'project') return raw
  throw new Error(`invalid scope: ${JSON.stringify(raw)} (expected 'project' or 'user')`)
}

/** 部分模型会把未使用的可选字符串参数显式填成 ""/纯空格;视同省略,非空值原样保留校验。 */
function optionalString(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim() === '' ? undefined : value
}

type MemoryTool = Parameters<Context['tools']['register']>[0]
type SessionMode = (session: Session | undefined) => SessionMemoryMode

interface MemoryToolRegistry {
  register(tool: MemoryTool, options?: { when: (context: { agent: { session: Session } }) => boolean }): void
  include?(source: {
    get(name: string, scope?: object): MemoryTool | undefined
    getAll(scope?: object): readonly MemoryTool[]
  }): void
}

function registerForSession(registry: MemoryToolRegistry, tools: MemoryTool[], mode?: SessionMode): void {
  if (mode && registry.include) {
    // DSH 0.4 queries the source for each viewing agent, including after a mode change.
    // Unscoped queries enumerate the definitions for registry composition.
    const byName = new Map(tools.map(tool => [tool.name, tool]))
    const visible = (scope?: object) => mode((scope as { session?: Session } | undefined)?.session) !== 'off'
    registry.include({
      get: (name, scope) => visible(scope) ? byName.get(name) : undefined,
      getAll: scope => visible(scope) ? tools : [],
    })
    return
  }
  for (const tool of tools) {
    registry.register(tool, mode && { when: ({ agent }) => mode(agent.session) !== 'off' })
  }
}

/** 注册记忆工具。enableUserScope/maxBytes 传**可变配置对象**(1.4.0 设置中心热切换;读时求值)。 */
export function registerMemoryTools(ctx: Context, store: MemoryStore, config: { enableUserScope: boolean, maxBytes: number, maxBodyChars?: number }, options: {
  worktrees?: WorktreeReferences
  sessionMode?: (session: Session | undefined) => SessionMemoryMode
  onSearch?: (event: SearchExposure) => Promise<void>
} = {}): void {
  const canReadOtherProjects = (session: Session | undefined) => (options.sessionMode?.(session) ?? 'default') === 'default'
  const requireCrossProjectAccess = (session: Session | undefined): void => {
    if (!canReadOtherProjects(session)) throw new Error('Only this workspace’s memory is available in this session.')
  }
  const readOnlySource = async (scope: string | undefined, session: Session | undefined, signal?: AbortSignal, project?: string) => {
    if (scope !== 'cross_project' && scope !== 'worktree') return undefined
    requireCrossProjectAccess(session)
    const cwd = session?.header.cwd
    if (scope === 'cross_project') {
      if (project === undefined) throw new Error('Use the project ID from a cross-project search to read a result.')
      const [source] = await crossProjectSources(store, requireCwd(cwd), project, signal)
      return { source: source!, scope, current: () => canReadOtherProjects(session) }
    }
    const grant = cwd ? await options.worktrees?.resolve(cwd, signal) : undefined
    if (!cwd || grant === undefined) throw new Error('Link a worktree in Memory Library first, or review the existing link.')
    return {
      source: grant.source, scope,
      current: async () => (options.sessionMode?.(session) ?? 'default') === 'default'
        && await options.worktrees?.current(cwd, grant) === true,
    }
  }
  const access = (session: Session | undefined) => {
    const mode = options.sessionMode?.(session) ?? 'default'
    if (mode === 'off') throw new Error('Persistent memory is disabled for this session.')
    const user = mode === 'default' && config.enableUserScope
    const scopes = (scope?: MemoryScope): readonly MemoryScope[] => {
      if (scope === undefined) return user ? ['user', 'project'] : ['project']
      if (scope === 'user' && !user) throw new Error(mode === 'workspace'
        ? 'Only this workspace’s memory is available in this session.'
        : "user scope is disabled by configuration (enableUserScope: false); use 'project'")
      return [scope]
    }
    return { user, scopes }
  }
  /** 需要 project 作用域时可信赖的会话 cwd;缺失即拒绝(与官方 tool-todo 同语义)。 */
  const requireCwd = (cwd: string | undefined): string => {
    if (cwd === undefined) throw new Error('this memory tool requires an owning agent session (no session cwd to resolve the project scope)')
    return cwd
  }

  const write = defineTool({
    name: 'memory_write',
    description: 'Write or update one persistent memory (a fact that should survive across sessions). '
      + 'Reuse an existing name to UPDATE that memory instead of creating a near-duplicate. '
      + 'Write when: the user states who they are or their preferences (user); the user corrects or confirms '
      + 'how you should work (feedback — include **Why:** and **How to apply:** lines); ongoing work, goals or '
      + 'constraints emerge (project — absolute dates only); an external resource is worth returning to (reference). '
      + 'Do NOT store what the codebase or AGENTS.md/CLAUDE.md already records.',
    parameters: {
      name: {
        type: 'string', required: true,
        description: 'kebab-case identifier (e.g. "user-prefers-python"); also the storage key — reuse to update',
      },
      description: {
        type: 'string', required: true,
        description: 'One-line summary shown in the injected memory index; keep it under ~160 chars',
      },
      type: {
        type: 'string', required: true, enum: ['user', 'feedback', 'project', 'reference'],
        description: 'user=who the user is; feedback=how to work (Why/How to apply); project=ongoing work/goals; reference=external pointers',
      },
      body: {
        type: 'string', required: true,
        description: 'Markdown fact. If the body exceeds the configured limit, the write reports the length and limit and leaves the existing memory unchanged. Cross-link with [[other-name]]. Ordinary feedback uses **Why:** and **How to apply:** lines.',
      },
      procedure: { type: 'boolean', description: 'Propose a reusable, previously validated procedure for human review. Use type feedback and four Markdown sections: ## Preconditions, ## Steps, ## Verification, ## Source. Record the successful check and where it was observed.' },
      title: {
        type: 'string',
        description: 'Optional human-readable heading shown in the index (any language); defaults to name',
      },
      pinned: {
        type: 'boolean',
        description: 'Pin this memory: it sorts first in the index, survives budget truncation, and is never hidden by staleness eviction. Use when the user explicitly says to keep something forever; unpin by passing false',
      },
      disabled: {
        type: 'boolean',
        description: 'Soft-mute: keep the file but exclude it from the injected index (the memory stops reaching the model without being deleted). Use when the user says "stop bringing this up" or similar; unmute by passing false',
      },
      scope: {
        type: 'string', enum: ['project', 'user'],
        description: "project: only this workspace's sessions; user: all sessions of this user. Default: update the layer where this name already exists, else project",
      },
      validUntilDays: {
        type: 'integer',
        description: 'Optional shelf life in days (1-3650) for time-sensitive facts (plans, prices, versions, schedules). After expiry the memory stops being injected until renewed — set a new value to renew, 0 to clear. Omit for permanent memories',
      },
      keywords: {
        type: 'string',
        description: 'Optional 3-5 comma-separated synonyms/aliases for retrieval (e.g. "db,postgres,psycopg2"); helps recall when wording differs. Omit if unsure',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          operation: { type: 'string', required: true, enum: ['created', 'updated'] },
          scope: { type: 'string', required: true, enum: ['project', 'user'] },
          pinned: { type: 'boolean', required: true },
          redacted: { type: 'integer' },
          procedurePendingReview: { type: 'boolean' },
          indexLevel: { type: 'string', enum: ['getting-full', 'near-cap'] },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `Memory ${value.operation}: ${value.name} (${value.scope}${value.pinned ? ', pinned' : ''})${value.procedurePendingReview ? ' — procedure awaiting review in Memory Library' : ''}${(value.redacted ?? 0) > 0 ? ` — ⚠ ${String(value.redacted)} secret(s) detected and redacted; do not store credentials in memories` : ''}${value.indexLevel === 'getting-full' ? ' — note: the memory index is filling up' : ''}${value.indexLevel === 'near-cap' ? ' — note: the memory index is near its budget; consider merging related memories instead of adding new ones' : ''}` }],
    },
    async execute(args, exec) {
      const policy = access(exec.agent?.session)
      const cwd = requireCwd(exec.agent?.session.header.cwd)
      const name = normalizeName(args.name)
      // 未显式指定 scope:先在可访问层内查重,命中层即更新层;未命中落到 project
      const explicit = parseExplicitScope(args.scope)
      if (explicit !== undefined) policy.scopes(explicit)
      const bodyError = memoryBodyLengthError(args.body, config.maxBodyChars)
      if (bodyError !== undefined) throw new Error(bodyError.error)
      const existing = await store.findIn(name, policy.scopes(), cwd)
      const scope = explicit ?? existing?.scope ?? 'project'
      // 密钥透明告警(1.6.0):脱敏一直在 store 单点发生(静默),这里给写入方
      // 一句明确回执——模型知道自己刚试图存密钥,下次学会不存。
      // title 也过 store 脱敏但不在 body/description 主战场——一并计数防漏报(审查修复)
      const secretHits = detectSecrets(`${args.description}\n${args.body}\n${args.title ?? ''}`)
      // 有效期(1.6.0):天数 → epoch;0 = 清除哨兵;越界(负数/超上限)按未传
      // 处理(继承/永久)——与固化层 sanitize 同口径,防"出生即过期"的不可见记忆(审查修复)
      const days = args.validUntilDays
      const validUntil = days === undefined
        ? undefined
        : days === 0
          ? 0
          : Number.isSafeInteger(days) && days >= 1 && days <= 3650
            ? Date.now() + days * 86_400_000
            : undefined
      const saved = await store.write({
        name,
        title: args.title !== undefined && args.title.trim().length > 0 ? args.title.trim().slice(0, 80) : undefined,
        ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
        ...(args.disabled !== undefined ? { disabled: args.disabled } : {}),
        ...(validUntil !== undefined ? { validUntil } : {}),
        // keywords(1.7.0):逗号分隔(含顿号) → 清洗;清洗后为空 = 不写键(继承)
        // ——审查 major 修复:空数组是清除哨兵,清洗副作用不得意外触发
        ...(args.keywords !== undefined && args.keywords.trim().length > 0
          ? (() => { const kw = args.keywords.split(/[,，、]/)
            .map(k => k.trim()).filter(k => k.length > 0 && k.length <= 24).slice(0, 5)
            return kw.length > 0 ? { keywords: kw } : {} })()
          : {}),
        description: args.description.trim().slice(0, 160),
        type: args.type,
        body: args.body,
        ...(args.procedure === true ? { procedure: true } : {}),
      }, scope, cwd)
      const operation: 'created' | 'updated' = existing === null || existing.scope !== scope ? 'created' : 'updated'
      // 索引硬顶回执(1.7.0 引入,1.8.0 升两级——受 Claude Code 官方 auto-memory
      // 近限提示启发):75% 温和预告,90% 强提示建议合并。口径=注入整段(两层
      // 索引和;scope=user 时不再叠 user 层防双计,审查 major 修复)。劝告不阻断。
      const budgetNow = indexByteBudget(config.maxBytes)
      const idxBytes = (policy.user && scope !== 'user'
        ? Buffer.byteLength(store.readIndexSync('user') ?? '', 'utf8')
        : 0)
        + Buffer.byteLength(store.readIndexSync(scope, cwd) ?? '', 'utf8')
      const usageRatio = budgetNow > 0 ? idxBytes / budgetNow : 0
      const indexLevel = indexLevelFor(usageRatio)
      return {
        name, operation, scope, pinned: (args.pinned ?? existing?.pinned) === true,
        ...(saved?.procedure === true && saved.status !== 'verified' ? { procedurePendingReview: true } : {}),
        ...(secretHits > 0 ? { redacted: secretHits } : {}),
        ...(indexLevel !== undefined ? { indexLevel } : {}),
      }
    },
    presentCall: args => ({ card: 'generic', title: `Memory write: ${String(args.name)}`, kind: 'other', rawInput: args }),
  })

  const read = defineTool({
    name: 'memory_read',
    description: 'Read one persistent memory by name (full body, with one level of [[name]] cross-links resolved). '
      + 'Includes saved source evidence when available. Search the injected memory index for the name first.',
    parameters: {
      name: { type: 'string', required: true, description: 'Memory name from the index (kebab-case)' },
      scope: { type: 'string', enum: ['project', 'user', 'cross_project', 'worktree'], description: 'Default searches user then project. Use cross_project together with project to read an example from another workspace, or worktree for the linked worktree.' },
      project: { type: 'string', description: 'With scope cross_project, specify the result’s source project ID, or an exact workspace path or unique project name. Omit or pass an empty string when not needed; for the current project omit project.' },
      includeSourceContext: { type: 'boolean', description: 'Look up a brief window around the saved quote in its source session within the current workspace' },
      includeHistory: { type: 'boolean', description: 'Show saved versions in the same scope and any broken or conflicting version links. Use this to compare versions or find what replaced a historical record.' },
      at: { type: 'string', description: 'Read the version effective at this past timestamp, such as 2026-11-23T14:30:00+08:00. Requires effective times confirmed in the Memory Library. Omit or pass an empty string for the current version.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          description: { type: 'string', required: true },
          type: { type: 'string', required: true },
          body: { type: 'string', required: true },
          scope: { type: 'string', required: true },
          procedure: { type: 'boolean', description: 'A reviewed reusable procedure. Check its preconditions and use its verification actions.' },
          project: { type: 'string', description: 'Source project ID for a cross-project example' },
          referenceProject: { type: 'string', description: 'Identity of the read-only source project' },
          ...recallFields,
          supersededOn: { type: 'string', description: 'UTC date of replacement, when known' },
          evidence: {
            type: 'object', additionalProperties: false,
            properties: {
              sessionId: { type: 'string', required: true },
              quote: { type: 'string', required: true },
            },
          },
          sourceContext: {
            type: 'object', additionalProperties: false,
            properties: {
              state: { type: 'string', required: true, enum: [...SOURCE_CONTEXT_STATES] },
              text: { type: 'string' },
              fromSequence: { type: 'integer' },
              toSequence: { type: 'integer' },
            },
          },
          asOf: {
            type: 'object', additionalProperties: false,
            properties: {
              at: { type: 'string', required: true, description: 'Queried ISO timestamp in UTC' },
              validFromMs: { type: 'integer', required: true, description: 'Inclusive start of the resolved interval' },
              validUntilMs: { type: 'integer', description: 'Exclusive end of the resolved interval, when known' },
            },
          },
          history: {
            type: 'object', additionalProperties: false,
            properties: {
              latest: { type: 'string', description: 'Last linked version when the chain is complete. Check its status and expiry before relying on it.' },
              versions: {
                type: 'array', required: true, items: {
                  type: 'object', additionalProperties: false,
                  properties: {
                    name: { type: 'string', required: true },
                    description: { type: 'string', required: true },
                    ...recallFields,
                    validFromMs: { type: 'integer', description: 'User-confirmed effective time, in epoch milliseconds' },
                    validUntilMs: { type: 'integer', description: 'Saved expiry, in epoch milliseconds' },
                    sourceSession: { type: 'string' },
                  },
                },
              },
              issues: {
                type: 'array', required: true, items: {
                  type: 'object', additionalProperties: false,
                  properties: {
                    kind: { type: 'string', required: true, enum: [...HISTORY_ISSUES] },
                    name: { type: 'string', required: true },
                    related: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          ageDays: { type: 'integer', description: 'How many days ago this memory was last updated (freshness signal)' },
          linked: {
            type: 'array',
            description: 'One-line summaries of memories referenced via [[name]] in the body',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                description: { type: 'string', required: true },
                ...recallFields,
              },
            },
          },
        },
      },
      render: (_args, value) => {
        // 新鲜度(1.7.0):召回时明示信息年龄,旧信息是线索不是事实
        // 与 EXPIRED 互斥(审查 nit):过期段已是最强提示,不再叠新鲜度
        const days = value.ageDays
        const showFresh = days !== undefined && value.expired !== true && days >= 30
        const freshness = !showFresh
          ? ''
          : days !== undefined && days >= 180
            ? '\n\n⏳ This memory was last updated ' + String(days) + ' days ago — treat as a lead, not a fact.\n'
            : '\n\n⏳ (saved ' + String(days) + ' days ago)\n'
        const linkedList = value.linked ?? []
        const linked = linkedList.length === 0
          ? ''
          : `\n\nLinked memories:\n${linkedList.map(l => `- ${l.name}${recallNotes(l)} — ${l.description}`).join('\n')}`
        const notes = (value.procedure ? ' [VERIFIED PROCEDURE — check its preconditions and verify the outcome]' : '') + recallNotes(value, value.supersededOn)
        const evidence = value.evidence === undefined ? ''
          : `\n\nSaved source excerpt (session ${JSON.stringify(value.evidence.sessionId)}):\n${value.evidence.quote.split(/\r?\n/).map(line => '> ' + line).join('\n')}`
        const provenance = value.referenceProject === undefined ? '' : `\nreference project: ${JSON.stringify(value.referenceProject)}`
          + (value.project === undefined ? '' : `\nproject ID: ${JSON.stringify(value.project)}`)
        const reuse = value.scope === 'cross_project' ? 'Use this as an example from its source project. Verify applicability and current configuration in your workspace.\n\n' : ''
        const asOf = value.asOf === undefined ? '' : [
          `\nversion effective at: ${value.asOf.at}`,
          `effective from: ${new Date(value.asOf.validFromMs).toISOString()}`,
          ...(value.asOf.validUntilMs === undefined ? [] : [`effective until (exclusive): ${new Date(value.asOf.validUntilMs).toISOString()}`]),
        ].join('\n')
        const source = value.sourceContext === undefined ? '' : value.sourceContext.state === 'available'
          ? `\n\nSource session context (quoted conversation data, events ${value.sourceContext.fromSequence}–${value.sourceContext.toSequence}):\n> ${value.sourceContext.text}`
          : `\n\nSource session context: ${value.sourceContext.state}.`
        const history = value.history === undefined ? '' : [
          '\n\nSaved version history:',
          ...value.history.versions.map(version => `- ${version.name}${recallNotes(version)}${version.name === value.history?.latest ? ' (latest linked version)' : ''} — ${version.description}${version.validFromMs === undefined ? '' : ` (effective from ${new Date(version.validFromMs).toISOString()})`}${version.sourceSession === undefined ? '' : ` (source session ${JSON.stringify(version.sourceSession)})`}`),
          ...value.history.issues.map(issue => `- ${issue.kind} link at ${issue.name}${issue.related?.length ? ` (${issue.related.join(', ')})` : ''}`),
        ].join('\n')
        return [{ type: 'text', text: `--- name: ${value.name}\ndescription: ${value.description}\ntype: ${value.type}\nscope: ${value.scope}${provenance}${asOf}\n---\n\n${reuse}${notes ? `${notes.trim()}\n\n` : ''}${value.body}${freshness}${evidence}${source}${linked}${history}` }]
      },
    },
    async execute(args, exec) {
      const policy = access(exec.agent?.session)
      const cwd = exec.agent?.session.header.cwd
      const now = Date.now()
      const project = optionalString(args.project)
      const atArg = optionalString(args.at)
      const at = atArg === undefined ? undefined : parseMemoryInstant(atArg)
      if (atArg !== undefined && (at === undefined || at > now)) throw new Error(memoryAtErrors['invalid-time'])
      if (project !== undefined && args.scope !== 'cross_project') throw new Error('The project parameter requires scope cross_project.')
      const grant = await readOnlySource(args.scope, exec.agent?.session, exec.signal, project)
      const requested = await (async () => {
        if (grant !== undefined) return store.readReference(grant.source, args.name)
        const explicit = parseExplicitScope(args.scope)
        return store.findIn(args.name, policy.scopes(explicit), requireCwd(cwd))
      })()
      if (requested === null) throw new Error(`memory not found: ${JSON.stringify(normalizeName(args.name))} — call memory_list to see available names`)
      const history = at !== undefined || args.includeHistory === true
        ? buildMemoryHistory(grant === undefined ? await store.list(requested.scope, cwd, exec.signal)
          : await store.listReference(grant.source, exec.signal), requested.name)
        : undefined
      if (grant !== undefined && !(await grant.current())) throw new Error('The project reference changed; retry with the current reference.')
      const historical = history !== undefined && at !== undefined ? resolveMemoryAt(history, at, now) : undefined
      if (historical !== undefined && historical.state !== 'available') throw new Error(memoryAtErrors[historical.state])
      const record = historical?.version ?? requested
      if (!availableForRecall(record, now)) throw new Error('This procedure is not available for reuse. Review its state in Memory Library.')
      // 读取计数(best-effort,失败不影响返回)
      if (grant === undefined && at === undefined) void store.touch(record.name, record.scope, cwd).catch(() => {})
      // 召回展开:一层 [[name]] 链接摘要(纯函数见 src/links.ts)
      const { linked } = at === undefined ? await expandLinks(record.body, record.name, async name => {
        const related = grant === undefined ? await store.findIn(name, policy.scopes(), cwd) : await store.readReference(grant.source, name)
        return related !== null && availableForRecall(related, now) ? related : null
      }, now) : { linked: [] }
      const referenceProject = grant === undefined ? undefined : await store.referenceLabel(grant.source)
      const sourceContext = args.includeSourceContext !== true ? undefined
        : grant?.scope === 'cross_project' && record.evidence !== undefined ? { state: 'outside-workspace' as const }
        : await readSourceContext(ctx, record.evidence, cwd, exec.signal)
      if (grant !== undefined && !(await grant.current())) throw new Error('The project reference changed; retry with the current reference.')
      // 新鲜度(1.7.0,sage-mem 思路):召回时明示"这段信息多旧"——模型自行
      // 打折旧信息,引用动作不该让陈旧记忆显得更权威
      const ageAnchor = record.updatedMs ?? record.createdMs
      const ageDays = ageAnchor !== undefined
        ? Math.max(0, Math.floor((now - ageAnchor) / 86_400_000))
        : undefined
      return {
        name: record.name, description: record.description, type: record.type, body: record.body,
        scope: grant?.scope ?? record.scope, linked,
        ...(record.procedure === true ? { procedure: true } : {}),
        ...(ageDays !== undefined && at === undefined ? { ageDays } : {}),
        ...(record.evidence !== undefined ? { evidence: record.evidence } : {}),
        ...(sourceContext !== undefined ? { sourceContext } : {}),
        ...(grant?.scope === 'cross_project' ? { project: grant.source } : {}),
        ...(referenceProject !== undefined ? { referenceProject } : {}),
        ...(historical === undefined || at === undefined ? {} : { asOf: {
          at: new Date(at).toISOString(), validFromMs: historical.from,
          ...(historical.until === undefined ? {} : { validUntilMs: historical.until }),
        } }),
        ...(history === undefined || args.includeHistory !== true ? {} : { history: {
          ...history,
          latest: history.versions.some(version => version.name === history.latest && availableForRecall(version, now)) ? history.latest : undefined,
          versions: history.versions.filter(version => availableForRecall(version, now)).map(version => ({
            name: version.name, description: version.description.slice(0, 160), ...recallState(version, now),
            ...(version.validFrom === undefined ? {} : { validFromMs: version.validFrom }),
            ...(version.validUntil === undefined ? {} : { validUntilMs: version.validUntil }),
            ...(version.evidence === undefined ? {} : { sourceSession: version.evidence.sessionId }),
          })),
        } }),
        ...recallState(record, at ?? now),
        ...(record.status === 'superseded' && record.supersededBy ? { supersededOn: supersessionDate(record) } : {}),
      }
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: `Memory read: ${String(args.name)}`, kind: 'other', rawInput: args }),
  })

  const list = defineTool({
    name: 'memory_list',
    description: 'List persistent memories (name, description, type, scope). Use before writing to avoid duplicates.',
    parameters: {
      scope: { type: 'string', enum: ['project', 'user'], description: 'Limit to one scope; default lists both' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          memories: {
            type: 'array', required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                description: { type: 'string', required: true },
                type: { type: 'string', required: true },
                scope: { type: 'string', required: true },
                pinned: { type: 'boolean', required: true },
                importance: { type: 'integer', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.memories.length === 0
          ? 'No memories yet.'
          : value.memories.map(m => `- ${m.name}${m.pinned ? ' 📌' : ''} (${m.scope}/${m.type}) — ${m.description}`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const cwd = exec.agent?.session.header.cwd
      const scopes = access(exec.agent?.session).scopes(parseExplicitScope(args.scope))
      const memories = (await Promise.all(scopes.map(async scope => {
        const records = scope === 'project' ? await store.list(scope, requireCwd(cwd)) : await store.list(scope)
        // 三因子排序(与注入索引一致):pinned → importance×recency → name
        const now = Date.now()
        return records.filter(record => availableForRecall(record, now))
          .sort((a, b) => {
            const pa = a.pinned === true ? 0 : 1
            const pb = b.pinned === true ? 0 : 1
            if (pa !== pb) return pa - pb
            const sa = memoryScore(a, now)
            const sb = memoryScore(b, now)
            return sa !== sb ? sb - sa : a.name < b.name ? -1 : 1
          })
          .map(r => ({ name: r.name, description: r.description, type: r.type, scope: r.scope, pinned: r.pinned === true, importance: r.importance ?? DEFAULT_IMPORTANCE[r.type] }))
      }))).flat()
      return { memories }
    },
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: 'Memory list', kind: 'other', rawInput: null }),
  })

  const search = defineTool({
    name: 'memory_search',
    description: 'Search persistent memories by words, aliases, or technical identifiers (CJK-aware). Search the current project and user memory for local facts. Use cross_project when the user names another project or when useful examples are missing locally. Cross-project findings are experience from their source workspace. Verify current-workspace facts locally. Use memory_read with the result’s name, scope and project ID, and with at or includeHistory for historical versions. For totals over tracked occurrences, search the topic with eventOnly and optional date bounds. Read each matching event before aggregating; search results are capped, so use narrower date ranges if the cap is reached.',
    parameters: {
      query: { type: 'string', required: true, description: 'Terms, a short phrase, path, version, or error code to search for' },
      currentOnly: { type: 'boolean', description: 'Exclude superseded, disputed, disabled and expired records. Defaults to true for cross-project searches. Set false for deliberate historical or inactive lookups.' },
      eventOnly: { type: 'boolean', description: 'Search tracked occurrences only. Inactive entries are excluded by default.' },
      occurredFrom: { type: 'string', description: 'Earliest occurrence date, inclusive (YYYY-MM-DD). Excludes undated records. Omit or pass an empty string when not needed.' },
      occurredThrough: { type: 'string', description: 'Latest occurrence date, inclusive (YYYY-MM-DD). Excludes undated records. Omit or pass an empty string when not needed.' },
      procedureOnly: { type: 'boolean', description: 'Return only human-reviewed reusable procedures. Use for recurring troubleshooting or migration tasks.' },
      scope: { type: 'string', enum: ['project', 'user', 'cross_project', 'worktree'], description: 'Default searches current project and user. cross_project returns up to five examples from other projects. worktree searches the linked worktree.' },
      project: { type: 'string', description: 'Optional with scope cross_project. Limit the search to an exact workspace path, unique project name or known source project ID. Omit or pass an empty string when not needed; for the current project omit project.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          matches: {
            type: 'array', required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                description: { type: 'string', required: true },
                type: { type: 'string', required: true },
                scope: { type: 'string', required: true },
                score: { type: 'number', required: true, description: 'Relative ranking score for this query, from 0 to 1' },
                excerpt: { type: 'string', required: true },
                procedure: { type: 'boolean' },
                project: { type: 'string', description: 'Pass this source project ID to memory_read' },
                projectLabel: { type: 'string', description: 'Workspace that the example comes from' },
                ...recallFields,
              },
            },
          },
          query: { type: 'string', required: true },
          referenceProject: { type: 'string', description: 'Identity of the read-only source project' },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: value.matches.length === 0
          ? `No memories match ${JSON.stringify(value.query)}${args.scope === 'cross_project' ? ' in the selected cross-project scope.' : args.currentOnly === true ? ' among current records.' : ' — call memory_list to see all.'}`
          : (value.referenceProject === undefined ? '' : `Read-only reference project: ${JSON.stringify(value.referenceProject)}\n`) +
            value.matches.map(m => `- ${m.name} (${m.scope}/${m.type})${m.procedure ? ' [VERIFIED PROCEDURE]' : ''}${recallNotes(m)} — ${m.description}${m.project === undefined ? '' : `\n  source: ${JSON.stringify(m.projectLabel)} (project ID: ${JSON.stringify(m.project)})`}\n  excerpt: ${m.excerpt}`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const session = exec.agent?.session
      const policy = access(session)
      const cwd = session?.header.cwd
      const query = String(args.query ?? '').trim()
      if (query.length === 0) throw new Error('query must be a non-empty string')
      const from = optionalString(args.occurredFrom)
      const through = optionalString(args.occurredThrough)
      if ((from !== undefined && !isEventDate(from)) || (through !== undefined && !isEventDate(through))
        || (from !== undefined && through !== undefined && from > through)) {
        throw new Error('Use an ascending inclusive date range in YYYY-MM-DD form.')
      }
      const dated = from !== undefined || through !== undefined
      const events = args.eventOnly === true || dated
      const crossProject = args.scope === 'cross_project'
      const project = optionalString(args.project)
      if (project !== undefined && !crossProject) throw new Error('The project parameter requires scope cross_project.')
      if (crossProject) {
        requireCrossProjectAccess(session)
        if (query.length > LIBRARY_QUERY_LIMIT) throw new Error(`Use a cross-project query of at most ${LIBRARY_QUERY_LIMIT} characters.`)
      }
      const grant = crossProject ? undefined : await readOnlySource(args.scope, session, exec.signal)
      const sources = crossProject ? await crossProjectSources(store, requireCwd(cwd), project, exec.signal) : []
      const all = crossProject ? await loadCrossProjectMemories(store, sources, exec.signal)
        : grant !== undefined ? await store.listReference(grant.source, exec.signal)
        : (await Promise.all(policy.scopes(parseExplicitScope(args.scope)).map(scope =>
          store.list(scope, scope === 'project' ? requireCwd(cwd) : undefined, exec.signal)))).flat()
      const now = Date.now()
      const currentOnly = args.currentOnly ?? (crossProject || events)
      const candidates = all.filter(record => (!currentOnly || isCurrentMemory(record, now))
        && (args.procedureOnly !== true || record.procedure === true)
        && (!events || record.event === true)
        && (!dated || (record.occurredOn !== undefined
          && (from === undefined || record.occurredOn >= from)
          && (through === undefined || record.occurredOn <= through))))
      const ranked = searchRecall(candidates, query, now, { preferVerified: crossProject })
      const matches = crossProject ? ranked.slice(0, 5) : ranked
      const referenceProject = grant === undefined ? undefined : await store.referenceLabel(grant.source)
      const defaultProjectSlug = grant?.source ?? (cwd ? projectKey(cwd) : undefined)
      const byProject = Map.groupBy(matches, match => match.project ?? defaultProjectSlug)
      const labels = crossProject ? new Map(await Promise.all([...byProject.keys()].filter(key => key !== undefined)
        .map(async key => [key, await store.referenceLabel(key)] as const))) : undefined
      if (crossProject) requireCrossProjectAccess(session)
      if (grant !== undefined && !(await grant.current())) throw new Error('The project reference changed; retry with the current reference.')
      for (const [projectSlug, rows] of byProject) {
        void options.onSearch?.({ cwd, projectSlug, items: rows.map(({ name, scope }) => ({ name, scope })) }).catch(() => {})
      }
      const rows = matches.map(row => row.project !== undefined
        ? { ...row, scope: 'cross_project', projectLabel: labels?.get(row.project) ?? row.project }
        : grant === undefined ? row : { ...row, scope: grant.scope })
      return { matches: rows, query, ...(referenceProject !== undefined ? { referenceProject } : {}) }
    },
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: 'Memory search', kind: 'other', rawInput: null }),
  })

  const remove = defineTool({
    name: 'memory_delete',
    description: 'Delete one persistent memory by name. Use when a memory turned out wrong or obsolete.',
    parameters: {
      name: { type: 'string', required: true, description: 'Memory name to delete (kebab-case)' },
      scope: { type: 'string', enum: ['project', 'user'], description: 'Scope to delete from; default searches user then project' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          scope: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `Deleted memory: ${value.name} (${value.scope})` }],
    },
    async execute(args, exec) {
      const cwd = exec.agent?.session.header.cwd
      const name = normalizeName(args.name)
      const searchScopes = access(exec.agent?.session).scopes(parseExplicitScope(args.scope))
      for (const scope of searchScopes) {
        const targetCwd = scope === 'project' ? requireCwd(cwd) : cwd
        if (await store.delete(name, scope, targetCwd)) {
          return { name, scope }
        }
      }
      throw new Error(`memory not found: ${JSON.stringify(name)}`)
    },
    presentCall: args => ({ card: 'generic', title: `Memory delete: ${String(args.name)}`, kind: 'other', rawInput: args }),
  })

  const prune = defineTool({
    name: 'memory_prune',
    description: 'List (dry-run, default) or delete memories not updated within olderThanDays. '
      + 'Use to keep the store healthy: propose a dry-run first, show the candidates to the user, '
      + 'then delete only with their consent. Memories without lifecycle metadata are never matched.',
    parameters: {
      olderThanDays: { type: 'integer', required: true, description: 'Match memories whose last update is older than this many days' },
      scope: { type: 'string', enum: ['project', 'user'], description: 'Limit to one scope; default both' },
      dryRun: { type: 'boolean', description: 'true (default): only list candidates; false: delete them' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dryRun: { type: 'boolean', required: true },
          deleted: { type: 'integer', required: true, description: 'Number actually deleted (0 in dry-run)' },
          candidates: {
            type: 'array', required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                description: { type: 'string', required: true },
                scope: { type: 'string', required: true },
                daysSinceUpdate: { type: 'integer', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const head = value.dryRun
          ? `Prune dry-run: ${value.candidates.length} candidate(s) older than threshold — re-run with dryRun=false to delete`
          : `Pruned ${value.deleted} of ${value.candidates.length} candidate(s)`
        const lines = value.candidates.map(c => `- ${c.name} (${c.scope}, ${c.daysSinceUpdate}d since update) — ${c.description}`)
        return [{ type: 'text', text: lines.length === 0 ? `${head}.` : `${head}\n${lines.join('\n')}` }]
      },
    },
    async execute(args, exec) {
      // 下限校验(审查 minor 修复):0/负数会匹配全部有元数据记忆,等于绕过确认的批量删除
      if (!Number.isSafeInteger(args.olderThanDays) || args.olderThanDays < 1) {
        throw new Error('olderThanDays must be an integer >= 1')
      }
      const cwd = exec.agent?.session.header.cwd
      const scopes = access(exec.agent?.session).scopes(parseExplicitScope(args.scope))
      const now = Date.now()
      const candidates: { name: string; scope: MemoryScope; description: string; days: number }[] = []
      for (const scope of scopes) {
        const records = scope === 'project' ? await store.list(scope, requireCwd(cwd)) : await store.list(scope)
        for (const record of records) {
          const updated = record.updatedMs ?? record.createdMs
          if (updated === undefined) continue
          const days = Math.floor((now - updated) / 86_400_000)
          if (days >= args.olderThanDays) candidates.push({ name: record.name, scope, description: record.description, days })
        }
      }
      const dryRun = args.dryRun !== false
      let deleted = 0
      if (!dryRun) {
        // 单条失败不中断整批(审查 minor 修复):如实计数,失败项留在候选清单中可重试
        for (const candidate of candidates) {
          try {
            if (await store.delete(candidate.name, candidate.scope, candidate.scope === 'project' ? requireCwd(cwd) : cwd)) {
              deleted += 1
            }
          } catch {
            // 跳过失败项,计数如实
          }
        }
      }
      return {
        dryRun,
        deleted,
        candidates: candidates.map(c => ({ name: c.name, description: c.description, scope: c.scope, daysSinceUpdate: c.days })),
      }
    },
    presentCall: args => ({ card: 'generic', title: `Memory prune: ${String(args.olderThanDays)}d`, kind: 'other', rawInput: args }),
  })

  const clear = defineTool({
    name: 'memory_delete_all',
    description: 'Delete ALL memories in a scope (or both). Destructive — requires confirm=true and '
      + 'an explicit statement from the user that they want everything forgotten.',
    parameters: {
      scope: { type: 'string', enum: ['project', 'user'], description: 'Scope to clear; default both' },
      confirm: { type: 'boolean', required: true, description: 'Must be explicitly true to delete' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scopes: {
            type: 'array', required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                scope: { type: 'string', required: true },
                deleted: { type: 'integer', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Deleted ${value.scopes.map(s => `${s.deleted} in ${s.scope}`).join(', ')}`,
      }],
    },
    async execute(args, exec) {
      if (args.confirm !== true) throw new Error('memory_delete_all requires confirm=true (destructive); ask the user first')
      const cwd = exec.agent?.session.header.cwd
      const scopes = access(exec.agent?.session).scopes(parseExplicitScope(args.scope))
      const results = []
      for (const scope of scopes) {
        const deleted = await store.clear(scope, scope === 'project' ? requireCwd(cwd) : cwd)
        results.push({ scope, deleted })
      }
      return { scopes: results }
    },
    presentCall: args => ({ card: 'generic', title: `Memory delete-all${args.scope === undefined ? '' : ` (${String(args.scope)})`}`, kind: 'other', rawInput: args }),
  })

  registerForSession(ctx.tools, [write, read, list, search, remove, prune, clear], options.sessionMode)

  // 破坏性操作的硬闸(审查 major 修复:模型自证 confirm 可被注入伪造):
  // tools/pre-execute 返回 ask → 交由 dsh 审批服务向用户弹确认(allowed-once 才执行,
  // 无审批服务的组合按 deny 处理)。模型无法单方通过。
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if (decision.kind !== 'allow') return decision
    if (exec.name === 'memory_delete_all') {
      return { kind: 'ask', reason: 'memory_delete_all permanently deletes every memory in scope' }
    }
    if (exec.name === 'memory_prune' && (exec.arguments as { dryRun?: boolean } | null)?.dryRun === false) {
      return { kind: 'ask', reason: 'memory_prune (dryRun=false) permanently deletes matching memories' }
    }
    return decision
  })
}
