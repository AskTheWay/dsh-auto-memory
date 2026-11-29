/** Replay repository maintenance questions through DSH's native tools and JSONL archive. */
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { DEFAULT_MAX_BYTES } from '../../src/budget.ts'
import { MemoryStore } from '../../src/store.ts'
import { registerMemoryTools } from '../../src/tools.ts'
import { current, notes, series, tasks } from '../datasets/maintenance-recall.mjs'

const [dshRoot, ...rest] = process.argv.slice(2)
if (!dshRoot || rest.length !== 0) {
  console.error('Usage: node evals/runners/maintenance-recall.mjs <installed @deepseek-ai/dsh package directory>')
  process.exit(1)
}
const dsh = createRequire(join(resolve(dshRoot), 'package.json'))
const hostVersion = dsh('@deepseek-ai/dsh-session/package.json').version
const projectVersion = createRequire(import.meta.url)('@deepseek-ai/dsh-session/package.json').version
assert.equal(hostVersion, projectVersion, 'Use an installed DSH with the same session version as the repo')
const NativeExecutor = await import(pathToFileURL(dsh.resolve('@deepseek-ai/dsh-tool-executor-native')).href)
const JsonlPersistence = await import(pathToFileURL(dsh.resolve('@deepseek-ai/dsh-session-persistence-jsonl')).href)

const temp = await realpath(tmpdir())
const root = await mkdtemp(join(temp, 'dam-maintenance-eval-'))
const cwd = root
const ctx = new Context()
const store = new MemoryStore(join(root, 'memory'))
const fixtures = new Map()
const touches = []
const originalTouch = store.touch.bind(store)
store.touch = (...args) => {
  const operation = originalTouch(...args)
  touches.push(operation)
  return operation
}

async function seed(fixture, lifecycle) {
  const { name, description, body, revision, marker } = fixture
  const session = ctx.sessions.create(`session-${name}`, { meta: { cwd } })
  const handle = await ctx.sessionPersistence.create(session.header)
  try {
    for (const text of [body, `${revision}\n${marker}`]) {
      session.append([['user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' }]])
    }
    assert(await ctx.sessions.flush(session), `DSH must persist ${session.id}`)
  } finally {
    await handle.close()
  }
  assert(await store.write({ name, type: 'project', description, body, origin: 'consolidation',
    evidence: { sessionId: session.id, quote: body }, ...lifecycle }, 'project', cwd), name)
  fixtures.set(name, { body, marker, sessionId: session.id })
}

let callId = 0
async function invoke(agent, name, args) {
  const { results } = await ctx.tools.execute({ agent, signal: AbortSignal.timeout(10_000), calls: [
    { type: 'tool-call', id: `call-eval-${++callId}`, name, arguments: JSON.stringify(args) },
  ] })
  return results[0].result
}

const maxBytes = 4096
const variants = [
  { label: 'markdown', time: false, source: false },
  { label: 'as-of markdown', time: true, source: false },
  { label: 'as-of + session source', time: true, source: true },
  { label: 'current filter + as-of + source', time: true, source: true, currentFilter: true },
]

