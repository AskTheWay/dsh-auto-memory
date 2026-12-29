import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import Projections from '@deepseek-ai/dsh-session-projection'
import Sessions from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as memory from 'dsh-auto-memory'

test('DSH 0.4 native registry respects the session mode for lookup, execution and prompt injection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'memory-dsh-04-'))
  const ctx = new Context()
  const routes = new Map()
  try {
    for (const plugin of [SessionData, Sessions, Projections, SystemPrompt, Tools, nativeRegistry]) {
      await ctx.plugin(plugin, {})
    }
    ctx.provide('connection', { fetch: { register: route => routes.set(route.path, route.fetch) } })
    const fiber = await ctx.plugin(memory, memory.Config({ memoryDir: root }))
    const data = await ctx.sessionData.create('memory-compat', { cwd: root })
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    const leave = ctx.sessions.enter(session)
    try {
      ctx.sessions.announce(session)
      const agent = { session }
      const names = () => ctx.tools.getAll(agent).map(tool => tool.name).filter(name => name.startsWith('memory_'))
      const prompt = async () => (await ctx.systemPrompt.assemble({ agent, session, scope: agent })).sections
        .find(section => section.name === 'memory:index')?.text
      const setMode = async mode => {
        const path = '/api/auto-memory/session.memory-mode'
        const response = await routes.get(path)(new Request('http://local' + path + '?sessionId=' + session.id, {
          method: 'POST', body: JSON.stringify({ mode }),
        }))
        assert.equal(response.status, 200)
      }
      const exec = { agent, signal: new AbortController().signal }
      assert.equal(names().length, 7)
      const write = ctx.tools.get('memory_write', agent)
      await write.execute({ name: 'upgrade', scope: 'project', type: 'project',
        description: 'upgrade marker', body: 'project memory survives an upgrade' }, exec)
      const read = ctx.tools.get('memory_read', agent)
      assert.equal((await read.execute({ name: 'upgrade' }, exec)).body, 'project memory survives an upgrade')
      assert.match(await prompt(), /upgrade/)
      await setMode('off')
      assert.deepEqual(names(), [])
      assert.equal(ctx.tools.get('memory_read', agent), undefined)
      await assert.rejects(read.execute({ name: 'upgrade' }, exec), /disabled/)
      assert.equal(await prompt(), '')
      await setMode('workspace')
      assert.equal(names().length, 7)
      await assert.rejects(read.execute({ name: 'upgrade', scope: 'user' }, exec), /Only this workspace/)
    } finally {
      leave()
    }
    await fiber.dispose()
    assert.equal(ctx.tools.get('memory_read'), undefined)
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
