/**
 * 宿主半的 Web API:浏览器面板经 Connection 认证围栏读写记忆。
 *
 * 形态(源码调研结论,见 internal research notes):
 * - `ctx.connection.fetch.register` 注册路由(dsh 认证围栏内,loopback 默认);
 * - 路径用点号分段(/api/auto-memory/memories.list)避开网关的两段认领形状;
 * - 机会式获取 connection:非 web 组合(headless/测试栈)没有该服务,静默 no-op;
 * - 事件白名单硬编码:浏览器侧靠操作后 refetch 刷新,不做推送。
 *
 * 作用域定位:项目层目录由 cwd 派生(projectKey 单向),因此:
 * - list 扫描 memoryDir 下全部目录(用户级 + 每个项目 slug),全局只读总览;
 * - 写/删操作由浏览器带 ?cwd=(从当前会话快照取得),走 store 原生路径。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorktreeReferences } from './worktree-references.ts'
import { isSessionMemoryMode, type SessionMemoryModes } from './session-memory.ts'
// 类型:Connection 服务(fetch 路由注册面)
import type {} from '@deepseek-ai/dsh-client-connection'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { MemoryStore, INDEX_FILENAME, isStale, isExpired, isAging, memoryScore, parseMemory, projectKey, isProjectKey, isMemoryGroupSlug, readProjectCwd } from './store.ts'
import { normalizeName } from './store.ts'
import { descriptionSimilarity } from './matching.ts'
import { proseLinkNames } from './links.ts'
import { memoryBodyLengthError } from './body-limit.ts'
import type { ConsolidationHandle, ManualConsolidationError } from './consolidate.ts'
import { LIBRARY_QUERY_LIMIT, searchLibrary } from './recall.ts'
import { isMemoryTimestamp } from './memory-history.ts'
import { scanClaudeMemory, annotateClaudeImport, runClaudeImport, revokeClaudeImports } from './import-claude.ts'
import type { ImportTarget } from './import-claude.ts'
import { readAuditLog, aggregateAudit, readSearchExposure } from './audit.ts'
import { loadSettings, applySettings, invalidSettingsFields, SETTABLE_FIELDS } from './settings.ts'
import type { SettableField, SettingsOverrides } from './settings.ts'
import { renderAgentsExport, trustedForExport } from './export-agents.ts'
import { loadProposals, libraryFingerprint, PROPOSALS_FILENAME } from './dream.ts'
import { indexByteBudget, memoryNameFromIndexLine } from './prompt.ts'
import { homedir } from 'node:os'
import type { MemoryEvidence, MemoryRecord, MemoryScope, MemoryStatus, MemoryType } from './types.ts'
import { USER_SCOPE_DIR } from './types.ts'

/** 面板条目(浏览器可见的字段子集)。 */
export interface PanelMemory {
  name: string
  procedure?: true
  event?: true
  occurredOn?: string
  title?: string
  description: string
  type: MemoryType
  pinned: boolean
  disabled: boolean
  /** 软淘汰命中:文件仍存在,但重建索引时不会进入注入(面板需与"生效"区分)。 */
  stale: boolean
  /** 当前磁盘索引是否含本条，不代表已进入某个会话。 */
  indexed?: boolean
  /** 已过有效期(1.6.0):不注入、文件保留,面板引导续期/清除。 */
  expired: boolean
  /** 长期未确认(1.7.0):candidate 超 90 天未验证——注入温和降权,引导验证。 */
  aging: boolean
  /** 有效期(epoch ms;缺省 = 永久)。 */
  validUntilMs?: number
  validFromMs?: number
  /** 可信状态(缺省 = 信任态;disputed/superseded 不注入)。 */
  status?: MemoryStatus
  /** #19 谱系:本条被哪条记忆取代(仅 superseded 态;面板跳转后继)。 */
  supersededBy?: string
  supersededMs?: number
  /** #19 谱系:本条取代了哪条旧记忆(徽章 tooltip 展示)。 */
  supersedes?: string
  /** 证据链(固化产物附带;面板验证决策的依据)。 */
  evidence?: MemoryEvidence
  /** 创建时间(体检的年龄计算/面板 tooltip)。 */
  createdMs?: number
  reads: number
  legacyReads?: number
  updatedMs?: number
  bytes: number
  /** 导入溯源(仅来源种类;完整 slug/file 不回显给浏览器)。 */
  importedFrom?: 'claude-code'
}

/** 一组记忆(用户级或某个项目 slug)。 */
export interface PanelGroup {
  key: string
  scope: MemoryScope
  /** 项目目录名(--slug--);用户层为 _user。 */
  slug: string
  /** 该组是否对应当前会话的工作区(可执行写/删操作)。 */
  current?: boolean
  legacy?: boolean
  workspaceCwd?: string
  memories: PanelMemory[]
  indexBytes: number
  indexText: string | null
}

const BASE = '/api/auto-memory'

