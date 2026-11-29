/**
 * Replay three maintenance tasks on fresh fixtures with and without a reviewed procedure.
 * Each diagnostic, memory call, action and final check counts once. No model or API key.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { DEFAULT_MAX_BYTES } from '../../src/budget.ts'
import { parseProcedure } from '../../src/procedure.ts'
import { legacyProjectKey, MemoryStore, projectKey, serializeMemory } from '../../src/store.ts'
import { registerMemoryTools } from '../../src/tools.ts'
import { WorktreeReferences } from '../../src/worktree-references.ts'

const exec = promisify(execFile)
const temp = await realpath(tmpdir())
const root = await mkdtemp(join(temp, 'dam-procedure-eval-'))
const memoryRoot = join(root, 'memory')
const store = new MemoryStore(memoryRoot)
const worktrees = new WorktreeReferences(memoryRoot)
const ctx = new Context()
const search = (cwd, args) => invoke(cwd, 'memory_search', args)
const touches = []
const originalTouch = store.touch.bind(store)
store.touch = (...args) => {
  const operation = originalTouch(...args)
  touches.push(operation)
  return operation
}

function invoke(cwd, name, args) {
  const tool = ctx.tools.get(name)
  return tool.execute(args, { agent: { session: { id: cwd, header: { cwd } } }, signal: AbortSignal.timeout(10000) })
}

function note(name, body) {
  return { name, type: 'project', description: name.replaceAll('-', ' '), scope: 'project', body }
}

async function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  await exec('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + join(root, 'disabled-hooks'), ...args], {
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
    timeout: 5000, windowsHide: true,
  })
}

const tasks = [
  {
    id: 'repair-stale-memory-index',
    query: 'DSH memory index refresh after missing Markdown entry',
    prerequisite: 'The active project contains the expected Markdown record, but its derived index lacks the entry.',
    diagnostics: ['inspect-index', 'find-source-record'],
    action: 'refresh-active-index',
    check: 'verify-active-index',
    verified: 'The current project index includes the missing record.',
    async fixture(cwd) {
      await store.write(note('present-note', 'present'), 'project', cwd)
      const target = note('fresh-release', 'the rebuilt index should include this')
      await writeFile(join(memoryRoot, projectKey(cwd), target.name + '.md'), serializeMemory(target))
      return {
        'inspect-index': () => assert(!store.readIndexSync('project', cwd)?.includes('fresh-release.md')),
        'find-source-record': async () => assert(await store.read('fresh-release', 'project', cwd)),
        'refresh-active-index': () => store.refreshIndex('project', cwd),
        'verify-active-index': () => assert(store.readIndexSync('project', cwd)?.includes('fresh-release.md')),
      }
    },
  },
  {
    id: 'adopt-confirmed-legacy-library',
    query: 'DSH workspace old memory directory adoption preserving conflicts',
    prerequisite: 'The user confirms the old directory belongs to this active workspace.',
    diagnostics: ['inspect-local-index', 'identify-legacy-directory', 'check-same-name-record'],
    action: 'adopt-library',
    check: 'verify-library',
    verified: 'The legacy entry is copied and the existing same-named entry remains intact.',
    async fixture(cwd) {
      const slug = legacyProjectKey(cwd)
      const legacy = join(memoryRoot, slug)
      await mkdir(legacy, { recursive: true })
      await writeFile(join(legacy, 'older-note.md'), serializeMemory(note('older-note', 'preserved legacy note')))
      await writeFile(join(legacy, 'overlap.md'), serializeMemory(note('overlap', 'old value')))
      await store.write(note('overlap', 'keep the current value'), 'project', cwd)
      return {
        'inspect-local-index': () => assert(!store.readIndexSync('project', cwd)?.includes('older-note.md')),
        'identify-legacy-directory': async () => assert.equal((await store.legacyProject(cwd))?.state, 'available'),
        'check-same-name-record': async () => assert.equal((await store.read('overlap', 'project', cwd))?.body, 'keep the current value'),
        'adopt-library': () => store.adoptLegacyProject(cwd, slug),
        'verify-library': async () => {
          assert.equal((await store.read('older-note', 'project', cwd))?.body, 'preserved legacy note')
          assert.equal((await store.read('overlap', 'project', cwd))?.body, 'keep the current value')
        },
      }
    },
  },
  {
    id: 'link-verified-git-worktree',
    query: 'Git worktree read-only shared migration memory link',
    prerequisite: 'Both checkouts are registered by the same local Git repository and the user chooses the source.',
    diagnostics: ['search-current-workspace', 'find-sharing-candidates', 'inspect-source-library'],
    action: 'persist-read-only-link',
    check: 'verify-worktree-retrieval',
    verified: 'Worktree search retrieves the sibling record.',
    async fixture(cwd) {
      await git(cwd, 'init', '--quiet')
      await git(cwd, 'commit', '--allow-empty', '--quiet', '-m', 'fixture')
      const source = join(cwd, '..', 'linked')
      await git(cwd, 'worktree', 'add', '--detach', '--quiet', source, 'HEAD')
      await store.write(note('migration-proof', 'worktree-only evidence'), 'project', source)
      await store.write(note('local-proof', 'keep this checkout separate'), 'project', cwd)
      return {
        'search-current-workspace': async () => assert.equal((await search(cwd, { query: 'worktree-only evidence', scope: 'project' })).matches.length, 0),
        'find-sharing-candidates': async () => assert.deepEqual((await worktrees.status(cwd)).candidates.map(row => row.slug), [projectKey(source)]),
        'inspect-source-library': async () => assert.equal((await store.read('migration-proof', 'project', source))?.body, 'worktree-only evidence'),
        'persist-read-only-link': () => worktrees.set(cwd, projectKey(source)),
        'verify-worktree-retrieval': async () => {
          assert.equal((await search(cwd, { query: 'migration proof', scope: 'worktree' })).matches[0]?.name, 'migration-proof')
        },
      }
    },
  },
]

async function replay(task, arm, callLimit = Infinity) {
  const directory = await mkdtemp(join(root, task.id + '-'))
  const cwd = join(directory, 'workspace')
  await mkdir(cwd)
  const actions = await task.fixture(cwd)
  let calls = 0
  let elapsedMs = 0
  const count = async operation => {
    if (calls >= callLimit) return { exhausted: true }
    calls++
    const start = performance.now()
    try { return { value: await operation() } } finally { elapsedMs += performance.now() - start }
  }
  let schedule = [...task.diagnostics, task.action, task.check]
  if (arm === 'procedure') {
    const hit = await count(() => search(cwd, { query: task.query, scope: 'user', procedureOnly: true }))
    const name = hit.value?.matches[0]?.name
    if (name === undefined) return { success: false, calls, elapsedMs }
    const reply = await count(() => invoke(cwd, 'memory_read', { name, scope: 'user' }))
    const procedure = reply.value?.procedure ? parseProcedure(reply.value.body) : undefined
    const steps = procedure?.steps.split('\n').map(line => /^\d+\. ([a-z-]+)$/.exec(line)?.[1]) ?? []
    const verification = procedure?.verification.split('\n')[0]
    if (steps.length === 0 || verification === undefined
      || ![...steps, verification].every(action => Object.hasOwn(actions, action))) return { success: false, calls, elapsedMs }
    schedule = [...steps, verification]
  }
  for (const action of schedule) {
    if ((await count(actions[action])).exhausted) return { success: false, calls, elapsedMs }
  }
  return { success: true, calls, elapsedMs }
}

try {
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  registerMemoryTools(ctx, store, { enableUserScope: true, maxBytes: DEFAULT_MAX_BYTES }, { worktrees })
  const rows = []
  for (const task of tasks) {
    const initial = await replay(task, 'diagnose')
    assert(initial.success)
    const body = [
      '## Preconditions', task.prerequisite, '## Steps', '1. ' + task.action,
      '## Verification', task.check + '\n' + task.verified,
      '## Source', 'Verified by the completed initial ' + task.id + ' fixture run.',
    ].join('\n')
    const candidate = { name: task.id, description: task.query, type: 'feedback', scope: 'user', procedure: true, body }
    const draft = await invoke(root, 'memory_write', candidate)
    assert(draft.procedurePendingReview)
    await store.write({ ...candidate, status: 'verified' }, 'user')

    const cold = await replay(task, 'diagnose')
    const warm = await replay(task, 'procedure')
    const coldCapped = await replay(task, 'diagnose', 4)
    const warmCapped = await replay(task, 'procedure', 4)
    assert(cold.success && warm.success)
    rows.push({ case: task.id, coldCalls: cold.calls, procedureCalls: warm.calls,
      under4Cold: coldCapped.success, under4Procedure: warmCapped.success,
      coldToolMs: Math.round(cold.elapsedMs), procedureToolMs: Math.round(warm.elapsedMs) })
  }
  console.table(rows)
  console.log(JSON.stringify({
    tasks: rows.length,
    verifiedWithoutLimit: { baseline: rows.length, procedures: rows.length },
    verifiedAtFourCalls: { baseline: rows.filter(row => row.under4Cold).length, procedures: rows.filter(row => row.under4Procedure).length },
    calls: { baseline: rows.reduce((sum, row) => sum + row.coldCalls, 0), procedures: rows.reduce((sum, row) => sum + row.procedureCalls, 0) },
    policy: 'Deterministic replay on isolated task fixtures, not an LLM behavior estimate.',
  }))
} finally {
  await Promise.allSettled(touches)
  await ctx.fiber.dispose()
  if ((await realpath(root)).startsWith(temp + sep)) await rm(root, { recursive: true, force: true })
}
