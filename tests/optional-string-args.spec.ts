import { promises as fsp } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { MemoryStore, projectKey } from '../src/store.ts'
import { registerMemoryTools } from '../src/tools.ts'
import type { MemoryRecord } from '../src/types.ts'

let root: string
let cwd: string
let other: string
let store: MemoryStore
let ctx: Context
type Exec = Parameters<NonNullable<ReturnType<Context['tools']['get']>>['execute']>[1]
let exec: Exec
let touches: MockInstance<MemoryStore['touch']>

function record(name: string, body: string, fields: Partial<MemoryRecord> = {}): MemoryRecord {
  return { name, body, type: 'project', scope: 'project', description: 'test memory', ...fields }
}

beforeEach(async () => {
  root = await fsp.mkdtemp(join(tmpdir(), 'dsh-optional-str-'))
  cwd = join(root, 'current-project')
  other = join(root, 'other-project')
  store = new MemoryStore(join(root, 'memory'))
  ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  touches = vi.spyOn(store, 'touch')
  registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: 16_384 })
  exec = { agent: { session: { id: 's1', header: { cwd } } } } as unknown as Exec

  await store.write(record('local-note', 'current workspace rollback steps', {
    event: true, occurredOn: '2026-03-05', validFrom: Date.UTC(2026, 2, 1),
  }), 'project', cwd)
  await store.write(record('remote-note', 'other workspace deployment guide', {
    status: 'verified', event: true, occurredOn: '2026-04-10',
  }), 'project', other)
})

afterEach(async () => {
  await Promise.allSettled(touches.mock.results.map(result => result.value))
  await ctx.fiber.dispose()
  await fsp.rm(root, { recursive: true, force: true })
})

it('memory_read treats empty and whitespace-only project/at as omitted', async () => {
  const read = ctx.tools.get('memory_read')!
  const call = (args: Record<string, unknown>) => read.execute(args, exec) as Promise<{ body?: string } & Record<string, unknown>>
  const baseline = await call({ name: 'local-note', scope: 'project' })
  expect(baseline).not.toHaveProperty('asOf')

  for (const empty of ['', '   ']) {
    await expect(call({ name: 'local-note', scope: 'project', project: empty, at: empty }))
      .resolves.toEqual(baseline)
    // scope omitted entirely: project:"" must not conflict with the default local scope
    await expect(call({ name: 'local-note', project: empty, at: empty }))
      .resolves.toMatchObject({ name: 'local-note', body: 'current workspace rollback steps' })
  }
  expect(await call({ name: 'local-note', scope: 'project', at: '' })).not.toHaveProperty('history')
})

it('memory_read with cross_project and empty project behaves like omitting project', async () => {
  const read = ctx.tools.get('memory_read')!
  // readOnlySource requires a concrete project ID for cross_project reads; both should give that exact guidance
  await expect(read.execute({ name: 'remote-note', scope: 'cross_project' }, exec)).rejects.toThrow('project ID')
  for (const empty of ['', '  ']) {
    await expect(read.execute({ name: 'remote-note', scope: 'cross_project', project: empty }, exec))
      .rejects.toThrow('Use the project ID from a cross-project search to read a result.')
  }
})

it('memory_read still reads cross_project with a valid project and rejects non-empty invalid inputs', async () => {
  const read = ctx.tools.get('memory_read')!
  const call = (args: Record<string, unknown>) => read.execute(args, exec)
  await expect(call({ name: 'remote-note', scope: 'cross_project', project: projectKey(other) }))
    .resolves.toMatchObject({ name: 'remote-note', scope: 'cross_project', body: 'other workspace deployment guide', project: projectKey(other) })
  await expect(call({ name: 'remote-note', scope: 'cross_project', project: 'other-project', at: '' }))
    .resolves.toMatchObject({ name: 'remote-note', body: 'other workspace deployment guide' })

  await expect(call({ name: 'local-note', scope: 'project', project: 'not-empty' })).rejects.toThrow('requires scope cross_project')
  await expect(call({ name: 'remote-note', scope: 'cross_project', project: 'nonexistent-project-xyz' })).rejects.toThrow('Source project not found')
  for (const badAt of ['not-a-date', '2026-03-05T00:00:00', '2999-01-01T00:00:00Z']) {
    await expect(call({ name: 'local-note', scope: 'project', at: badAt })).rejects.toThrow('timezone offset')
  }
})