/** 列出一个目录组(读文件,畸形/符号链接跳过——与 store.list 同纪律)。 */
async function readGroup(
  dir: string,
  scope: MemoryScope,
  slug: string,
  staleAfterDays: () => number,
  now: number,
): Promise<PanelGroup> {
  const group: PanelGroup = { key: slug, scope, slug, memories: [], indexBytes: 0, indexText: null }
  let entries
  try {
    // withFileTypes + isFile:与 store.list 同纪律排除 symlink/目录(审查确认
    // 旧实现可把 memoryDir 外的 symlink 内容读进面板)
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return group
  }
  const records: Array<{ record: MemoryRecord, bytes: number }> = []
  const indexed = new Set<string>()
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const file = join(dir, entry.name)
    const raw = await fsp.readFile(file, 'utf8').catch(() => null)
    if (raw === null) continue
    if (entry.name.toLowerCase() === INDEX_FILENAME.toLowerCase()) {
      group.indexBytes = Buffer.byteLength(raw, 'utf8')
      for (const line of raw.split('\n')) {
        const name = memoryNameFromIndexLine(line)
        if (name !== undefined) indexed.add(name)
      }
      // 面板预览截断:超大索引不应把数倍体积的 JSON 推给浏览器(审查确认)
      group.indexText = raw.length > 0 ? raw.slice(0, 8192) : null
      continue
    }
    const record = parseMemory(raw, scope)
    if (record === null) continue
    records.push({ record, bytes: Buffer.byteLength(raw, 'utf8') })
  }
  // 排序口径与 renderIndexBody 完全一致:pinned → 三因子分(importance×recency)
  // → name。面板顺序=模型看到的索引顺序,置顶以下的"为什么这条在前面"可解释。
  records.sort((a, b) => {
    const pa = a.record.pinned === true ? 0 : 1
    const pb = b.record.pinned === true ? 0 : 1
    if (pa !== pb) return pa - pb
    const sa = memoryScore(a.record, now)
    const sb = memoryScore(b.record, now)
    if (sa !== sb) return sb - sa
    return a.record.name < b.record.name ? -1 : a.record.name > b.record.name ? 1 : 0
  })
  for (const { record, bytes } of records) {
    group.memories.push({
      name: record.name,
      ...(record.title !== undefined ? { title: record.title } : {}),
      description: record.description,
      type: record.type,
      ...(record.procedure === true ? { procedure: true } : {}),
      ...(record.event === true ? { event: true, occurredOn: record.occurredOn } : {}),
      pinned: record.pinned === true,
      disabled: record.disabled === true,
      stale: isStale(record, staleAfterDays(), now),
      indexed: indexed.has(record.name),
      expired: isExpired(record, now),
      aging: isAging(record, now),
      ...(record.validUntil !== undefined ? { validUntilMs: record.validUntil } : {}),
      ...(record.validFrom !== undefined ? { validFromMs: record.validFrom } : {}),
      ...(record.status !== undefined ? { status: record.status } : {}),
      ...(record.importance !== undefined ? { importance: record.importance } : {}),
      ...(record.supersededMs !== undefined ? { supersededMs: record.supersededMs } : {}),
      ...(record.supersededBy !== undefined ? { supersededBy: record.supersededBy } : {}),
      ...(record.supersedes !== undefined ? { supersedes: record.supersedes } : {}),
      ...(record.evidence !== undefined ? { evidence: record.evidence } : {}),
      ...(record.createdMs !== undefined ? { createdMs: record.createdMs } : {}),
      reads: record.reads ?? 0,
      ...(record.legacyReads !== undefined ? { legacyReads: record.legacyReads } : {}),
      ...(record.updatedMs !== undefined ? { updatedMs: record.updatedMs } : {}),
      ...(record.origin !== undefined ? { importedFrom: record.origin.kind } : {}),
      bytes,
    })
  }
  return group
}

function panelTarget({ scope, cwd, slug }: { scope: MemoryScope; cwd?: string; slug?: string }) {
  if (scope === 'user' && slug === undefined) return undefined
  if (scope !== 'project') throw new Error('invalid memory scope')
  if (slug !== undefined) {
    if (typeof slug !== 'string' || cwd !== undefined) throw new Error('invalid project target')
    return { slug }
  }
  if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('project scope requires cwd')
  return cwd
}

/** 全量记录扫描(health.report 用):与 readGroup 同纪律(symlink 排除/坏文件跳过),但保留完整记录。 */
async function scanAllRecords(rootDir: string): Promise<Array<{ record: MemoryRecord, scope: MemoryScope, slug: string }>> {
  const out: Array<{ record: MemoryRecord, scope: MemoryScope, slug: string }> = []
  const scanDir = async (dir: string, scope: MemoryScope, slug: string): Promise<void> => {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch { return }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      if (entry.name.toLowerCase() === INDEX_FILENAME.toLowerCase()) continue
      const raw = await fsp.readFile(join(dir, entry.name), 'utf8').catch(() => null)
      if (raw === null) continue
      const record = parseMemory(raw, scope)
      if (record === null) continue
      out.push({ record, scope, slug })
    }
  }
  await scanDir(join(rootDir, USER_SCOPE_DIR), 'user', USER_SCOPE_DIR)
  let entries
  try {
    entries = await fsp.readdir(rootDir, { withFileTypes: true })
  } catch { return out }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !isProjectKey(entry.name)) continue
    await scanDir(join(rootDir, entry.name), 'project', entry.name)
  }
  return out
}

/** 记忆体检报告(1.0.0 可信记忆;三榜,面板 HealthSection 渲染)。 */
export interface HealthReport {
  /** 待验证:status=candidate 的记忆(固化产物,引导用户升级 verified)。 */
  unverified: Array<{ name: string, scope: MemoryScope, slug: string, hasEvidence: boolean }>
  /** 僵尸:零引用且超过 30 天(从未被任何会话召回过——沉淀即遗忘)。 */
  zombies: Array<{ name: string, scope: MemoryScope, slug: string, ageDays: number }>
  /** 矛盾嫌疑:跨层同名 + 同层近重复(description 相似度 ≥0.9)。 */
  conflicts: Array<{ kind: 'cross-scope' | 'near-duplicate', a: { name: string, scope: MemoryScope }, b: { name: string, scope: MemoryScope } }>
  /** 已过期(1.6.0):过了 validUntil 停止注入——续期(再给 N 天)或清除。 */
  expired: Array<{ name: string, scope: MemoryScope, slug: string, expiredDays: number }>
  /** 死链(1.7.0,Letta /doctor 思路):body 里 [[name]] 指向不存在的记忆。 */
  deadLinks: Array<{ from: string, scope: MemoryScope, slug: string, target: string }>
}

