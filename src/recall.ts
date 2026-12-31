import { words } from './matching.ts'
import { rankRecall, recallTokenKey, type RecallOptions, type RecallToken } from './recall-ranking.ts'
import { isExpired } from './store.ts'
import type { MemoryRecord, MemoryScope, MemoryStatus } from './types.ts'
import { availableForRecall } from './procedure.ts'

type RecallRecord = Pick<MemoryRecord, 'status' | 'disabled' | 'validUntil' | 'supersededBy' | 'event' | 'occurredOn'>

export interface RecallState {
  status?: MemoryStatus
  disabled?: boolean
  expired?: boolean
  supersededBy?: string
  event?: boolean
  occurredOn?: string
}

/** 保留历史条目的可查性，给摘要、正文和链接提供同一套状态。 */
export function recallState(record: RecallRecord, now: number): RecallState {
  return {
    ...(record.event ? { event: true as const, ...(record.occurredOn ? { occurredOn: record.occurredOn } : {}) } : {}),
    ...(record.status === undefined ? {} : { status: record.status }),
    ...(record.disabled === true ? { disabled: true } : {}),
    ...(isExpired(record, now) ? { expired: true } : {}),
    ...(record.supersededBy === undefined ? {} : { supersededBy: record.supersededBy }),
  }
}

export function recallNotes(state: RecallState, supersededOn?: string): string {
  const notes: string[] = []
  if (state.event) notes.push(state.occurredOn ? 'EVENT ' + state.occurredOn : 'EVENT (exact date unknown)')
  if (state.status === 'candidate') notes.push('CANDIDATE (unverified)')
  if (state.status === 'verified') notes.push('VERIFIED')
  if (state.status === 'disputed') notes.push('DISPUTED (confirm before relying on it)')
  if (state.status === 'superseded' || state.supersededBy !== undefined) {
    const successor = state.supersededBy === undefined ? '' : ` by ${JSON.stringify(state.supersededBy)}`
    const date = supersededOn ? ` on ${supersededOn}` : ''
    notes.push(`SUPERSEDED${successor}${date} (historical)`)
  }
  if (state.expired === true) notes.push('EXPIRED (historical; re-confirm before relying on it)')
  if (state.disabled === true) notes.push('DISABLED (excluded from automatic injection)')
  return notes.length === 0 ? '' : ` [${notes.join(' | ')}]`
}

const EXCERPT_LIMIT = 120
const EXCERPT_WINDOW = EXCERPT_LIMIT - 2 // 留两个位置给首尾省略号

type ExcerptHit = { term: string; start: number; end: number; weight: number }

function* libraryExcerptHits(compact: string, queryWords: ReadonlySet<string>): Generator<ExcerptHit> {
  for (const match of compact.matchAll(/[a-z0-9一-鿿]+/gi)) {
    const term = match[0].toLowerCase()
    if (term.length > 1 && /^[一-鿿]+$/.test(term)) {
      for (let i = 0; i + 1 < term.length; i++) {
        const bigram = term.slice(i, i + 2)
        if (queryWords.has(bigram)) yield { term: bigram, start: match.index + i, end: match.index + i + 2, weight: 1 }
      }
    } else if (term.length <= EXCERPT_WINDOW && queryWords.has(term)) {
      yield { term, start: match.index, end: match.index + term.length, weight: 1 }
    }
  }

}

function* recallExcerptHits(tokens: Iterable<RecallToken>, weights: ReadonlyMap<string, number>): Generator<ExcerptHit> {
  for (const token of tokens) {
    const key = recallTokenKey(token)
    const weight = weights.get(key)
    if (weight !== undefined) yield { ...token, term: key, weight }
  }
}

