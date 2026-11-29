import type { MemoryRecord } from './types.ts'

const aliasGroups = [
  ['回滚', '切回上一版', '回退到上一版'],
  ['连接池', 'connection pool'],
  ['断线重连', '掉线重连'],
] as const

interface PhraseMatcher {
  term: string
  pattern: RegExp
  strength: number
}

function normalizePhrase(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function phrasePattern(phrase: string): RegExp {
  const parts = phrase.split(' ').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const start = /^[a-z0-9]/.test(phrase) ? '(?<![a-z0-9])' : ''
  const end = /[a-z0-9]$/.test(phrase) ? '(?![a-z0-9])' : ''
  return new RegExp(start + parts.join('\\s+') + end, 'giu')
}

/** Recognize only known phrases actually present in the query. Each alias group shares one scoring term. */
export function queryPhraseMatchers(records: readonly MemoryRecord[], query: string): PhraseMatcher[] {
  const normalized = normalizePhrase(query)
  const contains = (phrase: string): boolean => normalized.includes(phrase) && phrasePattern(phrase).test(normalized)
  const matchers: PhraseMatcher[] = []
  const seen = new Set<string>()
  for (const group of aliasGroups) {
    const direct = new Set(group.filter(contains))
    if (direct.size === 0) continue
    for (const phrase of group) {
      seen.add(phrase)
      matchers.push({ term: group[0], pattern: phrasePattern(phrase), strength: direct.has(phrase) ? 1 : 0.5 })
    }
  }
  for (const record of records) {
    for (const value of record.keywords ?? []) {
      const phrase = normalizePhrase(value)
      if (seen.has(phrase) || !(/\p{Script=Han}{2}|[a-z0-9] [a-z0-9]/u.test(phrase) && contains(phrase))) continue
      seen.add(phrase)
      matchers.push({ term: phrase, pattern: phrasePattern(phrase), strength: 1 })
    }
  }
  return matchers
}

export function phraseHits(text: string, matchers: readonly PhraseMatcher[]) {
  return matchers.flatMap(({ term, pattern, strength }) => [...text.matchAll(pattern)].map(match => ({
    kind: 'phrase' as const, term, strength, start: match.index, end: match.index + match[0].length,
  })))
}
