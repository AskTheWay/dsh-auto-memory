import type { PanelGroup } from './panel-model.tsx'

/**
 * Pure helpers for the library sidebar. The top level is the project (workspace)
 * list: the current project first, then the user scope, then the rest by name.
 */
export function orderProjects<T extends { group: PanelGroup }>(rows: readonly T[], name: (group: PanelGroup) => string): T[] {
  return [...rows].sort((a, b) => Number(b.group.current === true) - Number(a.group.current === true)
    || Number(b.group.scope === 'user') - Number(a.group.scope === 'user')
    || name(a.group).localeCompare(name(b.group)))
}

/**
 * Accordion state for the project list: null means every project is collapsed.
 * Opening another project replaces the previous key; clicking the open one collapses it.
 */
export function toggleExpanded(current: string | null, key: string): string | null {
  return current === key ? null : key
}

/** The accordion starts with every project folded. */
export const INITIAL_EXPANDED_KEY: string | null = null

/** Search and filters have a temporary accordion, independent of browsing. */
export function visibleProject(
  keys: readonly string[], expanded: string | null, filter: string,
  override: { filter: string; key: string | null } | null,
): string | null {
  if (!filter) return pruneExpanded(expanded, keys)
  if (override?.filter === filter) {
    if (override.key === null || keys.includes(override.key)) return override.key
  }
  return keys[0] ?? null
}

/** Drop an expansion whose project disappeared after a refresh or a filter change. */
export function pruneExpanded(expandedKey: string | null, keys: Iterable<string>): string | null {
  if (expandedKey === null) return null
  for (const key of keys) if (key === expandedKey) return expandedKey
  return null
}

/** Width at or below which the library stacks into list/detail; shared with the stylesheet. */
export const LIBRARY_STACK_BREAKPOINT = 600
