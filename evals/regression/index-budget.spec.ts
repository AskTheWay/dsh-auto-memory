/**
 * 默认产品预算下的注入曲线与查询引导对照。
 * 回答:记忆攒到几十上百条时,注入是否仍被预算控制?软淘汰是否让曲线回落?
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryStore, INDEX_FILENAME } from '../../src/store.ts'
import { DEFAULT_MAX_BYTES } from '../../src/budget.ts'
import { Config } from '../../src/index.ts'
import { renderMemoryIndexDetail, renderMemoryIndexText } from '../../src/prompt.ts'
import { bytes, makeMemories, seedStore } from './helpers.ts'

const CWD = 'D:\\work\\eval-budget'
const config = Config({} as Config)
const query = '数据库迁移回滚检查单'

let root: string

beforeEach(async () => {
  root = await fsp.mkdtemp(join(tmpdir(), 'eval-budget-'))
})

afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

describe('index-budget', () => {
  it('16 KiB 双作用域压力曲线，以及同预算下查询词对相关条目的保留作用', async () => {
    const rows = []
    expect(config.maxBytes).toBe(DEFAULT_MAX_BYTES)
    for (const n of [20, 100, 200, 400]) {
      const store = new MemoryStore(join(root, `n${n}`))
      const userCount = n / 5
      const project = makeMemories(n - userCount, 1000 + n).map((memory, i) => i >= n - userCount - 5
        ? { ...memory, description: `${query} ${memory.description}`, type: 'project' as const }
        : memory)
      const relevant = new Set(project.slice(-5).map(memory => memory.name))
      await seedStore(store, project, 'project', CWD)
      await seedStore(store, makeMemories(userCount, 2000 + n), 'user')
      const baseline = renderMemoryIndexDetail(store, config, CWD)
      const guided = renderMemoryIndexDetail(store, config, CWD, query)
      const retained = (detail: typeof baseline) => detail.items.filter(item => item.scope === 'project' && item.included && relevant.has(item.name)).length
      for (const detail of [baseline, guided]) {
        expect(detail.textBytes).toBeLessThanOrEqual(DEFAULT_MAX_BYTES)
        expect(detail.items).toHaveLength(n)
        if (detail.truncated.length > 0) expect(detail.text).toContain('index truncated')
      }
      expect(retained(guided)).toBe(5)
      if (n === 400) {
        expect(baseline.truncated.length).toBeGreaterThan(0)
        expect(retained(guided)).toBeGreaterThan(retained(baseline))
      }
      rows.push({ records: n, injectedBytes: guided.textBytes, kept: guided.injected.length,
        projectKept: guided.items.filter(row => row.included && row.scope === 'project').length,
        relevantWithoutQuery: retained(baseline), relevantWithQuery: retained(guided) })
    }
    console.table(rows)
  })

  it('软淘汰回落:过半记忆超龄零引用后,注入体积显著下降且文件全保留', async () => {
    const store = new MemoryStore(join(root, 'stale'), { staleAfterDays: 30 })
    const memories = makeMemories(40, 7)
    await seedStore(store, memories, 'project', CWD)
    // 改造一半为超龄零引用(手改 updated 字段)
    const dir = store.dir('project', CWD)
    const ancient = Date.now() - 60 * 86_400_000
    for (const m of memories.slice(0, 20)) {
      const file = join(dir, `${m.name}.md`)
      const raw = await fsp.readFile(file, 'utf8')
      await fsp.writeFile(file, raw.replace(/^updated: \d+$/m, `updated: ${ancient}`), 'utf8')
    }
    await store.refreshIndex('project', CWD)
    const after = store.readIndexSync('project', CWD) ?? ''
    expect(after.split('\n').filter(l => l.startsWith('- '))).toHaveLength(20)
    // 文件与索引文件本体全部保留(40 条记忆 + MEMORY.md)
    const files = (await fsp.readdir(dir)).filter(f => f.endsWith('.md') && f !== INDEX_FILENAME)
    expect(files).toHaveLength(40)
  })

  it('空库零注入:无记忆时输出为空串(零 token 占用的硬保证)', async () => {
    const store = new MemoryStore(join(root, 'empty'))
    const injected = renderMemoryIndexText(store, config, CWD)
    expect(injected).toBe('')
    expect(bytes(injected)).toBe(0)
  })
})
