import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { evaluationBudget } from '../evals/budget.ts'
import { appendAudit, readAuditLog } from '../src/audit.ts'
import { registerConsolidation } from '../src/consolidate.ts'
import { buildMemoryHistory } from '../src/memory-history.ts'
import { Config } from '../src/index.ts'
import { renderMemoryIndexDetail } from '../src/prompt.ts'
import { MemoryStore } from '../src/store.ts'
import type { SessionMemoryMode } from '../src/types.ts'

describe('16 KiB 产品默认预算', () => {
  it('宿主与评测共用默认值，历史 4 KiB 压力档仍可复现', () => {
    const current = Config({} as Config)
    expect(current.maxBytes).toBe(16_384)
    expect(evaluationBudget()).toEqual({ mode: 'product', bytes: current.maxBytes, suffix: 'product-16384' })
    expect(evaluationBudget('legacy-4k')).toEqual({ mode: 'legacy-4k', bytes: 4096, suffix: 'legacy-4k' })
    expect(evaluationBudget('capacity').bytes).toBe(262_144)
    expect(() => evaluationBudget('16kb')).toThrow('Unknown budget mode')
    expect(Config({ maxBytes: 4096 } as Config).maxBytes).toBe(4096)
  })

  it('默认档能保留 4 KiB 放不下的记忆，整段仍受预算约束', () => {
    const current = Config({} as Config)
    const rows = Array.from({ length: 150 }, (_, i) => `- [记忆 ${i}](mem-${i}.md) — ${'工作区决策'.repeat(5)}`).join('\n')
    const store = { readIndexSync: (scope: string) => scope === 'project' ? rows : null } as unknown as MemoryStore
    const standard = renderMemoryIndexDetail(store, current, '/current')
    const low = renderMemoryIndexDetail(store, { ...current, maxBytes: 4096 }, '/current')
    expect(standard.textBytes).toBeLessThanOrEqual(current.maxBytes)
    expect(standard.injected.length).toBeGreaterThan(low.injected.length)
    expect(low.truncated.length).toBeGreaterThan(0)
  })
})

