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
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    requests.push({ pathname: new URL(path, base).pathname, method: init?.method ?? 'GET' })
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
  await api!.write({ name: 'path-test', type: 'project', description: 'Path test', scope: 'project', body: 'content' })
  await api!.extractNow('test-session')
  expect(requests).toEqual([
    { pathname: `${prefix}api/auto-memory/groups.list`, method: 'GET' },
    { pathname: `${prefix}api/auto-memory/memory.write`, method: 'POST' },
    { pathname: `${prefix}api/auto-memory/consolidation.run`, method: 'POST' },
  ])
})
