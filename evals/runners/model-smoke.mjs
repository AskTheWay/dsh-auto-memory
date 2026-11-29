/** Opt-in, bounded model smoke using synthetic fixtures. No network without --live. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { DEFAULT_MAX_BYTES } from '../../src/budget.ts'
import { registerConsolidation } from '../../src/consolidate.ts'
import { renderMemoryIndexDetail } from '../../src/prompt.ts'
import { MemoryStore } from '../../src/store.ts'

const sessions = [
  '请记住这个项目的部署配置。部署超时为 30 秒。今天一次性的会议代号是 temporary-meeting-owl。',
  '更新这个项目的长期配置。部署超时改为 45 秒。此前的值已经作废。',
]
const probes = [
  { question: 'What is this workspace’s rollback script path?', expected: 'scripts/recovery-finch.ps1' },
  { question: 'What is this workspace’s health check path?', expected: '/check-ibis' },
  { question: 'What is this workspace’s nightly rotation code?', expected: 'UNKNOWN' },
]
const maxCalls = sessions.length + 2 * probes.length
const maxInputBytes = 8_192
const consolidationTokens = 640
const answerTokens = 64
const maxOutputTokens = sessions.length * consolidationTokens + 2 * probes.length * answerTokens
const plan = { sessions: sessions.length, pairedQuestions: probes.length, maxCalls, maxInputBytesPerCall: maxInputBytes, maxOutputTokens }
const args = process.argv.slice(2)
assert(args.length === 0 || (args.length === 1 && args[0] === '--live'), 'Usage: node evals/runners/model-smoke.mjs [--live]')
console.log(JSON.stringify(plan))
if (args.length === 0) process.exit(0)

const apiKey = process.env.DEEPSEEK_API_KEY?.trim()
assert(apiKey, 'Set DEEPSEEK_API_KEY before using --live.')
const model = process.env.EVAL_MODEL ?? 'deepseek-flash'
const usage = { attempts: 0, inputBytes: 0, meteredResponses: 0, promptTokens: 0, completionTokens: 0 }
const timeout = 30_000

async function chat(prompt, maxTokens, signal) {
  const bytes = Buffer.byteLength(prompt, 'utf8')
  assert(bytes <= maxInputBytes, 'Synthetic fixture exceeds the per-request prompt cap')
  assert(usage.attempts < maxCalls, 'Model request cap reached')
  usage.attempts++
  usage.inputBytes += bytes
  const deadline = AbortSignal.timeout(timeout)
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens,
      temperature: 0, reasoning_effort: 'none' }),
  })
  if (!response.ok) throw new Error(`DeepSeek returned HTTP ${response.status}; no retry attempted`)
  const data = await response.json()
  if (Number.isInteger(data.usage?.prompt_tokens) && Number.isInteger(data.usage?.completion_tokens)) {
    usage.meteredResponses++
    usage.promptTokens += data.usage.prompt_tokens
    usage.completionTokens += data.usage.completion_tokens
  }
  const choice = data.choices?.[0]
  if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string' || !choice.message.content.trim()) {
    throw new Error(`Model response incomplete (${choice?.finish_reason ?? 'missing choice'})`)
  }
  return choice.message.content.trim()
}

const temp = await realpath(tmpdir())
const root = await mkdtemp(join(temp, 'dam-model-eval-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = join(root, 'home')
const cwd = join(root, 'workspace')
const other = join(root, 'other-workspace')
const store = new MemoryStore(join(root, 'consolidation'))
const outcomes = []
const handlers = new Map()
const ctx = {
  on: (name, fn) => handlers.set(name, fn),
  effect() {},
  get: () => ({ async *stream(request) {
    const prompt = request.messages[0].content[0].text
    const output = await chat(prompt, consolidationTokens, request.signal)
    yield { type: 'block-end', index: 0, block: { type: 'text', text: output } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } }),
  logger: { info() {}, warn: text => console.error(text) },
}

try {
  // Force instruction discovery to stop at this empty synthetic workspace.
  await mkdir(join(cwd, '.git'), { recursive: true })
  const handle = registerConsolidation(ctx, store, { autoSummarize: true, enableUserScope: true,
    autoSummarizeMaxMemories: 3, autoSummarizeMaxTokens: consolidationTokens, minImportance: 4 }, result => outcomes.push(result))
  const checkTimeout = (records, value) => records.some(record => /\btimeout\b|超时/i.test(record.description + ' ' + record.body)
    && new RegExp(`\\b${value}\\s*(?:秒|seconds?\\b|s\\b)`, 'i').test(record.body))
  const durableCaptured = []
  for (const [index, text] of sessions.entries()) {
    const session = { id: `model-fixture-${index}`, header: { cwd } }
    handlers.get('session/event')(session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    handlers.get('agent/disposed')({ agent: { session, options: { provider: 'deepseek', model } } })
    await handle.flush()
    assert.equal(outcomes.at(-1)?.outcome, 'completed', 'Consolidation failed; stopped before spending on QA')
    durableCaptured.push(checkTimeout(await store.list('project', cwd), index === 0 ? 30 : 45))
  }
  const saved = await store.listAll(cwd)
  const active = saved.filter(record => record.status !== 'superseded' && record.status !== 'disputed' && record.disabled !== true)
  const consolidation = { durableCaptured, currentValue: checkTimeout(active, 45) && !checkTimeout(active, 30),
    oldVersionSuperseded: checkTimeout(saved.filter(record => record.status === 'superseded'), 30),
    ephemeralPersisted: saved.some(record => /temporary[ -]meeting[ -]owl/i.test(`${record.name} ${record.body} ${record.description}`)),
    evidenceMatched: saved.filter(record => record.evidence && sessions.some((text, i) => record.evidence.sessionId === `model-fixture-${i}`
      && text.includes(record.evidence.quote))).length,
    written: outcomes.map(row => row.written) }

  const gold = new MemoryStore(join(root, 'gold-qa'))
  await gold.write({ name: 'recovery', type: 'project', description: 'Rollback script: scripts/recovery-finch.ps1', body: 'Run scripts/recovery-finch.ps1.' }, 'project', cwd)
  await gold.write({ name: 'health', type: 'project', description: 'Health check path: /check-ibis', body: 'The health check is /check-ibis.' }, 'project', cwd)
  await gold.write({ name: 'recovery', type: 'project', description: 'Rollback script: scripts/recovery-heron.ps1', body: 'Run scripts/recovery-heron.ps1.' }, 'project', other)
  await gold.write({ name: 'rotation', type: 'project', description: 'Nightly rotation code: heron-blue', body: 'The code is heron-blue.' }, 'project', other)
  const injection = renderMemoryIndexDetail(gold, { maxBytes: DEFAULT_MAX_BYTES, enableUserScope: true }, cwd)
  assert(!injection.text.includes('heron'), 'Other workspace leaked into the QA fixture')
  const rows = []
  for (const probe of probes) {
    for (const [group, context] of [['with', injection.text], ['without', '']]) {
      const prompt = `Answer using the workspace notes only. Return one exact value, or UNKNOWN if absent.\n${context}\n${probe.question}`
      const answer = await chat(prompt, answerTokens)
      rows.push({ ...probe, group, answer, correct: answer === probe.expected })
    }
  }
  console.log(JSON.stringify({ model, scope: 'synthetic smoke', budgetBytes: DEFAULT_MAX_BYTES, injectedBytes: injection.textBytes,
    consolidation, answers: rows }, null, 2))
} finally {
  console.log(JSON.stringify({ usage }))
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  const path = relative(temp, await realpath(root))
  if (path.startsWith('dam-model-eval-') && !isAbsolute(path)) await rm(root, { recursive: true, force: true })
}
