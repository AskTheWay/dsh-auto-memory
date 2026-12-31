import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { mountRuntime } from './helpers/runtime.ts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerMemoryApi } from '../src/memory-api.ts'
import { MemoryStore, projectKey } from '../src/store.ts'
import { registerMemoryTools } from '../src/tools.ts'
import type { SessionMemoryMode } from '../src/types.ts'
import { WorktreeReferences } from '../src/worktree-references.ts'

const exec = promisify(execFile)
let root: string
let receiver: string
let sender: string
let independent: string
let memoryRoot: string
let store: MemoryStore
let worktrees: WorktreeReferences

async function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  await exec('git', ['-C', cwd, '-c', 'user.name=Worktree Test', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + join(root, 'disabled-hooks'), ...args], {
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
    windowsHide: true, timeout: 5000,
  })
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'dsh-worktree-ref-'))
  receiver = join(root, 'main checkout')
  sender = join(root, 'linked checkout')
  independent = join(root, 'identical clone')
  memoryRoot = join(root, 'memory')
  store = new MemoryStore(memoryRoot)
  worktrees = new WorktreeReferences(memoryRoot)
  await fs.mkdir(receiver)
  await git(receiver, 'init', '--quiet')
  await git(receiver, 'commit', '--allow-empty', '--quiet', '-m', 'fixture')
  await git(receiver, 'worktree', 'add', '--detach', '--quiet', sender, 'HEAD')
  await git(receiver, 'clone', '--quiet', receiver, independent)
  for (const [cwd, body] of [[receiver, 'receiver note'], [sender, 'shared parser example [[linked]]'], [independent, 'unrelated clone']] as const) {
    await store.write({ name: 'guide', description: 'branch evidence', type: 'project', body }, 'project', cwd)
  }
}, 15000)

afterEach(async () => {
  const resolvedRoot = await fs.realpath(root)
  const temp = await fs.realpath(tmpdir())
  if (resolvedRoot.startsWith(temp + sep)) await fs.rm(resolvedRoot, { recursive: true, force: true })
})

it('uses Git registration, preserves the local grant across instances, and invalidates a removed worktree', async () => {
  const nested = join(receiver, 'nested')
  await fs.mkdir(nested)
  await store.write({ name: 'note', description: 'same worktree', type: 'project', body: 'no secondary checkout' }, 'project', nested)
  const source = projectKey(sender)
  expect(await worktrees.status(receiver)).toEqual({
    available: true, source: null, active: false, candidates: [{ slug: source, cwd: sender }],
  })
  await expect(worktrees.set(receiver, projectKey(independent))).rejects.toThrow('same local Git repository')
  await expect(worktrees.set(receiver, projectKey(nested))).rejects.toThrow('distinct registered worktree')
  const before = await worktrees.resolve(receiver)
  expect(before).toBeUndefined()
  await worktrees.set(receiver, source)
  const reopened = new WorktreeReferences(memoryRoot)
  expect(await reopened.resolve(receiver)).toMatchObject({ source })
  expect(await reopened.resolve(sender)).toBeUndefined()

  const resolvedRoot = await fs.realpath(root)
  expect((await fs.realpath(sender)).startsWith(resolvedRoot + sep)).toBe(true)
  await git(receiver, 'worktree', 'remove', sender)
  expect(await reopened.resolve(receiver)).toBeUndefined()
  expect(await reopened.status(receiver)).toEqual({ available: true, source, active: false, candidates: [] })
  await reopened.set(receiver, null)
  expect(await reopened.status(receiver)).toMatchObject({ source: null, active: false })
}, 15000)

it('links via the host handler and isolates normal search, workspace mode and writes', async () => {
  const ctx = new Context()
  const id = 'receiving-session'
  let mode: SessionMemoryMode = 'default'
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const session = { id, header: { cwd: receiver } }
  const apiContext = { get: (name: string) => name === 'connection'
    ? { fetch: { register(route: { path: string; fetch: (request: Request) => Promise<Response> }) { routes.set(route.path, route.fetch) } } }
    : name === 'sessions' ? new Map([[id, session]]) : undefined } as unknown as Context
  try {
    registerMemoryApi(apiContext, store, memoryRoot, { maxBytes: 16000, homeDir: root }, {}, undefined, worktrees)
    const route = routes.get('/api/auto-memory/project.worktree-reference')!
    const url = 'http://local/api/auto-memory/project.worktree-reference?sessionId=' + id
    const request = (source: string | null) => route(new Request(url, { method: 'POST', body: JSON.stringify({ source }) }))
    expect((await route(new Request(url.replace(id, 'unowned')))).status).toBe(404)
    expect((await request(projectKey(independent))).status).toBe(409)
    expect(await (await request(projectKey(sender))).json()).toEqual({ source: projectKey(sender) })
    expect(await (await route(new Request(url))).json()).toMatchObject({ canLink: true, active: true, source: projectKey(sender) })

    await store.write({ name: 'linked', type: 'reference', description: 'shared proof', body: 'source only' }, 'project', sender)
    await mountRuntime(ctx)
    const onSearch = vi.fn(async () => {})
    registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: 16000 }, {
      worktrees: new WorktreeReferences(memoryRoot), onSearch, sessionMode: () => mode,
    })
    const tools = new Map(['memory_search', 'memory_read', 'memory_delete']
      .map(name => [name, ctx.tools.get(name)!]))
    const call = (name: string, args: unknown) => {
      const tool = tools.get(name)!
      const execution = { agent: { session: { ...session, id: 'later-session-in-the-same-workspace' } } } as Parameters<typeof tool.execute>[1]
      return tool.execute(args, execution)
    }
    await expect(call('memory_search', { query: 'parser' })).resolves.toMatchObject({ matches: [] })
    await expect(call('memory_search', { query: 'parser', scope: 'worktree' })).resolves.toMatchObject({
      referenceProject: sender, matches: [{ name: 'guide', scope: 'worktree' }],
    })
    expect(onSearch).toHaveBeenCalledWith({ cwd: receiver, projectSlug: projectKey(sender), items: [{ name: 'guide', scope: 'project' }] })
    await expect(call('memory_read', { name: 'guide', scope: 'worktree' })).resolves.toMatchObject({
      scope: 'worktree', referenceProject: sender, body: 'shared parser example [[linked]]', linked: [{ name: 'linked' }],
    })
    expect((await store.read('guide', 'project', sender))?.reads).toBeUndefined()
    await expect(call('memory_delete', { name: 'guide', scope: 'worktree' })).rejects.toThrow('"scope" must be one of')
    expect((await store.read('guide', 'project', sender))?.body).toContain('shared parser example')
    mode = 'workspace'
    await expect(call('memory_read', { name: 'guide', scope: 'worktree' })).rejects.toThrow('Only this workspace')
    mode = 'off'
    await expect(call('memory_search', { query: 'parser', scope: 'worktree' })).rejects.toThrow('disabled')
    mode = 'default'

    const read = store.listReference.bind(store)
    vi.spyOn(store, 'listReference').mockImplementationOnce(async (...args) => {
      const rows = await read(...args)
      expect((await request(null)).status).toBe(200)
      return rows
    })
    await expect(call('memory_search', { query: 'parser', scope: 'worktree' })).rejects.toThrow('reference changed')
    await expect(call('memory_read', { name: 'guide', scope: 'worktree' })).rejects.toThrow('Link a worktree')
  } finally {
    await ctx.fiber.dispose()
  }
}, 15000)