/** Find a window maximizing distinct matched terms, even when token spans overlap. */
function matchingExcerpt(body: string, fallback: string, locate: (text: string) => Iterable<ExcerptHit>, literal?: string): string {
  const compact = (body.trim() || fallback).replace(/\s+/g, ' ').trim()
  if (compact.length <= EXCERPT_LIMIT) return compact

  const lastStart = compact.length - EXCERPT_WINDOW
  const literalStart = literal === undefined ? -1 : compact.toLowerCase().indexOf(literal)
  let start = 0
  if (literalStart >= 0) {
    start = Math.max(0, Math.min(literalStart - 20, lastStart))
  } else {
    // Each hit is contained by windows whose start lies in [end - window, start].
    const events: Array<{ offset: number; delta: number; hit: ExcerptHit }> = []
    for (const hit of locate(compact)) {
      const first = Math.max(0, hit.end - EXCERPT_WINDOW)
      const last = Math.min(hit.start, lastStart)
      if (first <= last) events.push({ offset: first, delta: 1, hit }, { offset: last + 1, delta: -1, hit })
    }
    events.sort((a, b) => a.offset - b.offset)
    const counts = new Map<string, number>()
    let score = 0
    let best = 0
    let bestStart = 0
    let bestEnd = -1
    for (const [i, { offset, delta, hit }] of events.entries()) {
      const before = counts.get(hit.term) ?? 0
      const count = before + delta
      if (count === 0) counts.delete(hit.term)
      else counts.set(hit.term, count)
      if (before === 0 || count === 0) score += delta * hit.weight
      const next = events[i + 1]?.offset
      if (next === undefined || next === offset) continue
      if (score > best + 1e-9) {
        best = score
        bestStart = offset
        bestEnd = next - 1
      } else if (Math.abs(score - best) <= 1e-9 && offset === bestEnd + 1) {
        bestEnd = next - 1
      }
    }
    start = bestEnd === lastStart ? lastStart : Math.max(bestStart, bestEnd - 16)
  }
  const end = start + EXCERPT_WINDOW
  const excerpt = compact.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').trim()
  return `${start > 0 ? '…' : ''}${excerpt}${end < compact.length ? '…' : ''}`
}

export const LIBRARY_QUERY_LIMIT = 256

export interface LibrarySearchHit {
  name: string
  scope: MemoryScope
  slug: string
  field: 'body' | 'keywords'
  excerpt: string
}

/** 面板按完整短语或所有词匹配正文；短语也可命中代码标识符的一部分。 */
export function searchLibrary(records: readonly MemoryRecord[], query: string, slug: string): LibrarySearchHit[] {
  const phrase = query.trim().replace(/\s+/g, ' ').toLowerCase()
  if (phrase.length === 0) return []
  const terms = words(phrase)
  const matches = (text: string): boolean => {
    if (text.replace(/\s+/g, ' ').toLowerCase().includes(phrase)) return true
    const tokens = words(text)
    return terms.size > 0 && [...terms].every(term => tokens.has(term))
  }
  return records.flatMap(record => {
    const keywords = record.keywords?.join(', ') ?? ''
    const field = matches(record.body) ? 'body' : matches(keywords) ? 'keywords' : null
    if (field === null) return []
    const excerpt = matchingExcerpt(field === 'body' ? record.body : keywords, '', text => libraryExcerptHits(text, terms), phrase)
    return [{ name: record.name, scope: record.scope, slug, field, excerpt }]
  })
}

/** 只为最终返回的 8 条生成正文摘要，并复用排名中的词权重。 */
export function searchRecall(records: readonly (MemoryRecord & { project?: string })[], query: string, now: number, options?: RecallOptions) {
  const { matches, evidenceWeights, excerptTokens } = rankRecall(records.filter(record => availableForRecall(record, now)), query, options)
  return matches.map(({ record, score }) => ({
    name: record.name, description: record.description, type: record.type, scope: record.scope,
    score: score / (1 + score),
    ...(record.project !== undefined ? { project: record.project } : {}),
    ...(record.procedure === true ? { procedure: true as const } : {}),
    excerpt: matchingExcerpt(record.body, record.description, text => recallExcerptHits(excerptTokens(text), evidenceWeights)),
    ...recallState(record, now),
  }))
}
