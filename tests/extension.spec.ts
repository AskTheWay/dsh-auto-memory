import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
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

it.each(['finishes', 'stalls', 'ignores'] as const)('退出时排空已开始的固化(%s)，超时才中止', async behavior => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-memory-shutdown-'))
  const cwd = join(root, 'workspace')
  const store = new MemoryStore(join(root, 'memory'))
  const entered = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<void>()
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const fact = '发布检查固定使用 30 秒超时。'
  let teardown: (() => Promise<void>) | undefined
  vi.stubEnv('DSH_HOME', root)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await fs.mkdir(cwd)
    const ctx = {
      on: (name: string, cb: (...args: unknown[]) => void) => { handlers.set(name, cb) },
      effect: (setup: () => Generator<() => Promise<void>>) => { teardown = setup().next().value },
      logger: { info() {}, warn() {} },
      get: () => ({
        async *stream({ signal }: { signal: AbortSignal }) {
          entered.resolve(signal)
          if (behavior === 'ignores') {
            // 无视 abort 的流:中止后仍继续直到迟到的响应
            await finish.promise
          } else if (!signal.aborted) {
            await Promise.race([finish.promise, new Promise<void>(resolve => {
              signal.addEventListener('abort', () => resolve(), { once: true })
            })])
            if (signal.aborted) { yield { type: 'finish', reason: { kind: 'aborted' } }; return }
          }
          const text = JSON.stringify([{ name: 'publish-timeout', type: 'project',
            description: '发布检查超时', body: fact, evidence: fact }])
          yield { type: 'block-end', index: 0, block: { type: 'text', text } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    } as unknown as Context
    const handle = registerConsolidation(ctx, store, Config({ autoSummarize: true, minImportance: 0 } as Config),
      run => appendAudit(root, run))
    const session = { id: 'desktop', header: { cwd } }
    handlers.get('session/event')!(session, { type: 'user/message', data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: fact }],
    } })
    handlers.get('agent/disposed')!({ agent: { session, options: { provider: 'mock', model: 'mock' } } })
    const drained = teardown!()
    let drainedResolved = false
    void drained.then(() => { drainedResolved = true })
    const signal = await entered.promise
    const abortedBeforeDeadline = signal.aborted
    if (behavior === 'finishes') finish.resolve()
    else {
      await vi.advanceTimersByTimeAsync(10_000)
      if (behavior === 'ignores') {
        // 期限到后 teardown 必须已经返回,而不是继续等无视 abort 的流
        expect(drainedResolved).toBe(true)
        // 迟到的响应不能让已封口的任务落盘
        finish.resolve()
      }
    }
    await drained
    // teardown 到点即返回,在途任务(含审计记录)由 flush 等落地
    await handle.flush()
    expect(abortedBeforeDeadline).toBe(false)
    const saved = behavior === 'finishes'
    expect((await readAuditLog(root)).consolidation).toEqual([
      expect.objectContaining({ outcome: saved ? 'completed' : 'aborted', written: saved ? 1 : 0 }),
    ])
    expect((await store.list('project', cwd)).map(record => record.name)).toEqual(saved ? ['publish-timeout'] : [])
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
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
      { name, status: 'superseded', body: '部署超时为 30 秒。' },
      { name: 'deploy-timeout-v2', status: 'candidate', body: '部署超时为 45 秒。' },
    ] })
    expect(await store.list('user')).toEqual([])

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