/** 聚合体检三榜(纯函数便于测试;conflicts 的两两比对按 scope 分组、每组限 200 条)。 */
export function buildHealthReport(entries: Array<{ record: MemoryRecord, scope: MemoryScope, slug: string }>, now = Date.now()): HealthReport {
  const report: HealthReport = { unverified: [], zombies: [], conflicts: [], expired: [], deadLinks: [] }
  // 全库名单(死链判定基准:跨层同名任一层存在即视为活链)
  const allNames = new Set(entries.map(e => e.record.name))
  for (const { record, scope, slug } of entries) {
    if (record.status === 'candidate') {
      report.unverified.push({ name: record.name, scope, slug, hasEvidence: record.evidence !== undefined })
    }
    const ageDays = record.createdMs !== undefined ? Math.floor((now - record.createdMs) / 86_400_000) : 0
    if ((record.reads ?? 0) === 0 && ageDays > 30 && record.status !== 'disputed' && record.status !== 'superseded') {
      report.zombies.push({ name: record.name, scope, slug, ageDays })
    }
    // 已过期(1.6.0):disputed/superseded 已有归宿,不重复报告
    if (isExpired(record, now) && record.status !== 'disputed' && record.status !== 'superseded') {
      report.expired.push({ name: record.name, scope, slug, expiredDays: Math.floor((now - (record.validUntil ?? now)) / 86_400_000) })
    }
    // 死链(1.7.0):body 的 [[kebab-name]] 指向不存在(自链不算;每条最多报 3 个防刷屏)
    if (record.status !== 'superseded') {
      const linked = proseLinkNames(record.body).filter(name => name !== record.name)
      for (const target of [...new Set(linked)].slice(0, 3)) {
        if (!allNames.has(target)) report.deadLinks.push({ from: record.name, scope, slug, target })
      }
    }
  }
  // 跨层同名:user 层与项目层同名(findIn 的优先级语义让两者命运取决于查询
  // 顺序——这正是容易"看着像一条实际是两条"的矛盾温床)
  const userNames = new Set(entries.filter(e => e.scope === 'user').map(e => e.record.name))
  const seenProject = new Set<string>()
  for (const { record, scope } of entries) {
    if (scope !== 'project') continue
    if (userNames.has(record.name) && !seenProject.has(record.name)) {
      seenProject.add(record.name)
      report.conflicts.push({ kind: 'cross-scope', a: { name: record.name, scope: 'user' }, b: { name: record.name, scope: 'project' } })
    }
  }
  // 同层近重复:O(n²) 有界(每 scope 截 200 条;描述相似度阈值 0.9 收紧——
  // 0.7 是"同义改写=更新"的合并线,0.9 以上才是"两条并存讲同一件事"的嫌疑)
  const byScope = new Map<string, Array<{ record: MemoryRecord, scope: MemoryScope, slug: string }>>()
  for (const e of entries) {
    const key = `${e.scope} ${e.slug}`
    const list = byScope.get(key) ?? []
    if (list.length < 200) list.push(e)
    byScope.set(key, list)
  }
  let reported = 0
  for (const list of byScope.values()) {
    for (let i = 0; i < list.length && reported < 20; i++) {
      for (let j = i + 1; j < list.length && reported < 20; j++) {
        const a = list[i]!, b = list[j]!
        if (descriptionSimilarity(a.record.description, b.record.description) >= 0.9) {
          report.conflicts.push({ kind: 'near-duplicate', a: { name: a.record.name, scope: a.scope }, b: { name: b.record.name, scope: b.scope } })
          reported += 1
        }
      }
    }
  }
  return report
}

/** 扫描记忆根目录的全部组(用户级在前,项目组按目录名序)。 */
export async function scanGroups(rootDir: string, staleAfterDays: number | (() => number) = 0): Promise<PanelGroup[]> {
  const stale = typeof staleAfterDays === 'number' ? () => staleAfterDays : staleAfterDays
  const now = Date.now()
  const groups: PanelGroup[] = [await readGroup(join(rootDir, USER_SCOPE_DIR), 'user', USER_SCOPE_DIR, stale, now)]
  let entries
  try {
    entries = await fsp.readdir(rootDir, { withFileTypes: true })
  } catch {
    return groups
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !isMemoryGroupSlug(entry.name)) continue
    const group = await readGroup(join(rootDir, entry.name), 'project', entry.name, stale, now)
    if (!isProjectKey(entry.name)) group.legacy = true
    else {
      const workspaceCwd = await readProjectCwd(rootDir, entry.name)
      if (workspaceCwd !== undefined) group.workspaceCwd = workspaceCwd
    }
    groups.push(group)
  }
  return groups.filter(group => group.memories.length > 0 || group.indexText !== null)
}

/**
 * 解析条目级导入目标({slug,file} 数组)。undefined → [];畸形 → null(调用方
 * 400)。与 slugs 校验同款 fail-closed 纪律:静默降级成"全部撤销"是最坏方向。
 */
