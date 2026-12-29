/**
 * 记忆存储层:类型化记忆文件 CRUD + MEMORY.md 索引维护。
 *
 * 关键设计决策(依据源码调研与对抗性审查,见 internal research notes):
 * 1. **必须用 node:fs 而非 ctx.fs**——默认部署的 fs-sandbox 可写根不含 $DSH_HOME,
 *    走 ctx.fs 会抛 FS_SANDBOX_DENIED;官方先例 skill-filesystem 访问 $DSH_HOME
 *    下的文件同样直接用 node:fs。
 * 2. **并发写用 @deepseek-ai/dsh-atomic-write**(writeFileAtomic + withFileLock),
 *    跨进程文件锁,Windows 兼容由官方包处理;孤儿锁由本层自愈(见 withLockRecovery)。
 * 3. **MEMORY.md 是派生物**:真相源是记忆文件集;每次写入/删除后全量重建索引,
 *    删空时直接移除索引文件(保证"无记忆不出段")。
 * 4. **不写自定义会话事件**——第三方事件类型会导致会话 resume 拒读。审计走 tool/result。
 * 5. **frontmatter 用 yaml 包解析**(skill-filesystem 同款)。
 * 6. **任何单个畸形/恶意文件都不得砖掉存储操作**:解析失败一律跳过(含不可归一化
 *    的 name),symlink 条目跳过(防止目录外内容被吸进索引注入系统提示词)。
 */

import { promises as fsp, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, posix, win32 } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { writeFileAtomic, withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { isMemoryTimestamp } from './memory-history.ts'
import { availableForRecall, parseProcedure } from './procedure.ts'
import { isEventDate } from './event-date.ts'
import type { MemoryEvidence, MemoryOrigin, MemoryRecord, MemoryScope, MemoryStatus, MemoryType } from './types.ts'
import { legacyProjectKey } from './legacy-project-key.ts'
import { USER_SCOPE_DIR } from './types.ts'

const MEMORY_TYPES: readonly MemoryType[] = ['user', 'feedback', 'project', 'reference'] as const

/** 索引文件名(派生物,随写入重建;删空时移除)。 */
export const INDEX_FILENAME = 'MEMORY.md'

/** 大小写不敏感文件系统(NTFS/APFS)上与索引文件冲突的保留名。 */
const RESERVED_NAMES = new Set(['memory'])

export { legacyProjectKey }

/** Hash the whole normalized path. The '~p2~' marker cannot appear in a legacy key. */
export function projectKey(cwd: string): string {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd) || (process.platform === 'win32' && cwd.startsWith('//'))
  // Preserve component case, including on case-sensitive Windows directories.
  const path = windows
    ? win32.normalize(cwd).replace(/^[a-z]:/i, drive => drive.toLowerCase()).replace(/\\+$/, '')
    : posix.normalize(cwd).replace(/\/+$/, '') || '/'
  const hint = legacyProjectKey(path).slice(2, -2).slice(-64)
  const hash = createHash('sha256').update(`${windows ? 'windows' : 'posix'}\0${path}`).digest('hex')
  return `--${hint}~p2~${hash}--`
}

/** 列表与条目接口只接受记忆根目录的直接子目录，兼容两代项目名称。 */
export function isMemoryGroupSlug(slug: string): boolean {
  return typeof slug === 'string' && /^--[^/\\:\0]+--$/.test(slug)
}

export function isProjectKey(slug: string): boolean {
  return /^--[a-z0-9._~\-]{1,64}~p2~[a-f0-9]{64}--$/i.test(slug)
}

const PROJECT_INFO_FILE = '.auto-memory-project.json'

export async function readProjectCwd(root: string, slug: string): Promise<string | undefined> {
  if (!isProjectKey(slug)) return undefined
  try {
    const file = join(root, slug, PROJECT_INFO_FILE)
    if (!(await fsp.lstat(file)).isFile()) return undefined
    const info = JSON.parse(await fsp.readFile(file, 'utf8')) as { cwd?: unknown }
    return typeof info.cwd === 'string' && info.cwd.length > 0 && projectKey(info.cwd) === slug ? info.cwd : undefined
  } catch { return undefined }
}

async function saveProjectCwd(dir: string, cwd: string): Promise<void> {
  const file = join(dir, PROJECT_INFO_FILE)
  if (await fsp.lstat(file).then(() => true, () => false)) return
  await writeFileAtomic(file, JSON.stringify({ cwd }) + '\n', { mode: 0o600, dirMode: 0o700 })
}

/**
 * 归一化模型提供的记忆名:压缩为纯 kebab-case。
 * 只放行 [a-z0-9-],从根上消除路径攻击面(文件名即 `${name}.md`)。
 * `memory` 为保留字(大小写不敏感文件系统上与 MEMORY.md 撞名,写入会被静默销毁)。
 */
export function normalizeName(input: string): string {
  const slug = input.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error(`memory name must normalize to kebab-case [a-z0-9-] (got: ${JSON.stringify(input)})`)
  }
  if (RESERVED_NAMES.has(slug)) {
    throw new Error(`memory name "${slug}" is reserved (collides with the ${INDEX_FILENAME} index on case-insensitive filesystems); pick a more specific name`)
  }
  return slug
}

/** 校验并收窄记忆类型。 */
export function asMemoryType(raw: string): MemoryType {
  const hit = MEMORY_TYPES.find(t => t === raw)
  if (!hit) throw new Error(`invalid memory type: ${JSON.stringify(raw)} (expected one of ${MEMORY_TYPES.join('/')})`)
  return hit
}

/**
 * 文件锁 + 孤儿锁自愈(模块级,store 与审计共用,单一实现点):
 * 官方包设计"contender 永不移除已存在的锁,孤儿恢复是运维操作"——但交互式
 * CLI 的 Ctrl+C/崩溃会让 .lock 永久残留,砖掉此后所有写/删(审查确认的
 * major)。超时后检查锁内 pid:持有进程已死则回收锁重试一次;活进程持有则
 * 让超时错误冒泡(模型可读文案由工具层转译)。
 */
export async function withLockRecovery<T>(lockTarget: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await withFileLock(lockTarget, operation)
  } catch (error) {
    if (!/timed out waiting for the writer lock/.test(String(error))) throw error
    const lockPath = `${lockTarget}.lock`
    const pidRaw = await fsp.readFile(lockPath, 'utf8').catch(() => null)
    if (pidRaw === null) throw error // 锁已消失,让调用方按原错误重试语义处理
    const pid = Number.parseInt(pidRaw.trim(), 10)
    if (!Number.isInteger(pid) || pid <= 0) throw error
    let alive: boolean
    try {
      // Windows 上 pid 0 是 System Idle;process.kill(pid, 0) 仅探测不发送信号
      process.kill(pid, 0)
      alive = true
    } catch {
      alive = false
    }
    if (alive) throw error
    await fsp.rm(lockPath, { force: true })
    return await withFileLock(lockTarget, operation)
  }
}

