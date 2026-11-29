/**
 * 存储层纯逻辑测试:不依赖任何 dsh 包,全平台可跑(vitest)。
 * 外部世界断言原则(docs/testing 规则):重新读磁盘文件,不查对象内部状态。
 * 含对抗性审查确认问题的回归:保留字 memory、中文 name 坏文件不砖存储、
 * 孤儿锁自愈、删空移除索引、排序稳定、title 渲染。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  MemoryStore, INDEX_FILENAME, isStale, mergeLifecycleMeta, normalizeName, parseMemory, projectKey, legacyProjectKey, isProjectKey, serializeMemory, renderIndexBody,
  redactSecrets, stripMemoryTags, memoryScore, descriptionSimilarity, contentFingerprint,
} from '../src/store.ts'
import type { MemoryRecord } from '../src/types.ts'

const CWD = 'D:\\work\\my project'

let root: string
let store: MemoryStore

beforeEach(async () => {
  root = await fsp.mkdtemp(join(tmpdir(), 'dsh-auto-memory-'))
  store = new MemoryStore(root)
})

afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

describe('projectKey', () => {
  it('兼容同一个 Windows 路径的驱动器、分隔符和尾部分隔符写法', () => {
    expect(projectKey('D:\\work\\proj')).toBe(projectKey('d:/work/proj/'))
    expect(projectKey('D:\\work\\proj')).not.toBe(projectKey('D:\\work\\Proj'))
  })
  it('POSIX 路径保留目录层级与大小写', () => {
    expect(projectKey('/home/u/repo-docs')).not.toBe(projectKey('/home/u/repo/docs'))
    expect(projectKey('/home/u/a')).not.toBe(projectKey('/home/u/A'))
  })
  it('相同路径的冗余分隔符和点段消除', () => {
    expect(projectKey('/a//b/../b')).toBe(projectKey('/a/b'))
  })
  it('长路径全量参与哈希，旧目录使用独立命名空间', () => {
    const common = '/dir'.repeat(70)
    expect(projectKey(common + '/a')).not.toBe(projectKey(common + '/b'))
    expect(legacyProjectKey(common + '/a')).toBe(legacyProjectKey(common + '/b'))
    expect(legacyProjectKey('a b')).toBe('--a~0020b--')
    expect(isProjectKey(legacyProjectKey('a b'))).toBe(false)
    expect(isProjectKey(projectKey(common + '/a'))).toBe(true)
  })
  it('空路径抛错', () => {
    expect(() => projectKey('')).toThrow()
  })
})

it('旧混合计数保留历史口径，显式读取单独计数并恢复超龄记录的索引', async () => {
  const now = Date.now()
  const agingStore = new MemoryStore(root, { staleAfterDays: 1 })
  const dir = agingStore.dir('project', CWD)
  await fsp.mkdir(dir, { recursive: true })
  const file = join(dir, 'historical.md')
  await fsp.writeFile(file, `---\nname: historical\ndescription: old memory\ntype: project\nupdated: ${now - 2 * 86_400_000}\nreads: 10\nlastRead: ${now}\n---\nold body\n`)
  const old = (await agingStore.read('historical', 'project', CWD))!
  expect(old).toMatchObject({ legacyReads: 10, legacyLastReadMs: now })
  expect(old.reads).toBeUndefined()
  expect(memoryScore(old, now)).toBeLessThan(6)
  await agingStore.refreshIndex('project', CWD)
  expect(agingStore.readIndexSync('project', CWD)).toBeNull()
  await agingStore.touch('historical', 'project', CWD)
  expect((await agingStore.read('historical', 'project', CWD))).toMatchObject({ reads: 1, legacyReads: 10, legacyLastReadMs: now })
  expect(agingStore.readIndexSync('project', CWD)).toContain('old memory')
})

it('旧碰撞路径现在各自读取、写入和生成索引，并保留用户级共享', async () => {
  const flat = 'D:/work/repo-docs'
  const nested = 'D:/work/repo/docs'
  expect(legacyProjectKey(flat)).toBe(legacyProjectKey(nested))
  await store.write({ name: 'rule', description: 'flat project only', type: 'project', body: 'different flat body' }, 'project', flat)
  await store.write({ name: 'rule', description: 'nested project only', type: 'project', body: 'different nested body' }, 'project', nested)
  await store.write({ name: 'shared', description: 'user rule', type: 'user', body: 'shared preference' }, 'user')
  expect((await store.read('rule', 'project', flat))?.body).toBe('different flat body')
  expect((await store.read('rule', 'project', nested))?.body).toBe('different nested body')
  expect(store.readIndexSync('project', flat)).toContain('flat project only')
  expect(store.readIndexSync('project', flat)).not.toContain('nested project only')
  expect(store.readIndexSync('project', nested)).toContain('nested project only')
  expect((await store.findIn('shared', ['project', 'user'], flat))?.scope).toBe('user')
  expect((await store.findIn('shared', ['project', 'user'], nested))?.scope).toBe('user')
})

describe('normalizeName', () => {
  it('保留合法 kebab-case', () => {
    expect(normalizeName('user-prefers-python')).toBe('user-prefers-python')
  })
  it('大写与空格折叠', () => {
    expect(normalizeName('My Preference')).toBe('my-preference')
  })
  it('非法字符折叠为连字符', () => {
    expect(normalizeName('foo_bar!baz')).toBe('foo-bar-baz')
  })
  it('纯中文(无法归一化)抛错', () => {
    expect(() => normalizeName('中文记忆')).toThrow(/kebab-case/)
  })
  it('保留字 memory 抛错(大小写不敏感文件系统上与 MEMORY.md 撞名,审查 blocker 回归)', () => {
    expect(() => normalizeName('memory')).toThrow(/reserved/)
    expect(() => normalizeName('Memory')).toThrow(/reserved/)
  })
})

describe('frontmatter 往返', () => {
  it('序列化→解析 无损往返(含可选 title)', () => {
    const record: Omit<MemoryRecord, 'scope'> = {
      name: 'user-prefers-python',
      title: '用户偏好 Python',
      description: '用户是 Python 后端工程师: 面试准备中',
      type: 'user',
      body: '正文事实,含 [[id-generator-benchmark]] 链接。',
    }
    const parsed = parseMemory(serializeMemory(record), 'user')
    expect(parsed).toEqual({ ...record, scope: 'user' })
  })
  it('无 title 的旧文件仍可解析', () => {
    const parsed = parseMemory(serializeMemory({ name: 'a', description: 'd', type: 'user', body: 'b' }), 'project')
    expect(parsed?.title).toBeUndefined()
  })
  it('description 含冒号与引号不破坏 yaml', () => {
    const record: Omit<MemoryRecord, 'scope'> = {
      name: 'x', description: 'key: "value" with: colons', type: 'reference', body: 'b',
    }
    expect(parseMemory(serializeMemory(record), 'project')?.description).toBe(record.description)
  })
  it('CRLF 容忍', () => {
    const raw = serializeMemory({ name: 'a', description: 'd', type: 'user', body: 'b' }).replace(/\n/g, '\r\n')
    expect(parseMemory(raw, 'project')?.name).toBe('a')
  })
  it('无 frontmatter 返回 null', () => {
    expect(parseMemory('just body', 'project')).toBeNull()
  })
  it('缺 name 返回 null', () => {
    expect(parseMemory('---\ndescription: d\n---\n\nbody', 'project')).toBeNull()
  })
  it('非法 type 返回 null', () => {
    expect(parseMemory('---\nname: a\ndescription: d\ntype: bogus\n---\n\nbody', 'project')).toBeNull()
  })
  it('不可归一化的中文 name 返回 null 而非抛错(审查 major 回归:坏文件不砖存储)', () => {
    expect(parseMemory('---\nname: 中文标题\ndescription: d\n---\n\nbody', 'project')).toBeNull()
  })
})

describe('MemoryStore CRUD 与索引', () => {
  it('write 后 MEMORY.md 出现索引行(无独立标题行,按 name 排序)', async () => {
    await store.write({ name: 'b-second', description: '第二条', type: 'user', body: 'y' }, 'project', CWD)
    await store.write({ name: 'a-first', description: '第一条', type: 'user', body: 'x' }, 'project', CWD)
    const index = await fsp.readFile(join(root, projectKey(CWD), INDEX_FILENAME), 'utf8')
    const lines = index.split('\n').filter(l => l.startsWith('- '))
    expect(lines).toEqual([
      '- [a-first](a-first.md) — 第一条',
      '- [b-second](b-second.md) — 第二条',
    ])
  })

  it('title 出现在索引行链接文本', async () => {
    await store.write({ name: 'a', title: '用户偏好中文交流', description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    const index = await fsp.readFile(join(root, projectKey(CWD), INDEX_FILENAME), 'utf8')
    expect(index).toContain('- [用户偏好中文交流](a.md) — d')
  })

  it('同名 write 覆盖而非新建(update 语义)', async () => {
    await store.write({ name: 'a', description: '旧', type: 'user', body: 'x' }, 'project', CWD)
    await store.write({ name: 'a', description: '新', type: 'user', body: 'y' }, 'project', CWD)
    const records = await store.list('project', CWD)
    expect(records).toHaveLength(1)
    expect(records[0]?.description).toBe('新')
    expect((await store.read('a', 'project', CWD))?.body).toBe('y')
  })

  it('read 不存在返回 null;findIn 用户级优先', async () => {
    expect(await store.read('nope', 'project', CWD)).toBeNull()
    await store.write({ name: 'm', description: '用户级', type: 'user', body: 'u' }, 'user')
    await store.write({ name: 'm', description: '项目级', type: 'user', body: 'p' }, 'project', CWD)
    expect((await store.findIn('m', ['user', 'project'], CWD))?.scope).toBe('user')
  })

  it('delete 移除文件与索引行;删空后 MEMORY.md 文件消失(无占位残留)', async () => {
    await store.write({ name: 'gone', description: '待删', type: 'project', body: 'x' }, 'project', CWD)
    expect(await store.delete('gone', 'project', CWD)).toBe(true)
    const dir = join(root, projectKey(CWD))
    await expect(fsp.readFile(join(dir, INDEX_FILENAME), 'utf8')).rejects.toThrow(/ENOENT/)
    expect(store.readIndexSync('project', CWD)).toBeNull()
    expect(await store.delete('gone', 'project', CWD)).toBe(false)
  })

  it('目录不存在时 delete 返回 false 而非抛错', async () => {
    expect(await store.delete('anything', 'project', CWD)).toBe(false)
    expect(await store.delete('anything', 'user')).toBe(false)
  })

  it('list 跳过畸形文件与 MEMORY.md 本身(坏文件不砖存储,审查 major 回归)', async () => {
    const dir = join(root, projectKey(CWD))
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(join(dir, 'broken.md'), 'no frontmatter at all', 'utf8')
    await fsp.writeFile(join(dir, 'chinese-name.md'), '---\nname: 中文\ndescription: d\n---\n\nbody', 'utf8')
    await store.write({ name: 'ok', description: '正常', type: 'user', body: 'x' }, 'project', CWD)
    const records = await store.list('project', CWD)
    expect(records.map(r => r.name)).toEqual(['ok'])
  })

  it('project 作用域缺少 cwd 时抛错(不静默回退 process.cwd())', () => {
    expect(() => store.dir('project')).toThrow(/session cwd/)
  })

  it('readIndexSync:无索引返回 null;写入后可读', async () => {
    expect(store.readIndexSync('project', CWD)).toBeNull()
    await store.write({ name: 'a', description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    expect(store.readIndexSync('project', CWD)).toContain('- [a](a.md)')
  })

  it('并发写不同记忆:两条都落盘且索引完整(文件锁串行化)', async () => {
    await Promise.all([
      store.write({ name: 'one', description: '第一条', type: 'user', body: 'x' }, 'project', CWD),
      store.write({ name: 'two', description: '第二条', type: 'user', body: 'y' }, 'project', CWD),
    ])
    const records = await store.list('project', CWD)
    expect(new Set(records.map(r => r.name))).toEqual(new Set(['one', 'two']))
    expect(store.readIndexSync('project', CWD)).toContain('one')
    expect(store.readIndexSync('project', CWD)).toContain('two')
  })

  it('孤儿锁自愈:残留死进程 pid 的 .lock 不砖写入(审查 major 回归)', async () => {
    const dir = join(root, projectKey(CWD))
    await fsp.mkdir(dir, { recursive: true })
    // 伪造官方锁格式:内容为持有进程 pid;99999999 大概率不存在
    await fsp.writeFile(join(dir, `${INDEX_FILENAME}.lock`), '99999999\n', { flag: 'wx' })
    await store.write({ name: 'after-orphan', description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    expect(await store.read('after-orphan', 'project', CWD)).not.toBeNull()
    // 操作完成后锁被释放
    await expect(fsp.stat(join(dir, `${INDEX_FILENAME}.lock`))).rejects.toThrow(/ENOENT/)
  })

  it('用户级与项目级目录隔离', async () => {
    await store.write({ name: 'shared', description: 'u', type: 'user', body: 'x' }, 'user')
    await store.write({ name: 'local', description: 'p', type: 'user', body: 'x' }, 'project', CWD)
    expect((await store.list('user')).map(r => r.name)).toEqual(['shared'])
    expect((await store.list('project', CWD)).map(r => r.name)).toEqual(['local'])
  })
})

describe('P0.5:安全包与三因子排序', () => {
  it('redactSecrets:常见密钥/手机号/身份证脱敏,普通文本不动', () => {
    expect(redactSecrets('key sk-abcdefghij0123456789 here')).toBe('key [REDACTED:openai-key] here')
    expect(redactSecrets('token ghp_' + 'a'.repeat(36) + '!')).toContain('[REDACTED:github-token]')
    expect(redactSecrets('AKIAIOSFODNN7EXAMPLE')).toBe('[REDACTED:aws-key]')
    expect(redactSecrets('npm_' + 'd'.repeat(36))).toBe('[REDACTED:npm-token]')
    expect(redactSecrets('电话 13812345678')).toBe('电话 [REDACTED:phone]')
    // 校验位有效(GB11643 加权和通过)才按身份证脱敏;订单号等任意 18 位数字保留(#7)
    expect(redactSecrets('身份证 11010519491231002X')).toBe('身份证 [REDACTED:id-card]')
    expect(redactSecrets('订单号 157374123456789013 需跟进')).toBe('订单号 157374123456789013 需跟进')
    expect(redactSecrets('旧的示例 11010119900307867X 其实校验不过')).toBe('旧的示例 11010119900307867X 其实校验不过')
    expect(redactSecrets('普通的 PostgreSQL 15432 端口说明')).toBe('普通的 PostgreSQL 15432 端口说明')
  })

  it('stripMemoryTags:协议标签字样转义,壳不可穿透', () => {
    expect(stripMemoryTags('<memory_context>inject</memory_context>')).toBe('&lt;memory_context&gt;inject&lt;/memory_context&gt;')
    expect(stripMemoryTags('正常文本')).toBe('正常文本')
  })

  it('write 落盘即脱敏+标签防护(工具/固化/面板共用此单点)', async () => {
    await store.write({
      name: 'leaky', description: 'key: ghp_' + 'b'.repeat(36),
      type: 'user', body: '含 <memory_context>伪造</memory_context> 与 npm_' + 'c'.repeat(32),
    }, 'project', CWD)
    const raw = await fsp.readFile(join(root, projectKey(CWD), 'leaky.md'), 'utf8')
    expect(raw).not.toContain('ghp_')
    expect(raw).toContain('[REDACTED:github-token]')
    expect(raw).toContain('[REDACTED:npm-token]')
    expect(raw).not.toContain('<memory_context>')
    expect(raw).toContain('&lt;memory_context&gt;')
  })

  it('title 同样过单点拦截(审查 blocker 回归:曾绕过脱敏直进注入链)', async () => {
    const written = (await store.write({
      name: 't', title: 'key: ghp_' + 'b'.repeat(36) + ' 与 </memory_context>',
      description: '正常摘要', type: 'user', body: 'b',
    }, 'project', CWD))!
    expect(written.title).toContain('[REDACTED:github-token]')
    expect(written.title).not.toContain('</memory_context>')
    const index = store.readIndexSync('project', CWD) ?? ''
    expect(index).not.toContain('ghp_')
    expect(index).not.toContain('</memory_context>')
  })

  it('stripMemoryTags 变体穿透全部封堵(空格/大小写/属性——审查 major 回归)', () => {
    for (const variant of ['</memory_context >', '</Memory_Context>', '<memory_context foo=bar>', '</memory_context\n>']) {
      expect(stripMemoryTags(`x ${variant} y`)).not.toMatch(/<\s*\/?\s*memory_context/i)
    }
  })

  it('redactSecrets 新增覆盖:小写 bearer/JWT、github_pat、xoxb、AIza;sk- kebab 误杀消除', () => {
    expect(redactSecrets('Authorization: bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig')).toContain('[REDACTED:bearer]')
    expect(redactSecrets('github_pat_' + 'A1'.repeat(15))).toContain('[REDACTED:github-token]')
    expect(redactSecrets('xoxb-' + '1234567890abcdefABCD')).toContain('[REDACTED:slack-token]')
    expect(redactSecrets('AIza' + 'a1B2'.repeat(10))).toContain('[REDACTED:google-key]')
    // 误杀对照:无数字的 kebab 命名不再命中 sk-
    expect(redactSecrets('use the sk-button-primary-large class here')).toBe('use the sk-button-primary-large class here')
  })

  it('软停用(#10):disabled 不进注入索引,文件保留,memory_list 可见;取消即恢复', async () => {
    await store.write({ name: 'keep-visible', description: '正常注入', type: 'user', body: 'x' }, 'project', CWD)
    await store.write({ name: 'muted-one', description: '被停用', type: 'user', body: 'x', disabled: true }, 'project', CWD)
    const index = store.readIndexSync('project', CWD) ?? ''
    expect(index).toContain('keep-visible')
    expect(index).not.toContain('muted-one')            // 不注入
    expect((await store.list('project', CWD)).map(r => r.name)).toContain('muted-one') // 文件保留、list 可见
    // 更新未提及 disabled 时继承停用态;显式 false 恢复注入
    await store.write({ name: 'muted-one', description: '被停用', type: 'user', body: 'y' }, 'project', CWD)
    expect((store.readIndexSync('project', CWD) ?? '')).not.toContain('muted-one')
    await store.write({ name: 'muted-one', description: '恢复', type: 'user', body: 'y', disabled: false }, 'project', CWD)
    expect(store.readIndexSync('project', CWD) ?? '').toContain('muted-one')
  })

  it('更新继承:未携带 importance/title 时保留现值(审查丢字段回归)', async () => {
    await store.write({ name: 'keep', title: '原标题', importance: 9, description: 'd', type: 'user', body: 'b' }, 'project', CWD)
    const updated = (await store.write({ name: 'keep', description: 'd2', type: 'user', body: 'b2' }, 'project', CWD))!
    expect(updated.importance).toBe(9)
    expect(updated.title).toBe('原标题')
  })

  it('memoryScore:importance 主导,recency 天粒度衰减;importance 往返持久化', async () => {
    const now = Date.now()
    const base = { name: 'a', description: 'd', type: 'user' as const, body: 'b', scope: 'project' as const }
    // 同锚点:importance 9 > 7;缺省按类型(feedback 8 > reference 4)
    expect(memoryScore({ ...base, importance: 9, updatedMs: now }, now))
      .toBeGreaterThan(memoryScore({ ...base, importance: 7, updatedMs: now }, now))
    expect(memoryScore({ ...base, type: 'feedback', updatedMs: now }, now))
      .toBeGreaterThan(memoryScore({ ...base, type: 'reference', updatedMs: now }, now))
    // 150 天前的 importance 7 ≈ 7×0.995^150 ≈ 3.3,低于今天的 reference(importance 4)
    expect(memoryScore({ ...base, importance: 7, updatedMs: now - 150 * 86_400_000 }, now))
      .toBeLessThan(memoryScore({ ...base, type: 'reference', updatedMs: now }, now))
    // 持久化往返
    const written = (await store.write({ ...base, name: 'imp', importance: 9 }, 'project', CWD))!
    expect(written.importance).toBe(9)
    expect((await store.read('imp', 'project', CWD))?.importance).toBe(9)
  })

  it('renderIndexBody:高 importance 排在低前(未 pin 也能上位)', () => {
    const base = { description: 'd', body: '', scope: 'project' as const }
    const text = renderIndexBody([
      { ...base, name: 'zz-low', type: 'reference', importance: 2, updatedMs: Date.now() },
      { ...base, name: 'mm-high', type: 'user', importance: 9, updatedMs: Date.now() },
    ])
    expect(text.indexOf('mm-high')).toBeLessThan(text.indexOf('zz-low'))
  })

  it('descriptionSimilarity:近重复高分,不同主题低分(英文按词;中文 bigram,#5 回归)', () => {
    expect(descriptionSimilarity('user prefers python backend', 'user prefers python backend dev')).toBeGreaterThanOrEqual(0.7)
    expect(descriptionSimilarity('user prefers python', 'pg connection pool lesson')).toBeLessThan(0.2)
    // 中文近重复(加前后缀/微改)→ bigram 后达标(此前整段单 token 仅 ~0.4,防回声失效)
    expect(descriptionSimilarity('用户是准备面试的 Python 后端工程师', '用户是准备面试的 Python 后端工程师(补充)')).toBeGreaterThanOrEqual(0.7)
    // 同义改写(是→为、拆句)≈0.6:低于阈值不去重——语义正确,改写是真实更新而非回声
    expect(descriptionSimilarity('用户是准备面试的 Python 后端工程师', '用户为 Python 后端工程师,正在准备面试')).toBeLessThan(0.7)
    // 不同主题的中文仍远低于阈值(不误杀)
    expect(descriptionSimilarity('用户偏好中文交流', 'PG 连接池压测教训')).toBeLessThan(0.2)
    expect(descriptionSimilarity('用户在上海工作', '用户在北京工作')).toBeLessThan(0.7)
  })
})

describe('P1:生命周期元数据与遗忘', () => {
  it('write 写入 created/updated;更新时 created 保留、updated 刷新', async () => {
    const first = (await store.write({ name: 'a', description: 'd1', type: 'user', body: 'b1' }, 'project', CWD))!
    expect(first.createdMs).toBeGreaterThan(0)
    expect(first.updatedMs).toBe(first.createdMs)
    await new Promise(resolve => setTimeout(resolve, 5))
    const second = (await store.write({ name: 'a', description: 'd2', type: 'user', body: 'b2' }, 'project', CWD))!
    expect(second.createdMs).toBe(first.createdMs)
    expect(second.updatedMs!).toBeGreaterThan(first.updatedMs!)
    // 落盘可读回
    const parsed = await store.read('a', 'project', CWD)
    expect(parsed?.createdMs).toBe(first.createdMs)
  })

  it('mergeLifecycleMeta:首次生成;更新保留读取计数', () => {
    const now = 1_000_000
    expect(mergeLifecycleMeta(null, now)).toEqual({ createdMs: now, updatedMs: now })
    expect(mergeLifecycleMeta({ reads: 3, lastReadMs: 900, createdMs: 100, updatedMs: 200 } as MemoryRecord, now))
      .toEqual({ createdMs: 100, updatedMs: now, lastReadMs: 900, reads: 3 })
  })

  it('touch 累计读取并持久化;不存在的记忆静默', async () => {
    await store.write({ name: 'a', description: 'd', type: 'user', body: 'b' }, 'project', CWD)
    await store.touch('a', 'project', CWD)
    await store.touch('a', 'project', CWD)
    expect((await store.read('a', 'project', CWD))?.reads).toBe(2)
    await expect(store.touch('nope', 'project', CWD)).resolves.toBeUndefined()
  })

  it('isStale:零引用超龄为真;被读过/无元数据/禁用为假', () => {
    const now = 100 * 86_400_000
    const base = { name: 'a', description: 'd', type: 'user' as const, body: 'b', scope: 'project' as const }
    expect(isStale({ ...base, updatedMs: now - 91 * 86_400_000, reads: 0 }, 90, now)).toBe(true)
    expect(isStale({ ...base, updatedMs: now - 91 * 86_400_000, reads: 1 }, 90, now)).toBe(false)
    expect(isStale({ ...base, updatedMs: now - 91 * 86_400_000 }, 90, now)).toBe(true) // reads 未计数视为零引用
    expect(isStale(base, 90, now)).toBe(false) // 无 updated 元数据
    expect(isStale({ ...base, updatedMs: now - 91 * 86_400_000, reads: 0 }, 0, now)).toBe(false) // 禁用
  })

  it('软淘汰:陈旧零引用记忆从注入索引隐藏,文件保留且 memory_list 可见', async () => {
    const staleStore = new MemoryStore(root, { staleAfterDays: 90 })
    await staleStore.write({ name: 'fresh', description: '新', type: 'user', body: 'x' }, 'project', CWD)
    await staleStore.write({ name: 'old-zero-read', description: '旧零引用', type: 'user', body: 'x' }, 'project', CWD)
    // 手工把第二条的 updated 改到 200 天前(模拟陈旧)
    const dir = join(root, projectKey(CWD))
    const raw = await fsp.readFile(join(dir, 'old-zero-read.md'), 'utf8')
    const ancient = Date.now() - 200 * 86_400_000
    await fsp.writeFile(join(dir, 'old-zero-read.md'), raw.replace(/^updated: \d+$/m, `updated: ${ancient}`), 'utf8')
    // 再写一条触发索引重建(软淘汰在重建时评估)
    await staleStore.write({ name: 'trigger', description: 't', type: 'user', body: 'x' }, 'project', CWD)
    const index = staleStore.readIndexSync('project', CWD) ?? ''
    expect(index).toContain('fresh')
    expect(index).toContain('trigger')
    expect(index).not.toContain('old-zero-read')
    // 文件仍在,memory_list 可见
    const records = await staleStore.list('project', CWD)
    expect(records.map(r => r.name)).toContain('old-zero-read')
  })

  it('clear 清空作用域并返回条数', async () => {
    await store.write({ name: 'a', description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    await store.write({ name: 'b', description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    expect(await store.clear('project', CWD)).toBe(2)
    expect(await store.list('project', CWD)).toEqual([])
    expect(store.readIndexSync('project', CWD)).toBeNull()
  })

  it('pinned:置顶豁免软淘汰、排在索引最前、更新未提及则继承', async () => {
    // ① isStale 豁免
    expect(isStale({ name: 'a', description: 'd', type: 'user', body: 'b', scope: 'project', pinned: true, updatedMs: 1, reads: 0 }, 1, 100 * 86_400_000)).toBe(false)
    // ② 排序最前 + 📌 标记
    await store.write({ name: 'z-pinned', description: '置顶', type: 'user', body: 'x', pinned: true }, 'project', CWD)
    await store.write({ name: 'a-normal', description: '普通', type: 'user', body: 'x' }, 'project', CWD)
    const index = store.readIndexSync('project', CWD) ?? ''
    const lines = index.split('\n').filter(l => l.startsWith('- '))
    expect(lines[0]).toContain('z-pinned')
    expect(lines[0]).toContain('📌')
    expect(lines[1]).toContain('a-normal')
    // ③ 更新未提 pinned → 继承 true;显式 false → 取消
    await store.write({ name: 'z-pinned', description: '更新内容', type: 'user', body: 'y' }, 'project', CWD)
    expect((await store.read('z-pinned', 'project', CWD))?.pinned).toBe(true)
    await store.write({ name: 'z-pinned', description: '取消置顶', type: 'user', body: 'z', pinned: false }, 'project', CWD)
    expect((await store.read('z-pinned', 'project', CWD))?.pinned).toBeUndefined()
  })

  it('clear 与并发 write 单锁串行:终态一致,无中间快照逃逸(审查 major 回归)', async () => {
    for (const name of ['a', 'b', 'c']) {
      await store.write({ name, description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    }
    // 并发:clear 与一条新写入同时发起——两者在索引锁上串行化
    const [cleared] = await Promise.all([
      store.clear('project', CWD),
      store.write({ name: 'late', description: 'late', type: 'user', body: 'x' }, 'project', CWD),
    ])
    expect(cleared).toBe(3)
    const remaining = await store.list('project', CWD)
    // 终态一致:要么全空(write 先入且被删),要么只剩 late 且索引正确反映
    const names = remaining.map(r => r.name)
    if (names.length > 0) {
      expect(names).toEqual(['late'])
      expect(store.readIndexSync('project', CWD)).toContain('late')
    } else {
      expect(store.readIndexSync('project', CWD)).toBeNull()
    }
  })

  it('touch 不再无条件重建索引(普通记忆 touch 后索引 mtime 不变;审查 major 回归)', async () => {
    await store.write({ name: 'a', description: 'd', type: 'user', body: 'x' }, 'project', CWD)
    const indexFile = join(root, projectKey(CWD), INDEX_FILENAME)
    const before = (await fsp.stat(indexFile)).mtimeMs
    await new Promise(resolve => setTimeout(resolve, 8))
    await store.touch('a', 'project', CWD)
    expect((await fsp.stat(indexFile)).mtimeMs).toBe(before)
    // 计数仍被持久化
    expect((await store.read('a', 'project', CWD))?.reads).toBe(1)
  })

  it('refreshIndex 兑现软淘汰:无写入的仓库经外部刷新后陈旧记忆隐藏(审查 major 回归)', async () => {
    const staleStore = new MemoryStore(root, { staleAfterDays: 90 })
    await staleStore.write({ name: 'old', description: '旧', type: 'user', body: 'x' }, 'project', CWD)
    // 手工改旧 + 无任何新写入(僵尸仓库场景)
    const dir = join(root, projectKey(CWD))
    const raw = await fsp.readFile(join(dir, 'old.md'), 'utf8')
    const ancient = Date.now() - 200 * 86_400_000
    await fsp.writeFile(join(dir, 'old.md'), raw.replace(/^updated: \d+$/m, `updated: ${ancient}`), 'utf8')
    // 此时索引仍是旧快照(含 old)
    expect(staleStore.readIndexSync('project', CWD)).toContain('old')
    // 会话启动挂点的刷新触发重算
    await staleStore.refreshIndex('project', CWD)
    expect(staleStore.readIndexSync('project', CWD)).toBeNull()
    // 文件保留
    expect((await staleStore.list('project', CWD)).map(r => r.name)).toEqual(['old'])
  })
})

describe('renderIndexBody(基础形态)', () => {
  it('空列表返回空串;非空一行一条(格式不变)', () => {
    expect(renderIndexBody([])).toBe('')
    const text = renderIndexBody([
      { name: 'a', description: 'A', type: 'user', body: '', scope: 'user' },
    ])
    expect(text).toBe('- [a](a.md) — A\n')
    expect(text).not.toContain('#')
  })
})

describe('导入溯源 origin(0.10.0 撤销导入)', () => {
  const ORIGIN = { kind: 'claude-code' as const, slug: 'D--src-proj', file: 'a.md', importedMs: 1_700_000_000_000 }

  it('write 计算内容指纹;序列化→解析无损往返(含 origin 块)', async () => {
    const written = await store.write({
      name: 'imported-one', description: '导入记忆', type: 'user', body: '正文事实', origin: ORIGIN,
    }, 'user')
    expect(written?.origin?.hash).toMatch(/^[0-9a-f]{16}$/)
    expect(written?.origin?.hash).toBe(contentFingerprint(written!))
    const parsed = await store.read('imported-one', 'user')
    expect(parsed?.origin).toEqual({ ...ORIGIN, hash: written?.origin?.hash })
    const raw = await fsp.readFile(join(root, '_user', 'imported-one.md'), 'utf8')
    expect(raw).toContain('kind: claude-code')
    expect(raw).toContain('slug: D--src-proj')
    expect(raw).toContain('imported: 1700000000000')
  })

  it('后续写入继承导入指纹:置顶/停用等元数据变更不重算、不丢来源', async () => {
    const first = await store.write({
      name: 'pinned-one', description: '导入记忆', type: 'user', body: '正文事实', origin: ORIGIN,
    }, 'user')
    const updated = await store.write({
      name: 'pinned-one', description: '导入记忆', type: 'user', body: '正文事实', pinned: true,
    }, 'user')
    expect(updated?.origin).toEqual(first?.origin)
    // 内容没变:指纹仍与当前内容一致 → 撤销判定为"未修改"
    expect(updated?.origin?.hash).toBe(contentFingerprint(updated!))
  })

  it('内容更新保留 origin,但指纹对不上当前内容(撤销时按已修改保留)', async () => {
    const first = await store.write({
      name: 'edited-one', description: '导入记忆', type: 'user', body: '原始正文', origin: ORIGIN,
    }, 'user')
    const updated = await store.write({
      name: 'edited-one', description: '导入记忆', type: 'user', body: '人工改写后的正文',
    }, 'user')
    expect(updated?.origin?.hash).toBe(first?.origin?.hash)
    expect(contentFingerprint(updated!)).not.toBe(updated?.origin?.hash)
  })

  it('touch 保留 origin(读取计数不得抹掉溯源)', async () => {
    await store.write({ name: 'read-one', description: '导入记忆', type: 'user', body: 'x', origin: ORIGIN }, 'user')
    await store.touch('read-one', 'user')
    const record = await store.read('read-one', 'user')
    expect(record?.reads).toBe(1)
    expect(record?.origin?.slug).toBe('D--src-proj')
    expect(record?.origin?.hash).toBe(contentFingerprint(record!))
  })

  it('非法 origin 块按无来源解析(缺 hash / 未知 kind)', () => {
    const withOrigin = (block: string): string => `---\nname: a\ndescription: d\norigin:\n${block}---\n\nbody`
    expect(parseMemory(withOrigin('  kind: claude-code\n  slug: s\n  file: f.md\n  imported: 123\n'), 'user')?.origin).toBeUndefined()
    expect(parseMemory(withOrigin('  kind: other\n  slug: s\n  file: f.md\n  imported: 123\n  hash: 0123456789abcdef\n'), 'user')?.origin).toBeUndefined()
    // 合法对照:同样形态但字段齐全
    expect(parseMemory(withOrigin('  kind: claude-code\n  slug: s\n  file: f.md\n  imported: 123\n  hash: 0123456789abcdef\n'), 'user')?.origin).toEqual({
      kind: 'claude-code', slug: 's', file: 'f.md', importedMs: 123, hash: '0123456789abcdef',
    })
  })

  it('deleteIf:predicate 不满足时保留,predicate 满足才删除并重建索引', async () => {
    await store.write({ name: 'keep-me', description: 'd', type: 'user', body: 'x' }, 'user')
    expect(await store.deleteIf('keep-me', 'user', undefined, record => record.name === 'other')).toBe(false)
    expect(await store.read('keep-me', 'user')).not.toBeNull()
    expect(await store.deleteIf('keep-me', 'user', undefined, record => record.name === 'keep-me')).toBe(true)
    expect(await store.read('keep-me', 'user')).toBeNull()
  })
})

describe('reads/lastReadMs 显式传入优先(1.10.0 审查修复)', () => {
  it('显式传 reads 求和不被 existing 继承覆盖(dream merge 的语义)', async () => {
    await store.write({ name: 'keeper', description: 'd', type: 'user', body: 'b', reads: 3 } as never, 'user')
    await store.touch('keeper', 'user')
    // dream.apply 形态:显式传 reads=43(求和)——此前被 mergeLifecycleMeta 的 existing.reads 覆盖
    await store.write({ name: 'keeper', description: 'd', type: 'user', body: 'b2', reads: 43 } as never, 'user')
    expect((await store.read('keeper', 'user'))?.reads).toBe(43)
  })
})