it('已启用固化的会话无模型路由时，记录原因和写入数', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-memory-run-'))
  try {
    const handlers = new Map<string, (...args: unknown[]) => void>()
    const ctx = { on: (name: string, cb: (...args: unknown[]) => void) => { handlers.set(name, cb) },
      effect() {}, get: () => undefined } as unknown as Context
    const handle = registerConsolidation(ctx, new MemoryStore(root), Config({ autoSummarize: true } as Config), run => appendAudit(root, run))
    const session = { id: 'sample', header: { cwd: '/workspace' } }
    handlers.get('session/event')!(session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请记录回归流程' }] } })
    handlers.get('agent/disposed')!({ agent: { session, options: {} } })
    await handle.flush()
    const log = await readAuditLog(root)
    expect(log.injections).toEqual([])
    expect(log.consolidation).toEqual([expect.objectContaining({
      cwd: '/workspace', sessionId: 'sample', outcome: 'no-route', candidates: 0, written: 0,
    })])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('区分未执行、模型无候选、候选被门槛过滤及模型调用失败', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-consolidation-diagnostics-'))
  const cwd = join(root, 'workspace')
  const store = new MemoryStore(join(root, 'memory'))
  try {
    await fs.mkdir(cwd)
    const handlers = new Map<string, (...args: unknown[]) => void>()
    let output = '[]'
    let calls = 0
    const ctx = {
      on: (name: string, cb: (...args: unknown[]) => void) => { handlers.set(name, cb) },
      effect() {},
      logger: { warn() {}, info() {} },
      get: () => ({
        async *stream() {
          calls += 1
          if (output === 'error') throw new Error('provider failure with private detail')
          yield { type: 'block-end', index: 0, block: { type: 'text', text: output } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    } as unknown as Context
    const config = Config({ autoSummarize: true, minImportance: 7 } as Config)
    const handle = registerConsolidation(ctx, store, config, run => appendAudit(root, run))
    const send = (id: string) => {
      const session = { id, header: { cwd } }
      handlers.get('session/event')!(session, { type: 'user/message', data: {
        source: { kind: 'user' }, content: [{ type: 'text', text: 'This is the private transcript for the local test.' }],
      } })
      return session
    }
    const end = async (session: ReturnType<typeof send>) => {
      handlers.get('agent/disposed')!({ agent: { session, options: { provider: 'mock', model: 'mock' } } })
      await handle.flush()
    }
    const open = send('still-open')
    expect(calls).toBe(0)
    expect((await readAuditLog(root)).consolidation).toEqual([])
    await end(open)

    output = JSON.stringify([
      { name: 'low-score', description: 'Deployment decision', type: 'project', body: 'Run deployment checks overnight.', importance: 3 },
      { name: 'casual', description: 'Casual reply', type: 'project', body: 'thanks', importance: 9 },
      { name: 'invalid', description: '', body: 'Cannot store without a summary.' },
      { name: 'oversized', description: 'Long text', body: 'x'.repeat(2001) },
    ])
    await end(send('all-filtered'))
    config.minImportance = 2
    output = 'error'
    await end(send('provider-error'))
    expect(calls).toBe(3)
    expect((await readAuditLog(root)).consolidation).toMatchObject([
      { sessionId: 'still-open', outcome: 'completed', candidates: 0, written: 0 },
      { sessionId: 'all-filtered', outcome: 'completed', candidates: 4, written: 0, oversized: 1,
        filters: { minImportance: 7, belowImportance: 1, chitchat: 1, invalid: 1 } },
      { sessionId: 'provider-error', outcome: 'model-failed', candidates: 0, written: 0 },
    ])
    expect(await store.list('project', cwd)).toEqual([])
    const log = await fs.readFile(join(root, 'audit.jsonl'), 'utf8')
    expect(log).not.toContain('private transcript')
    expect(log).not.toContain('private detail')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('手动提炼可在打开的会话中写入，重试和退出不会重复处理同一批消息', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-extract-now-'))
  const cwd = join(root, 'workspace')
  const store = new MemoryStore(join(root, 'memory'))
  const entered = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  try {
    await fs.mkdir(cwd)
    const handlers = new Map<string, (...args: unknown[]) => void>()
    const fact = 'Release checks use a dedicated test profile.'
    let calls = 0
    let mode: SessionMemoryMode = 'default'
    const ctx = {
      on: (name: string, cb: (...args: unknown[]) => void) => { handlers.set(name, cb) },
      effect() {},
      logger: { info() {}, warn() {} },
      get: () => ({
        async *stream() {
          calls += 1
          entered.resolve()
          await reply.promise
          yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify([
            { name: 'release-test-profile', description: 'Release test profile', type: 'project', body: fact, evidence: fact },
          ]) } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    } as unknown as Context
    const opts = Config({ autoSummarize: false, minImportance: 0 } as Config)
    const handle = registerConsolidation(ctx, store, opts, run => appendAudit(root, run), () => mode)
    const session = { id: 'desktop', header: { cwd } }
    const agent = { session, status: 'idle', options: { provider: 'mock', model: 'mock' },
      runMaintenance: <Result,>(task: (signal: AbortSignal) => Promise<Result>) => task(new AbortController().signal),
    } as unknown as Agent
    mode = 'off'
    expect(await handle.extractNow(agent)).toEqual({ code: 'session-blocked' })
    expect(calls).toBe(0)
    mode = 'default'
    expect(await handle.extractNow(agent)).toEqual({ code: 'no-transcript' })
    handlers.get('session/event')!(session, { type: 'user/message', data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: fact }],
    } })
    const extraction = handle.extractNow(agent)
    await entered.promise
    expect(await handle.extractNow(agent)).toEqual({ code: 'busy' })
    reply.resolve()
    expect(await extraction).toMatchObject({ run: { trigger: 'manual', written: 1, outcome: 'completed' } })
    expect(await handle.extractNow(agent)).toEqual({ code: 'already-processed' })
    opts.autoSummarize = true
    handlers.get('agent/disposed')!({ agent })
    await handle.flush()
    expect(calls).toBe(1)
    expect(await store.read('release-test-profile', 'project', cwd)).toMatchObject({ body: fact, evidence: { quote: fact } })
    expect((await readAuditLog(root)).consolidation).toMatchObject([{ sessionId: 'desktop', trigger: 'manual', written: 1 }])
  } finally {
    reply.resolve()
    await fs.rm(root, { recursive: true, force: true })
  }
})

it.each(['finishes', 'honors abort', 'ignores abort'])('退出时提炼在时限内收尾，迟到输出不会落盘 (%s)', async behavior => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-consolidation-deadline-'))
  const cwd = join(root, 'workspace')
  const store = new MemoryStore(join(root, 'memory'))
  const entered = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<void>()
  const generatorClosed = Promise.withResolvers<void>()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await fs.mkdir(cwd)
    const handlers = new Map<string, (...args: unknown[]) => void>()
    let teardown: (() => Promise<void>) | undefined
    const fact = 'Release checks use a separate workspace.'
    const ctx = {
      on: (name: string, cb: (...args: unknown[]) => void) => { handlers.set(name, cb) },
      effect: (setup: () => Generator<() => Promise<void>>) => { teardown = setup().next().value ?? undefined },
      logger: { info() {}, warn() {} },
      get: () => ({
        async *stream({ signal }: { signal: AbortSignal }) {
          entered.resolve(signal)
          try {
            if (behavior === 'honors abort') {
              await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
              yield { type: 'finish', reason: { kind: 'aborted' } }
              return
            }
            await reply.promise
            yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify([
              { name: 'release-test', description: 'Release workspace', type: 'project', body: fact },
            ]) } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          } finally {
            generatorClosed.resolve()
          }
        },
      }),
    } as unknown as Context
    const handle = registerConsolidation(ctx, store, Config({ autoSummarize: true, minImportance: 0 } as Config), run => appendAudit(root, run))
    const session = { id: 'deadline', header: { cwd } }
    handlers.get('session/event')!(session, { type: 'user/message', data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: fact }],
    } })
    handlers.get('agent/disposed')!({ agent: { session, options: { provider: 'mock', model: 'mock' } } })
    const signal = await entered.promise
    const drained = teardown!()
    expect(signal.aborted).toBe(false)
    if (behavior === 'finishes') {
      reply.resolve()
    } else {
      await vi.advanceTimersByTimeAsync(1_999)
      expect(signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
    }
    await drained
    expect(signal.aborted).toBe(true)
    await handle.flush()
    reply.resolve()
    await generatorClosed.promise
    const saved = behavior === 'finishes'
    expect((await readAuditLog(root)).consolidation).toMatchObject([{ outcome: saved ? 'completed' : 'aborted', written: saved ? 1 : 0 }])
    expect((await store.list('project', cwd)).map(record => record.name)).toEqual(saved ? ['release-test'] : [])
  } finally {
    reply.resolve()
    vi.useRealTimers()
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('固化时在原记忆作用域保存新版本，禁用用户记忆后只匹配工作区', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-revision-run-'))
  const cwd = join(root, 'workspace')
  const store = new MemoryStore(root)
  try {
    const name = 'deploy-timeout'
    const old = { name, description: '部署超时', type: 'project' as const, body: '部署超时为 30 秒。' }
    await store.write(old, 'project', cwd)
    const handlers = new Map<string, (...args: unknown[]) => void>()
    let output = ''
    let capturedPrompt = ''
    let mode: SessionMemoryMode = 'default'
    const ctx = {
      on: (name: string, cb: (...args: unknown[]) => void) => { handlers.set(name, cb) },
      effect() {},
      get: () => ({
        async *stream(args: unknown) {
          capturedPrompt = JSON.stringify(args)
          yield { type: 'block-end', index: 0, block: { type: 'text', text: output } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
      logger: { info() {}, warn() {} },
    } as unknown as Context
    const config = Config({ autoSummarize: true, minImportance: 0 } as Config)
    const handle = registerConsolidation(ctx, store, config, record => appendAudit(root, record), (): SessionMemoryMode => mode)
    const run = async (id: string, candidate: typeof old & { scope: string }) => {
      const session = { id, header: { cwd } }
      output = JSON.stringify([candidate])
      handlers.get('session/event')!(session, { type: 'user/message', data: {
        source: { kind: 'user' }, content: [{ type: 'text', text: candidate.body }],
      } })
      handlers.get('agent/disposed')!({ agent: { session, options: { provider: 'mock', model: 'mock' } } })
      await handle.flush()
    }
    await run('oversized-timeout', { ...old, body: '项目正文'.repeat(501), scope: 'project' })
    expect(await store.read(name, 'project', cwd)).toMatchObject({ body: old.body })
    expect((await readAuditLog(root)).consolidation).toEqual([expect.objectContaining({
      sessionId: 'oversized-timeout', outcome: 'completed', candidates: 1, written: 0, oversized: 1,
    })])
    await run('change-timeout', { ...old, body: '部署超时为 45 秒。', scope: 'user' })
    const history = buildMemoryHistory(await store.list('project', cwd), name)
    expect(history).toMatchObject({ latest: 'deploy-timeout-v2', issues: [], versions: [
      { name, status: 'superseded', supersededBy: 'deploy-timeout-v2', body: '部署超时为 30 秒。' },
      { name: 'deploy-timeout-v2', status: 'candidate', supersedes: name, body: '部署超时为 45 秒。' },
    ] })
    expect(await store.list('user')).toEqual([])

    const refined = '部署超时为 45 秒，适用于生产环境。'
    await run('clarify-timeout', { ...old, name: 'deploy-timeout-v2', body: refined, scope: 'project' })
    expect(await store.list('project', cwd)).toHaveLength(2)
    expect(await store.read('deploy-timeout-v2', 'project', cwd)).toMatchObject({ body: refined, supersedes: name })

    const privateName = 'user-only-policy'
    await store.write({ ...old, name: privateName, description: '用户配置', body: '用户配置为 10 秒。' }, 'user')
    mode = 'workspace'
    await run('new-workspace-policy', { ...old, name: privateName, description: '用户配置', body: '工作区配置为 20 秒。', scope: 'project' })
    expect(capturedPrompt).not.toContain(privateName)
    expect(await store.read(privateName, 'project', cwd)).toMatchObject({ body: '工作区配置为 20 秒。' })
    expect(await store.read(privateName, 'user')).toMatchObject({ body: '用户配置为 10 秒。' })
    capturedPrompt = ''
    mode = 'off'
    await run('disabled-session', { ...old, name: 'off-fact', description: '被禁用会话里的事实', body: '该配置不应被固化。', scope: 'project' })
    expect(capturedPrompt).toBe('')
    expect(await store.read('off-fact', 'project', cwd)).toBeNull()
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
