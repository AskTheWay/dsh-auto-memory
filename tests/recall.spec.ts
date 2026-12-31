import { promises as fsp } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { searchRecall } from '../src/recall.ts'
import { rankRecall } from '../src/recall-ranking.ts'
import { appendSearchExposure, readSearchExposure } from '../src/audit.ts'
import { legacyProjectKey, MemoryStore, projectKey } from '../src/store.ts'
import { registerMemoryTools } from '../src/tools.ts'
import type { MemoryRecord } from '../src/types.ts'

function record(name: string, body: string, fields: Partial<MemoryRecord> = {}): MemoryRecord {
  return { name, body, type: 'project', scope: 'project', description: '里程碑与操作记录', ...fields }
}

describe('按需召回摘要', () => {
  it.each([
    ['where is the rollback entry', 'where we started. ' + 'old notes '.repeat(35) + 'The rollback entry is scripts/rollback.ps1.'],
    ['回滚脚本放在哪里', '旧的发布记录。'.repeat(36) + '回滚脚本放在 scripts/rollback.ps1。'],
  ])('问题 %s 的摘录保留正文命中处', (query, body) => {
    const [match] = searchRecall([record('release-note', body)], query, 0)
    expect(match?.excerpt).toContain('scripts/rollback.ps1')
    expect(match?.excerpt).toMatch(/^…/)
    expect(match?.excerpt.length).toBeLessThanOrEqual(120)
  })

  it('保留跨层同名结果、相同条目的相同相对分数和八条上限', () => {
    const records = [
      record('shared', 'rollback entry'), record('shared', 'rollback entry', { scope: 'user' }),
      ...Array.from({ length: 9 }, (_, i) => record(`note-${i}`, 'rollback')),
      record('other', 'use compose'),
    ]
    const matches = searchRecall(records, 'rollback entry', 0)
    expect(matches).toHaveLength(8)
    expect(matches.slice(0, 2).map(match => [match.name, match.scope])).toEqual([
      ['shared', 'project'], ['shared', 'user'],
    ])
    expect(matches[0]?.score).toBe(matches[1]?.score)
    expect(matches.every(match => match.score > 0 && match.score <= 1)).toBe(true)
  })

  it('正文为空时返回摘要，纯元数据命中时仍给有界正文预览', () => {
    const matches = searchRecall([
      record('a', '  ', { description: 'rollback uses traces' }),
      record('b', 'old notes '.repeat(40), { keywords: ['rollback'] }),
    ], 'rollback', 0)
    const excerpts = new Map(matches.map(match => [match.name, match.excerpt]))
    expect(excerpts.get('a')).toBe('rollback uses traces')
    expect(excerpts.get('b')).toMatch(/^old notes.*…$/)
    expect(excerpts.get('b')!.length).toBeLessThanOrEqual(120)
  })

  it('混排查询中的英文标识和中文词各自可命中', () => {
    const [match] = searchRecall([record('connection', 'WebSocket 断线后重连。')], 'WebSocket断线重连', 0)
    expect(match?.name).toBe('connection')
  })

  it('回滚证据排在碰巧包含常用词的日报前', () => {
    const [match] = searchRecall([
      record('a-report', '发布排期在哪看？脚本仅生成日报。'),
      record('z-release', '发布前备份数据库，回滚用 deploy/rollback.sh 脚本。'),
    ], '发布回滚脚本在哪', 0)
    expect(match?.name).toBe('z-release')
  })

  it('完整路径与版本优先于包含相同分词的错序标识符', () => {
    const records = [
      record('a-other', 'ops/scripts/rollback.ps1 works with v0.2.3-rc.2.'),
      record('z-target', 'old deployment notes '.repeat(80) + 'Use scripts/ops/rollback.ps1 with v0.2.2-rc.3.'),
    ]
    const [path] = searchRecall(records, 'scripts\\ops\\rollback.ps1', 0)
    expect(path?.name).toBe('z-target')
    expect(path?.excerpt).toContain('scripts/ops/rollback.ps1')
    expect(searchRecall(records, 'v0.2.2-rc.3', 0)[0]?.name).toBe('z-target')
  })

  it('关键词中的中文术语按完整短语定位正文，不重复计算内部二元组', () => {
    const records = [
      record('a-separate', '租户配置记录，批量轮换缓存，使用连接池。'),
      record('z-rotation', '租户配置记录，批量轮换缓存。'.repeat(30) + '租户连接池轮换脚本位于 ops/rotate-pool.ps1。', { keywords: ['租户连接池轮换'] }),
    ]
    const query = '租户连接池轮换'
    const [first] = searchRecall(records, query, 0)
    expect(first?.name).toBe('z-rotation')
    expect(first?.excerpt).toContain('ops/rotate-pool.ps1')
    const { excerptTokens } = rankRecall(records, query)
    const tokens = [...excerptTokens(query)]
    expect(tokens).toEqual(expect.arrayContaining([expect.objectContaining({ term: query, kind: 'phrase' })]))
    expect(tokens.some(token => token.kind === 'bigram')).toBe(false)
  })

  it('用同义短语找回零词面重叠的证据，保留发布与数据库迁移的区别', () => {
    const records = [
      record('a-migration', '数据库迁移失败时需要回滚。'),
      record('z-release', '上线与归档的一般记录。'.repeat(25) + '发布回滚时执行 scripts/restore-release.sh。'),
    ]
    const [match] = searchRecall(records, '发布切回上一版', 0)
    expect(match?.name).toBe('z-release')
    expect(match?.excerpt).toContain('scripts/restore-release.sh')
    expect(searchRecall([record('release', '生产故障时执行回滚。')], '切回上一版', 0)[0]?.name).toBe('release')
  })

  it('中英别名遵循英文词边界，分开的关键词不会拼成完整短语', () => {
    const pool = record('pg-runbook', '连接池耗尽时将超时设为 30 秒。')
    expect(searchRecall([pool], 'connection pool', 0)[0]?.name).toBe('pg-runbook')
    expect(searchRecall([pool], 'reconnection pool', 0)).toEqual([])
    const separate = record('separate', '', { keywords: ['tenant', 'rotation'] })
    const phrase = record('phrase', '', { keywords: ['tenant rotation'] })
    expect(searchRecall([separate, phrase], 'tenant rotation', 0)[0]?.name).toBe('phrase')
  })
})

