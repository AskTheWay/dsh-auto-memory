import { describe, expect, it } from 'vitest'
import type { PanelEntry, PanelGroup, PanelMemory } from '../src/client/panel-model.tsx'
import { BUCKET_ORDER, groupByTrustState, trustBucket } from '../src/client/library-groups.ts'

function memory(name: string, overrides: Partial<PanelMemory> = {}): PanelMemory {
  return {
    name,
    description: `description for ${name}`,
    type: 'feedback',
    pinned: false,
    disabled: false,
    stale: false,
    expired: false,
    aging: false,
    reads: 0,
    bytes: 100,
    ...overrides,
  }
}

function group(key: string): PanelGroup {
  return { key, scope: 'user', slug: key, memories: [], indexBytes: 0 }
}

function entry(name: string, overrides: Partial<PanelMemory> = {}): PanelEntry {
  return { group: group('g'), memory: memory(name, overrides) }
}

describe('trustBucket', () => {
  it('maps explicit trust states to their buckets', () => {
    expect(trustBucket(memory('a', { status: 'verified' }))).toBe('verified')
    expect(trustBucket(memory('a', { status: 'candidate' }))).toBe('candidate')
    expect(trustBucket(memory('a', { status: 'disputed' }))).toBe('disputed')
    expect(trustBucket(memory('a', { status: 'superseded' }))).toBe('superseded')
  })

  it('falls back to the active bucket when no trust state is set', () => {
    expect(trustBucket(memory('a'))).toBe('active')
  })
})

describe('groupByTrustState', () => {
  it('omits empty buckets and emits buckets in canonical order', () => {
    const entries = [entry('v', { status: 'verified' }), entry('c', { status: 'candidate' })]
    const groups = groupByTrustState(entries)
    expect(groups.map(g => g.bucket)).toEqual(['verified', 'candidate'])
  })

  it('places records without a trust state in the active bucket last', () => {
    const entries = [entry('a'), entry('v', { status: 'verified' })]
    const groups = groupByTrustState(entries)
    expect(groups.map(g => g.bucket)).toEqual(['verified', 'active'])
  })

  it('sorts records alphabetically by title within a bucket, then by name', () => {
    const entries = [
      entry('zeta', { title: 'Beta', status: 'verified' }),
      entry('alpha', { title: 'Alpha', status: 'verified' }),
      entry('mid', { status: 'verified' }),
    ]
    const groups = groupByTrustState(entries)
    expect(groups[0]?.entries.map(e => e.memory.name)).toEqual(['alpha', 'zeta', 'mid'])
  })

  it('returns no groups for an empty input', () => {
    expect(groupByTrustState([])).toEqual([])
  })

  it('covers every bucket in BUCKET_ORDER', () => {
    expect(BUCKET_ORDER).toEqual(['verified', 'candidate', 'disputed', 'superseded', 'active'])
  })
})