it('memory_search treats empty and whitespace-only project/occurredFrom/occurredThrough as omitted', async () => {
  const search = ctx.tools.get('memory_search')!
  const call = (args: Record<string, unknown>) => search.execute(args, exec) as Promise<{ matches: unknown[] }>
  const baseline = await call({ query: 'rollback', scope: 'project' })
  expect(baseline.matches).toHaveLength(1)

  for (const empty of ['', '   ']) {
    await expect(call({ query: 'rollback', scope: 'project', project: empty, occurredFrom: empty, occurredThrough: empty }))
      .resolves.toEqual(baseline)
    await expect(call({ query: 'rollback', project: empty, occurredFrom: empty, occurredThrough: empty }))
      .resolves.toMatchObject({ matches: [expect.objectContaining({ name: 'local-note' })] })
  }

  // Cross-project search: empty project = all other projects, empty date bounds = unbounded
  const cross = await call({ query: 'deployment', scope: 'cross_project' })
  const crossEmpty = await call({ query: 'deployment', scope: 'cross_project', project: '', occurredFrom: '', occurredThrough: '' })
  expect(crossEmpty).toEqual(cross)
  expect(crossEmpty.matches).toEqual([expect.objectContaining({ name: 'remote-note', project: projectKey(other) })])
})

it('memory_search applies non-empty date bounds and still rejects invalid non-empty values', async () => {
  const search = ctx.tools.get('memory_search')!
  await expect(search.execute({ query: 'deployment', scope: 'cross_project', project: projectKey(other), occurredFrom: '2026-04-01', occurredThrough: '2026-04-30' }, exec))
    .resolves.toMatchObject({ matches: [expect.objectContaining({ name: 'remote-note' })] })
  // Non-empty filter excluding the record's date returns no matches
  await expect(search.execute({ query: 'deployment', scope: 'cross_project', project: projectKey(other), occurredFrom: '', occurredThrough: '2026-04-01' }, exec))
    .resolves.toMatchObject({ matches: [] })

  await expect(search.execute({ query: 'rollback', project: 'other-project' }, exec)).rejects.toThrow('requires scope cross_project')
  await expect(search.execute({ query: 'rollback', scope: 'project', occurredFrom: 'not-a-date' }, exec)).rejects.toThrow('date range')
  await expect(search.execute({ query: 'rollback', scope: 'project', occurredThrough: '2026-03-5' }, exec)).rejects.toThrow('date range')
  await expect(search.execute({ query: 'rollback', scope: 'project', occurredFrom: '2026-04-10', occurredThrough: '2026-03-01' }, exec)).rejects.toThrow('date range')
})

it('documents empty-string omission in the parameter descriptions', () => {
  const read = ctx.tools.get('memory_read')!
  const search = ctx.tools.get('memory_search')!
  const readProps = (read.parameters as { properties: Record<string, { description?: string }> }).properties
  const searchProps = (search.parameters as { properties: Record<string, { description?: string }> }).properties
  for (const key of ['project', 'at'] as const) {
    expect(readProps[key]!.description).toContain('empty string')
  }
  for (const key of ['project', 'occurredFrom', 'occurredThrough'] as const) {
    expect(searchProps[key]!.description).toContain('empty string')
  }
  expect(readProps.project!.description).toContain('current project omit project')
  expect(searchProps.project!.description).toContain('current project omit project')
})
