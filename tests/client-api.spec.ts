import { afterEach, expect, it, vi } from 'vitest'
import { apply, PANEL_CSS, type MemoryFace } from '../src/client/index.ts'
import { ConsolidationDetails } from '../src/client/MemoryActivity.tsx'

afterEach(() => vi.unstubAllGlobals())

it('主按钮使用宿主成对的底色和前景色', () => {
  expect(PANEL_CSS).toContain('background: var(--dsw-alias-button-primary-fill, #315fb3)')
  expect(PANEL_CSS).toContain('color: var(--dsw-alias-label-primary-foreground, #fff)')
  expect(PANEL_CSS).not.toContain('--dsw-alias-label-inverse')
})

it('活动面板区分没有运行记录、零候选和重要度过滤', () => {
  const translate = vi.fn((key: string, _params?: Record<string, string | number>) => key)
  const run = { kind: 'consolidation', ts: 1, cwd: '/project', sessionId: 'session', outcome: 'completed', candidates: 0, written: 0 } as const
  ConsolidationDetails({ enabled: true, run: null, t: translate })
  expect(translate).toHaveBeenCalledWith('auditRunEmpty')
  translate.mockClear()
  ConsolidationDetails({ enabled: true, run, t: translate })
  expect(translate).toHaveBeenCalledWith('auditRunNoCandidates')
  expect(translate).not.toHaveBeenCalledWith('auditRunEmpty')
  translate.mockClear()
  ConsolidationDetails({ enabled: true, run: { ...run, candidates: 2,
    filters: { minImportance: 7, belowImportance: 2, chitchat: 0, invalid: 0 } }, t: translate })
  expect(translate).toHaveBeenCalledWith('auditRunBelowImportance', { count: 2, threshold: 7 })
  expect(translate).not.toHaveBeenCalledWith('auditRunNoCandidates')
})

it.each(['/', '/dsh/'])('面板的读写请求遵循宿主文档基址 %s', async prefix => {
  const base = new URL(prefix, 'https://host.test')
  const requests: Array<{ pathname: string; method: string }> = []
  const target = { scope: 'project', slug: '--other--', name: 'path-test' }
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, base)
    requests.push({ pathname: url.pathname, method: init?.method ?? 'GET' })
    if (url.pathname.endsWith('/memory.read')) expect(Object.fromEntries(url.searchParams)).toEqual(target)
    if (url.pathname.endsWith('/memory.write') || url.pathname.endsWith('/memory.delete')) {
      const payload = JSON.parse(String(init?.body))
      expect(payload).toMatchObject(target)
      expect(payload).not.toHaveProperty('cwd')
    }
    return Response.json({ groups: [] })
  }))

  let api: MemoryFace | undefined
  const context = {
    effect() {},
    locale: { bind: () => (key: string) => key },
    get: () => undefined,
    slots: {
      inject: (name: string, register: () => void) => { if (name === 'main') register() },
      register: (slot: { inject: () => MemoryFace }) => { api = slot.inject() },
    },
  } as unknown as Parameters<typeof apply>[0]
  apply(context)
  expect(api).toBeDefined()
  await api!.list()
  await api!.read(target)
  await api!.write({ ...target, type: 'project', description: 'Path test', body: 'content' })
  await api!.del(target)
  await api!.extractNow('test-session')
  expect(requests).toEqual([
    { pathname: `${prefix}api/auto-memory/groups.list`, method: 'GET' },
    { pathname: `${prefix}api/auto-memory/memory.read`, method: 'GET' },
    { pathname: `${prefix}api/auto-memory/memory.write`, method: 'POST' },
    { pathname: `${prefix}api/auto-memory/memory.delete`, method: 'POST' },
    { pathname: `${prefix}api/auto-memory/consolidation.run`, method: 'POST' },
  ])
})