async function replay(agent, task, variant) {
  const start = performance.now()
  const currentOnly = variant.currentFilter === true && task.at === current
  const search = await invoke(agent, 'memory_search', { query: task.query, scope: 'project', ...(currentOnly ? { currentOnly } : {}) })
  assert.equal(search.isError, false, JSON.stringify(search.error))
  const matches = search.value.matches
  const hit = matches[0]
  const read = hit === undefined ? undefined : await invoke(agent, 'memory_read', {
    name: hit.name, scope: hit.scope,
    ...(variant.time && task.at && !currentOnly ? { at: task.at } : {}),
    ...(variant.source ? { includeSourceContext: true } : {}),
  })
  const elapsedMs = performance.now() - start
  await Promise.all(touches.splice(0))

  const shown = [search, read].flatMap(result => result?.content ?? [])
    .map(block => block.text).join('\n')
  const bytes = Buffer.byteLength(shown)
  assert(bytes <= maxBytes, `${task.id} overflowed the common ${maxBytes} byte budget`)
  const answer = read?.value
  const expected = fixtures.get(task.expected)
  const refused = task.refusal === undefined ? read === undefined
    : read?.isError === true && read.content.some(block => block.text?.includes(task.refusal))
  const correct = expected === undefined ? refused
    : answer?.name === task.expected && answer.body.includes(expected.body)
  const proof = expected !== undefined && correct && answer.evidence?.sessionId === expected.sessionId
    && answer.sourceContext?.state === 'available' && answer.sourceContext.text.includes(expected.marker)
  const staleShown = task.at === current && matches.some(row => row.status === 'superseded')
  const staleSelected = task.at === current && answer !== undefined && answer.status === 'superseded'
  return { correct, proof, staleShown, staleSelected, bytes, elapsedMs, value: answer?.name ?? null }
}

function percentile(rows, fraction) {
  const sorted = rows.map(row => row.elapsedMs).sort((a, b) => a - b)
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(1))
}

try {
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  await ctx.plugin(NativeExecutor, {})
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
  registerMemoryTools(ctx, store, { enableUserScope: false, maxBytes: DEFAULT_MAX_BYTES })

  for (const { topic, earlier, later } of series) {
    const previous = `${topic}-previous`
    const next = `${topic}-current`
    await seed({ ...earlier, name: previous }, { status: 'superseded', supersededBy: next, validFrom: Date.parse(earlier.from) })
    await seed({ ...later, name: next }, { status: 'verified', supersedes: previous, validFrom: Date.parse(later.from) })
  }
  for (const fixture of notes) await seed(fixture, { status: 'verified' })

  const agent = { session: ctx.sessions.create('session-recall', { meta: { cwd } }) }
  const samples = new Map(variants.map(variant => [variant.label, []]))
  for (let round = 0; round <= 5; round++) {
    for (const task of tasks) {
      for (let i = 0; i < variants.length; i++) {
        const variant = variants[(i + round) % variants.length]
        const result = await replay(agent, task, variant)
        if (round !== 0) samples.get(variant.label).push({ id: task.id, ...result })
      }
    }
  }

  const firstRound = label => samples.get(label).slice(0, tasks.length)
  const summary = variants.map(({ label }) => {
    const rows = firstRound(label)
    return { method: label, correct: rows.filter(row => row.correct).length,
      archivedProof: rows.filter(row => row.proof).length, staleShown: rows.filter(row => row.staleShown).length,
      staleSelected: rows.filter(row => row.staleSelected).length,
      maxBytes: Math.max(...rows.map(row => row.bytes)), medianMs: percentile(samples.get(label), 0.5),
      p95Ms: percentile(samples.get(label), 0.95) }
  })
  console.table(summary)
  const cases = tasks.map(({ id, expected }) => ({ id, expected: expected ?? null,
    ...Object.fromEntries(variants.map(({ label }) => {
      const row = firstRound(label).find(sample => sample.id === id)
      return [label, row.correct ? 'pass' : row.value ?? 'no answer']
    })),
  }))
  console.table(cases)
  console.log(JSON.stringify({ hostVersion, budgetBytes: maxBytes, tasks: tasks.length, samplesPerMethod: tasks.length * 5, summary, cases }))
  for (const variant of variants.filter(variant => variant.time)) {
    for (const row of samples.get(variant.label)) {
      assert(row.correct && !row.staleSelected, `${variant.label}: ${row.id}`)
      if (variant.currentFilter) assert(!row.staleShown, `Current filter: ${row.id}`)
      if (variant.source && tasks.find(task => task.id === row.id).expected) assert(row.proof, 'Session proof: ' + row.id)
    }
  }
} finally {
  await Promise.allSettled(touches)
  await ctx.fiber.dispose()
  if ((await realpath(root)).startsWith(temp.endsWith(sep) ? temp : temp + sep)) await rm(root, { recursive: true, force: true })
}
