import { describe, expect, it } from 'vitest'
import { buildMemoryHistory, MEMORY_HISTORY_LIMIT, parseMemoryInstant, resolveMemoryAt } from '../src/memory-history.ts'

const original = { name: 'deploy-timeout', status: 'superseded', supersededBy: 'deploy-timeout-v2', description: '30 seconds' }
const candidate = { name: 'deploy-timeout-v2', status: 'candidate', supersedes: original.name, description: '45 seconds' }

describe('Version history', () => {
  it('traverses valid links from any version and retains the disputed state on a newer one', () => {
    const v2 = { ...candidate, status: 'superseded', supersededBy: 'deploy-timeout-v3' }
    const v3 = { name: 'deploy-timeout-v3', status: 'disputed', supersedes: v2.name, description: '60 seconds' }
    for (const item of [original, v2, v3]) {
      expect(buildMemoryHistory([v3, original, v2], item.name)).toEqual({
        versions: [original, v2, v3], latest: v3.name, issues: [],
      })
    }
  })

  it('reports a missing link, an interrupted save, and a restored predecessor without inventing a newest version', () => {
    expect(buildMemoryHistory([original], original.name)).toEqual({
      versions: [original], issues: [{ kind: 'missing', name: original.name, related: [candidate.name] }],
    })
    for (const status of [undefined, 'candidate']) {
      const restored = { ...original, status, supersededBy: undefined }
      for (const item of [restored, candidate]) {
        const result = buildMemoryHistory([restored, candidate], item.name)
        expect(result.issues).toEqual([expect.objectContaining({ kind: 'unconfirmed', name: item.name })])
        expect(result.versions).toEqual([item])
        expect(result.latest).toBeUndefined()
      }
    }
  })

  it('reports branches from either end of the relation without treating candidates as an ordered sequence', () => {
    const rival = { ...candidate, name: 'other-proposed-timeout' }
    for (const item of [original, candidate, rival]) {
      const result = buildMemoryHistory([original, candidate, rival], item.name)
      expect(result.versions).toEqual([item])
      expect(result.issues).toEqual([expect.objectContaining({ kind: 'conflict', name: original.name })])
      expect(result.latest).toBeUndefined()
    }
  })

  it('stops on cycles and bounds the number of displayed versions', () => {
    const loop = [
      { ...original, supersedes: candidate.name },
      { ...candidate, status: 'superseded', supersededBy: original.name },
    ]
    expect(buildMemoryHistory(loop, original.name).issues).toContainEqual(expect.objectContaining({ kind: 'cycle' }))
    const rows = Array.from({ length: MEMORY_HISTORY_LIMIT + 2 }, (_, i) => ({
      name: `version-${i}`,
      ...(i > 0 ? { supersedes: `version-${i - 1}` } : {}),
      ...(i < MEMORY_HISTORY_LIMIT + 1 ? { status: 'superseded', supersededBy: `version-${i + 1}` } : {}),
    }))
    const result = buildMemoryHistory(rows, rows[0]!.name)
    expect(result.versions).toEqual(rows.slice(0, MEMORY_HISTORY_LIMIT))
    expect(result.issues).toContainEqual(expect.objectContaining({ kind: 'limit' }))
    expect(result.latest).toBeUndefined()
  })
})

describe('Historical lookup', () => {
  const previous = { ...original, validFrom: 100 }
  const next = { ...candidate, validFrom: 300, validUntil: 500 }

  it('uses explicit time zones and rejects invalid dates or ambiguous offsets', () => {
    expect(parseMemoryInstant('2024-02-29T09:30:00+08:00')).toBe(Date.UTC(2024, 1, 29, 1, 30))
    for (const value of ['2024-02-30T09:30Z', '2024-11-29T09:30', '2024-11-29', '2024-11-29T24:00Z',
      '2024-11-29T09:30-00:00', '2024-11-29T09:30+24:00']) expect(parseMemoryInstant(value)).toBeUndefined()
  })

  it('treats start as inclusive and the next effective time or expiry as exclusive', () => {
    const history = buildMemoryHistory([previous, next], next.name)
    expect(resolveMemoryAt(history, 99)).toEqual({ state: 'outside-interval' })
    expect(resolveMemoryAt(history, 100)).toEqual({ state: 'available', version: previous, from: 100, until: 300 })
    expect(resolveMemoryAt(history, 300)).toEqual({ state: 'available', version: next, from: 300, until: 500 })
    expect(resolveMemoryAt(history, 500)).toEqual({ state: 'outside-interval' })
    expect(resolveMemoryAt(history, 320, 310)).toEqual({ state: 'invalid-time' })
  })

  it('keeps a gap between expiry and the next version and rejects a disputed match', () => {
    const expired = { ...previous, validUntil: 200 }
    const disputed = { ...next, status: 'disputed' }
    const history = buildMemoryHistory([expired, disputed], expired.name)
    expect(resolveMemoryAt(history, 199)).toEqual({ state: 'available', version: expired, from: 100, until: 200 })
    expect(resolveMemoryAt(history, 200)).toEqual({ state: 'outside-interval' })
    expect(resolveMemoryAt(history, 300)).toEqual({ state: 'disputed' })
  })

  it('handles incomplete dates without treating file timestamps as effective', () => {
    const legacy = { ...original, createdMs: 10, updatedMs: 100 }
    const incomplete = buildMemoryHistory([legacy, next], next.name)
    expect(resolveMemoryAt(incomplete, 101)).toEqual({ state: 'unconfirmed-time' })
    expect(resolveMemoryAt(incomplete, 315)).toMatchObject({ state: 'available', version: next })
    expect(resolveMemoryAt(buildMemoryHistory([previous, candidate], candidate.name), 101)).toEqual({ state: 'unconfirmed-time' })
    expect(resolveMemoryAt(buildMemoryHistory([previous, { ...next, validFrom: 100 }], next.name), 310))
      .toEqual({ state: 'conflicting-dates' })
    const restored = { ...previous, status: 'candidate', supersededBy: undefined }
    expect(resolveMemoryAt(buildMemoryHistory([restored, next], next.name), 310)).toEqual({ state: 'incomplete-history' })
  })
})