it('实际注册的搜索、读取和链接都将状态传给模型，同时维持工作区隔离', async () => {
  const root = await fsp.mkdtemp(join(tmpdir(), 'dsh-recall-'))
  const cwd = join(root, 'current')
  const ctx = new Context()
  const store = new MemoryStore(root)
  const touches = vi.spyOn(store, 'touch')
  try {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: 16_384 })
    const evidence = { sessionId: 'original-release', quote: 'Original decision: defer rollback.\nCheck logs first.' }
    await store.write(record('release', 'rollback is pending [[old-release]]', { status: 'disputed', disabled: true, evidence }), 'project', cwd)
    await store.write(record('old-release', 'rollback plan 1', { status: 'superseded', validUntil: 1 }), 'project', cwd)
    await store.write(record('other-workspace', 'rollback plan 2'), 'project', join(root, 'other'))

    async function call(name: string, args: { name: string } | { query: string; currentOnly?: boolean }) {
      const tool = ctx.tools.get(name)!
      const exec = { agent: { session: { header: { cwd } } } } as Parameters<typeof tool.execute>[1]
      const value = await tool.execute(args, exec) as Parameters<typeof tool.output.render>[1]
      const text = tool.output.render(args, value).map(block => block.type === 'text' ? block.text : '').join('\n')
      return { value, text }
    }

    const search = await call('memory_search', { query: 'rollback' })
    expect(search.value).toMatchObject({ matches: [
      { name: 'old-release', status: 'superseded', expired: true },
      { name: 'release', status: 'disputed', disabled: true },
    ] })
    expect(search.text).toContain('SUPERSEDED (historical)')
    expect(search.text).toContain('EXPIRED (historical')
    expect(search.text).toContain('DISPUTED (confirm before relying on it)')
    expect(search.text).not.toContain(evidence.sessionId)
    expect(touches).not.toHaveBeenCalled()

    await store.write(record('disputed-release', 'rollback plan', { status: 'disputed' }), 'project', cwd)
    await store.write(record('superseded-release', 'rollback plan', { status: 'superseded' }), 'project', cwd)
    await store.write(record('expired-release', 'rollback plan', { validUntil: 1 }), 'project', cwd)
    await store.write(record('disabled-release', 'rollback plan', { disabled: true }), 'project', cwd)
    await store.write(record('candidate-release', 'rollback plan', { status: 'candidate' }), 'project', cwd)
    const current = await call('memory_search', { query: 'rollback', currentOnly: true })
    expect(current.value).toEqual(expect.objectContaining({
      matches: [expect.objectContaining({ name: 'candidate-release', status: 'candidate' })],
    }))
    expect(current.text).toContain('CANDIDATE (unverified)')

    const read = await call('memory_read', { name: 'release' })
    expect(read.value).toMatchObject({ status: 'disputed', disabled: true, evidence, linked: [
      { name: 'old-release', status: 'superseded', expired: true },
    ] })
    expect(read.text.indexOf('DISPUTED')).toBeLessThan(read.text.indexOf('rollback is pending'))
    expect(read.text).toContain('Saved source excerpt (session "original-release"):\n> Original decision: defer rollback.\n> Check logs first.')
    expect(read.value).not.toHaveProperty('sourceContext')
    const readTool = ctx.tools.get('memory_read')!
    const exec = { agent: { session: { header: { cwd } } } } as Parameters<typeof readTool.execute>[1]
    await expect(readTool.execute({ name: 'release', includeSourceContext: true }, exec)).resolves.toMatchObject({
      evidence, sourceContext: { state: 'unavailable' },
    })
    expect(read.text).toContain('- old-release [SUPERSEDED (historical) | EXPIRED')
    expect((await call('memory_read', { name: 'old-release' })).value).not.toHaveProperty('evidence')
  } finally {
    await Promise.allSettled(touches.mock.results.map(result => result.value))
    await ctx.fiber.dispose()
    await fsp.rm(root, { recursive: true, force: true })
  }
})

