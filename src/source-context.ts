import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { captureText } from './consolidate.ts'
import { projectKey, redactSecrets, stripMemoryTags } from './store.ts'
import type { MemoryEvidence } from './types.ts'

const MAX_EVENTS = 2_048
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024
const MAX_CONTEXT = 1_200

/** Optional host service surface used by this plugin. Older hosts still return the stored quote. */
export interface SourcePersistence {
  stat(id: SessionId, options: { signal: AbortSignal }): Promise<{
    header: SessionHeader; eventCount?: number; sizeBytes?: number; formatStatus?: 'current' | 'migration-required'
  } | undefined>
  open(id: SessionId, access: 'read', options: { signal: AbortSignal }): Promise<{
    header: SessionHeader
    inheritedEventCount: number
    read(offset: number, length: number, options: { signal: AbortSignal }): Promise<{ events: readonly SessionEvent[] }>
    close(): Promise<void>
  }>
}

export const SOURCE_CONTEXT_STATES = ['available', 'no-saved-source', 'missing', 'outside-workspace', 'unavailable', 'read-limit', 'not-found', 'ambiguous'] as const

export interface SourceContext {
  state: typeof SOURCE_CONTEXT_STATES[number]
  text?: string
  fromSequence?: number
  toSequence?: number
}

function normalized(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function sourceLine(event: SessionEvent): string | null {
  if (event.type === 'user/message' && event.data.source?.kind === 'user') {
    const text = captureText('user', event.data)
    return text === null ? null : `USER: ${text}`
  }
  if (event.type === 'assistant/message') {
    const text = captureText('assistant', event.data.message)
    return text === null ? null : `ASSISTANT: ${text}`
  }
  return null
}

function locateQuote(events: readonly SessionEvent[], quote: string): SourceContext {
  const needle = normalized(quote)
  if (needle.length === 0 || needle.length > MAX_CONTEXT) return { state: 'not-found' }
  const parts: Array<{ start: number; end: number; seq: number; text: string }> = []
  let length = 0
  for (const event of events) {
    const line = sourceLine(event)
    if (line === null) continue
    const text = normalized(stripMemoryTags(redactSecrets(line)))
    parts.push({ start: length, end: length + text.length, seq: event.seq, text })
    length += text.length + 1
  }
  const transcript = parts.map(part => part.text).join(' ')
  const anchor = transcript.indexOf(needle)
  if (anchor < 0) return { state: 'not-found' }
  if (transcript.indexOf(needle, anchor + 1) >= 0) return { state: 'ambiguous' }
  const tail = anchor + needle.length
  const first = parts.findIndex(part => part.end > anchor)
  const last = parts.findLastIndex(part => part.start < tail)
  // Include at most one neighboring turn on either side, keeping the verified quote in view.
  const begin = Math.max(parts[Math.max(0, first - 1)]!.start, anchor - Math.floor((MAX_CONTEXT - needle.length) / 2))
  const end = Math.min(parts[Math.min(parts.length - 1, last + 1)]!.end, begin + MAX_CONTEXT)
  const text = transcript.slice(begin, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').trim()
  const fromSequence = parts.find(part => part.end > begin)?.seq
  const toSequence = parts.findLast(part => part.start < end)?.seq
  return { state: 'available', text, fromSequence, toSequence }
}

export async function readSourceContext(ctx: Context, evidence: MemoryEvidence | undefined, cwd: string | undefined, signal?: AbortSignal): Promise<SourceContext> {
  if (evidence === undefined) return { state: 'no-saved-source' }
  if (!cwd) return { state: 'outside-workspace' }
  const store = ctx.get('sessionPersistence') as SourcePersistence | undefined
  if (store === undefined) return { state: 'unavailable' }
  const timeout = AbortSignal.timeout(3_000)
  const limit = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  const id = evidence.sessionId as SessionId
  const workspace = projectKey(cwd)
  const sameWorkspace = (header: SessionHeader): boolean => header.id === id && !!header.cwd && projectKey(header.cwd) === workspace
  try {
    limit.throwIfAborted()
    const source = await store.stat(id, { signal: limit })
    if (source === undefined) return { state: 'missing' }
    if (!sameWorkspace(source.header)) return { state: 'outside-workspace' }
    if (source.formatStatus === 'migration-required') return { state: 'unavailable' }
    if ((source.sizeBytes ?? 0) > MAX_ARCHIVE_BYTES) return { state: 'read-limit' }
    const handle = await store.open(id, 'read', { signal: limit })
    try {
      if (!sameWorkspace(handle.header)) return { state: 'outside-workspace' }
      // Use the child's own events only. The parent may be in another workspace.
      const inherited = handle.header.isSeeded === true ? handle.inheritedEventCount : 0
      if (!Number.isSafeInteger(inherited) || inherited < 0) return { state: 'unavailable' }
      const offset = Math.max(inherited, (source.eventCount ?? 0) - MAX_EVENTS)
      const { events } = await handle.read(offset, MAX_EVENTS, { signal: limit })
      limit.throwIfAborted()
      return locateQuote(events.slice(0, MAX_EVENTS), evidence.quote)
    } finally {
      await handle.close()
    }
  } catch { return { state: 'unavailable' } }
}
