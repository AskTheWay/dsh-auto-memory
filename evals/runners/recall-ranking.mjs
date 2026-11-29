// Offline ranking comparison over the same synthetic Markdown memory records.
import { spawnSync } from 'node:child_process'
import { descriptionCoverage } from '../../src/matching.ts'
import { searchRecall } from '../../src/recall.ts'
import { rankRecall } from '../../src/recall-ranking.ts'

const record = (name, body, fields = {}) => ({ name, body, scope: 'project', type: 'project', description: '', ...fields })
const records = [
  ...Array.from({ length: 10 }, (_, i) => record(`daily-${i}`, '发布排期在哪看？脚本仅生成日报。')),
  record('release-rollback', '发布前备份数据库，回滚用 deploy/rollback.sh 脚本。', { keywords: ['切回上一版'] }),
  record('websocket', 'Transport notes. '.repeat(20) + 'WebSocket 断线后重连。'),
  record('network-overview', 'WebSocket heartbeat interval is 20 seconds.'),
  record('a-old-tools', 'Use ops/scripts/recover.ps1 with v0.2.3-rc.2.'),
  record('z-current-tools', '旧版安装笔记。'.repeat(40) + 'Use scripts/ops/recover.ps1 with v0.2.2-rc.3.'),
  record('a-terraform', 'Terraform workspace notes tracked terraform and tfvars separately.'),
  record('z-terraform', 'Configuration lives at infra/prod/terraform.tfvars.'),
  record('a-failures', 'Log summary: EADDRINUSE, EACCES, ECONNRESET, ETIMEDOUT.'),
  record('z-bind', 'Release the occupied listener before starting the dev server.', { title: 'EADDRINUSE recovery' }),
  record('prettier', 'Run npx prettier --check after editing.'),
  record('a-separate', '租户配置记录，批量轮换缓存，使用连接池。'),
  record('z-rotation', '租户配置记录，批量轮换缓存。'.repeat(30) + '租户连接池轮换脚本位于 ops/rotate-pool.ps1。', { keywords: ['租户连接池轮换'] }),
  record('pg-runbook', '数据库连接池耗尽时，将超时设为 30 秒。'),
  record('gateway-recovery', '网关回滚走一致性检查，恢复脚本为 scripts/restore-gateway.sh。'),
]

const queries = [
  { query: '发布回滚脚本在哪', gold: 'release-rollback', evidence: 'deploy/rollback.sh' },
  { query: 'WebSocket断线重连', gold: 'websocket', evidence: 'WebSocket 断线后重连' },
  { query: 'scripts\\ops\\recover.ps1', gold: 'z-current-tools', evidence: 'scripts/ops/recover.ps1' },
  { query: 'v0.2.2-rc.3', gold: 'z-current-tools', evidence: 'v0.2.2-rc.3' },
  { query: 'terraform.tfvars', gold: 'z-terraform', evidence: 'terraform.tfvars' },
  { query: 'EADDRINUSE', gold: 'z-bind' },
  { query: '切回上一版', gold: 'release-rollback' },
  { query: 'prettier', gold: 'prettier' },
  { query: '租户连接池轮换', gold: 'z-rotation', evidence: 'ops/rotate-pool.ps1' },
  { query: 'connection pool', gold: 'pg-runbook', evidence: '连接池耗尽' },
  { query: '网关回退到上一版', gold: 'gateway-recovery', evidence: 'scripts/restore-gateway.sh' },
]

const large = [...records, ...Array.from({ length: 1_000 - records.length }, (_, i) =>
  record(`misc-${i}`, `批次 ${i}。` + '排班通知、数据清理和打包检查。 Scheduled cleanup and build checks. '.repeat(12)
    + (i % 8 === 0 ? ' 脚本生成日报。 WebSocket 监控。 Tools warn at v0.2.' : '')))]

function loadJieba() {
  const input = [...large.flatMap(row => [row.name, row.title, row.description, row.body, ...(row.keywords ?? [])]), ...queries.map(row => row.query)]
  const runs = new Set(input.flatMap(text => text?.match(/\p{Script=Han}+/gu) ?? []))
  const script = `
import json, sys, jieba
rows = []
for text in json.load(sys.stdin):
    tokens = [{'segment': word, 'index': len(text[:start].encode('utf-16-le')) // 2, 'isWordLike': True}
              for word, start, _ in jieba.tokenize(text)]
    rows.append([text, tokens])
json.dump(rows, sys.stdout, ensure_ascii=False)
`
  const result = spawnSync(process.env.JIEBA_PYTHON || 'python', ['-c', script], {
    input: JSON.stringify([...runs]), encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (result.status !== 0) throw new Error(`Jieba comparison requires a local Python environment with jieba installed. ${result.error ?? result.stderr}`)
  const segments = new Map(JSON.parse(result.stdout))
  return { segmentHan: text => {
    const tokens = segments.get(text)
    if (tokens === undefined) throw new Error(`Missing Jieba segmentation for ${JSON.stringify(text)}`)
    return tokens
  } }
}

const jieba = process.argv.includes('--jieba') ? loadJieba() : undefined
const baseline = { phrases: false }

function previousRanking(rows, query) {
  return rows.map(row => ({ name: row.name, score: descriptionCoverage(query, [row.name, row.title, row.description, row.body, row.keywords?.join(' ')].join('\n')) }))
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 8)
}

const compare = queries.map(({ query, gold, evidence }) => {
  const previous = previousRanking(records, query)
  const beforePhrases = searchRecall(records, query, 0, baseline)
  const current = searchRecall(records, query, 0)
  const previousRank = previous.findIndex(result => result.name === gold) + 1
  const baselineRank = beforePhrases.findIndex(result => result.name === gold) + 1
  const currentRank = current.findIndex(result => result.name === gold) + 1
  const jiebaMatches = jieba === undefined ? undefined : searchRecall(records, query, 0, jieba)
  const locate = matches => evidence === undefined ? '—' : matches.some(result => result.name === gold && result.excerpt.includes(evidence))
  return { query, previousRank, baselineRank, currentRank, evidence: locate(current),
    ...(jiebaMatches === undefined ? {} : { jiebaRank: jiebaMatches.findIndex(result => result.name === gold) + 1, jiebaEvidence: locate(jiebaMatches) }) }
})
const metrics = key => ({
  recallAt8: compare.filter(row => row[key] > 0).length / compare.length,
  mrrAt8: compare.reduce((sum, row) => sum + (row[key] === 0 ? 0 : 1 / row[key]), 0) / compare.length,
})
console.table(compare)
console.table({ previous: metrics('previousRank'), intlBaseline: metrics('baselineRank'), intlWithPhrases: metrics('currentRank'),
  ...(jieba === undefined ? {} : { jiebaWithPhrases: metrics('jiebaRank') }) })

for (const [label, rank] of [['previous', previousRanking],
  ['Intl baseline', (rows, query) => rankRecall(rows, query, baseline)], ['Intl with phrases', rankRecall]]) {
  for (const { query } of queries) rank(large, query)
  const durations = []
  for (let i = 0; i < 24; i++) {
    const start = performance.now()
    rank(large, queries[i % queries.length].query)
    durations.push(performance.now() - start)
  }
  durations.sort((a, b) => a - b)
  console.log(`${label} P95 at ${large.length} records: ${durations[Math.ceil(durations.length * .95) - 1].toFixed(1)} ms`)
}

if (compare.some(row => row.currentRank === 0 || row.evidence === false) || searchRecall(records, 'qxzunused', 0).length > 0) process.exitCode = 1
