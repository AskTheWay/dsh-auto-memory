// Usage: node scripts/seed-demo-memories.mjs <memory-directory>
// The synthetic workspaces below are namespace keys. No project directories are created.
import { join, resolve } from 'node:path'
import { MemoryStore, withLockRecovery } from '../src/store.ts'
import { readAudit, registerInjectionAudit } from '../src/audit.ts'

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/seed-demo-memories.mjs <memory-directory>')
  process.exit(1)
}

const root = resolve(process.argv[2])
const store = new MemoryStore(root)
const day = 86_400_000
const now = Date.now()
const ago = days => now - days * day
const date = days => new Date(ago(days)).toISOString().slice(0, 10)
const atlas = '/dsh-demo/Atlas 阅读器（示例）'
const paper = '/dsh-demo/Paper 街角书店（示例）'
const projects = new Map([
  [atlas, [
    {
      name: 'atlas-reading-layout', type: 'project', title: '阅读页的版式约定',
      description: '正文随屏宽调整行长，目录和批注始终保留独立入口。',
      pinned: true, importance: 9, status: 'verified', keywords: ['行长', '阅读模式', '排版'],
      body: [
        '## 阅读区域', '窄屏优先给正文留空间。打开目录时保留阅读位置，返回后继续显示原段落。',
        '| 视口 | 正文行长 | 目录入口 |', '| --- | --- | --- |',
        '| 手机 | 自适应，两侧留 16 px | 标题栏按钮 |', '| 平板 | 最宽 34 em | 可收起的侧栏 |',
        '| 桌面 | 最宽 40 em | 常驻左侧目录 |', '',
        '## 验收要点', '- [x] 切换章节后，焦点移到新章节标题。', '- [x] 调整字号时保留当前段落。',
        '- [ ] 在横屏平板上复核长标题换行。',
      ].join('\n'),
      evidence: { sessionId: 'demo-atlas-layout', quote: '桌面读长文时保持四十个字宽就好，目录留在左边。' },
    },
    {
      name: 'bookmark-sync', type: 'reference', title: '书签同步与离线合并',
      description: '同一段落的重复书签保留最新批注，离线修改在联网后合并。',
      status: 'verified', supersedes: 'legacy-bookmarks', validFrom: ago(5), importance: 8,
      body: '同一书籍内按章节和段落锚点匹配书签。\n\n1. 收集离线修改。\n2. 同一锚点保留较新的批注。\n3. 同步完成后显示合并数量。',
    },
    {
      name: 'chapter-review', type: 'feedback', title: '新章节上线检查',
      description: '从目录、朗读顺序到离线打开，逐项验证章节交付。', procedure: true, status: 'candidate',
      body: '## 前置条件\n准备一本含两章的样书。\n## 步骤\n1. 从目录打开第二章。\n2. 开启朗读并切换为离线模式。\n## 验证\n标题先于正文朗读，再次打开仍停留在原段落。\n## 来源\nAtlas 虚构编辑组的交付演练。',
      evidence: { sessionId: 'demo-atlas-editorial', quote: '每次交付都测一次离线打开，还要听一下标题和正文的顺序。' },
    },
    {
      name: 'contrast-review', type: 'project', title: '夜读主题走查',
      description: '第二轮试读确认了目录高亮，批注边框仍需调整。', event: true, occurredOn: date(3), status: 'verified',
      body: '五位虚构试读者完成了暗色主题任务。四人一次找到目录，高亮在深灰底上清晰；批注边框留给下一轮验证。',
    },
    {
      name: 'legacy-bookmarks', type: 'reference', title: '早期书签合并规则',
      description: '第一版按时间保留全部副本，后来改用段落锚点合并。', status: 'superseded', supersededBy: 'bookmark-sync', validFrom: ago(35),
      body: '旧版为每次离线编辑创建独立副本。同一段落可能出现多个书签。', createdMs: ago(35), updatedMs: ago(6),
    },
    {
      name: 'reading-interview', type: 'user', title: '首轮试读访谈',
      description: '试读小组希望放大字号后还能回到同一段。', event: true, occurredOn: date(36),
      body: '主题是字号调整和阅读进度。下一轮试读用短篇和长篇各一本，观察字号变更前后的段落位置。',
    },
  ]],
  [paper, [
    {
      name: 'counter-handoff', type: 'project', title: '周末柜台交接清单',
      description: '交班时核对预留书、取书时间和柜台便签。', pinned: true, status: 'verified',
      body: '## 闭店前\n- [x] 把次日取书的预留单放到柜台。\n- [ ] 核对书名和架位。\n- [ ] 在交班簿记下临时调架。',
    },
    {
      name: 'hold-window', type: 'feedback', title: '预留书的保留时间',
      description: '旧便签和新班表分别写了两天和三天，等店长核对。', status: 'disputed',
      body: '门店目前有两种记录。核对最新交班簿后再对读者承诺取书期限。',
      evidence: { sessionId: 'demo-paper-counter', quote: '便签写着三天，不过我看到的周末班表上还是两天。' },
    },
    {
      name: 'map-shelves', type: 'reference', title: '主题书架的位置',
      description: '旅行在窗边，诗歌在中岛，新书陈列在入口。', keywords: ['陈列', '架位'],
      body: '| 主题 | 位置 |\n| --- | --- |\n| 旅行 | 窗边长架 |\n| 诗歌 | 中岛低架 |\n| 当月新书 | 入口展桌 |',
    },
    {
      name: 'pop-up-table', type: 'project', title: '周末快闪展桌',
      description: '上一场读书会借用了入口展桌，布置约定已经到期。', validUntil: ago(2), createdMs: ago(14), updatedMs: ago(7),
      body: '展桌借用到活动结束。撤展后把新书恢复到入口展桌。',
    },
  ]],
])

let created = 0
let skipped = 0
for (const [cwd, records] of projects) {
  for (const record of records) {
    const added = await store.write({ createdMs: ago(7), updatedMs: ago(1), ...record, onlyIfAbsent: true }, 'project', cwd)
    if (added) created++
    else skipped++
  }
}

// Exercise the actual index renderer on demo projects, including a small budget.
// Keep sample sessions identifiable in the activity panel and stable on reruns.
const scenarios = [
  [atlas, 'demo-atlas-layout', 16384, '正文排版'],
  [paper, 'demo-paper-counter', 4096, '交班'],
  [atlas, 'demo-atlas-pocket', 1024, '阅读模式'],
  [atlas, 'demo-atlas-editorial', 4096, '书签同步'],
]
let logged = 0
await withLockRecovery(join(root, 'seed-demo-sessions'), async () => {
  const existing = new Set((await readAudit(root)).map(event => event.sessionId))
  for (const [cwd, sessionId, maxBytes, query] of scenarios) {
    if (existing.has(sessionId)) continue
    const audit = registerInjectionAudit(store, { maxBytes, enableUserScope: false }, root, () => query)
    audit.text(cwd, sessionId, 'workspace')
    await audit.flush()
    if (!(await readAudit(root)).some(event => event.sessionId === sessionId)) {
      throw new Error('Could not record the demo index preview: ' + sessionId)
    }
    logged++
  }
})
console.log('Demo memories created: %d, existing: %d. Demo index loads recorded: %d.', created, skipped, logged)