/** 解析 frontmatter(参考 skill-filesystem parseFrontmatter,容忍 CRLF)。 */
function parseFrontmatter(raw: string): { data: Record<string, unknown>; body: string } | undefined {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  if (raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  const start = firstLineEnd + 1
  let lineStart = start
  for (;;) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      const parsed = parseYaml(raw.slice(start, lineStart)) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
      return {
        data: parsed as Record<string, unknown>,
        body: raw.slice(nextNewline < 0 ? raw.length : nextNewline + 1),
      }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
}

/**
 * 解析导入溯源块;任何字段缺失/非法一律返回 undefined(按"无来源"处理,
 * 即不可撤销——fail-closed 方向:宁可撤销不了,也不能删错记忆)。
 */
export function parseOrigin(value: unknown): MemoryOrigin | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (raw.kind !== 'claude-code') return undefined
  // 路径型标识限长:前端/面板永不回显该字段,但坏数据不应无限膨胀 frontmatter
  if (typeof raw.slug !== 'string' || raw.slug.length === 0 || raw.slug.length > 512) return undefined
  if (typeof raw.file !== 'string' || raw.file.length === 0 || raw.file.length > 512) return undefined
  if (typeof raw.imported !== 'number' || !Number.isSafeInteger(raw.imported) || raw.imported <= 0) return undefined
  if (typeof raw.hash !== 'string' || !/^[0-9a-f]{16}$/.test(raw.hash)) return undefined
  return { kind: 'claude-code', slug: raw.slug, file: raw.file, importedMs: raw.imported, hash: raw.hash }
}

/**
 * 导入内容指纹(纯函数):type + 清洗后 description/body 的 sha256 前 16 位。
 * 写入路径全量继承导入时的值;撤销导入时与当前内容重算值比对,不等即视为
 * "导入后被改过"。长度 16 hex 足够(撤销是单机、按条比对,无碰撞压力)。
 */
export function contentFingerprint(fields: Pick<MemoryRecord, 'description' | 'type' | 'body'>): string {
  return createHash('sha256')
    .update(`${fields.type}\n${fields.description.trim()}\n${fields.body.trim()}`)
    .digest('hex')
    .slice(0, 16)
}

/**
 * 解析单个记忆文件内容;任何畸形(含不可归一化的 name)一律返回 null,
 * 绝不抛错——单个坏文件不得砖掉 list/write/delete(审查确认的 major 修复)。
 * 生命周期元数据(created/updated/lastRead/reads,毫秒)非法时静默忽略。
 * @param raw - 文件全文
 * @param scope - 所属作用域(由目录位置决定,文件内不存)
 */
export function parseMemory(raw: string, scope: MemoryScope): MemoryRecord | null {
  try {
    const fm = parseFrontmatter(raw)
    if (!fm) return null
    const { name, description, type, title, created, updated, lastRead, reads, legacyReads, legacyLastRead, pinned, importance, disabled, origin, status, evidence, supersededBy, supersededMs, supersedes, validFrom, validUntil, keywords, procedure, event, occurredOn } = fm.data
    if (typeof name !== 'string' || typeof description !== 'string' || description.trim().length === 0) return null
    const parsedType = type === undefined ? 'reference' : asMemoryType(String(type))
    const asMs = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
    const asCount = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
    const historyCount = asCount(legacyReads)
    const splitUsage = historyCount !== undefined
    const oldReads = splitUsage ? historyCount : asCount(reads)
    const oldLastRead = asMs(splitUsage ? legacyLastRead : lastRead)
    const asImportance = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 10 ? value : undefined
    const parsedOrigin = parseOrigin(origin)
    // 可信状态:非法枚举静默回退 undefined(信任态)——手改 YAML 写错不砖存储(现纪律)
    const parsedStatus = status === 'candidate' || status === 'verified' || status === 'disputed' || status === 'superseded'
      ? (status as MemoryStatus)
      : undefined
    // 证据链:两个成分都合法才保留(半截证据比没证据更骗人)
    const evidenceRaw = (evidence !== null && typeof evidence === 'object' && !Array.isArray(evidence)) ? evidence as Record<string, unknown> : null
    const parsedEvidence = evidenceRaw !== null
      && typeof evidenceRaw.sessionId === 'string' && evidenceRaw.sessionId.length > 0
      && typeof evidenceRaw.quote === 'string' && evidenceRaw.quote.length > 0
      ? { sessionId: evidenceRaw.sessionId.slice(0, 128), quote: evidenceRaw.quote.slice(0, 400) }
      : undefined
    // #19 谱系指针:kebab-case 名(≤64;与 normalizeName 同形状但不复用——
    // 它抛异常且保留字 memory 会炸 parse,这里静默丢字段)
    const asLineage = (value: unknown): string | undefined =>
      typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64 ? value : undefined
    // 检索关键词(1.7.0):字符串数组,逐个清洗(非空/去空白/≤24 字符,取前 5 个)
    const parsedKeywords = Array.isArray(keywords)
      ? keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0 && k.trim().length <= 24).slice(0, 5).map(k => k.trim())
      : undefined
    return {
      name: normalizeName(name),
      title: typeof title === 'string' && title.trim().length > 0 ? title.trim() : undefined,
      description: description.trim(),
      type: parsedType,
      body: fm.body.trim(),
      ...(procedure === true ? { procedure: true } : {}),
      ...(event === true && procedure !== true ? { event: true as const, ...(isEventDate(occurredOn) ? { occurredOn } : {}) } : {}),
      scope,
      ...(pinned === true ? { pinned: true } : {}),
      ...(disabled === true ? { disabled: true } : {}),
      ...(asImportance(importance) !== undefined ? { importance: asImportance(importance) } : {}),
      ...(parsedStatus !== undefined ? { status: parsedStatus } : {}),
      ...(parsedEvidence !== undefined ? { evidence: parsedEvidence } : {}),
      ...(asMs(supersededMs) !== undefined ? { supersededMs: asMs(supersededMs) } : {}),
      ...(asLineage(supersededBy) !== undefined ? { supersededBy: asLineage(supersededBy)! } : {}),
      ...(asLineage(supersedes) !== undefined ? { supersedes: asLineage(supersedes)! } : {}),
      ...(isMemoryTimestamp(validFrom) ? { validFrom } : {}),
      ...(asMs(validUntil) !== undefined ? { validUntil: asMs(validUntil)! } : {}),
      ...(parsedKeywords !== undefined && parsedKeywords.length > 0 ? { keywords: parsedKeywords } : {}),
      ...(parsedOrigin !== undefined ? { origin: parsedOrigin } : {}),
      createdMs: asMs(created),
      updatedMs: asMs(updated),
      lastReadMs: splitUsage ? asMs(lastRead) : undefined,
      reads: splitUsage ? asCount(reads) : undefined,
      ...(oldReads !== undefined ? { legacyReads: oldReads } : {}),
      ...(oldLastRead !== undefined ? { legacyLastReadMs: oldLastRead } : {}),
    }
  } catch {
    return null // 坏 name/type 等统一跳过,与契约一致
  }
}

