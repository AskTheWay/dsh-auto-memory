import { promises as fsp } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Session, SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it } from 'vitest'
import { Config, apply, inject } from '../src/index.ts'
import { SessionMemoryModes } from '../src/session-memory.ts'
import { MemoryStore } from '../src/store.ts'

function session(id: string, cwd: string, parentSession?: SessionId): Session {
  return Session.create(id as SessionId, [], { id: id as SessionId, version: SESSION_FORMAT_VERSION, cwd, createdAt: 1, isSeeded: false,
    ...(parentSession === undefined ? {} : { parentSession, origin: 'subagent', delegationDepth: 1 }),
  })
}

it('persists only the selected session, locks after the first turn, and restores inherited child modes', async () => {
  const root = await fsp.mkdtemp(join(tmpdir(), 'dsh-session-memory-mode-'))
  try {
    const cwd = join(root, 'workspace')
    const parent = session('parent', cwd)
    const child = session('child', cwd, parent.id)
    const grandchild = session('grandchild', cwd, child.id)
    const unrelated = session('unrelated', cwd)
    const live = new Map([parent, child, grandchild, unrelated].map(entry => [entry.id, entry]))
    const modes = new SessionMemoryModes(root, id => live.get(id))
    modes.set(parent, 'workspace')
    modes.set(parent, 'off')
    expect(modes.mode(unrelated)).toBe('default')
    modes.bindChild(child)
    modes.bindChild(grandchild)
    expect(modes.editable(child)).toBe(false)
    modes.markStarted(parent)
    expect(() => modes.set(parent, 'default')).toThrow('locked')

    const resumed = new SessionMemoryModes(root, () => undefined)
    expect(resumed.mode(session('parent', cwd))).toBe('off')
    expect(resumed.mode(session('child', cwd, parent.id))).toBe('off')
    expect(resumed.mode(session('grandchild', cwd, child.id))).toBe('off')
    expect(resumed.mode(session('unknown-child', cwd, 'unknown-parent' as SessionId))).toBe('off')
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

it('uses the saved mode on the first actual prompt and tool admission, and rejects out-of-scope memory operations', async () => {
  const root = await fsp.mkdtemp(join(tmpdir(), 'dsh-session-memory-runtime-'))
  const ctx = new Context()
  try {
    const cwd = join(root, 'workspace')
    const off = session('off', cwd)
    const workspace = session('workspace', cwd)
    const normal = session('default', cwd)
    const modes = new SessionMemoryModes(root, () => undefined)
    modes.set(off, 'off')
    modes.set(workspace, 'workspace')
    const store = new MemoryStore(root)
    await store.write({ name: 'private-setting', type: 'user', description: 'private marker', body: 'internal preference' }, 'user')
    await store.write({ name: 'local-setting', type: 'project', description: 'local marker', body: 'worktree settings [[private-setting]]' }, 'project', cwd)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    ctx.tools.setExecutor({ describe: () => ({ schemas: [], knownNames: [] }) } as never)
    await ctx.plugin({ apply, inject }, Config({ memoryDir: root } as Config))
    const agent = (session: Session) => ({ session }) as Parameters<typeof ctx.tools.resolve>[0]['agent']
    const admission = async (session: Session) => {
      const scope = agent(session)
      const capabilities = await ctx.tools.resolve({ agent: scope,
        modelSelection: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal })
      try { return ctx.tools.schemas(scope, capabilities).map(tool => tool.name).filter(name => name.startsWith('memory_')) }
      finally { capabilities.dispose() }
    }
    const prompt = async (session: Session) => {
      const result = await ctx.systemPrompt.assemble({ agent: agent(session) })
      return result.sections.find(section => section.name === 'memory:index')?.text
    }
    expect(await prompt(off)).toBe('')
    expect(await admission(off)).toEqual([])
    expect(await prompt(workspace)).toContain('local-setting')
    expect(await prompt(workspace)).not.toContain('private-setting')
    expect(await admission(workspace)).toContain('memory_read')
    expect(await prompt(normal)).toContain('private-setting')
    expect(await admission(normal)).toContain('memory_search')
    const invoke = (entry: Session, name: string, args: unknown) => {
      const tool = ctx.tools.get(name)!
      const exec = { agent: agent(entry) } as Parameters<typeof tool.execute>[1]
      return tool.execute(args, exec)
    }
    const actions = [
      ['memory_write', { name: 'x', description: 'test', type: 'user', body: 'test' }],
      ['memory_read', { name: 'local-setting' }],
      ['memory_list', {}],
      ['memory_search', { query: 'marker' }],
      ['memory_delete', { name: 'private-setting' }],
      ['memory_prune', { olderThanDays: 1 }],
      ['memory_delete_all', { confirm: true }],
    ] as const
    for (const [name, args] of actions) {
      await expect(invoke(off, name, args)).rejects.toThrow('disabled')
      await expect(invoke(workspace, name, { ...args, scope: 'user' })).rejects.toThrow('Only this workspace')
    }
    await expect(invoke(workspace, 'memory_read', { scope: 'cross_project', name: 'anything' })).rejects.toThrow('Only this workspace')
    await expect(invoke(workspace, 'memory_search', { scope: 'cross_project', query: 'marker' })).rejects.toThrow('Only this workspace')
    const result = await invoke(workspace, 'memory_search', { query: 'marker' })
    expect(result).toMatchObject({ matches: [{ name: 'local-setting', scope: 'project' }] })
    expect(await store.read('private-setting', 'user')).not.toBeNull()
  } finally {
    await ctx.fiber.dispose()
    await fsp.rm(root, { recursive: true, force: true })
  }
})