function parseImportTargets(value: unknown): ImportTarget[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const targets: ImportTarget[] = []
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as { slug?: unknown, file?: unknown }
    if (typeof item.slug !== 'string' || item.slug.length === 0 || item.slug.length > 512) return null
    if (typeof item.file !== 'string' || item.file.length === 0 || item.file.length > 512) return null
    targets.push({ slug: item.slug, file: item.file })
  }
  return targets
}

/** 注册面板 API(宿主半入口;无 connection 服务时 no-op)。 */
export function registerMemoryApi(
  ctx: Context,
  store: MemoryStore,
  rootDir: string,
  // homeDir 仅测试注入用(Claude 记忆扫描根 = homeDir/.claude/projects);生产取 homedir()。
  // 1.4.0:config 是 **live 对象**(index.ts 的合并配置,按引用传入)——
  // 设置路由(config.set)原地改它,maxBytes/staleAfterDays 在下一个请求生效
  config: { maxBytes: number, homeDir?: string, staleAfterDays?: number, [key: string]: unknown },
  // 1.4.0:profile 声明的原始值(live 的回退源)——单字段"重置回 profile
  // 默认"时从这里恢复(config.set 的 null 语义)
  profileDefaults: Record<string, unknown>,
  sessionModes?: SessionMemoryModes,
  worktrees?: WorktreeReferences,
  consolidation?: ConsolidationHandle,
): void {
  const connection = ctx.get('connection')
  if (connection === undefined) return // 非 web 组合:面板不存在,不注册
  const home = (config.homeDir as string | undefined) ?? homedir()
  const staleAfterDays = () => (config.staleAfterDays as number | undefined) ?? 0
  // 磁盘覆盖 + profile 默认 → 每字段生效值;顺带同步进 live(GET/Set 后双轨对齐)
  const applyOverridesToLive = (overrides: SettingsOverrides): void => {
    for (const field of Object.keys(SETTABLE_FIELDS) as SettableField[]) {
      const value = Object.prototype.hasOwnProperty.call(overrides, field)
        ? overrides[field]
        : profileDefaults[field]
      ;(config as Record<string, unknown>)[field] = value
    }
  }

  connection.fetch.register({
    path: `${BASE}/config.get`, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => {
      // 设置中心:当前生效值 + 每字段来源(profile 声明 vs 用户覆盖)。
      // 1.4.0 修复(审查 minor):以磁盘为单一真值源当场重算——启动窗口
      // (index.ts 的异步 loadSettings 未完成)、跨进程写、手改 settings.json
      // 三种分叉下,effective 与 sources 不再各说各话;GET 即收敛点(顺带
      // 同步 live,外部变更也能被拉进来)
      const overrides = await loadSettings(rootDir)
      applyOverridesToLive(overrides)
      const effective: Record<string, number | boolean> = {}
      const sources: Record<string, string> = {}
      for (const field of Object.keys(SETTABLE_FIELDS)) {
        effective[field] = (config as Record<string, unknown>)[field] as number | boolean
        sources[field] = Object.prototype.hasOwnProperty.call(overrides, field) ? 'override' : 'profile'
      }
      return json({ effective, overrides, sources })
    },
  })

  connection.fetch.register({
    path: `${BASE}/config.set`, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      let input: unknown
      try { input = await request.json() } catch { return json({ error: 'invalid JSON' }, 400) }
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        return json({ error: 'body must be an object' }, 400)
      }
      const patch = input as Record<string, unknown>
      const unknown = Object.keys(patch).filter(key => !Object.hasOwn(SETTABLE_FIELDS, key))
      if (unknown.length > 0) return json({ error: `unknown fields: ${unknown.join(', ')}` }, 400)
      const invalid = invalidSettingsFields(patch)
      if (invalid.length > 0) return json({ code: 'invalid-settings-values', fields: invalid }, 400)
      try {
        const merged = await applySettings(rootDir, patch)
        // 原地应用到 live 配置:注入/固化/工具侧下一个请求即生效;
        // 重置字段 merged 里已无该键 → 回 profile 默认(profileDefaults)
        applyOverridesToLive(merged)
        return json({ ok: true, overrides: merged })
      } catch (error) {
        if (error instanceof Error && error.message.includes('timed out waiting for the writer lock')) {
          return json({ code: 'settings-busy' }, 409)
        }
        return json({ code: 'settings-storage-failed' }, 500)
      }
    },
  })

  // Claude 导入 watcher(1.2.0):低频(5 分钟)扫描 Claude 记忆目录的可同步
  // 条数,groups.list 附带给面板做提示条——面板 polling 即可感知,不做推送。
  // 扫描失败静默(claudePending 保持 -1 = 未知,面板不显示提示)。
  let claudePending = -1
  const refreshClaudePending = async (): Promise<void> => {
    try {
      claudePending = (await scanClaudeMemory(home)).totalImportable
    } catch { /* 静默:watcher 绝不影响面板主路径 */ }
  }
  void refreshClaudePending()
  const claudeTimer = setInterval(() => { void refreshClaudePending() }, 300_000)
  if (typeof claudeTimer.unref === 'function') claudeTimer.unref()
  // teardown 挂在框架 effect 上;测试假 ctx 无 effect——防御式跳过(进程退出
  // 自然回收 timer,与"connection 机会式获取"同款静默纪律)
  if (typeof ctx.effect === 'function') {
    ctx.effect(function* () {
      yield async () => { clearInterval(claudeTimer) }
    }, 'dsh-auto-memory claude import watcher')
  }

  const json = (data: unknown, status = 200): Promise<Response> =>
    Promise.resolve(new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    }))

  connection.fetch.register({
    path: `${BASE}/groups.list`, methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      const cwd = new URL(request.url).searchParams.get('cwd') ?? undefined
      const groups = await scanGroups(rootDir, staleAfterDays())
      if (cwd !== undefined && cwd.length > 0) {
        const currentSlug = projectKey(cwd)
        for (const group of groups) {
          if (group.scope === 'project' && group.slug === currentSlug) group.current = true
        }
      }
      // budgetBytes = 索引净预算(已扣写入指导/协议壳);面板用量条与注入同一口径
      // claudeImportPending = watcher 的 Claude 可同步条数(-1 未知时不显示提示)
      const legacyProject = cwd ? await store.legacyProject(cwd).catch(() => null) : null
      return json({ groups, maxBytes: config.maxBytes, budgetBytes: indexByteBudget(config.maxBytes),
        claudeImportPending: claudePending, legacyProject, effectiveTimeEditing: true,
        sessionMemoryModes: sessionModes !== undefined, worktreeReferences: worktrees !== undefined })
    },
  })

  connection.fetch.register({
    path: `${BASE}/project.legacy.adopt`, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let input: unknown
      try { input = await request.json() } catch { return json({ error: 'invalid JSON' }, 400) }
      if (input === null || typeof input !== 'object' || Array.isArray(input)) return json({ error: 'invalid adoption request' }, 400)
      const { cwd, slug, confirmed } = input as Record<string, unknown>
      if (typeof cwd !== 'string' || cwd.trim().length === 0 || typeof slug !== 'string' || confirmed !== true) {
        return json({ error: 'workspace, legacy directory and confirmation required' }, 400)
      }
      try {
        return json(await store.adoptLegacyProject(cwd, slug))
      } catch (error) {
        return json({ error: String(error) }, 409)
      }
    },
  })

  connection.fetch.register({
    path: `${BASE}/session.memory-mode`, methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: async request => {
      if (sessionModes === undefined) return json({ error: 'session memory modes unavailable' }, 503)
      const id = new URL(request.url).searchParams.get('sessionId') as SessionId | null
      if (!id || id.length > 128) return json({ error: 'session required' }, 400)
      let requested: unknown
      if (request.method === 'POST') {
        let body: unknown
        try { body = await request.json() } catch { return json({ error: 'invalid JSON' }, 400) }
        requested = typeof body === 'object' && body !== null && 'mode' in body ? body.mode : undefined
        if (!isSessionMemoryMode(requested)) return json({ error: 'invalid memory mode' }, 400)
      }
      const session = ctx.get('sessions')?.get(id)
      if (!session?.header.cwd) return json({ error: 'session must be open' }, 404)
      const agents = ctx.get('agents')
      const turns = agents?.turnBoundaryOf?.(session)
      const busy = agents?.get(id)?.status === 'running' || (turns !== undefined && (turns.lastTurn > 0 || turns.openTurnStartSeq !== null))
      const editable = sessionModes.editable(session, busy)
      if (isSessionMemoryMode(requested)) {
        if (!editable) return json({ error: 'mode locked' }, 409)
        try {
          sessionModes.set(session, requested, busy)
        } catch {
          return json({ error: 'could not persist memory mode' }, 500)
        }
      }
      return json({ mode: sessionModes.mode(session), editable })
    },
  })

  connection.fetch.register({
    path: `${BASE}/project.worktree-reference`, methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: async request => {
      if (worktrees === undefined) return json({ error: 'worktree references unavailable' }, 503)
      const id = new URL(request.url).searchParams.get('sessionId') as SessionId | null
      if (!id || id.length > 128) return json({ error: 'session required' }, 400)
      const sessions = ctx.get('sessions')
      const session = sessions?.get(id)
      const cwd = session?.header.cwd
      if (!session || !cwd) return json({ error: 'receiving session must be open' }, 404)
      const defaultMode = () => (sessionModes?.mode(session) ?? 'default') === 'default'
      if (request.method === 'GET') return json({ ...await worktrees.status(cwd, request.signal), canLink: defaultMode() })

      let input: unknown
      try { input = await request.json() } catch { return json({ error: 'invalid JSON' }, 400) }
      if (input === null || typeof input !== 'object' || !('source' in input)) return json({ error: 'invalid reference' }, 400)
      const source = input.source
      if (source !== null && (typeof source !== 'string' || !isProjectKey(source))) return json({ error: 'invalid source' }, 400)
      if (source !== null && !defaultMode()) return json({ error: 'worktree reference requires default session memory mode' }, 409)
      try {
        await worktrees.set(cwd, source, request.signal, () => sessions?.get(id) === session && (source === null || defaultMode()))
        return json({ source })
      } catch (error) { return json({ error: String(error) }, 409) }
    },
  })

  connection.fetch.register({
    path: `${BASE}/library.search`, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let input: unknown
      try { input = await request.json() } catch { return json({ error: 'invalid JSON' }, 400) }
      if (input === null || typeof input !== 'object' || Array.isArray(input)) return json({ error: 'invalid search' }, 400)
      const { query, user, cwd, projects } = input as Record<string, unknown>
      if (typeof query !== 'string' || query.trim().length === 0 || query.length > LIBRARY_QUERY_LIMIT
        || (projects !== undefined && (cwd !== undefined || !Array.isArray(projects) || projects.some(p => typeof p !== 'string')))
        || typeof user !== 'boolean' || (cwd !== undefined && (typeof cwd !== 'string' || cwd.trim().length === 0))) {
        return json({ error: 'invalid query or scope' }, 400)
      }
      const [userRows, projectRows] = await Promise.all([
        user ? store.list('user', undefined, request.signal) : [],
        typeof cwd === 'string' ? store.list('project', cwd, request.signal) : [],
      ])
      const hits = searchLibrary(userRows, query, USER_SCOPE_DIR)
      if (typeof cwd === 'string') hits.push(...searchLibrary(projectRows, query, projectKey(cwd)))
      if (Array.isArray(projects)) {
        for (const slug of new Set<string>(projects)) {
          request.signal.throwIfAborted()
          try {
            const records = await store.listProjectGroup(slug, request.signal)
            hits.push(...searchLibrary(records, query, slug))
          } catch {
            request.signal.throwIfAborted()
            return json({ error: 'project group unavailable' }, 400)
          }
        }
      }
      return json({ hits })
    },
  })

  connection.fetch.register({
    path: `${BASE}/memory.read`, methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      const url = new URL(request.url)
      const name = url.searchParams.get('name') ?? ''
      const scope = (url.searchParams.get('scope') ?? 'user') as MemoryScope
      try {
        const target = panelTarget({ scope, cwd: url.searchParams.get('cwd') ?? undefined, slug: url.searchParams.get('slug') ?? undefined })
        const record = await store.read(name, scope, target)
        if (record === null) return json({ error: 'not found' }, 404)
        return json({ name: record.name, title: record.title, description: record.description, type: record.type, body: record.body, pinned: record.pinned === true, disabled: record.disabled === true })
      } catch (error) {
        return json({ error: String(error) }, 400)
      }
    },
  })

  connection.fetch.register({
    path: `${BASE}/memory.write`, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = (await request.json()) as {
          cwd?: string; slug?: string; scope: MemoryScope; name: string; title?: string
          description: string; type: MemoryType; body: string; pinned?: boolean; disabled?: boolean
          status?: MemoryStatus
          supersedes?: string
          /** 有效期(1.6.0):epoch ms;0 = 清除(永久);缺省 = 不变(继承) */
          validUntilMs?: number
          validFromMs?: number
        }
        const target = panelTarget(body)
        // 入参校验(与工具/固化路径对齐——审查确认面板路由曾"裸奔":非法 type
        // 或空 description 落盘后 parseMemory 拒收,文件成不可见不可删的幽灵)
        const name = normalizeName(body.name)
        if (typeof body.description !== 'string' || body.description.trim().length === 0) {
          return json({ error: 'description must be a non-empty string' }, 400)
        }
        if (body.type !== 'user' && body.type !== 'feedback' && body.type !== 'project' && body.type !== 'reference') {
          return json({ error: 'invalid type' }, 400)
        }
        if (body.status !== undefined && body.status !== 'candidate' && body.status !== 'verified' && body.status !== 'disputed' && body.status !== 'superseded') {
          return json({ error: 'invalid status' }, 400)
        }
        if (body.validFromMs !== undefined && body.validFromMs !== 0 && !isMemoryTimestamp(body.validFromMs)) {
          return json({ error: 'invalid effective time' }, 400)
        }
        if (body.supersedes !== undefined && typeof body.supersedes !== 'string') {
          return json({ error: 'invalid predecessor' }, 400)
        }
        const content = typeof body.body === 'string' ? body.body : ''
        const bodyError = memoryBodyLengthError(content, config.maxBodyChars)
        if (bodyError !== undefined) return json(bodyError, 413)
        await store.write({
          name,
          title: typeof body.title === 'string' && body.title.trim().length > 0 ? body.title.trim().slice(0, 80) : undefined,
          ...(body.pinned !== undefined ? { pinned: body.pinned } : {}),
          // 停用必须双向透传:只透传 true 会让"取消停用"被丢弃,
          // store 的继承语义随即永远保留旧值(面板停用无反应的根因)
          ...(body.disabled !== undefined ? { disabled: body.disabled } : {}),
          // 可信状态双向透传(1.0.0):面板 verify/dispute 是唯一的状态流转入口
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.supersedes !== undefined ? { supersedes: body.supersedes } : {}),
          // 有效期(1.6.0):透传 epoch;0 = 清除哨兵(store 侧统一语义)
          ...(body.validUntilMs !== undefined ? { validUntil: body.validUntilMs } : {}),
          ...(body.validFromMs !== undefined ? { validFrom: body.validFromMs } : {}),
          description: body.description.trim().slice(0, 160),
          type: body.type,
          body: content,
        }, body.scope, target)
        return json({ ok: true, name })
      } catch (error) {
        return json({ error: String(error) }, 400)
      }
    },
  })

  connection.fetch.register({
    path: `${BASE}/import.claude.scan`, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => {
      // 只读扫描:遍历 ~/.claude/projects/*/memory,返回逐项目/逐条预览(目标层、
      // 导入状态),无任何写副作用——用户在面板确认后才调 import.claude.apply。
      // annotate 阶段读本插件记忆库,给每条补 pending/imported/modified/conflict,
      // 面板据此把"取消勾选"翻译成"撤销哪条导入"。
      const scan = await annotateClaudeImport(store, await scanClaudeMemory(home))
      return json({
        found: scan.totalImportable > 0,
        totalImportable: scan.totalImportable,
        projects: scan.projects.map(p => ({
          slug: p.slug,
          importable: p.importable,
          cwd: p.cwd,
          // 目标层提示:有 cwd → 项目层(目录名预展示);无 → 用户层
          targetScope: p.cwd !== null ? 'project' : 'user',
          targetDir: p.cwd !== null ? projectKey(p.cwd) : '_user',
          // 不可解析文件不进预览:它们既不能导入也不能撤销,展示只会制造噪音
          files: p.files.filter(f => f.ok).map(f => ({
            file: f.file,
            name: f.name ?? f.file,
            description: f.description ?? '',
            type: f.type ?? 'reference',
            state: f.state ?? 'pending',
          })),
        })),
      })
    },
  })

  connection.fetch.register({
    path: `${BASE}/import.claude.apply`, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = (await request.json()) as { items?: unknown, revoke?: unknown, allToUser?: unknown }
        // 与 memory.write 同款严格校验纪律:两项都必须是无歧义的目标数组
        const items = parseImportTargets(body.items)
        const revoke = parseImportTargets(body.revoke)
        if (items === null || revoke === null) {
          return json({ error: 'items/revoke must be arrays of {slug, file}' }, 400)
        }
        const allToUser = body.allToUser === true
        const scan = await annotateClaudeImport(store, await scanClaudeMemory(home))
        if (scan.projects.length === 0) return json({ error: 'nothing to import' }, 400)
        // 先导入后撤销:勾选的项目可能同时含新条目与已导入条目,两者互不相交
        const result = await runClaudeImport(store, scan, { files: items, allToUser })
        const revocation = await revokeClaudeImports(store, scan, revoke)
        return json({
          ok: true,
          ...result,
          revoked: revocation.revoked,
          // 撤销时发现已改 / 找不到的记录:一条都不删,如实回传供 UI 说明
          keptModified: revocation.modified,
          revokeMissing: revocation.missing,
          revokeFailed: revocation.failed,
        })
      } catch (error) {
        return json({ error: String(error) }, 400)
      }
    },
  })

  connection.fetch.register({
    path: `${BASE}/consolidation.run`, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      const input: unknown = await request.json().catch(() => null)
      const id = input !== null && typeof input === 'object' && 'sessionId' in input ? input.sessionId : undefined
      if (typeof id !== 'string' || id.length === 0 || id.length > 128) return json({ code: 'invalid-session' }, 400)
      const agents = ctx.get('agents')
      if (consolidation === undefined || agents === undefined) return json({ code: 'unsupported' }, 503)
      const agent = agents.get(id as SessionId)
      if (agent === undefined) return json({ code: 'session-not-live' }, 404)
      const status = {
        'session-blocked': 403, unsupported: 503, busy: 409, 'no-transcript': 409, 'already-processed': 409,
      } satisfies Record<ManualConsolidationError, number>
      try {
        const result = await consolidation.extractNow(agent)
        return json(result, 'code' in result ? status[result.code] : 200)
      } catch {
        return json({ code: 'failed' }, 500)
      }
    },
  })

  connection.fetch.register({
    path: `${BASE}/audit.stats`, methods: ['GET'], requestBody: 'buffered',
    fetch: async request => {
      const selected = new URL(request.url).searchParams.get('cwd')
      const inWorkspace = (event: { cwd: string }): boolean => selected === null || (event.cwd || 'unknown') === selected
      const [log, search] = await Promise.all([readAuditLog(rootDir), readSearchExposure(rootDir, selected)])
      const latestConsolidation = log.consolidation.filter(inWorkspace).reduce<(typeof log.consolidation)[number] | null>(
        (latest, run) => latest === null || run.ts >= latest.ts ? run : latest, null)
      return json({
        ...aggregateAudit(log.injections.filter(inWorkspace), 50, store),
        projectSlug: selected === null ? undefined : selected === 'unknown' ? null : projectKey(selected),
        consolidation: latestConsolidation,
        consolidationEnabled: config.autoSummarize === true,
        manualConsolidation: consolidation !== undefined,
        searchShown: search.rows,
        workspaces: [...new Set([...search.workspaces, ...[...log.injections, ...log.consolidation].map(event => event.cwd || 'unknown')])].sort(),
      })
    },
  })

  connection.fetch.register({
    path: `${BASE}/health.report`, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => {
      // 记忆体检(1.0.0 可信记忆):待验证/僵尸/矛盾三榜,聚合实现在
      // buildHealthReport(纯函数,tests/memory-api.spec.ts 覆盖)
      const all = await scanAllRecords(rootDir)
      return json(buildHealthReport(all))
    },
  })

  // 1.10.0 dreaming 建议清单:读提案(带过期指纹判定)/应用提案(逐条,
  // 用户显式确认——merge 走 supersede 谱系;promote/retire 走 store.write)
  connection.fetch.register({
    path: `${BASE}/dream.proposals`, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => {
      const file = await loadProposals(rootDir)
      if (file === null) return json({ proposals: [], generatedAt: 0 })
      const current = libraryFingerprint(await store.listAll())
      // 库已变化 → 提案过期,不展示(避免对已删除/已改记忆执行动作)
      if (file.fingerprint !== current) return json({ proposals: [], generatedAt: file.generatedAt, stale: true })
      return json({ proposals: file.proposals, generatedAt: file.generatedAt })
    },
  })

  connection.fetch.register({
    path: `${BASE}/dream.apply`, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = (await request.json()) as { cwd?: string, id?: string }
        const file = await loadProposals(rootDir)
        if (file === null) return json({ error: 'no proposals' }, 404)
        const current = libraryFingerprint(await store.listAllScopes())
        if (file.fingerprint !== current) return json({ error: 'proposals stale (library changed)' }, 409)
        const proposal = file.proposals.find(p => p.id === body.id)
        if (proposal === undefined) return json({ error: 'unknown proposal id' }, 404)
        const all = await store.listAllScopes()
        const byName = new Map(all.map(r => [r.name, r]))
        if (proposal.targets.some(t => !byName.has(t))) return json({ error: 'target missing' }, 409)
        // 去重 + 隐藏态拒绝(审查 minor 修复:对 superseded/disabled 目标执行
        // 会产生合并进隐藏记录/promote 无感失效;重复名导致自我 supersede)
        const names = [...new Set(proposal.targets)]
        if (names.length !== proposal.targets.length) return json({ error: 'duplicate targets' }, 409)
        const targetsRecords = names.map(t => byName.get(t)!)
        if (targetsRecords.some(r => r.status === 'superseded' || r.status === 'disputed')) return json({ error: 'target superseded/disputed' }, 409)
        if (proposal.kind === 'merge') {
          if (targetsRecords.some(record => record.procedure === true)) return json({ error: 'procedures require separate review' }, 409)
          const targets = targetsRecords
          const keeper = targets[0]!
          // 合并正文 = 各 body 以分隔拼接;reads 取和;其余保留 keeper 的字段;
          // 被合并者转 superseded+supersededBy(谱系可追溯,恢复可用)
          const mergedBody = targets.map(t => `## ${t.name}\n${t.body}`).join('\n\n')
          const bodyError = memoryBodyLengthError(mergedBody, config.maxBodyChars)
          if (bodyError !== undefined) return json(bodyError, 413)
          const mergedReads = targets.reduce((s, t) => s + (t.reads ?? 0), 0)
          const legacyReads = targets.reduce((s, t) => s + (t.legacyReads ?? 0), 0)
          await store.write({
            name: keeper.name,
            title: keeper.title,
            description: proposal.summary.slice(0, 160),
            type: keeper.type,
            body: mergedBody,
            pinned: keeper.pinned,
            disabled: false, // merge 显式复活(审查:继承 existing.disabled 会让合并体永不注入)
            ...(mergedReads > 0 ? { reads: mergedReads, lastReadMs: targets.reduce((m, t) => Math.max(m, t.lastReadMs ?? 0), 0) || undefined } : {}),
            ...(legacyReads > 0 ? { legacyReads, legacyLastReadMs: targets.reduce((m, t) => Math.max(m, t.legacyLastReadMs ?? 0), 0) || undefined } : {}),
          }, keeper.scope, keeper.scope === 'project' ? body.cwd : undefined)
          for (const t of targets.slice(1)) {
            await store.write({
              name: t.name, title: t.title, description: t.description, type: t.type, body: t.body,
              status: 'superseded', supersededBy: keeper.name,
            }, t.scope, t.scope === 'project' ? body.cwd : undefined)
          }
        } else if (proposal.kind === 'promote') {
          const t = targetsRecords[0]!
          await store.write({ name: t.name, title: t.title, description: t.description, type: t.type, body: t.body, pinned: true, disabled: false }, t.scope, t.scope === 'project' ? body.cwd : undefined)
        } else {
          const t = targetsRecords[0]!
          await store.write({ name: t.name, title: t.title, description: t.description, type: t.type, body: t.body, disabled: true }, t.scope, t.scope === 'project' ? body.cwd : undefined)
        }
        // 应用后从提案文件移除该条并落盘(其余提案保留)
        const rest = file.proposals.filter(p => p.id !== proposal.id)
        const { writeFileAtomic } = await import('@deepseek-ai/dsh-atomic-write')
        const { withLockRecovery } = await import('./store.ts')
        await withLockRecovery(join(rootDir, PROPOSALS_FILENAME), async () => {
          await writeFileAtomic(join(rootDir, PROPOSALS_FILENAME), `${JSON.stringify({ ...file, proposals: rest }, null, 2)}\n`, { mode: 0o600 })
        })
        return json({ ok: true, applied: proposal.id, remaining: rest.length })
      } catch (error) {
        return json({ error: String(error) }, 400)
      }
    },
  })

  connection.fetch.register({
    path: `${BASE}/export.agents`, methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      // 反向导出桥(1.2.0):信任态记忆 → AGENTS.md 片段(纯文本,复制即用)。
      // 只导信任态(status 缺省/verified)——candidate/disputed 不进指令文件
      const cwd = new URL(request.url).searchParams.get('cwd') ?? undefined
      const items: Array<{ name: string, description: string, scope: MemoryScope }> = []
      for (const record of trustedForExport(await store.list('user'))) {
        items.push({ name: record.name, description: record.description, scope: 'user' })
      }
      if (cwd !== undefined && cwd.length > 0) {
        for (const record of trustedForExport(await store.list('project', cwd))) {
          items.push({ name: record.name, description: record.description, scope: 'project' })
        }
      }
      return json({ content: renderAgentsExport(items, new Date().toISOString().slice(0, 10)), count: items.length })
    },
  })

  connection.fetch.register({
    path: `${BASE}/memory.delete`, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = (await request.json()) as { cwd?: string; slug?: string; scope: MemoryScope; name: string }
        const removed = await store.delete(body.name, body.scope, panelTarget(body))
        return removed ? json({ ok: true }) : json({ error: 'not found' }, 404)
      } catch (error) {
        return json({ error: String(error) }, 400)
      }
    },
  })
}
