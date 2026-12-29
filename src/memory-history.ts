export const MEMORY_HISTORY_LIMIT = 12
export const HISTORY_ISSUES = ['missing', 'unconfirmed', 'conflict', 'cycle', 'limit'] as const

type HistoryIssue = { kind: typeof HISTORY_ISSUES[number]; name: string; related?: string[] }
interface MemoryHistory<T> {
  versions: T[]
  issues: HistoryIssue[]
  latest?: string
}
type Direction = 'previous' | 'next'
interface VersionLink {
  name: string
  status?: string
  supersedes?: string
  supersededBy?: string
}

/** Derive a chain from one scope directory. Both sides must point to each other. */
export function buildMemoryHistory<T extends VersionLink>(records: readonly T[], name: string): MemoryHistory<T> {
  const byName = Map.groupBy(records, record => record.name)
  const anchor = byName.get(name)
  if (anchor === undefined) return { versions: [], issues: [{ kind: 'missing', name }] }
  if (anchor.length > 1) return { versions: [], issues: [{ kind: 'conflict', name }] }
  const anchorRecord = anchor[0]!
  const previousLinks = Map.groupBy(records.filter(record => record.supersededBy), record => record.supersededBy!)
  const nextLinks = Map.groupBy(records.filter(record => record.supersedes), record => record.supersedes!)
  const issues: HistoryIssue[] = []
  const seen = new Set([name])

  function neighbors(record: T, direction: Direction): string[] {
    const pointer = direction === 'next' ? record.supersededBy : record.supersedes
    const claims = (direction === 'next' ? nextLinks : previousLinks).get(record.name) ?? []
    return [...new Set([...claims.map(claim => claim.name), ...(pointer ? [pointer] : [])])]
  }

  function walk(direction: Direction): T[] {
    const traversed: T[] = []
    let current = anchorRecord
    while (true) {
      const related = neighbors(current, direction)
      const next = related[0]
      if (next === undefined) {
        if (direction === 'next' && current.status === 'superseded') issues.push({ kind: 'unconfirmed', name: current.name })
        break
      }
      function stop(kind: HistoryIssue['kind'], recordName = current.name, refs = related): void {
        issues.push({ kind, name: recordName, related: refs.slice(0, 4) })
      }
      const versions = byName.get(next)
      if (related.length > 1 || (versions?.length ?? 0) > 1) { stop('conflict'); break }
      if (versions === undefined) { stop('missing'); break }
      if (seen.has(next)) { stop('cycle'); break }
      const neighbor = versions[0]!
      const opposite = neighbors(neighbor, direction === 'next' ? 'previous' : 'next')
      if (opposite.length > 1) { stop('conflict', neighbor.name, opposite); break }
      const [before, after] = direction === 'next' ? [current, neighbor] : [neighbor, current]
      if (before.status !== 'superseded' || before.supersededBy !== after.name || after.supersedes !== before.name) {
        stop('unconfirmed')
        break
      }
      if (seen.size >= MEMORY_HISTORY_LIMIT) { stop('limit'); break }
      seen.add(next)
      traversed.push(neighbor)
      current = neighbor
    }
    return traversed
  }

  const versions = [...walk('previous').reverse(), anchorRecord, ...walk('next')]
  const latest = issues.length === 0 && versions.length > 1 ? versions.at(-1)!.name : undefined
  return { versions, issues, ...(latest === undefined ? {} : { latest }) }
}

export function isMemoryTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000
}

/** Accept an ISO timestamp with a known offset. Date.parse alone normalizes some invalid dates. */
export function parseMemoryInstant(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:[0-5]\d)$/.test(value)
    || value.endsWith('-00:00')) return undefined
  const day = value.slice(0, 10)
  const midnight = new Date(day + 'T00:00:00Z')
  if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return undefined
  const instant = Date.parse(value)
  return isMemoryTimestamp(instant) ? instant : undefined
}

type TimedVersion = Pick<VersionLink, 'name' | 'status'> & { validFrom?: number; validUntil?: number }

export type MemoryAtFailure = 'invalid-time' | 'incomplete-history' | 'unconfirmed-time' | 'conflicting-dates' | 'outside-interval' | 'disputed'
type MemoryAt<T> = { state: MemoryAtFailure } | { state: 'available'; version: T; from: number; until?: number }

/** Resolve from explicit validity metadata only. An unknown successor blocks claims about the prior interval. */
export function resolveMemoryAt<T extends TimedVersion>(history: MemoryHistory<T>, at: number, now = Date.now()): MemoryAt<T> {
  if (!isMemoryTimestamp(at) || at > now) return { state: 'invalid-time' }
  if (history.issues.length > 0 || history.versions.length === 0) return { state: 'incomplete-history' }
  let previous = 0
  let selected = -1
  for (const [index, version] of history.versions.entries()) {
    const from = version.validFrom
    if (from === undefined) continue
    if (!isMemoryTimestamp(from) || from <= previous
      || (version.validUntil !== undefined && (!isMemoryTimestamp(version.validUntil) || version.validUntil <= from))) {
      return { state: 'conflicting-dates' }
    }
    previous = from
    if (from <= at) selected = index
  }
  if (selected === -1) return { state: history.versions[0]!.validFrom === undefined ? 'unconfirmed-time' : 'outside-interval' }

  const version = history.versions[selected]!
  const next = history.versions[selected + 1]
  if (next !== undefined && next.validFrom === undefined) return { state: 'unconfirmed-time' }
  const until = Math.min(version.validUntil ?? Infinity, next?.validFrom ?? Infinity)
  if (until <= at) return { state: 'outside-interval' }
  if (version.status === 'disputed') return { state: 'disputed' }
  return { state: 'available', version, from: version.validFrom!, ...(Number.isFinite(until) ? { until } : {}) }
}

export function supersessionDate(record: { supersededMs?: number; updatedMs?: number }): string | undefined {
  const timestamp = record.supersededMs ?? record.updatedMs
  if (timestamp === undefined) return undefined
  const date = new Date(timestamp)
  return Number.isFinite(date.getTime()) ? date.toISOString().split('T')[0] : undefined
}
