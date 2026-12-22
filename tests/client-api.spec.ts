import { afterEach, expect, it, vi } from 'vitest'
import { apply, type MemoryFace } from '../src/client/index.ts'

afterEach(() => vi.unstubAllGlobals())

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
  expect(requests).toEqual([
    { pathname: `${prefix}api/auto-memory/groups.list`, method: 'GET' },
    { pathname: `${prefix}api/auto-memory/memory.write`, method: 'POST' },
  ])
})