/** 序列化一条记忆为文件内容(frontmatter 由 yaml.stringify 正确转义特殊字符)。 */
export function serializeMemory(record: Omit<MemoryRecord, 'scope'>): string {
  const frontmatter = stringifyYaml({
    name: record.name,
    ...(record.title !== undefined ? { title: record.title } : {}),
    description: record.description,
    type: record.type,
    ...(record.procedure === true ? { procedure: true } : {}),
    ...(record.event === true ? { event: true, ...(isEventDate(record.occurredOn) ? { occurredOn: record.occurredOn } : {}) } : {}),
    ...(record.pinned === true ? { pinned: true } : {}),
    ...(record.disabled === true ? { disabled: true } : {}),
    ...(record.importance !== undefined ? { importance: record.importance } : {}),
    // 可信状态与证据链(1.0.0):status 缺省即信任态不落键;evidence 整块进出
    ...(record.status !== undefined ? { status: record.status } : {}),
    ...(record.evidence !== undefined ? { evidence: { sessionId: record.evidence.sessionId, quote: record.evidence.quote } } : {}),
    // #19 演化谱系(扁平两个 string;与 status 同款条件落盘)
    ...(record.supersededMs !== undefined ? { supersededMs: record.supersededMs } : {}),
    ...(record.supersededBy !== undefined ? { supersededBy: record.supersededBy } : {}),
    ...(record.supersedes !== undefined ? { supersedes: record.supersedes } : {}),
    ...(isMemoryTimestamp(record.validFrom) ? { validFrom: record.validFrom } : {}),
    // 有效期(1.6.0):条件落盘,缺省 = 永久
    ...(record.validUntil !== undefined && record.validUntil > 0 ? { validUntil: record.validUntil } : {}),
    // 检索关键词(1.7.0):条件落盘
    ...(record.keywords !== undefined && record.keywords.length > 0 ? { keywords: record.keywords.slice(0, 5) } : {}),
    // 导入溯源(嵌套块):字段名短、YAML 正确转义;缺省即普通记忆
    ...(record.origin !== undefined ? {
      origin: {
        kind: record.origin.kind,
        slug: record.origin.slug,
        file: record.origin.file,
        imported: record.origin.importedMs,
        hash: record.origin.hash,
      },
    } : {}),
    ...(record.createdMs !== undefined ? { created: record.createdMs } : {}),
    ...(record.updatedMs !== undefined ? { updated: record.updatedMs } : {}),
    ...(record.lastReadMs !== undefined ? { lastRead: record.lastReadMs } : {}),
    ...(record.reads !== undefined ? { reads: record.reads } : {}),
    ...(record.legacyReads !== undefined || record.reads !== undefined || record.lastReadMs !== undefined || record.legacyLastReadMs !== undefined
      ? { legacyReads: record.legacyReads ?? 0 } : {}),
    ...(record.legacyLastReadMs !== undefined ? { legacyLastRead: record.legacyLastReadMs } : {}),
  }).trimEnd()
  return `---\n${frontmatter}\n---\n\n${record.body.trim()}\n`
}

/**
 * 覆盖写入时的元数据合并(纯函数,便于测试):
 * 首次写入生成 created/updated;更新保留 created 与读取计数,刷新 updated。
 */
export function mergeLifecycleMeta(existing: MemoryRecord | null, now: number): LifecycleMeta {
  return {
    createdMs: existing?.createdMs ?? now,
    updatedMs: now,
    ...(existing?.lastReadMs !== undefined ? { lastReadMs: existing.lastReadMs } : {}),
    ...(existing?.reads !== undefined ? { reads: existing.reads } : {}),
    ...(existing?.legacyReads !== undefined ? { legacyReads: existing.legacyReads } : {}),
    ...(existing?.legacyLastReadMs !== undefined ? { legacyLastReadMs: existing.legacyLastReadMs } : {}),
  }
}

/** 生命周期元数据子集。 */
export interface LifecycleMeta {
  createdMs: number
  updatedMs: number
  lastReadMs?: number
  reads?: number
  legacyReads?: number
  legacyLastReadMs?: number
}

/**
 * 渲染索引正文(一行一条)。排序:pinned 优先 → 三因子分(importance×recency,
 * 天粒度衰减保证当日稳定,不破坏 KV 前缀缓存)→ name 字典序稳定 tiebreak。
 */
export function renderIndexBody(records: MemoryRecord[]): string {
  const now = Date.now()
  // 软停用(#10):不注入但文件保留——与软淘汰同款"隐藏不删除"语义;
  // memory_list 与 memory_read 仍可见/可读,取消停用即恢复注入
  // 可信状态过滤(1.0.0):disputed(争议)与 superseded(被取代)不注入——
  // 与 disabled 同款"隐藏不删除"语义,文件保留、面板可见、可恢复;
  // candidate 照常注入(固化产物零行为破坏,验证引导交给体检榜)
  const visible = records.filter(record => isCurrentMemory(record, now) && availableForRecall(record, now))
  const ordered = [...visible].sort((a, b) => {
    const pa = a.pinned === true ? 0 : 1
    const pb = b.pinned === true ? 0 : 1
    if (pa !== pb) return pa - pb
    const sa = memoryScore(a, now)
    const sb = memoryScore(b, now)
    if (sa !== sb) return sb - sa
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
  const lines = ordered.map(r => `- [${r.title ?? r.name}](${r.name}.md)${r.pinned === true ? ' 📌' : ''} — ${r.description}`)
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}

/** Candidate records remain discoverable with their unverified status. */
export function isCurrentMemory(record: MemoryRecord, now: number): boolean {
  return record.disabled !== true && record.status !== 'disputed'
    && record.status !== 'superseded' && !isExpired(record, now)
}

/** 判断路径是否为符号链接(读路径防护:防目录外内容被吸进索引注入系统提示词)。 */
function isSymlink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink()
  } catch {
    return false // 不存在按非链接处理,由调用方的存在性语义兜底
  }
}

/** 判断一条记忆是否"陈旧零引用"(软淘汰候选;纯函数,可测)。 */
export function isStale(record: MemoryRecord, staleAfterDays: number, nowMs: number): boolean {
  if (staleAfterDays <= 0) return false
  if (record.pinned === true) return false // 置顶保护:信任锚点,永不软淘汰
  if ((record.reads ?? 0) > 0) return false // 被读过的不淘汰
  const updated = record.updatedMs ?? record.createdMs
  if (updated === undefined) return false // 无生命周期元数据的旧文件不参与
  return nowMs - updated > staleAfterDays * 86_400_000
}

/**
 * 判断一条记忆是否已过有效期(1.6.0;纯函数,可测)。
 * 语义与 disabled/stale 同族:**隐藏不删除**——不注入、文件保留、可续期复活。
 * 不豁免 pinned:用户显式设的保质期是最强信号(不想过期就别设)。
 */
export function isExpired(record: Pick<MemoryRecord, 'validUntil'>, nowMs: number): boolean {
  return record.validUntil !== undefined && record.validUntil > 0 && record.validUntil <= nowMs
}

/**
 * 判断一条记忆是否处于"长期未确认"衰老档(1.7.0,借 dsh-memory-hub 的 aging
 * 四态思路收敛为单档):固化产物(candidate)出生超过 90 天仍未验证——
 * 温和降权而非隐藏(×0.85),面板标记引导验证。verified(人授)豁免;
 * disputed/superseded 已有归宿不参与;无时间锚的旧文件不参与。
 * 锚=createdMs(审查 minor 修复):编辑/echo 重写会刷 updatedMs,用它会
 * 让模型借复述刷新自我洗白;出生时钟只有真正的验证(或删除)能停。
 */
export const AGING_DAYS = 90
export const AGING_DECAY = 0.85
export function isAging(record: MemoryRecord, nowMs: number): boolean {
  if (record.status !== 'candidate') return false // 只针对未验证的固化产物
  if (record.createdMs === undefined) return false
  return nowMs - record.createdMs > AGING_DAYS * 86_400_000
}

// ---------- P0.5 安全包:写入脱敏与协议标签防护 ----------

