import { describe, expect, it, vi } from 'vitest'
import { groupName, type PanelGroup, type Translate } from '../src/client/panel-model.tsx'
import { withWorkspaceTitles, workspaceSource } from '../src/client/workspace-names.ts'
import { legacyProjectKey } from '../src/legacy-project-key.ts'

const t: Translate = (key, args) => key === 'legacyProjectName' ? `旧版 · ${args?.name}` : key
function project(path?: string, fields: Partial<PanelGroup> = {}): PanelGroup {
  return { scope: 'project', key: 'k', slug: '--encoded--', workspaceCwd: path, memories: [], indexBytes: 0, ...fields }
}

describe('workspace names', () => {
  it('localizes the automatic title with the sidebar key and respects a rename of the same directory', () => {
    const path = 'D:/work/default-workspace'
    const groups = [project(path)]
    const label = (title: string, localized: string) => {
      const [group] = withWorkspaceTitles(groups, path, [{ path, title }])
      return groupName(group!, path, key => key === 'workspace.defaultName' ? localized : key)
    }
    expect(label('default-workspace', '默认工作区')).toBe('默认工作区')
    expect(label('default-workspace', 'Default workspace')).toBe('Default workspace')
    expect(label('我的工作台', '默认工作区')).toBe('我的工作台')
    expect(label('default-workspace-copy', '默认工作区')).toBe('default-workspace-copy')
  })

  it('uses the sidebar titles by path even for renamed folders and workspaces without sessions', () => {
    const groups = [project(undefined, { current: true }), project('E:/代码/demo'), project('/home/demo')]
    const cwd = 'D:/default-workspace/'
    const items = [
      { path: 'd:\\default-workspace', title: '默认工作区' },
      { path: 'E:/代码/demo', title: '客户端' },
      { path: '/home/demo', title: '文档' },
    ]
    const named = withWorkspaceTitles(groups, cwd, items)
    expect(named.map(g => groupName(g, cwd, t))).toEqual(['默认工作区', '客户端', '文档'])
    expect(named.map(g => g.slug)).toEqual(groups.map(g => g.slug))
    expect(groups[0]!.workspaceTitle).toBeUndefined()
  })

  it('retains distinct path identities, user scope, and readable fallbacks', () => {
    const user = project(undefined, { scope: 'user' })
    const groups = [user, project('/x/Demo'), project('C:/工作/设计'), project(undefined, { current: true })]
    const named = withWorkspaceTitles(groups, '/repo', [{ path: '/x/demo', title: 'Other' }])
    expect(named[0]).toBe(user)
    expect(named.map(g => groupName(g, '/repo', t))).toEqual(['userScopeShort', 'Demo', '设计', 'repo'])
    const hint = project(undefined, { slug: `--~4E2D~6587~p2~${'f'.repeat(64)}--` })
    expect(groupName(hint, undefined, t)).toBe('中文')
  })

  it('shows all titles when workspaces share a memory directory', () => {
    const named = withWorkspaceTitles([project('/same')], undefined, [
      { path: '/same', title: '开发' }, { path: '/same', title: '测试' },
    ])
    expect(named[0]?.workspaceTitle).toBe('开发 / 测试')
  })

  it('resolves legacy titles only for an unambiguous directory', () => {
    const old = project(undefined, { slug: legacyProjectKey('/a/中文'), legacy: true })
    const items = [{ path: '/a/中文', title: '作品集' }]
    expect(groupName(withWorkspaceTitles([old], undefined, items)[0]!, undefined, t)).toBe('旧版 · 作品集')
    items.push({ path: '/a-中文', title: '其他' })
    expect(groupName(withWorkspaceTitles([old], undefined, items)[0]!, undefined, t)).toBe('旧版 · a-中文')
  })

  it('follows workspace renames and releases the subscription', () => {
    const listeners = new Set<() => void>()
    const list = {
      items: [{ path: '/docs', title: '旧名' }],
      getSnapshot() { return { items: this.items } },
      subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    }
    const source = workspaceSource({ list })
    const render = () => withWorkspaceTitles([project('/docs')], undefined, source.getSnapshot())[0]?.workspaceTitle
    const update = vi.fn(render)
    const stop = source.subscribe(update)
    expect(render()).toBe('旧名')
    list.items = [{ path: '/docs', title: '新名' }]
    listeners.forEach(fn => fn())
    expect(update).toHaveReturnedWith('新名')
    stop()
    expect(listeners.size).toBe(0)
    const absent = workspaceSource(undefined)
    expect(absent.getSnapshot()).toBe(absent.getSnapshot())
    absent.subscribe(update)()
  })
})