it('直接跨项目召回，正文和历史沿来源项目解析，普通搜索和写入沿用本地作用域', async () => {
  const root = await fsp.mkdtemp(join(tmpdir(), 'dsh-recall-reference-'))
  const a = join(root, 'project-a')
  const b = join(root, 'project-b')
  const ctx = new Context()
  const store = new MemoryStore(root)
  const projects = vi.spyOn(store, 'referenceProjects')
  const pending: Array<Promise<void>> = []
  const touches = vi.spyOn(store, 'touch')
  try {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: 16_384 }, {
      sessionMode: session => session?.id === 'restricted' ? 'workspace' : 'default',
      onSearch: event => {
        const write = appendSearchExposure(root, event)
        pending.push(write)
        return write
      },
    })
    const previousStart = Date.UTC(2024, 3, 1, 1)
    const previousExpiry = Date.UTC(2024, 3, 3, 1)
    const replacementStart = Date.UTC(2024, 3, 4, 1)
    const previousEvidence = { sessionId: 'source-original', quote: 'Use the old guide.' }
    await store.write(record('guide', 'migration-token [[details]]', { status: 'verified', supersedes: 'obsolete-guide', validFrom: replacementStart,
      evidence: { sessionId: 'source-revision', quote: 'Use the updated guide.' } }), 'project', a)
    await store.write(record('obsolete-guide', 'old worktree instructions', { status: 'superseded',
      supersededBy: 'guide', validFrom: previousStart, validUntil: previousExpiry, evidence: previousEvidence }), 'project', a)
    await store.write(record('details', 'source details', { description: 'reference details' }), 'project', a)
    await store.write(record('guide', 'receiving workspace notes', { validFrom: replacementStart }), 'project', b)
    await store.write(record('details', 'receiving details', { description: 'wrong workspace' }), 'project', b)
    await store.write(record('obsolete-guide', 'also present in the receiving workspace'), 'project', b)
    const search = ctx.tools.get('memory_search')!
    const read = ctx.tools.get('memory_read')!
    const execution = (id: string, cwd = b) => ({ agent: { session: { id, header: { cwd } } } }) as Parameters<typeof search.execute>[1]
    const args = { query: 'migration-token', scope: 'cross_project' }
    const local = await search.execute({ query: 'migration-token' }, execution('owner'))
    expect(local).toEqual({ matches: [], query: args.query })
    expect(projects).not.toHaveBeenCalled()
    expect(store.readIndexSync('project', b)).not.toContain('migration-token')
    const match = await search.execute(args, execution('owner'))
    expect(match).toMatchObject({ matches: [{ name: 'guide', status: 'verified', scope: 'cross_project', project: projectKey(a), projectLabel: a }] })
    await expect(search.execute({ ...args, project: 'project-a' }, execution('another-session'))).resolves.toEqual(match)
    const selected = { scope: 'cross_project', project: projectKey(a) }
    await expect(read.execute({ name: 'guide', scope: 'cross_project' }, execution('owner'))).rejects.toThrow('project ID')
    const detail = await read.execute({ name: 'guide', ...selected, includeSourceContext: true }, execution('owner'))
    expect(detail).toMatchObject({ project: projectKey(a), referenceProject: a, body: 'migration-token [[details]]',
      sourceContext: { state: 'outside-workspace' }, linked: [{ description: 'reference details' }] })
    expect(detail).not.toHaveProperty('history')
    const historyArgs = { name: 'obsolete-guide', ...selected, includeHistory: true }
    const withHistory = await read.execute(historyArgs, execution('owner')) as Parameters<typeof read.output.render>[1]
    expect(withHistory).toMatchObject({ history: { latest: 'guide', issues: [], versions: [
      { name: 'obsolete-guide', status: 'superseded', expired: true, validFromMs: previousStart, validUntilMs: previousExpiry },
      { name: 'guide', status: 'verified', validFromMs: replacementStart, sourceSession: 'source-revision' },
    ] } })
    expect(read.output.render(historyArgs, withHistory)).toEqual([
      expect.objectContaining({ text: expect.stringContaining('guide [VERIFIED] (latest linked version)') }),
    ])
    const asOf = { name: 'guide', ...selected, at: '2024-04-02T09:00+08:00' }
    const old = await read.execute(asOf, execution('owner')) as Parameters<typeof read.output.render>[1]
    expect(old).toMatchObject({ name: 'obsolete-guide', body: 'old worktree instructions', evidence: previousEvidence, status: 'superseded',
      linked: [], asOf: { at: '2024-04-02T01:00:00.000Z', validFromMs: previousStart, validUntilMs: previousExpiry },
    })
    expect(old).not.toHaveProperty('expired')
    const archived = await store.read('obsolete-guide', 'project', a)
    const date = new Date(archived!.updatedMs!).toISOString().slice(0, 10)
    expect(read.output.render(asOf, old)).toEqual([
      expect.objectContaining({ text: expect.stringContaining(`SUPERSEDED by "guide" on ${date}`) }),
    ])
    await expect(read.execute({ ...asOf, scope: 'project' }, execution('owner'))).rejects.toThrow('requires scope cross_project')
    await expect(read.execute({ name: 'guide', scope: 'project', at: '2024-04-02T09:00+08:00' }, execution('owner'))).rejects.toThrow('No saved version')
    await expect(read.execute({ name: 'guide', scope: 'project', at: '2024-04-04T09:00+08:00' }, execution('owner')))
      .resolves.toMatchObject({ body: 'receiving workspace notes', linked: [], asOf: { validFromMs: replacementStart } })
    await expect(read.execute({ ...asOf, at: '2024-04-03T09:00+08:00' }, execution('owner'))).rejects.toThrow('No saved version')
    await expect(read.execute({ ...asOf, at: '2024-04-02T09:00' }, execution('owner'))).rejects.toThrow('timezone offset')
    expect(touches).not.toHaveBeenCalled()
    await Promise.all(pending)
    expect((await readSearchExposure(root, b)).rows).toEqual([{ name: 'guide', scope: 'project', slug: projectKey(a), shown: 2 }])
    expect((await readSearchExposure(root, a)).rows).toEqual([])
    expect((await store.read('guide', 'project', a))?.reads).toBeUndefined()
    expect((await store.read('guide', 'project', b))?.body).toBe('receiving workspace notes')
    await expect(search.execute(args, execution('restricted'))).rejects.toThrow('Only this workspace')
    await expect(read.execute({ name: 'guide', ...selected }, execution('restricted'))).rejects.toThrow('Only this workspace')
    await expect(read.execute({ name: 'guide', ...selected }, execution('owner', a))).rejects.toThrow('Source project not found')
    await expect(ctx.tools.get('memory_delete')!.execute({ name: 'guide', scope: 'cross_project' }, execution('owner'))).rejects.toThrow(/"scope".*project.*user/)
    await expect(ctx.tools.get('memory_write')!.execute({ name: 'guide', description: 'overwrite', type: 'project', body: 'overwrite', scope: 'cross_project' }, execution('owner'))).rejects.toThrow(/"scope".*project.*user/)
    expect((await store.read('guide', 'project', a))?.body).toBe('migration-token [[details]]')
    await read.execute({ name: 'guide', scope: 'project' }, execution('owner'))
    await expect(read.execute({ name: 'obsolete-guide', scope: 'project', includeHistory: true }, execution('owner')))
      .resolves.toMatchObject({ history: { versions: [{ name: 'obsolete-guide' }], issues: [] } })
    await Promise.allSettled(touches.mock.results.map(result => result.value))
    expect((await store.read('guide', 'project', b))?.reads).toBe(1)
  } finally {
    await Promise.allSettled([...pending, ...touches.mock.results.map(result => result.value)])
    await ctx.fiber.dispose()
    await fsp.rm(root, { recursive: true, force: true })
  }
})