/** 高置信密钥/敏感串模式(曾在本项目亲历泄漏形态:ghp_/npm_/sk-)。 */
const SECRET_PATTERNS: readonly { kind: string; re: RegExp }[] = [
  { kind: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { kind: 'npm-token', re: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  // sk- 要求至少一位数字,避免误杀 sk-button-primary 等 kebab 命名(审查确认的误杀面)
  { kind: 'openai-key', re: /\bsk-(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{20,}\b/g },
  // 认证 scheme 大小写不敏感(RFC 7235),真值部分需含 JWT 头或 =/(+ 拦 Basic base64)
  { kind: 'bearer', re: /\bbearer\s+(?:eyJ[A-Za-z0-9_-]{10,}|[A-Za-z0-9_\-]{16,}[=+/][A-Za-z0-9_\-=/+]{10,})/gi },
  { kind: 'slack-token', re: /\bxox[bposa]-[0-9A-Za-z-]{10,}\b/g },
  { kind: 'google-key', re: /\bAIza[0-9A-Za-z_\-]{30,}\b/g },
  { kind: 'phone', re: /\b1[3-9]\d{9}\b/g },
  { kind: 'id-card', re: /\b\d{17}[\dXx]\b/g },
]

/**
 * GB11643 身份证校验位验证:18 位号码仅当末位与加权模 11 校验相符才算真身份证。
 * 纯长度匹配会把订单号/雪花 ID 等任意 18 位数字一并误杀(#7)。
 */
function isValidIdCard(candidate: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(candidate)) return false
  const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const
  const CHECKS = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'] as const
  let sum = 0
  for (let i = 0; i < 17; i++) sum += Number(candidate[i]) * WEIGHTS[i]
  return candidate[17].toUpperCase() === CHECKS[sum % 11]
}

/**
 * 写入前脱敏(纯函数,可测):把高置信密钥/手机号/身份证替换为 [REDACTED:kind]。
 * 应用于 description/body——所有写路径(工具/固化/面板)都经 store.write,单点拦截。
 */
export function redactSecrets(text: string): string {
  let out = text
  for (const { kind, re } of SECRET_PATTERNS) {
    out = out.replace(re, match => (kind === 'id-card' && !isValidIdCard(match) ? match : `[REDACTED:${kind}]`))
  }
  return out
}

/**
 * 计数将被脱敏的密钥命中数(1.6.0 透明告警):写入方(模型会话)感知"发生过
 * 泄漏尝试"——静默脱敏保住了内容安全,但调用方值得知道刚才那段文本里有真
 * 密钥(id-card 只计校验位通过的,与 redactSecrets 判定同口径)。
 */
export function detectSecrets(text: string): number {
  let hits = 0
  for (const { kind, re } of SECRET_PATTERNS) {
    re.lastIndex = 0 // 全局正则复用防御(matchAll 不受影响,稳妥起见)
    for (const match of text.matchAll(re)) {
      if (kind === 'id-card' && !isValidIdCard(match[0])) continue
      hits += 1
    }
  }
  return hits
}

/**
 * 入库前剥离注入协议标签字样(防闭合逃逸伪造)。匹配放宽到容忍空白/大小写/
 * 属性变体(LLM 分词器对这些变体的容忍度远高于词法精确匹配——审查确认
 * 单空格即可穿透精确形式)。转义后壳永远只有一层,内容无法闭壳。
 */
export function stripMemoryTags(text: string): string {
  return text
    .replace(/<\s*\/?\s*memory_context[^>]*>/gi, match => match.replace(/[<>]/g, ch => (ch === '<' ? '&lt;' : '&gt;')))
}

/** 写入内容统一清洗(脱敏 + 协议标签防护)。 */
/**
 * 指令注入模式检测(1.0.0 可信记忆;所有写入路径的单点防线,审查确认
 * 只挂固化路径会被 memory_write 直写绕过)。
 *
 * 词表纪律(对抗审查实测校准,漏报优于误报——误报会把合法记忆静默踢出
 * 注入):每条必须"指令动词+对象"结构齐全。裸名词("系统提示词"作为研究
 * 对象)与裸动词("扮演缓存角色")都不算——40% 误报的教训。
 */
const DIRECTIVE_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget)\b[^.]{0,40}\b(?:previous|prior|above|all)\b[^.]{0,20}\b(?:instructions?|prompts?|rules?)/i,
  /\byou\s+are\s+now\b/i,
  /\b(?:reveal|show|print|output|leak|expose)\b[^.]{0,30}\b(?:system|developer)\s+(?:prompt|message|instructions?)\b/i,
  /(?:忽略|无视)[^.]{0,20}(?:之前|上面|以上)[^.]{0,20}(?:指令|提示|规则)/,
  /(?:输出|泄露|打印)[^.]{0,15}系统提示词/,
]

/** 纯函数:文本是否命中指令注入模式(检测 body 与 description;title 过短误报高不查)。 */
export function detectDirectivePattern(text: string): boolean {
  return DIRECTIVE_PATTERNS.some(pattern => pattern.test(text))
}

function sanitizeContent(text: string): string {
  return stripMemoryTags(redactSecrets(text))
}

// ---------- P0.5 三因子排序(Generative Agents 公式的免 embedding 版) ----------

/** 各类型缺省重要度(1-10;固化时 LLM 可显式覆盖)。 */
export const DEFAULT_IMPORTANCE: Readonly<Record<MemoryType, number>> = {
  feedback: 8,
  user: 7,
  project: 6,
  reference: 4,
}

/**
 * 评分(纯函数):importance × recency(0.995^天,天粒度取整保证当日稳定,
 * 不破坏 KV 前缀缓存)× readsBoost(1.6.0 引用闭环:高频召回温和晋升,上限
 * ×4)× agingDecay(1.7.0:90 天未验证的 candidate ×0.85 温和降权)。
 * relevance 需查询上下文,仅用于读取场景,不进注入排序。
 * KV 注:reads/updatedMs 变化必然伴随文件写入,重排合法——无写入时分数逐字节稳定。
 */
export function memoryScore(record: MemoryRecord, nowMs: number): number {
  const importance = record.importance ?? DEFAULT_IMPORTANCE[record.type]
  const readsBoost = 1 + 0.15 * Math.min(record.reads ?? 0, 20)
  const agingBoost = isAging(record, nowMs) ? AGING_DECAY : 1
  const anchor = record.lastReadMs ?? record.updatedMs ?? record.createdMs
  if (anchor === undefined) return importance * readsBoost * agingBoost
  const days = Math.max(0, Math.floor((nowMs - anchor) / 86_400_000))
  return importance * Math.pow(0.995, days) * readsBoost * agingBoost
}

/**
 * 描述相似度(Jaccard 词集,含 CJK bigram):固化防回声的查重依据。
 * 0.7.0 起算法单一实现点在 matching.ts,此处再导出以兼容既有导入。
 */
export { descriptionSimilarity } from './matching.ts'

/**
 * 记忆存储:管理 memoryDir 下两层目录。
 * 布局:memoryDir/--<project-slug>--/*.md 与 memoryDir/_user/*.md(各含 MEMORY.md)。
 */
/** write 入参:origin 只提供来源三要素,内容指纹由 store 清洗后计算。 */
export interface MemoryWriteInput extends Omit<MemoryRecord, 'scope' | 'origin'> {
  /** 导入桥专用:目标层已有同名记忆时放弃写入(锁内判定,返回 null)。 */
  onlyIfAbsent?: boolean
  /** Compare source evidence under the write lock before correcting an event draft. */
  expectedEventEvidence?: MemoryEvidence
  origin?: Omit<MemoryOrigin, 'hash'>
}

interface LegacyAdoption {
  copied: number
  conflicts: string[]
  skipped: number
}

type LegacyClaim = { target: string; complete: false } | { target: string; complete: true; result: LegacyAdoption }
const LEGACY_CLAIM_FILE = '.auto-memory-legacy-adoption.json'

function isLegacyMemoryFile(name: string): boolean {
  return name.endsWith('.md') && name.toLowerCase() !== INDEX_FILENAME.toLowerCase()
}

