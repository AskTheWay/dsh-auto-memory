import { legacyProjectKey } from '../legacy-project-key.ts'
import type { PanelGroup } from './panel-model.tsx'

// Structural subset of the optional DSH workspaces.list service. Older hosts may lack it.
interface Workspace { readonly path: string; readonly title: string }
interface WorkspaceList {
  getSnapshot(): { readonly items: readonly Workspace[] }
  subscribe(listener: () => void): () => void
}

const empty: readonly Workspace[] = []
export function workspaceSource(service: { list?: WorkspaceList } | undefined) {
  const list = service?.list
  return {
    getSnapshot: () => list?.getSnapshot?.()?.items ?? empty,
    subscribe: (listener: () => void) => list?.subscribe?.(listener) ?? (() => {}),
  }
}

// Match by directory, never by display title. Directory case can matter even on Windows.
function pathKey(path: string): string {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/.test(path)
  const value = windows ? path.replace(/\\/g, '/').replace(/^[A-Z]:/, drive => drive.toLowerCase()) : path
  return value.replace(/\/+$/, '') || '/'
}

export function withWorkspaceTitles(groups: PanelGroup[], cwd: string | undefined, items: readonly Workspace[]): PanelGroup[] {
  if (!items.length) return groups
  const titles = new Map<string, Set<string>>()
  const legacyPaths = new Map<string, string | null>()
  for (const { path, title } of items) {
    if (!path || !title?.trim()) continue
    const key = pathKey(path)
    const names = titles.get(key) ?? new Set<string>()
    names.add(title)
    titles.set(key, names)
    // Old memory directories have no saved path. Never guess between colliding legacy keys.
    const slug = legacyProjectKey(path)
    legacyPaths.set(slug, !legacyPaths.has(slug) || legacyPaths.get(slug) === key ? key : null)
  }
  return groups.map(group => {
    if (group.scope !== 'project') return group
    const path = group.workspaceCwd ?? (group.current ? cwd : undefined)
    const key = path ? pathKey(path) : group.legacy ? legacyPaths.get(group.slug) : undefined
    const names = key && titles.get(key)
    return names ? { ...group, workspaceTitle: [...names].join(' / ') } : group
  })
}
