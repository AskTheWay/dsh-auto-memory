import { entryTitle, type PanelEntry, type PanelMemory } from './panel-model.tsx'

/**
 * Trust-state buckets for the library sidebar. Records are grouped by their
 * explicit trust status; records without one fall into the "active" bucket.
 * Order: verified -> candidate -> disputed -> superseded -> active.
 */
export type TrustBucket = 'verified' | 'candidate' | 'disputed' | 'superseded' | 'active'

export const BUCKET_ORDER: TrustBucket[] = ['verified', 'candidate', 'disputed', 'superseded', 'active']

export interface TrustGroup {
  bucket: TrustBucket
  entries: PanelEntry[]
}

export function trustBucket(memory: PanelMemory): TrustBucket {
  if (memory.status === 'verified') return 'verified'
  if (memory.status === 'candidate') return 'candidate'
  if (memory.status === 'disputed') return 'disputed'
  if (memory.status === 'superseded') return 'superseded'
  return 'active'
}

/**
 * Group entries into trust-state buckets for the sidebar. Within a bucket,
 * records sort alphabetically by title (case-insensitive), then by name.
 * Empty buckets are omitted so the sidebar only shows non-empty groups.
 */
export function groupByTrustState(entries: PanelEntry[]): TrustGroup[] {
  const buckets = new Map<TrustBucket, PanelEntry[]>()
  for (const entry of entries) {
    const bucket = trustBucket(entry.memory)
    const list = buckets.get(bucket)
    if (list === undefined) buckets.set(bucket, [entry])
    else list.push(entry)
  }
  const groups: TrustGroup[] = []
  for (const bucket of BUCKET_ORDER) {
    const list = buckets.get(bucket)
    if (list === undefined || list.length === 0) continue
    const sorted = [...list].sort((a, b) => entryTitle(a.memory).toLowerCase().localeCompare(entryTitle(b.memory).toLowerCase())
      || a.memory.name.localeCompare(b.memory.name))
    groups.push({ bucket, entries: sorted })
  }
  return groups
}