it('跨项目结果限制条数，优先已验证的同等相关项，并区分重名项目和记忆', async () => {
  const root = await fsp.mkdtemp(join(tmpdir(), 'dsh-cross-project-'))
  const store = new MemoryStore(root)
  const ctx = new Context()
  const cwd = join(root, 'current')
  const one = join(root, 'one', 'toolkit')
  const two = join(root, 'two', 'toolkit')
  const oldKey = legacyProjectKey(join(root, 'old'))
  const marker = 'orbit-rollback-dry-run'
  try {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: 16_384 })
    await store.write(record('same-name', marker + ' alpha', { status: 'verified' }), 'project', one)
    await store.write(record('same-name', marker + ' bravo', { status: 'candidate' }), 'project', two)
    await store.write(record('old-note', marker, { status: 'superseded' }), 'project', two)
    await store.write(record('disabled-note', marker, { disabled: true }), 'project', two)
    await store.write(record('disputed-note', marker, { status: 'disputed' }), 'project', two)
    await store.write(record('expired-note', marker, { validUntil: 1 }), 'project', two)
    await store.write(record('user-only', marker), 'user')
    await fsp.mkdir(join(root, oldKey))
    const search = ctx.tools.get('memory_search')!
    const read = ctx.tools.get('memory_read')!
    const exec = { agent: { session: { id: 'consumer', header: { cwd } } } } as Parameters<typeof search.execute>[1]
    const args = { scope: 'cross_project', query: marker }
    await expect(search.execute({ ...args, project: 'toolkit' }, exec)).rejects.toThrow('More than one project')
    await expect(search.execute({ ...args, project: oldKey }, exec)).rejects.toThrow('Source project not found')
    expect(await search.execute(args, exec)).toMatchObject({ matches: [
      { name: 'same-name', project: projectKey(one), status: 'verified' },
      { name: 'same-name', project: projectKey(two), status: 'candidate' },
    ] })
    await expect(read.execute({ scope: 'cross_project', project: two, name: 'same-name' }, exec)).resolves.toMatchObject({ body: marker + ' bravo' })
    const historical = await search.execute({ ...args, currentOnly: false, project: two }, exec)
    expect(historical).toMatchObject({ matches: expect.arrayContaining([expect.objectContaining({ status: 'superseded' })]) })
    for (let i = 0; i < 6; i++) await store.write(record(`more-${i}`, marker), 'project', one)
    expect(await search.execute(args, exec)).toMatchObject({ matches: new Array<unknown>(5).fill(expect.objectContaining({ scope: 'cross_project' })) })
  } finally {
    await ctx.fiber.dispose()
    await fsp.rm(root, { recursive: true, force: true })
  }
})
