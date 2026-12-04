import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it } from 'vitest'
import { registerConsolidation, sanitizeCandidate, type RawCandidate } from '../src/consolidate.ts'
import { MemoryStore } from '../src/store.ts'
import { searchRecall } from '../src/recall.ts'
import { registerMemoryTools } from '../src/tools.ts'

it('固化独立事件并按日期召回，纠正同一事件且避免重复计数', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-events-'))
  const cwd = join(root, 'workspace')
  const store = new MemoryStore(join(root, 'memory'))
  const runtime = new Context()
  try {
    await fs.mkdir(join(cwd, '.git'), { recursive: true })
    const handlers = new Map<string, (...args: unknown[]) => void>()
    let response: RawCandidate
    let prompt = ''
    const context = {
      on: (name: string, fn: (...args: unknown[]) => void) => handlers.set(name, fn),
      effect() {},
      logger: { info() {}, warn() {} },
      get: () => ({
        async *stream(request: { messages: [{ content: [{ text: string }] }] }) {
          prompt = request.messages[0].content[0].text
          yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify([response]) } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    } as unknown as Context
    const handle = registerConsolidation(context, store, { autoSummarize: true, enableUserScope: false,
      autoSummarizeMaxMemories: 5, autoSummarizeMaxTokens: 2048, minImportance: 4 })
    let sequence = 0
    async function replay(text: string, fields: Partial<RawCandidate> = {}) {
      const session = { id: 'session-' + ++sequence, header: { cwd } }
      response = { name: 'social-media-break', type: 'project', description: '社交媒体休息追踪',
        body: text, evidence: text, event: true, ...fields }
      handlers.get('session/event')!(session, { type: 'user/message', data: {
        source: { kind: 'user' }, content: [{ type: 'text', text }],
      } })
      handlers.get('agent/disposed')!({ agent: { session, options: { provider: 'mock', model: 'mock' } } })
      await handle.flush()
    }
    await replay('请记录社交媒体休息：2026-01-10 开始，持续 7 天。', { occurredOn: '2026-01-10' })
    await replay('继续记录社交媒体休息：2026-03-05 开始，持续 10 天。', { occurredOn: '2026-03-05' })
    await replay('请记录社交媒体休息：2026-01-10 开始，持续 7 天。', { occurredOn: '2026-01-10', name: 'retry-with-different-name' })
    await replay('今天随口提到 8 元。', { body: '普通闲聊里的价格', evidence: '用户要求追踪 8 元。' })
    const saved = await store.list('project', cwd)
    expect(saved).toHaveLength(2)
    const march = saved.find(row => row.occurredOn === '2026-03-05')!
    expect(prompt).toContain(march.name)
    await runtime.plugin(SystemPrompt, {})
    await runtime.plugin(ToolRuntime, {})
    registerMemoryTools(runtime, store, { enableUserScope: false, maxBytes: 16_384 })
    const search = runtime.tools.get('memory_search')!
    const read = runtime.tools.get('memory_read')!
    const exec = { agent: { session: { header: { cwd } } } } as Parameters<typeof search.execute>[1]
    const allEvents = await search.execute({ query: '社交媒体休息', eventOnly: true }, exec)
    expect(allEvents).toMatchObject({ matches: expect.arrayContaining([
      expect.objectContaining({ occurredOn: '2026-01-10', excerpt: expect.stringContaining('7 天') }),
      expect.objectContaining({ occurredOn: '2026-03-05', excerpt: expect.stringContaining('10 天') }),
    ]) })
    await expect(read.execute({ name: march.name, scope: 'project' }, exec)).resolves.toMatchObject({
      event: true, occurredOn: '2026-03-05', evidence: { quote: expect.stringContaining('10 天') },
    })
    await replay('更正 2026-03-05 的社交媒体休息，实际持续 11 天。', { correctsEvent: march.name })
    const after = await store.list('project', cwd)
    expect(after).toHaveLength(2)
    expect(after.find(row => row.name === march.name)).toMatchObject({
      event: true, occurredOn: '2026-03-05', body: expect.stringContaining('11 天'),
    })
    await expect(search.execute({ query: '社交媒体休息', occurredFrom: '2026-03-05', occurredThrough: '2026-03-05' }, exec))
      .resolves.toMatchObject({ matches: [expect.objectContaining({ name: march.name })] })
    await expect(search.execute({ query: '社交媒体休息', occurredFrom: '2026-02-30' }, exec)).rejects.toThrow('date range')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('事件要求真实 USER 证据，且完整日期才可参与日期筛选', () => {
  const candidate = { name: 'tracked-spending', type: 'project', body: 'Tracked $75', description: 'SaveMart purchase $75',
    event: true, occurredOn: 'last Thursday', evidence: 'I spent $75 at SaveMart.' }
  expect(sanitizeCandidate(candidate, false, { sessionId: 'expenses', transcript: 'ASSISTANT: I spent $75 at SaveMart.',
    userTurns: ['How much did I spend?'] })).toBeNull()
  expect(sanitizeCandidate(candidate, false, { sessionId: 'expenses', transcript: 'USER: I spent $75 at SaveMart.',
    userTurns: ['I spent $75 at SaveMart.'] })).toMatchObject({ event: true, occurredOn: undefined })
})


it('用户原话能召回摘要语言不同的事件记忆', () => {
  const match = searchRecall([{
    name: 'event-example', type: 'project', scope: 'project', event: true,
    description: '社交媒体断舍离记录', body: '这一次持续了 10 天。',
    evidence: { sessionId: 'source', quote: 'My break started on March 5 and lasted 10 days.' },
  }], 'social media break', 0)
  expect(match).toMatchObject([{ name: 'event-example', event: true }])
})