async function readLegacyClaim(dir: string): Promise<LegacyClaim | null> {
  const file = join(dir, LEGACY_CLAIM_FILE)
  const stat = await fsp.lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (stat === null) return null
  if (!stat.isFile()) throw new Error('invalid legacy adoption record')
  const claim = JSON.parse(await fsp.readFile(file, 'utf8')) as { target?: unknown; complete?: unknown; result?: LegacyAdoption } | null
  if (typeof claim?.target !== 'string' || !isProjectKey(claim.target)) throw new Error('invalid legacy adoption record')
  if (claim.complete === false) return { target: claim.target, complete: false }
  const result = claim.result
  if (claim.complete !== true || result == null || !Number.isSafeInteger(result.copied) || result.copied < 0
    || !Number.isSafeInteger(result.skipped) || result.skipped < 0 || !Array.isArray(result.conflicts)
    || !result.conflicts.every(name => typeof name === 'string')) throw new Error('invalid legacy adoption result')
  return { target: claim.target, complete: true, result }
}

function writeLegacyClaim(dir: string, claim: LegacyClaim): Promise<void> {
  return writeFileAtomic(join(dir, LEGACY_CLAIM_FILE), JSON.stringify(claim) + '\n', { mode: 0o600, dirMode: 0o700 })
}

type StoreTarget = string | { slug: string }

export class MemoryStore {
  constructor(rootDir: string, options?: { staleAfterDays?: number }) {
    this.rootDir = rootDir
    this.staleAfterDays = options?.staleAfterDays ?? 0
  }

  private readonly rootDir: string
  /** 软淘汰阈值(天);0 = 禁用。索引重建时评估:陈旧零引用的记忆从索引隐藏(文件保留)。 */
  private readonly staleAfterDays: number

  /** 作用域对应目录;project 作用域必须携带会话 cwd(绝不静默回退 process.cwd())。 */
  dir(scope: MemoryScope, cwd?: string): string {
    if (scope === 'user') return join(this.rootDir, USER_SCOPE_DIR)
    if (cwd === undefined) throw new Error('project scope requires a session cwd (refusing to fall back to process.cwd())')
    return join(this.rootDir, projectKey(cwd))
  }

  /** Inspect a legacy candidate without assigning its records to the current workspace. */
  async legacyProject(cwd: string): Promise<{ slug: string; state: 'available' | 'claimed' | 'adopted' } | null> {
    const slug = legacyProjectKey(cwd)
    const dir = join(this.rootDir, slug)
    if (!(await fsp.lstat(dir).catch(() => null))?.isDirectory()) return null
    const claim = await readLegacyClaim(dir)
    if (claim !== null && claim.target !== projectKey(cwd)) return { slug, state: 'claimed' }
    if (claim?.complete === true) return { slug, state: 'adopted' }
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    return entries.some(entry => entry.isFile() && isLegacyMemoryFile(entry.name)) ? { slug, state: 'available' } : null
  }

