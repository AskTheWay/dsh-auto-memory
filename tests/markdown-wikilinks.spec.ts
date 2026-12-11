import { describe, expect, it } from 'vitest'
import { buildHealthReport } from '../src/memory-api.ts'
import { expandLinks } from '../src/links.ts'
import type { MemoryRecord } from '../src/types.ts'

function record(body: string): MemoryRecord {
  return { name: 'source', type: 'user', scope: 'user', description: 'example', body }
}

const cases = [
  ['inline spans', 'Use `[[inline]]` then [[actual]].'],
  ['longer spans', 'Use ``a ` [[inline]]`` then [[actual]].'],
  ['multiline spans', 'Use `a\n[[inline]]` then [[actual]].'],
  ['backtick fence', '   ````md\n[[fenced]]\n```\n[[also-fenced]]\n````\n[[actual]]'],
  ['tilde fence and trailing space', '~~~md\n[[fenced]]\n~~~~ \n[[actual]]'],
  ['unclosed fence', '[[actual]]\n```\n[[fenced]]'],
  ['unmatched inline delimiter', 'A literal ` is followed by [[actual]].'],
  ['blank line ends an unmatched opener', 'A literal ` here.\n\n[[actual]] and a literal `.'],
  ['escaped inline opener', 'Use \\`[[actual]] then `[[inline]]`.'],
] as const

describe('memory wikilinks in Markdown', () => {
  it.each(cases)('reports prose links only: %s', (_label, body) => {
    expect(buildHealthReport([{ record: record(body), scope: 'user', slug: '_user' }]).deadLinks)
      .toEqual([{ from: 'source', scope: 'user', slug: '_user', target: 'actual' }])
  })

  it('does not look up examples or count them toward the read limit', async () => {
    const calls: string[] = []
    const result = await expandLinks('`[[example]]` [[source]] [[actual]] [[actual]]', 'source', (name) => {
      calls.push(name)
      return { ...record(''), name }
    })
    expect(calls).toEqual(['actual'])
    expect(result.linked.map(link => link.name)).toEqual(['actual'])
    expect(result.truncated).toBe(false)
  })
})
