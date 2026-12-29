import { describe, expect, it } from 'vitest'
import type { PanelGroup } from '../src/client/panel-model.tsx'
import {
  LIBRARY_STACK_BREAKPOINT, orderProjects, pruneExpanded, toggleExpanded, visibleProject,
} from '../src/client/library-groups.ts'

function group(key: string, overrides: Partial<PanelGroup> = {}): PanelGroup {
  return { key, scope: 'user', slug: key, memories: [], indexBytes: 0, ...overrides }
}

const current = (key: string, name: string): { group: PanelGroup; name: string } =>
  ({ group: group(key, { scope: 'project', slug: name, current: true }), name })
const user = (key: string, name: string): { group: PanelGroup; name: string } =>
  ({ group: group(key, { scope: 'user', slug: name }), name })
const project = (key: string, name: string): { group: PanelGroup; name: string } =>
  ({ group: group(key, { scope: 'project', slug: name }), name })

const order = (rows: Array<{ group: PanelGroup; name: string }>): string[] =>
  orderProjects(rows, group => group.slug).map(row => row.group.key)

describe('orderProjects', () => {
  it('keeps user memory above a preferred search result without changing which project opens', () => {
    const rows = [project('a', 'Alpha'), current('c', 'Current'), user('u', 'User'), project('z', 'Zeta')]
    const keys = (preferred: string) => orderProjects(rows, g => g.slug, preferred).map(row => row.group.key)
    expect(keys('z')).toEqual(['u', 'z', 'a', 'c'])
    expect(keys('u')).toEqual(['u', 'a', 'c', 'z'])
    expect(keys('absent')).toEqual(['u', 'a', 'c', 'z'])
    expect(visibleProject(keys('z'), null, 'query', null, 'z')).toBe('z')
    expect(visibleProject(keys('z'), 'z', 'query', { filter: 'query', key: 'a' }, 'z')).toBe('a')
    expect(visibleProject(keys('z'), null, 'query', { filter: 'query', key: null }, 'z')).toBeNull()
    expect(visibleProject(keys('absent'), null, 'query', null, 'absent')).toBe('u')
  })

  it('pins user memory and orders every project by name regardless of the active session', () => {
    const rows = [project('z', 'Zeta'), user('u1', 'User one'), project('a', 'Alpha'), current('c', 'Current'), user('u2', 'User two')]
    expect(order(rows)).toEqual(['u1', 'u2', 'a', 'c', 'z'])
  })

  it('orders the remaining projects with locale-aware name comparison', () => {
    const rows = [project('b', 'Beta'), project('a', 'alpha'), project('g', 'Gamma')]
    expect(order(rows)).toEqual(['a', 'b', 'g'])
  })

  it('does not mutate the input and returns an empty list for no rows', () => {
    const rows = [project('b', 'Beta'), project('a', 'Alpha')]
    const snapshot = rows.map(row => row.group.key)
    order(rows)
    expect(rows.map(row => row.group.key)).toEqual(snapshot)
    expect(orderProjects([], group => group.key)).toEqual([])
  })

  it('keeps the given order between two entries with the same name', () => {
    const rows = [project('first', 'Same'), project('second', 'Same')]
    expect(order(rows)).toEqual(['first', 'second'])
  })
})

describe('toggleExpanded', () => {
  it('opens a project from the collapsed state', () => {
    expect(toggleExpanded(null, 'a')).toBe('a')
  })

  it('replaces the open project when another one is clicked', () => {
    expect(toggleExpanded('a', 'b')).toBe('b')
  })

  it('collapses the open project when its own header is clicked again', () => {
    expect(toggleExpanded('a', 'a')).toBeNull()
  })

  it('never keeps two projects open at once', () => {
    let state: string | null = null
    for (const key of ['a', 'b', 'c', 'd']) {
      state = toggleExpanded(state, key)
      expect(state).toBe(key)
    }
    expect(toggleExpanded(state, 'd')).toBeNull()
  })
})

describe('visibleProject', () => {
  const projects = ['alpha', 'beta']
  it('opens the first available project until the reader chooses or collapses one', () => {
    expect(visibleProject([], undefined, '', null)).toBeNull()
    expect(visibleProject(projects, undefined, '', null)).toBe('alpha')
    expect(visibleProject(projects, null, '', null)).toBeNull()
  })

  it('restores the browsing selection after clearing a search', () => {
    expect(visibleProject(['beta'], 'alpha', 'query', null)).toBe('beta')
    expect(visibleProject(projects, 'alpha', '', { filter: 'query', key: 'beta' })).toBe('alpha')
  })

  it('opens the first match and allows switching or folding during search', () => {
    const first = visibleProject(projects, null, 'q', null)
    expect(first).toBe('alpha')
    const next = { filter: 'q', key: toggleExpanded(first, 'beta') }
    expect(visibleProject(projects, null, 'q', next)).toBe('beta')
    expect(visibleProject(projects, null, 'q', { filter: 'q', key: toggleExpanded(next.key, 'beta') })).toBeNull()
  })

  it('handles empty, late and changing results without opening stale projects', () => {
    const old = { filter: 'q', key: 'beta' }
    expect(visibleProject([], null, 'q', old)).toBeNull()
    expect(visibleProject(['alpha'], null, 'q', old)).toBe('alpha')
    expect(visibleProject(projects, null, 'q', old)).toBe('beta')
    expect(visibleProject(projects, null, 'different', old)).toBe('alpha')
  })
})

describe('pruneExpanded', () => {
  it('keeps the open project while it is still listed', () => {
    expect(pruneExpanded('a', ['a', 'b'])).toBe('a')
  })

  it('clears the open project once it disappears from the list', () => {
    expect(pruneExpanded('a', ['b', 'c'])).toBeNull()
    expect(pruneExpanded('a', [])).toBeNull()
  })

  it('stays collapsed when nothing is open', () => {
    expect(pruneExpanded(null, ['a'])).toBeNull()
  })
})

describe('LIBRARY_STACK_BREAKPOINT', () => {
  it('stacks into a single column only at 600px or narrower', () => {
    expect(LIBRARY_STACK_BREAKPOINT).toBe(600)
  })
})
