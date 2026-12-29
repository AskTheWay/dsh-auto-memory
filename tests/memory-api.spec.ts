/**
 * 宿主 Web API 测试(0.10.0):不启服务器,用假 Connection 收集路由处理器,
 * 直接以 Request 调用。覆盖 import.claude.scan 的逐条状态返回、apply 的
 * "导入 + 撤销"一次往返、严格入参校验与 nothing to import 分支。
 * 外部世界断言原则:撤销后读真实落盘文件确认已删除。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { Session, SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { MemoryStore, legacyProjectKey, projectKey, serializeMemory } from '../src/store.ts'
import { registerMemoryApi } from '../src/memory-api.ts'
import { appendAudit } from '../src/audit.ts'
import { libraryFingerprint, PROPOSALS_FILENAME, type ProposalsFile } from '../src/dream.ts'
import { SessionMemoryModes } from '../src/session-memory.ts'
import type { ConsolidationHandle } from '../src/consolidate.ts'

const BASE = '/api/auto-memory'
const CWD = 'D:\\api-proj'
const SLUG = 'D--api-proj'

const CLAUDE_MEMORY = `---
name: sample-memory
description: 样例记忆
metadata:
  node_type: memory
  type: project
  modified: 2026-09-01T00:00:00.000Z
---

# 标题

正文事实。
`

interface RegisteredRoute {
  path: string
  fetch: (request: Request) => Promise<Response>
}

let base: string
let home: string
let store: MemoryStore
let routes: Map<string, RegisteredRoute['fetch']>

function mount(homeDir: string, staleAfterDays = 0,
  live: ReadonlyMap<string, { header: { cwd?: string } }> = new Map(), modes?: SessionMemoryModes,
  consolidation?: ConsolidationHandle): void {
  routes = new Map()
  const connection = {
    fetch: {
      register: (route: RegisteredRoute): void => { routes.set(route.path, route.fetch) },
    },
  }
  // 只需 connection 服务的假 Context:registerMemoryApi 只调用 ctx.get('connection')
  const ctx = { get: (name: string) => name === 'connection' ? connection : name === 'sessions' || name === 'agents' ? live : undefined } as unknown as Context
  registerMemoryApi(ctx, store, join(base, 'memory-root'), { maxBytes: 4096, homeDir, staleAfterDays }, { maxBytes: 4096 }, modes, undefined, consolidation)
}

async function seedClaude(): Promise<void> {
  const projectDir = join(home, '.claude', 'projects', SLUG)
  const memoryDir = join(projectDir, 'memory')
  await fsp.mkdir(memoryDir, { recursive: true })
  await fsp.writeFile(join(memoryDir, 'alpha.md'), CLAUDE_MEMORY, 'utf8')
  await fsp.writeFile(join(projectDir, 's.jsonl'), JSON.stringify({ cwd: CWD }), 'utf8')
}

function post(path: string, payload: unknown): Promise<Response> {
  const handler = routes.get(`${BASE}/${path}`)
  if (handler === undefined) throw new Error(`route not registered: ${path}`)
  return handler(new Request(`http://local${BASE}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }))
}

beforeEach(async () => {
  base = await fsp.mkdtemp(join(tmpdir(), 'dsh-memory-api-'))
  home = join(base, 'home')
  store = new MemoryStore(join(base, 'memory-root'))
})

afterEach(async () => {
  await fsp.rm(base, { recursive: true, force: true })
})

it('管理页按项目编号对所有项目和旧版记录读写，保护其他同名记录', async () => {
  mount(home)
  const other = join(base, 'other')
  const record = { name: 'same', type: 'feedback', description: 'entry', body: 'original' } as const
  await store.write(record, 'project', CWD)
  await store.write(record, 'user')
  await store.write({ ...record, body: 'needle' }, 'project', other)
  const legacy = legacyProjectKey(CWD)
  const root = join(base, 'memory-root')
  await fsp.mkdir(join(root, legacy))
  await fsp.copyFile(join(store.dir('project', other), 'same.md'), join(root, legacy, 'same.md'))
  const projects = [projectKey(other), legacy]
  const search = await post('library.search', { query: 'needle', user: false, projects })
  expect((await search.json()).hits.map((hit: { slug: string }) => hit.slug).sort()).toEqual([...projects].sort())
  for (const slug of projects) {
    const target = { scope: 'project', slug, name: record.name }
    const read = () => routes.get(`${BASE}/memory.read`)!(new Request(`http://local${BASE}/memory.read?${new URLSearchParams(target)}`))
    expect((await (await read()).json()).body).toBe('needle')
    expect((await post('memory.write', { ...record, ...target, body: 'edited', pinned: true })).status).toBe(200)
    expect(await (await read()).json()).toMatchObject({ body: 'edited', pinned: true })
    expect(await fsp.readFile(join(root, slug, 'MEMORY.md'), 'utf8')).toContain('same')
    expect((await post('memory.delete', target)).status).toBe(200)
    expect((await read()).status).toBe(404)
    expect((await post('memory.write', { ...target, ...record })).ok).toBe(false)
  }
  expect((await store.read('same', 'project', CWD))?.body).toBe('original')
  expect((await store.read('same', 'user'))?.body).toBe('original')
})

it('管理页拒绝含糊的项目、未知目录和越界目标', async () => {
  mount(home)
  const record = { name: 'same', type: 'project', description: 'entry', body: 'original' } as const
  await store.write(record, 'project', CWD)
  for (const target of [
    { scope: 'project', slug: projectKey(CWD), cwd: CWD },
    { scope: 'user', slug: projectKey(CWD) },
    { scope: 'project', slug: '--missing--' },
    { scope: 'project', slug: `--bad--/../${projectKey(CWD)}` },
    { scope: 'project', slug: '_user' },
  ]) {
    expect((await post('memory.write', { ...record, ...target })).status).toBe(400)
    expect((await post('memory.delete', { name: record.name, ...target })).status).toBe(400)
  }
  expect((await store.read('same', 'project', CWD))?.body).toBe('original')
})

it('会话模式仅可在第一次运行前保存', async () => {
  const cwd = join(base, 'work')
  const id = 'blank-session' as SessionId
  const session = Session.create(id, [], { id, cwd, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false })
  const live = new Map([[id, session]])
  const modes = new SessionMemoryModes(join(base, 'memory-root'), key => live.get(key))
  mount(home, 0, live, modes)
  const query = `?sessionId=${id}`
  const route = routes.get(`${BASE}/session.memory-mode`)!
  const read = () => route(new Request(`http://local${BASE}/session.memory-mode${query}`))
  const write = (mode: string) => route(new Request(`http://local${BASE}/session.memory-mode${query}`,
    { method: 'POST', body: JSON.stringify({ mode }) }))
  expect(await (await read()).json()).toEqual({ mode: 'default', editable: true })
  expect((await write('unsafe')).status).toBe(400)
  expect(await (await write('workspace')).json()).toEqual({ mode: 'workspace', editable: true })
  modes.markStarted(session)
  expect(await (await read()).json()).toEqual({ mode: 'workspace', editable: false })
  expect((await write('off')).status).toBe(409)
  live.delete(id)
  expect((await read()).status).toBe(404)
})

it.each(['x', '汉', '🙂'])('面板保存保留正文尾部，拒绝覆盖超长正文 (%s)', async unit => {
  mount(home)
  const content = unit.repeat(1996 / unit.length) + 'TAIL'
  const payload = { name: 'length-boundary', type: 'project', scope: 'project', cwd: CWD, description: 'Length boundary', body: content }
  expect((await post('memory.write', payload)).status).toBe(200)
  const rejection = await post('memory.write', { ...payload, body: content + '!' })
  expect(rejection.status).toBe(413)
  expect(await rejection.json()).toMatchObject({ code: 'memory-body-too-long', length: 2001, limit: 2000 })
  expect(await store.read(payload.name, 'project', CWD)).toMatchObject({ body: content })
})

it('正文上限设置实时生效且独立于注入预算', async () => {
  mount(home)
  const body = '记'.repeat(4496) + 'TAIL'
  const entry = { name: 'digest', type: 'project', scope: 'project', cwd: CWD, description: 'Digest', body }
  expect((await post('memory.write', entry)).status).toBe(413)
  expect((await post('config.set', { maxBodyChars: 4500 })).status).toBe(200)
  expect((await post('memory.write', entry)).status).toBe(200)
  const config = await routes.get(`${BASE}/config.get`)!(new Request(`http://local${BASE}/config.get`))
  expect(await config.json()).toMatchObject({ effective: { maxBodyChars: 4500, maxBytes: 4096 } })
  expect((await post('config.set', { maxBodyChars: 16001 })).status).toBe(400)
  const oversized = await post('memory.write', { ...entry, body: body + '!' })
  expect(oversized.status).toBe(413)
  expect(await oversized.json()).toMatchObject({ length: 4501, limit: 4500 })
  expect((await post('config.set', { maxBodyChars: null })).status).toBe(200)
  expect((await post('memory.write', entry)).status).toBe(413)
  expect(await store.read(entry.name, 'project', CWD)).toMatchObject({ body })
})

it('手动提炼 API 只使用指定的活动会话，回传该次提炼的结果', async () => {
  const session = { id: 'live', header: { cwd: CWD } }
  mount(home, 0, new Map([['live', session]]), undefined, {
    extractNow: async agent => {
      expect(agent).toBe(session)
      return { run: { kind: 'consolidation', ts: 1, sessionId: 'live', cwd: CWD, outcome: 'completed', candidates: 1, written: 1, trigger: 'manual' } }
    },
  } as ConsolidationHandle)
  expect((await post('consolidation.run', { sessionId: 3 })).status).toBe(400)
  expect((await post('consolidation.run', { sessionId: 'unknown' })).status).toBe(404)
  const response = await post('consolidation.run', { sessionId: 'live' })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ run: { sessionId: 'live', trigger: 'manual', written: 1 } })
})

it('合并正文超长时，不覆盖保留条目，也不将其他条目标为已替换', async () => {
  mount(home)
  const first = { name: 'first-fact', description: 'First fact', type: 'project' as const, body: '甲'.repeat(1000) }
  const second = { name: 'second-fact', description: 'Second fact', type: 'project' as const, body: '乙'.repeat(1000) }
  await store.write(first, 'project', CWD)
  await store.write(second, 'project', CWD)
  const file = { generatedAt: Date.now(), fingerprint: libraryFingerprint(await store.listAllScopes()),
    proposals: [{ id: 'merge-facts', kind: 'merge', targets: [first.name, second.name], summary: 'Merged facts', reason: 'Related facts' }],
  } satisfies ProposalsFile
  const path = join(base, 'memory-root', PROPOSALS_FILENAME)
  await fsp.writeFile(path, JSON.stringify(file))
  const rejection = await post('dream.apply', { id: 'merge-facts', cwd: CWD })
  expect(rejection.status).toBe(413)
  expect(await rejection.json()).toMatchObject({ code: 'memory-body-too-long' })
  expect(await store.read(first.name, 'project', CWD)).toMatchObject({ body: first.body })
  const retained = await store.read(second.name, 'project', CWD)
  expect(retained?.body).toBe(second.body)
  expect(retained?.status).not.toBe('superseded')
  expect(JSON.parse(await fsp.readFile(path, 'utf8'))).toEqual(file)
})

it('保存明确的生效时间并随面板返回，编辑内容、续期与恢复会使时间待重新确认', async () => {
  mount(home)
  const payload = { name: 'release-setting', type: 'project', scope: 'project', cwd: CWD, description: 'Deploy setting', body: '30 seconds' }
  const from = Date.UTC(2024, 3, 1, 7)
  const end = Date.UTC(2024, 4, 1, 7)
  const save = (fields: Record<string, unknown>) => post('memory.write', { ...payload, ...fields })
  const read = () => store.read(payload.name, 'project', CWD)
  expect((await save({ validFromMs: from, validUntilMs: end })).status).toBe(200)
  const groups = routes.get(`${BASE}/groups.list`)!
  const list = await groups(new Request(`http://local${BASE}/groups.list?${new URLSearchParams({ cwd: CWD })}`))
  expect(await list.json()).toMatchObject({ effectiveTimeEditing: true, groups: expect.arrayContaining([expect.objectContaining({ slug: projectKey(CWD),
    memories: [expect.objectContaining({ name: payload.name, validFromMs: from, validUntilMs: end })],
  })]) })
  expect((await save({ pinned: true })).status).toBe(200)
  expect((await read())?.validFrom).toBe(from)
  for (const invalid of ['2024-04-01', null, -1, end, Date.now() + 86_400_000]) {
    expect((await save({ validFromMs: invalid })).status).toBe(400)
    expect((await read())?.validFrom).toBe(from)
  }
  expect((await save({ body: '45 seconds' })).status).toBe(200)
  expect((await read())?.validFrom).toBeUndefined()
  expect((await save({ body: '45 seconds', validFromMs: from })).status).toBe(200)
  expect((await save({ body: '45 seconds', validUntilMs: end + 86_400_000 })).status).toBe(200)
  expect((await read())?.validFrom).toBeUndefined()
  expect((await save({ validFromMs: from })).status).toBe(200)
  expect((await save({ validFromMs: 0 })).status).toBe(200)
  expect((await read())?.validFrom).toBeUndefined()

  await store.write({ ...payload, type: 'project', validFrom: from, status: 'superseded',
    supersedes: 'older-setting', supersededBy: 'later-setting' }, 'project', CWD)
  expect((await save({ status: 'candidate', supersedes: '' })).status).toBe(200)
  expect(await read()).toMatchObject({ status: 'candidate' })
  expect((await read())?.validFrom).toBeUndefined()
  expect((await read())?.supersedes).toBeUndefined()
  expect((await read())?.supersededBy).toBeUndefined()
})

it('Web 全文检索返回有界正文和别名摘录，按请求作用域隔离且不计 Agent 读取', async () => {
  mount(home)
  const row = { name: 'shared', type: 'project' as const, description: '回顾记录' }
  await store.write({ ...row, body: '历次发布日志。'.repeat(40) + ' 正式回滚脚本位于 scripts/rollback.ps1。' }, 'project', CWD)
  await store.write({ ...row, body: '另一项目的回滚脚本' }, 'project', '/other')
  await store.write({ ...row, body: '本地操作偏好', keywords: ['回滚文档'] }, 'user')

  const result = await post('library.search', { query: '回滚', user: true, cwd: CWD })
  expect(result.status).toBe(200)
  const content = await result.json()
  expect(content.hits).toEqual([
    { name: 'shared', scope: 'user', slug: '_user', field: 'keywords', excerpt: '回滚文档' },
    { name: 'shared', scope: 'project', slug: projectKey(CWD), field: 'body', excerpt: expect.stringContaining('scripts/rollback.ps1') },
  ])
  expect(content.hits[1].excerpt.length).toBeLessThanOrEqual(120)
  expect((await store.read('shared', 'project', CWD))?.reads ?? 0).toBe(0)
  const userOnly = await post('library.search', { query: '回滚', user: true })
  expect((await userOnly.json()).hits).toHaveLength(1)
  const projectOnly = await post('library.search', { query: 'rollback.ps', user: false, cwd: CWD })
  expect((await projectOnly.json()).hits).toEqual([expect.objectContaining({ scope: 'project' })])
  expect((await post('library.search', { query: ' ', user: true })).status).toBe(400)
  expect((await post('library.search', { query: 'x'.repeat(257), user: true })).status).toBe(400)
})

it('按工作区返回注入历史及该工作区最近的固化结果', async () => {
  mount(home)
  const memoryRoot = join(base, 'memory-root')
  await appendAudit(memoryRoot, { ts: 1, sessionId: 'a', cwd: CWD, injected: ['shared'], truncated: [], bytes: 100,
    projectSlug: projectKey(CWD), items: [{ scope: 'project', name: 'shared', included: true }], frozen: true, budget: 16_384 })
  await appendAudit(memoryRoot, { ts: 2, sessionId: 'b', cwd: '/other', injected: ['shared'], truncated: [], bytes: 90 })
  const filters = { minImportance: 7, belowImportance: 2, chitchat: 0, invalid: 0 }
  await appendAudit(memoryRoot, { kind: 'consolidation', ts: 3, cwd: CWD, sessionId: 'a', outcome: 'completed', candidates: 3, written: 1, filters })
  await appendAudit(memoryRoot, { kind: 'consolidation', ts: 4, cwd: '/other', sessionId: 'b', outcome: 'truncated', candidates: 0, written: 0 })
  const response = await routes.get(`${BASE}/audit.stats`)!(new Request(`http://local${BASE}/audit.stats?${new URLSearchParams({ cwd: CWD })}`))
  expect(await response.json()).toMatchObject({
    injections: 1, projectSlug: projectKey(CWD), workspaces: [CWD, '/other'].sort(),
    scopedMemories: [{ name: 'shared', scope: 'project', slug: projectKey(CWD), injectedCount: 1, truncatedCount: 0 }],
    timeline: [{ sessionId: 'a', budget: 16_384, frozen: true }],
    consolidation: { sessionId: 'a', outcome: 'completed', candidates: 3, written: 1, filters },
  })
})

it('旧库归属需要确认并只能认领一次，复制时保留原件和当前同名记录', async () => {
  const flat = 'D:/workspace/repo-docs'
  const nested = 'D:/workspace/repo/docs'
  const slug = legacyProjectKey(flat)
  const legacy = join(base, 'memory-root', slug)
  const legacyRecord = { scope: 'project' as const, type: 'project' as const, status: 'verified' as const,
    description: 'original note', body: 'legacy-only proof', evidence: { sessionId: 'origin', quote: 'old evidence' } }
  await fsp.mkdir(legacy, { recursive: true })
  const original = serializeMemory({ ...legacyRecord, name: 'original' })
  await fsp.writeFile(join(legacy, 'original.md'), original)
  await fsp.writeFile(join(legacy, 'existing.md'), serializeMemory({ ...legacyRecord, name: 'existing' }))
  await fsp.writeFile(join(legacy, 'damaged.md'), 'invalid')
  await fsp.writeFile(join(legacy, 'MEMORY.md'), '- [original](original.md) — old index')
  await store.write({ name: 'existing', description: 'new note', type: 'project', body: 'preserve this' }, 'project', flat)
  mount(home)
  const groups = routes.get(`${BASE}/groups.list`)!
  const list = async (cwd: string) => (await groups(new Request(`http://local${BASE}/groups.list?${new URLSearchParams({ cwd })}`))).json()
  expect(await list(flat)).toMatchObject({ legacyProject: { slug, state: 'available' }, groups: expect.arrayContaining([expect.objectContaining({ slug, legacy: true })]) })
  expect((await store.listAllScopes()).map(row => row.name)).toEqual(['existing'])
  expect(store.readIndexSync('project', nested)).toBeNull()
  expect((await post('project.legacy.adopt', { cwd: flat, slug })).status).toBe(400)
  expect((await post('project.legacy.adopt', { cwd: flat, slug: '../elsewhere', confirmed: true })).status).toBe(409)
  expect(await store.read('original', 'project', flat)).toBeNull()

  const first = await post('project.legacy.adopt', { cwd: flat, slug, confirmed: true })
  expect(first.status).toBe(200)
  const receipt = await first.json()
  expect(receipt).toEqual({ copied: 1, conflicts: ['existing'], skipped: 1 })
  expect((await store.read('existing', 'project', flat))?.body).toBe('preserve this')
  expect(await store.read('original', 'project', flat)).toMatchObject(legacyRecord)
  expect(await fsp.readFile(join(legacy, 'original.md'), 'utf8')).toBe(original)
  expect(store.readIndexSync('project', flat)).toContain('original note')
  expect((await (await post('library.search', { query: 'legacy-only', user: false, cwd: nested })).json()).hits).toEqual([])
  expect(await list(nested)).toMatchObject({ legacyProject: { slug, state: 'claimed' } })
  expect((await post('project.legacy.adopt', { cwd: nested, slug, confirmed: true })).status).toBe(409)
  expect(await (await post('project.legacy.adopt', { cwd: flat, slug, confirmed: true })).json()).toEqual(receipt)
})

it('两个工作区同时确认同一个旧目录时只有一方取得记录', async () => {
  const paths = ['/work/repo-docs', '/work/repo/docs']
  const slug = legacyProjectKey(paths[0]!)
  const legacy = join(base, 'memory-root', slug)
  await fsp.mkdir(legacy, { recursive: true })
  await fsp.writeFile(join(legacy, 'record.md'), serializeMemory({ name: 'record', type: 'project', description: 'legacy', body: 'original' }))
  mount(home)
  const replies = await Promise.all(paths.map(cwd => post('project.legacy.adopt', { cwd, slug, confirmed: true })))
  expect(replies.map(response => response.status).sort()).toEqual([200, 409])
  const records = await Promise.all(paths.map(cwd => store.read('record', 'project', cwd)))
  expect(records.filter(Boolean)).toHaveLength(1)
  expect(records[replies.findIndex(response => response.ok)]?.body).toBe('original')
})

it('记忆详情数据区分文件存在与当前磁盘索引存在', async () => {
  mount(home)
  const row = { type: 'project' as const, description: '临时记录', body: 'test' }
  await store.write({ ...row, name: 'included' }, 'project', CWD)
  await store.write({ ...row, name: 'expired', validUntil: 1 }, 'project', CWD)
  const response = await routes.get(`${BASE}/groups.list`)!(new Request(`http://local${BASE}/groups.list?${new URLSearchParams({ cwd: CWD })}`))
  const content = await response.json()
  expect(content.groups.find((group: { current?: boolean }) => group.current)?.memories).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'included', indexed: true }), expect.objectContaining({ name: 'expired', indexed: false }),
  ]))
})

describe('import.claude.scan / apply(0.10.0)', () => {
  it('scan 返回逐条文件名/记忆名/摘要/状态;初始 pending', async () => {
    await seedClaude()
    mount(home)
    const handler = routes.get(`${BASE}/import.claude.scan`)
    expect(handler).toBeDefined()
    const response = await handler!(new Request(`http://local${BASE}/import.claude.scan`))
    expect(response.status).toBe(200)
    const body = await response.json() as {
      found: boolean
      totalImportable: number
      projects: Array<{ slug: string; files: Array<Record<string, unknown>> }>
    }
    expect(body.found).toBe(true)
    expect(body.totalImportable).toBe(1)
    expect(body.projects[0]?.slug).toBe(SLUG)
    expect(body.projects[0]?.files[0]).toMatchObject({
      file: 'alpha.md', name: 'sample-memory', description: '样例记忆', type: 'project', state: 'pending',
    })
  })

  it('apply:一次往返导入选中条目;再 apply 取消勾选 → 撤销删除;状态随之变化', async () => {
    await seedClaude()
    mount(home)

    const imported = await post('import.claude.apply', {
      items: [{ slug: SLUG, file: 'alpha.md' }], revoke: [], allToUser: false,
    })
    expect(imported.status).toBe(200)
    const importResult = await imported.json() as { imported: number; revoked: number }
    expect(importResult.imported).toBe(1)
    expect(importResult.revoked).toBe(0)

    // 落盘:项目层目录 + origin 溯源
    const target = join(join(base, 'memory-root'), projectKey(CWD), 'sample-memory.md')
    const raw = await fsp.readFile(target, 'utf8')
    expect(raw).toContain('file: alpha.md')

    // 重新扫描:状态 imported
    const scanHandler = routes.get(`${BASE}/import.claude.scan`)!
    const rescanned = await (await scanHandler(new Request(`http://local${BASE}/import.claude.scan`))).json() as {
      projects: Array<{ files: Array<{ state: string }> }>
    }
    expect(rescanned.projects[0]?.files[0]?.state).toBe('imported')

    // 取消勾选(revoke)后删除记忆文件
    const revoked = await post('import.claude.apply', {
      items: [], revoke: [{ slug: SLUG, file: 'alpha.md' }], allToUser: false,
    })
    const revokeResult = await revoked.json() as { revoked: number; imported: number }
    expect(revokeResult.revoked).toBe(1)
    expect(revokeResult.imported).toBe(0)
    expect(await store.read('sample-memory', 'project', CWD)).toBeNull()
    await expect(fsp.access(target)).rejects.toThrow()
  })

  it('apply 严格校验 items/revoke 形状:畸形目标 400(fail-closed,不降级成全量)', async () => {
    await seedClaude()
    mount(home)
    for (const payload of [
      { items: [{}], revoke: [], allToUser: false },
      { items: [], revoke: [{ slug: SLUG }], allToUser: false },
      { items: 'all', revoke: [], allToUser: false },
      { items: [], revoke: [null], allToUser: false },
    ]) {
      expect((await post('import.claude.apply', payload)).status).toBe(400)
    }
    // 未产生任何记忆
    expect(await store.list('project', CWD)).toHaveLength(0)
  })

  it('无 Claude Code 记忆 → apply 400 nothing to import', async () => {
    mount(join(base, 'no-claude-home'))
    const response = await post('import.claude.apply', { items: [], revoke: [], allToUser: false })
    expect(response.status).toBe(400)
    expect((await response.json() as { error: string }).error).toBe('nothing to import')
  })
})

describe('groups.list 显示逻辑(0.10.0)', () => {
  it('记忆按注入顺序返回(pinned → 三因子分 → name),并给出净预算 budgetBytes', async () => {
    await store.write({ name: 'z-low', description: '低分', type: 'reference', body: 'x', importance: 1 }, 'user')
    await store.write({ name: 'a-high', description: '高分', type: 'user', body: 'x', importance: 10 }, 'user')
    await store.write({ name: 'm-pinned', description: '置顶', type: 'feedback', body: 'x', importance: 1, pinned: true }, 'user')
    mount(home)
    const handler = routes.get(`${BASE}/groups.list`)
    expect(handler).toBeDefined()
    const body = await (await handler!(new Request(`http://local${BASE}/groups.list`))).json() as {
      groups: Array<{ memories: Array<{ name: string, stale: boolean }> }>
      maxBytes: number
      budgetBytes: number
    }
    expect(body.maxBytes).toBe(4096)
    // 净预算必须小于整段预算(扣掉写入指导+协议壳),且不能是负数
    expect(body.budgetBytes).toBeGreaterThan(0)
    expect(body.budgetBytes).toBeLessThan(body.maxBytes)
    // 面板顺序 = renderIndexBody 的顺序,而不是字母序
    expect(body.groups[0]?.memories.map(memory => memory.name)).toEqual(['m-pinned', 'a-high', 'z-low'])
    expect(body.groups[0]?.memories.every(memory => memory.stale === false)).toBe(true)
  })

  it('陈旧零引用记忆仍可见但标 stale(与"生效"区分)', async () => {
    await store.write({ name: 'ancient', description: '旧', type: 'user', body: 'x' }, 'user')
    const file = join(join(base, 'memory-root'), '_user', 'ancient.md')
    const raw = await fsp.readFile(file, 'utf8')
    const ancient = Date.now() - 100 * 86_400_000
    await fsp.writeFile(file, raw.replace(/^updated: \d+$/m, `updated: ${ancient}`), 'utf8')
    mount(home, 30)
    const handler = routes.get(`${BASE}/groups.list`)!
    const body = await (await handler(new Request(`http://local${BASE}/groups.list`))).json() as {
      groups: Array<{ memories: Array<{ name: string, stale: boolean }> }>
    }
    expect(body.groups.find(group => group.memories.some(memory => memory.name === 'ancient')))
      .toBeDefined()
    expect(body.groups.flatMap(group => group.memories).find(memory => memory.name === 'ancient')?.stale).toBe(true)
  })
})

it('事件元数据经 Web 列表回传，区分日期未知和普通事实', async () => {
  mount(home)
  const baseRecord = { type: 'project' as const, body: 'Source body', description: 'Example record' }
  await store.write({ ...baseRecord, name: 'march-event', event: true, occurredOn: '2026-03-05' }, 'project', CWD)
  await store.write({ ...baseRecord, name: 'undated-event', event: true }, 'project', CWD)
  await store.write({ ...baseRecord, name: 'regular-note' }, 'project', CWD)
  const route = routes.get(`${BASE}/groups.list`)!
  const response = await route(new Request(`http://local${BASE}/groups.list?${new URLSearchParams({ cwd: CWD })}`))
  expect(response.ok).toBe(true)
  const { groups } = await response.json()
  const memories = groups.find((group: { slug: string }) => group.slug === projectKey(CWD)).memories
  expect(memories.find((memory: { name: string }) => memory.name === 'march-event')).toMatchObject({ event: true, occurredOn: '2026-03-05' })
  expect(memories.find((memory: { name: string }) => memory.name === 'undated-event')).toMatchObject({ event: true })
  expect(memories.find((memory: { name: string }) => memory.name === 'undated-event')).not.toHaveProperty('occurredOn')
  expect(memories.find((memory: { name: string }) => memory.name === 'regular-note')).not.toHaveProperty('event')
})
