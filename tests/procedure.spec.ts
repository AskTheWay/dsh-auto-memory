import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { sanitizeCandidate } from '../src/consolidate.ts'
import { trustedForExport } from '../src/export-agents.ts'
import { registerMemoryApi } from '../src/memory-api.ts'
import { parseProcedure } from '../src/procedure.ts'
import { MemoryStore } from '../src/store.ts'
import { registerMemoryTools } from '../src/tools.ts'

const steps = `## Preconditions
Use the isolated development profile.

## Steps
1. Rebuild the memory plugin.
2. Restart the test host.

## Verification
The authenticated memory endpoint returned the new schema.

## Source
Local acceptance run recorded the route check.`
const name = 'dev-profile-acceptance'
const draft = { name, type: 'feedback', description: 'Repeatable acceptance for a DSH development profile', scope: 'project', body: steps }

it('requires four complete sections and an exact transcript excerpt for automatic drafts', () => {
  expect(parseProcedure(steps)).toEqual({
    preconditions: 'Use the isolated development profile.',
    steps: '1. Rebuild the memory plugin.\n2. Restart the test host.',
    verification: 'The authenticated memory endpoint returned the new schema.',
    source: 'Local acceptance run recorded the route check.',
  })
  expect(parseProcedure('## 前置条件\r\n临时环境\r\n## 步骤\r\n构建\r\n## 验证\r\n返回成功\r\n## 来源\r\n本地验收记录')).toBeDefined()
  expect(parseProcedure(steps.replace('## Source', '## Steps'))).toBeUndefined()
  expect(parseProcedure(steps.replace('Local acceptance run recorded the route check.', '-'))).toBeUndefined()
  const quote = 'Confirmed: the authenticated memory endpoint returned the new schema.'
  const input = { ...draft, procedure: true, evidence: quote }
  expect(sanitizeCandidate(input, true, { sessionId: 'fixture', transcript: 'USER: ' + quote }))
    .toMatchObject({ status: 'candidate', procedure: true, evidence: { sessionId: 'fixture', quote } })
  expect(sanitizeCandidate(input, true, { sessionId: 'fixture', transcript: 'USER: ' + quote.slice(0, 43) + 'not confirmed' })).toBeNull()
  expect(sanitizeCandidate({ ...input, type: 'reference' }, true, { sessionId: 'fixture', transcript: quote })).toBeNull()
})

it('approves the exact reviewed text through Web and gates every Agent recall path', async () => {
  const temp = await fs.realpath(tmpdir())
  const root = await fs.mkdtemp(join(temp, 'dsh-procedure-'))
  const workspace = join(root, 'workspace')
  const store = new MemoryStore(root)
  const ctx = new Context()
  const touch = vi.spyOn(store, 'touch')
  try {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: 16_384 })
    const routes = new Map<string, (request: Request) => Promise<Response>>()
    const hosted = { get: (service: string) => service === 'connection'
      ? { fetch: { register(route: { path: string; fetch: (request: Request) => Promise<Response> }) { routes.set(route.path, route.fetch) } } }
      : undefined } as unknown as Context
    registerMemoryApi(hosted, store, root, { maxBytes: 16_384, homeDir: root }, {})
    const call = (toolName: string, args: unknown) => {
      const tool = ctx.tools.get(toolName)!
      const execution = { agent: { session: { header: { cwd: workspace } } } } as Parameters<typeof tool.execute>[1]
      return tool.execute(args, execution)
    }
    const approve = (body: string) => routes.get('/api/auto-memory/memory.write')!(new Request('http://local/api/auto-memory/memory.write', {
      method: 'POST', body: JSON.stringify({ ...draft, cwd: workspace, body, status: 'verified' }),
    }))
    const stored = () => store.read(name, 'project', workspace)
    const search = (procedureOnly = false) => call('memory_search', { query: 'acceptance profile', procedureOnly })

    await expect(call('memory_write', { ...draft, procedure: true, body: 'Incomplete draft' })).rejects.toThrow('Preconditions')
    await expect(store.write({ ...draft, type: 'feedback', procedure: true, status: 'verified' }, 'project', workspace))
      .rejects.toThrow('reviewed as saved')
    expect(await stored()).toBeNull()
    await expect(call('memory_write', { ...draft, procedure: true })).resolves.toMatchObject({ procedurePendingReview: true })
    expect(await stored()).toMatchObject({ procedure: true, status: 'candidate' })
    const boxes = await routes.get('/api/auto-memory/groups.list')!(new Request('http://local/api/auto-memory/groups.list'))
    expect(await boxes.json()).toMatchObject({ groups: expect.arrayContaining([
      expect.objectContaining({ memories: [expect.objectContaining({ name, status: 'candidate', procedure: true, indexed: false })] }),
    ]) })
    await expect(search()).resolves.toMatchObject({ matches: [] })
    await expect(search(true)).resolves.toMatchObject({ matches: [] })
    await expect(call('memory_list', {})).resolves.toMatchObject({ memories: [] })
    await expect(call('memory_read', { name })).rejects.toThrow('not available for reuse')
    expect(store.readIndexSync('project', workspace)).toBeNull()
    expect(trustedForExport((await store.list('project', workspace)))).toEqual([])

    const changed = steps.replace('Restart the test host.', 'Restart the isolated test host and confirm its PID.')
    await expect(call('memory_write', { ...draft, body: changed })).resolves.toMatchObject({ procedurePendingReview: true })
    expect((await approve(steps)).status).toBe(400)
    expect(await stored()).toMatchObject({ body: changed, status: 'candidate' })
    expect((await approve(changed)).status).toBe(200)
    expect(store.readIndexSync('project', workspace)).toContain(name)
    await expect(search(true)).resolves.toMatchObject({ matches: [{ name, procedure: true, status: 'verified' }] })
    await expect(call('memory_read', { name })).resolves.toMatchObject({ name, procedure: true, body: changed, status: 'verified' })
    const notes = { name: 'ordinary-feedback', description: 'acceptance profile overview', type: 'feedback' as const, body: 'Read [[' + name + ']]' }
    await store.write(notes, 'project', workspace)
    await expect(search(true)).resolves.toMatchObject({ matches: [expect.objectContaining({ name })] })
    await expect(call('memory_read', { name: notes.name })).resolves.toMatchObject({ linked: [{ name }] })

    await store.write({ ...draft, type: 'feedback', body: changed, validUntil: 1 }, 'project', workspace)
    await expect(search(true)).resolves.toMatchObject({ matches: [] })
    await expect(call('memory_read', { name: notes.name })).resolves.toMatchObject({ linked: [] })
    await store.write({ ...draft, type: 'feedback', body: changed, validUntil: 0 }, 'project', workspace)
    await expect(call('memory_write', { ...draft, body: steps })).resolves.toMatchObject({ procedurePendingReview: true })
    expect(await stored()).toMatchObject({ procedure: true, status: 'candidate' })
    await expect(call('memory_read', { name })).rejects.toThrow('not available for reuse')
  } finally {
    await Promise.allSettled(touch.mock.results.map(result => result.value))
    await ctx.fiber.dispose()
    if ((await fs.realpath(root)).startsWith(temp + sep)) await fs.rm(root, { recursive: true, force: true })
  }
})