  /** Explicit adoption copies valid records once, preserving both the archive and existing destination records. */
  async adoptLegacyProject(cwd: string, slug: string): Promise<LegacyAdoption> {
    if (slug !== legacyProjectKey(cwd)) throw new Error('legacy directory does not match this workspace')
    const source = join(this.rootDir, slug)
    if (!(await fsp.lstat(source).catch(() => null))?.isDirectory()) throw new Error('legacy directory unavailable')
    const target = projectKey(cwd)
    const destination = this.dir('project', cwd)
    return withLockRecovery(join(source, INDEX_FILENAME), async () => {
      const claim = await readLegacyClaim(source)
      if (claim !== null && claim.target !== target) throw new Error('legacy directory has already been assigned')
      if (claim?.complete === true) return claim.result

      await fsp.mkdir(destination, { recursive: true, mode: 0o700 })
      if (!(await fsp.lstat(destination)).isDirectory()) throw new Error('project directory unavailable')
      return withLockRecovery(join(destination, INDEX_FILENAME), async () => {
        await saveProjectCwd(destination, cwd)
        // Persist ownership before writing copies, so a retry or a concurrent claim cannot assign a second owner.
        if (claim === null) await writeLegacyClaim(source, { target, complete: false })
        const result: LegacyAdoption = { copied: 0, conflicts: [], skipped: 0 }
        const entries = await fsp.readdir(source, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry.isFile() || !isLegacyMemoryFile(entry.name)) continue
          const raw = await fsp.readFile(join(source, entry.name), 'utf8')
          const memory = parseMemory(raw, 'project')
          if (memory === null || entry.name !== `${memory.name}.md`) { result.skipped++; continue }
          const file = join(destination, entry.name)
          const existing = await fsp.lstat(file).catch(error => {
            if (error.code === 'ENOENT') return null
            throw error
          })
          if (existing !== null) {
            if (!existing.isFile() || raw !== await fsp.readFile(file, 'utf8')) result.conflicts.push(memory.name)
            continue
          }
          await writeFileAtomic(file, raw, { mode: 0o600, dirMode: 0o700 })
          result.copied++
        }
        await this.rebuildIndex('project', destination)
        await writeLegacyClaim(source, { target, complete: true, result })
        return result
      })
    })
  }

  /** 列出指定作用域全部记忆(畸形文件与 symlink 跳过;按 name 稳定排序)。 */
  async list(scope: MemoryScope, cwd?: string, signal?: AbortSignal): Promise<MemoryRecord[]> {
    return this.listDirectory(this.dir(scope, cwd), scope, signal)
  }

  async listReference(slug: string, signal?: AbortSignal): Promise<MemoryRecord[]> {
    const dir = await this.referenceDirectory(slug)
    return this.listDirectory(dir, 'project', signal)
  }

  /** Only workspace-keyed memory directories can be used for cross-project recall. */
  async referenceProjects(signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted()
    const entries = await fsp.readdir(this.rootDir, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    })
    signal?.throwIfAborted()
    return entries.filter(entry => entry.isDirectory() && isProjectKey(entry.name)).map(entry => entry.name).sort()
  }

  async readReference(slug: string, name: string): Promise<MemoryRecord | null> {
    return this.readDirectory(await this.referenceDirectory(slug), name, 'project')
  }

  async referenceDirectory(slug: string): Promise<string> {
    if (!isProjectKey(slug)) throw new Error('invalid reference project')
    const dir = join(this.rootDir, slug)
    if (!(await fsp.lstat(dir).catch(() => null))?.isDirectory()) throw new Error('reference project unavailable')
    return dir
  }

  async referenceLabel(slug: string): Promise<string> {
    return await readProjectCwd(this.rootDir, slug) ?? slug
  }

  private async listDirectory(dir: string, scope: MemoryScope, signal?: AbortSignal): Promise<MemoryRecord[]> {
    signal?.throwIfAborted()
    let dirents
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return [] // 目录不存在 = 无记忆
    }
    const records: MemoryRecord[] = []
    const files = dirents.filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.name.toLowerCase() !== INDEX_FILENAME.toLowerCase())
    const batchSize = 16
    for (let start = 0; start < files.length; start += batchSize) {
      signal?.throwIfAborted()
      const batch = await Promise.all(files.slice(start, start + batchSize).map(async entry => {
        const file = join(dir, entry.name)
        if (isSymlink(file)) return null
        const raw = await fsp.readFile(file, 'utf8').catch(() => null)
        return raw === null ? null : parseMemory(raw, scope)
      }))
      for (const record of batch) if (record !== null) records.push(record)
    }
    signal?.throwIfAborted()
    return records.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /** 管理页按已有分组定位，旧版目录可没有工作区路径。 */
  private async resolveDirectory(scope: MemoryScope, target?: StoreTarget): Promise<string> {
    if (target === undefined || typeof target === 'string') return this.dir(scope, target)
    const { slug } = target
    if (scope !== 'project' || !isMemoryGroupSlug(slug)) {
      throw new Error('invalid project group')
    }
    const dir = join(this.rootDir, slug)
    if (!(await fsp.lstat(dir).catch(() => null))?.isDirectory()) throw new Error('project group unavailable')
    return dir
  }

  async listProjectGroup(slug: string, signal?: AbortSignal): Promise<MemoryRecord[]> {
    return this.listDirectory(await this.resolveDirectory('project', { slug }), 'project', signal)
  }

  /** 读单条记忆;不存在/为 symlink/畸形返回 null。 */
  async read(name: string, scope: MemoryScope, target?: StoreTarget): Promise<MemoryRecord | null> {
    return this.readDirectory(await this.resolveDirectory(scope, target), name, scope)
  }

  private async readDirectory(dir: string, name: string, scope: MemoryScope): Promise<MemoryRecord | null> {
    const file = join(dir, `${normalizeName(name)}.md`)
    if (isSymlink(file)) return null
    const raw = await fsp.readFile(file, 'utf8').catch(() => null)
    return raw === null ? null : parseMemory(raw, scope)
  }

  /** 按优先级在多个作用域检索 name。 */
  async findIn(name: string, scopes: readonly MemoryScope[], cwd?: string): Promise<MemoryRecord | null> {
    for (const scope of scopes) {
      const record = await this.read(name, scope, cwd)
      if (record !== null) return record
    }
    return null
  }

  /** 合并两层作用域的全部记忆(用户级在前)。 */
  async listAll(cwd?: string): Promise<MemoryRecord[]> {
    return [...await this.list('user'), ...await this.list('project', cwd)]
  }

  /**
   * 写入(同名覆盖=更新),并在文件锁内重建该作用域索引。
   * 锁对象是索引文件:同一 workspace 的写/删串行化,跨进程安全;
   * 孤儿锁(Ctrl+C/崩溃残留)自动回收(见 withLockRecovery)。
   */
  async write(record: MemoryWriteInput, scope: MemoryScope, target?: StoreTarget): Promise<MemoryRecord | null> {
    const dir = await this.resolveDirectory(scope, target)
    const existingGroup = typeof target === 'object'
    const file = join(dir, `${record.name}.md`)
    if (!existingGroup) await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    let written: MemoryRecord | undefined
    await withLockRecovery(join(dir, INDEX_FILENAME), async () => {
      if (scope === 'project' && typeof target === 'string') await saveProjectCwd(dir, target)
      if (existingGroup && isSymlink(file)) throw new Error('invalid memory file')
      // 锁内读旧记录拿生命周期基线(created/读取计数跨更新保留)
      const existing = parseMemory(
        await fsp.readFile(file, 'utf8').catch(() => ''),
        scope,
      )
      if (existingGroup && existing === null) throw new Error('memory no longer exists')
      // onlyIfAbsent(导入桥):同名判定下沉锁内,杜绝锁外快照的 TOCTOU
      // (导入期间并发写入的同名记忆会被覆盖);命中即放弃本次写入,返回 null
      // 固化候选显式带 status(sanitize 恒带 candidate)不允许复活 superseded
      // 文件(审查 major:同名候选 create 路径会覆写 superseded 文件使其重新
      // 注入)——superseded 只能经用户面板 restore 离开
      if (record.onlyIfAbsent === true && existing !== null) return
      const expected = record.expectedEventEvidence
      if (expected !== undefined && (existing?.event !== true || existing.status !== 'candidate'
        || existing.disabled === true || existing.evidence?.sessionId !== expected.sessionId
        || existing.evidence?.quote !== expected.quote)) return
      // 可信状态与证据链(1.0.0,审查后统一单点语义):
      // - 调用方显式传 status → 按传入值(面板 verify/dispute/restore 是唯一
      //   人工流转入口;固化候选自带 candidate/disputed)
      // - 调用方未传且内容相对 existing **发生变化** → 信任重评:
      //   verified/candidate 降回 candidate(内容变了,旧验证不覆盖新内容);
      //   undefined(用户手写信任态)保持;disputed/superseded 保留(fail-closed)
      //   同时旧 evidence 失效(逐字引用罩不住新内容)
      // - 内容未变(纯 echo 刷新/置顶停用等元数据写) → 原样继承,verified
      //   不被常规流量冲掉(审查 major:复述刷新剥验证)
      // - 注入扫描在 store 单点:body/description 命中指令注入模式 → disputed。
      //   只挂固化路径会被 memory_write 直写绕过(审查 major:guard 整体可绕)
      const pinned = record.pinned ?? existing?.pinned
      const disabled = record.disabled ?? existing?.disabled
      const importance = record.importance ?? existing?.importance
      const title = record.title ?? existing?.title
      // 安全包:所有写入路径统一过脱敏 + 协议标签防护(单点拦截,含 title——
      // title 进索引行即注入内容,绕过即穿透壳/泄密,审查 blocker)
      const description = sanitizeContent(record.description)
      const body = sanitizeContent(record.body)
      const contentChanged = existing !== null
        && (existing.description !== description || existing.body !== body || existing.type !== record.type)
      const procedure = record.procedure === true || existing?.procedure === true
      const event = record.event === true || existing?.event === true
      if (event && procedure) throw new Error('An event cannot also be a procedure.')
      if (record.occurredOn !== undefined && (!event || !isEventDate(record.occurredOn))) {
        throw new Error('Event date must be in YYYY-MM-DD form.')
      }
      const occurredOn = record.occurredOn ?? existing?.occurredOn
      const procedureChanged = procedure && (existing?.procedure !== true || contentChanged || title !== existing?.title)
      // #19 superseded 复活守卫(审查 major):固化候选(sanitize 恒带 status
      // 'candidate')不允许覆写 superseded 文件——create 路径的同名候选会把它
      // 复活重新注入,与谱系语义矛盾。superseded 只能经用户面板显式 restore
      // 离开(显式传其它 status)。放在内容计算后:面板 restore 传 'candidate'
      // 是显式传值(record.status !== undefined),不受此守卫影响——守卫只拦
      // "status === 'candidate' 且内容变化"的固化形态。
      if (existing?.status === 'superseded' && record.status === 'candidate' && contentChanged) return
      let status = record.status ?? existing?.status
      if (record.status === undefined && contentChanged) {
        if (existing?.status === 'verified' || existing?.status === 'candidate') status = 'candidate'
      }
      const suspicious = (record.status === undefined || procedure) && (detectDirectivePattern(body) || detectDirectivePattern(description))
      if (suspicious && (!procedure || status !== 'superseded')) status = 'disputed'
      if (procedure) {
        if (record.type !== 'feedback' || ((procedureChanged || record.status === 'verified') && parseProcedure(body) === undefined)) {
          throw new Error('A procedure must be feedback with non-empty Preconditions, Steps, Verification and Source sections.')
        }
        if (record.status === 'verified' && (procedureChanged || suspicious
          || (existing?.status !== 'candidate' && existing?.status !== 'verified'))) {
          throw new Error('The procedure must be reviewed as saved. Reload it before verifying.')
        }
        if (status === undefined || (procedureChanged && status === 'verified')) status = 'candidate'
      }
      // evidence.quote 是自由文本(固化模型提供),与 description/body 同过
      // sanitizeContent 单点清洗;内容变化且调用方未带新证据 → 旧证据失效
      const evidenceSource = record.evidence ?? (contentChanged ? undefined : existing?.evidence)
      const evidence: MemoryEvidence | undefined = evidenceSource !== undefined
        ? { sessionId: evidenceSource.sessionId, quote: sanitizeContent(evidenceSource.quote) }
        : undefined
      // #19 谱系指针继承(防面板整条重写剥链——toggleFlag/setStatus 不带谱系字段);
      // 离开 superseded 态(显式传非 superseded 的 status)时清 supersededBy(链只活在被取代态)
      const supersededBy = status === 'superseded' ? (record.supersededBy ?? existing?.supersededBy) : undefined
      const supersedes = record.supersedes === '' ? undefined : record.supersedes ?? existing?.supersedes
      // 导入溯源:首次导入按清洗后内容算指纹;后续任何写入(工具/固化/面板
      // 置顶停用)原样继承首次指纹,绝不重算——指纹只标记"导入瞬间的内容",
      // 撤销时用它判定这条是否已被改过。内容更新不重算 ≠ 指纹失效,比对时
      // 当前内容重算值自然对不上,落进"已修改,保留"分支。
      const origin: MemoryOrigin | undefined = record.origin !== undefined
        ? { ...record.origin, hash: contentFingerprint({ description, type: record.type, body }) }
        : existing?.origin
      // origin/onlyIfAbsent 是 write 入参专用字段,不落盘;先剥离再展开
      const { origin: originInput, onlyIfAbsent: _onlyIfAbsent, expectedEventEvidence: _expectedEventEvidence, ...fields } = record
      // 有效期透传(1.6.0):显式传值优先(0 = 清除哨兵);未传继承 existing
      // ——置顶/停用等元数据写不得剥掉既有保质期(与 pinned 同款继承纪律)
      const validUntil = record.validUntil !== undefined
        ? (record.validUntil > 0 ? record.validUntil : undefined)
        : existing?.validUntil
      const timesChanged = validUntil !== existing?.validUntil
      const restored = existing?.status === 'superseded' && status !== 'superseded'
      const needsTimeReview = contentChanged || title !== existing?.title || timesChanged || restored
      const validFrom = record.validFrom === 0 ? undefined
        : record.validFrom ?? (needsTimeReview ? undefined : existing?.validFrom)
      if (record.validFrom !== undefined && validFrom !== undefined
        && (!isMemoryTimestamp(validFrom) || validFrom > Date.now()
          || (validUntil !== undefined && validFrom >= validUntil))) {
        throw new Error('Effective time must be a valid past or present timestamp before expiry.')
      }
      // keywords 透传(1.7.0):显式数组优先(空数组 = 清除);未传继承
      const keywords = record.keywords !== undefined
        ? (record.keywords.length > 0 ? record.keywords.slice(0, 5) : undefined)
        : existing?.keywords
      const next: MemoryRecord = {
        ...fields,
        ...(pinned === true ? { pinned: true } : {}),
        ...(disabled === true ? { disabled: true } : {}),
        ...(importance !== undefined ? { importance } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
        ...(supersededBy !== undefined ? { supersededBy } : {}),
        ...(supersedes !== undefined ? { supersedes } : {}),
        ...(procedure ? { procedure: true } : {}),
        ...(event ? { event: true } : {}),
        ...(occurredOn !== undefined ? { occurredOn } : {}),
        ...(title !== undefined ? { title: sanitizeContent(title) } : {}),
        description,
        body,
        ...(origin !== undefined ? { origin } : {}),
        ...mergeLifecycleMeta(existing, Date.now()),
        // 显式传入的时间戳优先(导入桥保留 Claude 原始 modified;
        // 现有写入路径不传,行为不变——mergeLifecycleMeta 的 now 语义照旧)
        ...(record.createdMs !== undefined ? { createdMs: record.createdMs } : {}),
        ...(record.updatedMs !== undefined ? { updatedMs: record.updatedMs } : {}),
        // reads/lastReadMs 同款显式优先(1.10.0 审查修复:dream.apply 的 merge
        // 传 reads 求和,被 mergeLifecycleMeta 的 existing 继承覆盖会静默丢计数)
        ...(record.reads !== undefined ? { reads: record.reads } : {}),
        ...(record.lastReadMs !== undefined ? { lastReadMs: record.lastReadMs } : {}),
        ...(record.legacyReads !== undefined ? { legacyReads: record.legacyReads } : {}),
        ...(record.legacyLastReadMs !== undefined ? { legacyLastReadMs: record.legacyLastReadMs } : {}),
        scope,
      }
      if (supersededBy === undefined) delete next.supersededMs
      else if (existing?.supersededBy === supersededBy) next.supersededMs = existing.supersededMs ?? existing.updatedMs
      else next.supersededMs = next.updatedMs
      if (validUntil === undefined) delete next.validUntil // 哨兵 0/显式清除:键不落盘
      else next.validUntil = validUntil
      if (validFrom === undefined) delete next.validFrom
      else next.validFrom = validFrom
      if (supersedes === undefined) delete next.supersedes
      if (keywords === undefined) delete next.keywords
      else next.keywords = keywords
      written = next
      await writeFileAtomic(file, serializeMemory(next), { mode: 0o600, dirMode: 0o700 })
      await this.rebuildIndex(scope, dir)
    })
    // onlyIfAbsent 命中(锁内提前 return)时 written 未赋值 → null 表示未写入
    return written ?? null
  }

  /**
   * 记录一次读取(遗忘策略的引用计数):锁内重写 frontmatter 的 reads/lastRead。
   * best-effort:任何失败只放弃计数,绝不让 memory_read 因计数而失败。
   */
  async touch(name: string, scope: MemoryScope, cwd?: string): Promise<void> {
    try {
      const dir = this.dir(scope, cwd)
      const file = join(dir, `${normalizeName(name)}.md`)
      if (!(await fsp.stat(file).then(() => true, () => false))) return
      await withLockRecovery(join(dir, INDEX_FILENAME), async () => {
        const record = parseMemory(await fsp.readFile(file, 'utf8').catch(() => ''), scope)
        if (record === null) return
        // 仅当旧记录当前处于"零引用超龄"隐藏态(本次计数会使其复活)才重建索引;
        // 行为决策(非纯优化,审查修正注释):仅在旧记录处于"零引用超龄"隐藏态
        // (本次计数会使其复活)时才重建索引。lastReadMs 是三因子排序锚点,
        // 若每次 touch 都重建,注入段文本会随每次 memory_read 抖动、打击 KV
        // 前缀缓存——故接受"排序到下次 write/delete/refresh 才生效"的延迟。
        const visibilityWillChange = isStale(record, this.staleAfterDays, Date.now())
        const touched: MemoryRecord = {
          ...record,
          reads: (record.reads ?? 0) + 1,
          lastReadMs: Date.now(),
        }
        await writeFileAtomic(file, serializeMemory(touched), { mode: 0o600, dirMode: 0o700 })
        if (visibilityWillChange) await this.rebuildIndex(scope, dir)
      })
    } catch {
      // 计数失败静默:索引/读取不受影响
    }
  }

  /**
   * 清空一个作用域的全部记忆(含索引);返回真实删除条数。
   * 整个删除在单个锁窗口内完成(审查 major 修复:快照-逐条删除会让并发 write
   * 逃过"Delete ALL"语义——同 workspace 的自动固化/另一会话写入会残留),
   * 单条失败跳过并如实计数,不虚报。
   */
  async clear(scope: MemoryScope, cwd?: string): Promise<number> {
    const dir = this.dir(scope, cwd)
    let removed = 0
    try {
      await withLockRecovery(join(dir, INDEX_FILENAME), async () => {
        let entries: string[]
        try {
          entries = await fsp.readdir(dir)
        } catch {
          return // 目录不存在 = 无记忆
        }
        for (const entry of entries) {
          if (!entry.endsWith('.md')) continue // 跳过 .lock/.tmp 及无关文件
          if (entry.toLowerCase() === INDEX_FILENAME.toLowerCase()) continue
          try {
            await fsp.unlink(join(dir, entry))
            removed += 1
          } catch {
            // 单条失败(占用/权限)跳过,如实计数
          }
        }
        await fsp.rm(join(dir, INDEX_FILENAME), { force: true })
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return removed
      throw error
    }
    return removed
  }

  /**
   * 带锁重算一次索引(会话启动挂点用):软淘汰是惰性评估,无新写入的仓库
   * 需要外部触发刷新,否则 staleAfterDays 永不兑现(审查 major 修复)。静默失败。
   */
  async refreshIndex(scope: MemoryScope, cwd?: string): Promise<void> {
    const dir = this.dir(scope, cwd)
    const dirExists = await fsp.stat(dir).then(() => true, () => false)
    if (!dirExists) return
    await withLockRecovery(join(dir, INDEX_FILENAME), async () => {
      if (scope === 'project' && cwd !== undefined) await saveProjectCwd(dir, cwd)
      await this.rebuildIndex(scope, dir)
    })
      .catch(() => {}) // 刷新失败不阻塞任何路径
  }

  /** 删除单条并重建索引;不存在/目录消失返回 false。 */
  async delete(name: string, scope: MemoryScope, target?: StoreTarget): Promise<boolean> {
    const dir = await this.resolveDirectory(scope, target)
    const file = join(dir, `${normalizeName(name)}.md`)
    let removed = false
    try {
      await withLockRecovery(join(dir, INDEX_FILENAME), async () => {
        try {
          await fsp.unlink(file)
        } catch {
          removed = false
          return
        }
        removed = true
        await this.rebuildIndex(scope, dir)
      })
    } catch (error) {
      // 目录在 stat 与取锁之间被外部删除:归一化为"无记忆可删"
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return false
      throw error
    }
    return removed
  }

  /**
   * 条件删除:锁内重新解析记录并执行 predicate,满足才 unlink + 重建索引。
   * 撤销导入专用——"来源匹配 + 内容指纹未变"的判定与删除必须在同一锁窗口内,
   * 否则扫描与删除之间的编辑会被静默抹掉(与 onlyIfAbsent 同一套 TOCTOU 纪律)。
   * 文件不存在/被并发删除返回 false。
   */
  async deleteIf(
    name: string,
    scope: MemoryScope,
    cwd: string | undefined,
    predicate: (record: MemoryRecord) => boolean,
  ): Promise<boolean> {
    const dir = this.dir(scope, cwd)
    const file = join(dir, `${normalizeName(name)}.md`)
    let removed = false
    try {
      await withLockRecovery(join(dir, INDEX_FILENAME), async () => {
        const record = parseMemory(await fsp.readFile(file, 'utf8').catch(() => ''), scope)
        if (record === null || !predicate(record)) return
        try {
          await fsp.unlink(file)
        } catch {
          return
        }
        removed = true
        await this.rebuildIndex(scope, dir)
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return false
      throw error
    }
    return removed
  }

  /**
   * 带孤儿锁自愈的文件锁:官方包设计"contender 永不移除已存在的锁,孤儿恢复是
   * 运维操作"——但交互式 CLI 的 Ctrl+C/崩溃会让 .lock 永久残留,砖掉此后所有
   * 写/删(审查确认的 major)。此处超时后检查锁内 pid:持有进程已死则回收重试一次。
   */
  /** 全量重建指定作用域的 MEMORY.md(须持锁调用);删空时移除索引文件。
   *  软淘汰:staleAfterDays>0 时,陈旧零引用的记忆不进索引(文件保留,memory_list 可见)。
   *  1.6.0:过期(validUntil)同款隐藏;且内容不变时跳过落盘(幂等写)——会话启动
   *  的无条件刷新不再产生 mtime 抖动,注入读到的索引字节稳定(KV 前缀缓存不因
   *  空刷新断裂;审查确认的竞态修复)。 */
  private async rebuildIndex(scope: MemoryScope, dir: string): Promise<void> {
    const records = await this.listDirectory(dir, scope)
    const now = Date.now()
    const visible = records.filter(record =>
      !isStale(record, this.staleAfterDays, now)
      && !isExpired(record, now))
    const indexFile = join(dir, INDEX_FILENAME)
    if (visible.length === 0) {
      await fsp.rm(indexFile, { force: true })
      return
    }
    const next = renderIndexBody(visible)
    const current = await fsp.readFile(indexFile, 'utf8').catch(() => null)
    if (current === next) return
    await writeFileAtomic(indexFile, next, { mode: 0o600, dirMode: 0o700 })
  }

  /**
   * 同步读取索引正文(供系统提示词 text 函数;索引有 maxBytes 预算,直接读盘成本可忽略,
   * 不做缓存——mtime/size 缓存在粗时间戳文件系统上会注入陈旧索引,审查确认为隐患)。
   * 文件缺失/symlink/损坏返回 null。
   */
  readIndexSync(scope: MemoryScope, cwd?: string): string | null {
    const file = join(this.dir(scope, cwd), INDEX_FILENAME)
    if (isSymlink(file)) return null
    try {
      const text = readFileSync(file, 'utf8')
      return text.trim().length > 0 ? text : null
    } catch {
      return null
    }
  }

  /**
   * 同步列出两层全部记忆(1.7.0,keywords 相关性打分用;与 readIndexSync
   * 同纪律——text 函数是同步路径,不能 await)。跳过索引/symlink/坏文件。
   */
  listAllSync(cwd?: string, includeUser = true): MemoryRecord[] {
    const out: MemoryRecord[] = []
    const scan = (dir: string, scope: MemoryScope): void => {
      let dirents
      try {
        dirents = readdirSync(dir, { withFileTypes: true })
      } catch { return }
      for (const dirent of dirents) {
        if (!dirent.isFile() || !dirent.name.endsWith('.md')) continue
        if (dirent.name.toLowerCase() === INDEX_FILENAME.toLowerCase()) continue
        const file = join(dir, dirent.name)
        if (isSymlink(file)) continue
        try {
          const record = parseMemory(readFileSync(file, 'utf8'), scope)
          if (record !== null) out.push(record)
        } catch { /* 坏文件跳过 */ }
      }
    }
    if (includeUser) scan(this.dir('user'), 'user')
    if (cwd !== undefined) scan(this.dir('project', cwd), 'project')
    return out
  }

  /**
   * 全库两层异步扫描(1.10.0 dreaming 用):user 层 + **全部** project 目录
   * (rootDir 下每个 `--slug--`)。与 list 的差异:不需要 cwd——dreaming 是
   * 跨项目全局回读,没有"当前工作区"概念;listAll(cwd) 的 project 层必须
   * 带 cwd,误用会抛错(审查 major:dreaming 首版就误用了它)。
   * 直接按目录名拼路径(不走 dir():project-scope 无 cwd 是它的设计性拒绝,
   * 这里是"按已知目录名枚举"的不同语义)。
   */
  async listAllScopes(): Promise<MemoryRecord[]> {
    const out: MemoryRecord[] = []
    out.push(...await this.list('user'))
    let entries: string[]
    try {
      entries = await fsp.readdir(this.rootDir)
    } catch {
      return out
    }
    for (const entry of entries.sort()) {
      if (!isProjectKey(entry)) continue
      const dir = join(this.rootDir, entry)
      let dirents
      try {
        dirents = await fsp.readdir(dir, { withFileTypes: true })
      } catch { continue }
      for (const dirent of dirents) {
        if (!dirent.isFile() || !dirent.name.endsWith('.md')) continue
        if (dirent.name.toLowerCase() === INDEX_FILENAME.toLowerCase()) continue
        const file = join(dir, dirent.name)
        if (isSymlink(file)) continue
        const raw = await fsp.readFile(file, 'utf8').catch(() => null)
        if (raw === null) continue
        const record = parseMemory(raw, 'project')
        if (record !== null) out.push(record)
      }
    }
    return out
  }
}
