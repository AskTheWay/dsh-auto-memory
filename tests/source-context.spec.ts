import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { readSourceContext, type SourcePersistence } from '../src/source-context.ts'

const current = '/work/project'
const id = 'archive-session'
const evidence = { sessionId: id, quote: 'Use the blue flag.' }
const header = (cwd = current, isSeeded = false) => ({ id, cwd, isSeeded }) as SessionHeader
const content = (text: string) => [{ type: 'text', text }]
// These fixtures model only the fields the read adapter consumes after host validation.
const user = (seq: number, text: string, kind = 'user') => ({ seq, type: 'user/message', data: { source: { kind }, content: content(text) } } as unknown as SessionEvent)
const assistant = (seq: number, text: string) => ({ seq, type: 'assistant/message', data: { message: { content: content(text) } } } as unknown as SessionEvent)
const context = (store?: SourcePersistence) => ({ get: (name: string) => name === 'sessionPersistence' ? store : undefined }) as unknown as Context

function archive(events: SessionEvent[], metadata = header(), inherited = 0) {
  const close = vi.fn(async () => {})
  // Match the host API's logical offsets so inherited events can be checked.
  const read = vi.fn(async (offset: number, length: number) => ({ events: events.slice(offset, offset + length) }))
  const open = vi.fn(async () => ({ header: metadata, inheritedEventCount: inherited, read, close }))
  const stat = vi.fn(async () => ({ header: metadata, eventCount: events.length }))
  return { store: { stat, open }, stat, open, read, close }
}

describe('same-workspace source session context', () => {
  it('uses a host read-only handle and shows the verified quote with bounded redacted conversation text', async () => {
    const secret = 'ghp_' + 'x'.repeat(36)
    const { store, read, open, close } = archive([
      user(0, 'Earlier note. '.repeat(90) + secret),
      user(1, 'Hidden injected content', 'plugin'),
      assistant(2, 'Use the blue flag. Then run the check.'),
      user(3, 'Thanks, checking it now.'),
      assistant(4, 'A different task.'),
    ])
    const result = await readSourceContext(context(store), evidence, current)
    expect(result).toMatchObject({ state: 'available', fromSequence: 0, toSequence: 3 })
    expect(result.text).toContain('Use the blue flag.')
    expect(result.text).toContain('Thanks, checking it now.')
    expect(result.text).not.toContain(secret)
    expect(result.text).not.toContain('Hidden injected content')
    expect(result.text).not.toContain('A different task.')
    expect(result.text!.length).toBeLessThanOrEqual(1_200)
    expect(open).toHaveBeenCalledWith(id, 'read', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(read).toHaveBeenCalledWith(0, 2_048, expect.anything())
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('checks workspace metadata before opening the archive and again on the opened handle', async () => {
    const unrelated = archive([user(0, evidence.quote)], header('/work/other'))
    expect(await readSourceContext(context(unrelated.store), evidence, current)).toEqual({ state: 'outside-workspace' })
    expect(unrelated.open).not.toHaveBeenCalled()
    unrelated.stat.mockResolvedValue({ header: header(), eventCount: 1 })
    expect(await readSourceContext(context(unrelated.store), evidence, current)).toEqual({ state: 'outside-workspace' })
    expect(unrelated.read).not.toHaveBeenCalled()
    expect(unrelated.close).toHaveBeenCalledOnce()
  })

  it('reads only child-owned events when revisiting a fork', async () => {
    const { store, read } = archive([user(0, 'Do not return inherited history.'), assistant(1, evidence.quote)], header(current, true), 1)
    const result = await readSourceContext(context(store), evidence, current)
    expect(result).toEqual({ state: 'available', fromSequence: 1, toSequence: 1, text: `ASSISTANT: ${evidence.quote}` })
    expect(read).toHaveBeenCalledWith(1, 2_048, expect.anything())
  })

  it('reports unavailable, deleted, ambiguous, and oversized sources without choosing a different passage', async () => {
    const { store, open } = archive([user(0, evidence.quote), assistant(1, evidence.quote)])
    expect(await readSourceContext(context(), undefined, current)).toEqual({ state: 'no-saved-source' })
    expect(await readSourceContext(context(), evidence, current)).toEqual({ state: 'unavailable' })
    expect(await readSourceContext(context(store), evidence, current)).toEqual({ state: 'ambiguous' })
    expect(await readSourceContext(context(store), { ...evidence, quote: 'Never said.' }, current)).toEqual({ state: 'not-found' })
    open.mockClear()
    expect(await readSourceContext(context({ ...store, stat: async () => undefined }), evidence, current)).toEqual({ state: 'missing' })
    expect(await readSourceContext(context({ ...store, stat: async () => ({ header: header(), sizeBytes: 20 * 1024 * 1024 }) }), evidence, current))
      .toEqual({ state: 'read-limit' })
    expect(open).not.toHaveBeenCalled()
  })

  it('uses the bounded tail when the host knows the event count and closes failed reads', async () => {
    const { store, read, close } = archive([user(0, evidence.quote), ...Array.from({ length: 2_048 }, (_, index) => user(index + 1, 'Different message.'))])
    expect(await readSourceContext(context(store), evidence, current)).toEqual({ state: 'not-found' })
    expect(read).toHaveBeenCalledWith(1, 2_048, expect.anything())
    read.mockRejectedValueOnce(new Error('unavailable'))
    expect(await readSourceContext(context(store), evidence, current)).toEqual({ state: 'unavailable' })
    expect(close).toHaveBeenCalledTimes(2)
  })
})
