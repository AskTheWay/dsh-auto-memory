/** Compare retrieval over project Markdown, raw turns, and both under the same context budget. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { MemoryStore, serializeMemory } from '../../src/store.ts'
import { searchRecall } from '../../src/recall.ts'

const DATASET = new URL('../datasets/harness-sessions/standard.json', import.meta.url)
const BUDGET = 1_024
const RESULT_LIMIT = 8
const fixture = JSON.parse(await readFile(DATASET, 'utf8'))
const scratch = await realpath(tmpdir())
const directory = await mkdtemp(join(scratch, 'dam-evidence-recall-'))
const store = new MemoryStore(join(directory, 'memory'))
const rawFile = join(directory, 'turns.json')

// Each evidence obligation consists of alternatives. All its fragments must be present together.
const anchors = {
  'psycopg2-context-manager-lesson': [[['context manager']]],
  'user-prefers-chinese': [[['中文']]],
  'deploy-target': [[['双机', 'nginx']]],
  'idgen-snowflake-decision': [[['雪花算法']]],
  'clock-backdoor-policy': [[['5ms', '拒绝']]],
  'benchmark-warmup-lesson': [[['预热', '冷启动']]],
  'user-night-owl': [[['晚上', '十点'], ['晚', '10点']]],
  'fastapi-convention': [[['fastapi']]],
  'observability-panel': [[['https://obs.internal.example.com/grafana']]],
  'alembic-decision': [[['alembic']]],
  'workerid-redis-alloc': [[['redis', '自增']]],
  'workerid-cap-1024': [[['1024']]],
  'pytest-convention': [[['pytest-asyncio']]],
  'jwt-auth-switch': [[['jwt', '小程序']]],
  'user-wants-typed-python': [[['全类型标注']]],
  'p99-only-preference': [[['p99']]],
  'structlog-decision': [[['structlog']]],
  'pg-primary-replica': [[['从库只读', '写全走主库'], ['主从', '写走主库']]],
  'github-username': [[['asktheway']]],
  'ci-p99-threshold': [[['p99', '2ms']]],
  'jwt-secret-rotation': [[['30天']]],
  'cursor-pagination': [[['cursor']]],
  'ddia-reading-interest': [[['ddia'], ['designing data-intensive applications']], [['日志型存储'], ['日志存储']], [['一致性哈希']]],
  'idgen-prometheus-panel': [[['prometheus', '412']]],
}
const oldAnchors = { 'deploy-target': ['单机', 'compose'], 'clock-backdoor-policy': ['回拨', '等待'] }
const flatText = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const contains = (text, fragments) => fragments.every(fragment => flatText(text).includes(flatText(fragment)))
const isEvidence = (text, alternatives) => alternatives.some(parts => contains(text, parts))
const facts = new Map(fixture.gold.facts.map(fact => [fact.name, fact]))
const sessions = new Map(fixture.sessions.map(session => [session.id, session]))
const locations = [...new Set(fixture.sessions.map(session => session.cwd))]

const matchesSource = (row, fact) => row.kind === 'markdown'
  ? row.name === fact.name
  : fact.answer_from === undefined ? fact.evidence_sessions.includes(row.sessionId) : row.sessionId === fact.answer_from

function obligations(probe) {
  return probe.expect.flatMap(name => {
    const fact = facts.get(name)
    if (fact === undefined) throw new Error(`unknown fact: ${name}`)
    const parts = name === 'deploy-target' && probe.kind === 'temporal' ? [[['10-20']]] : anchors[name]
    if (parts === undefined) throw new Error(`missing evidence annotations: ${name}`)
    return parts.map(alternatives => ({ fact, alternatives }))
  })
}

function rank(entries, query) {
  const byName = new Map(entries.map(entry => [entry.record.name, entry]))
  return searchRecall(entries.map(entry => entry.record), query, 0).map(hit => ({
    ...byName.get(hit.name), name: hit.name, excerpt: hit.excerpt,
  }))
}

function serve(ranked) {
  const used = []
  let bytes = 0
  for (const row of ranked.slice(0, RESULT_LIMIT)) {
    const size = Buffer.byteLength(`${row.name} ${row.record.status ?? ''}\n${row.excerpt}\n`)
    if (bytes + size > BUDGET) break
    bytes += size
    used.push(row)
  }
  return { used, bytes }
}

async function markdown(query) {
  const rows = await Promise.all(locations.map(cwd => store.list('project', cwd)))
  return rank(rows.flat().map(record => ({ kind: 'markdown', record })), query)
}

async function history(query) {
  const turns = JSON.parse(await readFile(rawFile, 'utf8'))
  return rank(turns, query)
}

async function combined(query) {
  const [notes, turns] = await Promise.all([markdown(query), history(query)])
  return Array.from({ length: Math.max(notes.length, turns.length) }, (_, i) => [notes[i], turns[i]].filter(Boolean)).flat()
}

function rounded(n, d) { return d === 0 ? 0 : Number((n / d).toFixed(3)) }

try {
  await writeFile(rawFile, JSON.stringify(fixture.sessions.flatMap(session => session.messages.map((message, i) => ({
    kind: 'history', sessionId: session.id, record: {
      name: `session-${session.id}-${i + 1}`, scope: 'project', type: 'reference', description: '', body: message.text,
    },
  })))))

  for (const fact of facts.values()) {
    if (fact.label === 'ephemeral') continue
    const source = sessions.get(fact.answer_from ?? fact.evidence_sessions[0])
    if (source === undefined) throw new Error(`missing evidence session: ${fact.name}`)
    const dir = store.dir('project', source.cwd)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${fact.name}.md`), serializeMemory({ name: fact.name, type: fact.type,
      description: fact.description, body: fact.description, createdMs: Date.parse(source.date),
    }))
    if (fact.label !== 'updated') continue
    const obsolete = fact.evidence_sessions.filter(id => id !== fact.answer_from)
      .flatMap(id => sessions.get(id).messages).find(message => contains(message.text, oldAnchors[fact.name]))
    if (obsolete === undefined) throw new Error(`missing obsolete evidence: ${fact.name}`)
    const name = `former-${fact.name}`
    await writeFile(join(dir, `${name}.md`), serializeMemory({ name, type: fact.type, description: obsolete.text, body: obsolete.text,
      status: 'superseded', supersededBy: fact.name,
    }))
  }

  const modes = Object.entries({ markdown, history, combined })
  const results = new Map(modes.map(([mode]) => [mode, []]))
  for (const [i, probe] of fixture.gold.probes.entries()) {
    const gold = obligations(probe)
    for (const { fact, alternatives } of gold) {
      const acceptable = fact.answer_from === undefined ? fact.evidence_sessions : [fact.answer_from]
      if (!acceptable.some(id => sessions.get(id).messages.some(message => isEvidence(message.text, alternatives)))) {
        throw new Error(`unverifiable evidence annotation: ${fact.name} / ${probe.q}`)
      }
    }
    for (const [mode, retrieve] of [...modes.slice(i % modes.length), ...modes.slice(0, i % modes.length)]) {
      const start = performance.now()
      const { used, bytes } = serve(await retrieve(probe.q))
      const elapsed = performance.now() - start
      const ranks = gold.map(({ fact, alternatives }) => used.findIndex(row => matchesSource(row, fact) && isEvidence(row.record.body, alternatives)) + 1)
      const exact = gold.every(({ fact, alternatives }) => used.some(row => matchesSource(row, fact) && isEvidence(row.excerpt, alternatives)))
      const old = probe.kind === 'knowledge-update' && probe.expect.some(name => oldAnchors[name] !== undefined && used.some(row => {
        if (row.kind === 'markdown') return row.name === `former-${name}`
        const fact = facts.get(name)
        return row.sessionId !== fact.answer_from && fact.evidence_sessions.includes(row.sessionId) && contains(row.excerpt, oldAnchors[name])
      }))
      results.get(mode).push({ probe, ranks, exact, old, bytes, items: used.length, elapsed })
    }
  }

  const reports = [...results].map(([mode, rows]) => {
    const answerable = rows.filter(row => row.ranks.length > 0)
    const queries = answerable.length
    const values = rows.map(row => row.elapsed).sort((a, b) => a - b)
    return {
      mode, completeRecallAt8: rounded(answerable.filter(row => row.ranks.every(rank => rank > 0)).length, queries),
      mrrAt8: rounded(answerable.reduce((sum, row) => {
        const hits = row.ranks.filter(Boolean)
        return sum + (hits.length === 0 ? 0 : 1 / Math.min(...hits))
      }, 0), queries),
      completeEvidence: `${answerable.filter(row => row.exact).length}/${queries}`,
      oldEvidenceShown: rows.filter(row => row.old).length,
      abstentionsWithResults: rows.filter(row => row.ranks.length === 0 && row.items > 0).length,
      meanExcerpts: rounded(rows.reduce((sum, row) => sum + row.items, 0), rows.length),
      meanContextBytes: Math.round(rows.reduce((sum, row) => sum + row.bytes, 0) / rows.length),
      p95Ms: Number(values[Math.ceil(values.length * 0.95) - 1].toFixed(1)),
    }
  })
  console.log(`Dataset=${fixture.name} probes=${fixture.gold.probes.length} limits=${RESULT_LIMIT} excerpts/${BUDGET} UTF-8 bytes`)
  console.table(reports)
  for (const [mode, rows] of results) {
    const missing = rows.filter(row => row.ranks.length > 0 && !row.exact).map(row => row.probe.q)
    console.log(`${mode} missing evidence: ${missing.join(' | ')}`)
    if (rows.some(row => row.bytes > BUDGET || row.items > RESULT_LIMIT)) throw new Error('context budget exceeded')
  }
} finally {
  const checked = await realpath(directory)
  if (dirname(checked) !== scratch || !basename(checked).startsWith('dam-evidence-recall-')) throw new Error('unexpected evaluation directory')
  await rm(checked, { recursive: true, force: true })
}
