import type { MemoryRecord } from './types.ts'
import { phraseHits, queryPhraseMatchers } from './recall-phrases.ts'

export interface RecallToken {
  term: string
  kind: 'word' | 'identifier' | 'bigram' | 'phrase'
  start: number
  end: number
  strength?: number
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const han = /^\p{Script=Han}/u
const stopWords = new Set('a an the is are of to in where how what 的 了 吗 呢 在 哪 是 我 你'.split(' '))
const termFrequencySaturation = 1.2

type SegmentHan = (text: string) => Iterable<{ segment: string; index: number; isWordLike: boolean }>

export interface RecallOptions {
  segmentHan?: SegmentHan
  phrases?: boolean
  preferVerified?: boolean
}

/** Han runs and technical identifiers have independent boundaries, even without whitespace. */
export function* recallTokens(text: string, needles?: readonly string[], segmentHan?: SegmentHan): Generator<RecallToken> {
  for (const match of text.matchAll(/\p{Script=Han}+|[a-z0-9]+(?:[._:/\\-]+[a-z0-9]+)*/giu)) {
    const value = match[0]
    // Ranking supplies already-normalized text. Skip runs before the more expensive segmentation.
    if (needles !== undefined && !needles.some(term => value.includes(term))) continue
    const start = match.index
    if (han.test(value)) {
      for (const { segment, index, isWordLike } of segmentHan?.(value) ?? segmenter.segment(value)) {
        if (isWordLike) yield { term: segment, kind: 'word', start: start + index, end: start + index + segment.length }
      }
      let offset = start
      let previous = ''
      for (const character of value) {
        if (previous) yield { term: previous + character, kind: 'bigram', start: offset - previous.length, end: offset + character.length }
        previous = character
        offset += character.length
      }
      continue
    }

    const normalized = value.toLowerCase().replace(/\\/g, '/')
    const parts = [...normalized.matchAll(/[a-z0-9]+/g)]
    if (parts.length > 1) {
      yield { term: normalized, kind: 'identifier', start, end: start + value.length }
      const basenameStart = normalized.lastIndexOf('/') + 1
      const basename = normalized.slice(basenameStart)
      if (basenameStart > 0 && /[._:-]/.test(basename)) {
        yield { term: basename, kind: 'identifier', start: start + basenameStart, end: start + value.length }
      }
    }
    for (const part of parts) {
      yield { term: part[0], kind: 'word', start: start + part.index, end: start + part.index + part[0].length }
    }
  }
}

export function recallTokenKey({ term, kind }: Pick<RecallToken, 'term' | 'kind'>): string {
  return `${kind}:${term}`
}

const fields = [
  { field: 'name', weight: 3, normalization: 0 },
  { field: 'title', weight: 3, normalization: 0.25 },
  { field: 'description', weight: 2, normalization: 0.5 },
  { field: 'keywords', weight: 3, normalization: 0.25 },
  { field: 'body', weight: 1, normalization: 0.75 },
  { field: 'eventQuote', weight: 1, normalization: 0.75 },
] as const

/** BM25F-style saturation over weighted fields. Derive statistics from the supplied in-scope records. */
export function rankRecall<T extends MemoryRecord>(records: readonly T[], query: string, options: RecallOptions = {}) {
  const tokens = [...recallTokens(query, undefined, options.segmentHan)]
  const meaningful = tokens.filter(({ term, kind }) => kind === 'bigram'
    ? [...term].some(character => !stopWords.has(character)) : !stopWords.has(term))
  const selected = meaningful.length > 0 ? meaningful : tokens
  const queryTerms = new Map(selected.map(token => [recallTokenKey(token), token.kind]))
  const needles = [...new Set(selected.map(token => token.term))]
  const phrases = options.phrases === false ? [] : queryPhraseMatchers(records, query)
  for (const { term } of phrases) queryTerms.set(recallTokenKey({ term, kind: 'phrase' }), 'phrase')
  function* tokensFor(text: string, restrict: boolean): Generator<RecallToken> {
    const hits = phraseHits(text, phrases)
    yield* hits
    if (restrict && !needles.some(term => text.includes(term))) return
    for (const token of recallTokens(text, restrict ? needles : undefined, options.segmentHan)) {
      if (token.kind === 'bigram' && hits.some(hit => hit.start <= token.start && hit.end >= token.end)) continue
      yield token
    }
  }
  const excerptTokens = (text: string): Iterable<RecallToken> => tokensFor(text, false)
  const evidenceWeights = new Map<string, number>()
  if (queryTerms.size === 0 || records.length === 0) return { matches: [], evidenceWeights, excerptTokens }

  const documentFrequency = new Map<string, number>()
  const fieldLengths: number[] = fields.map(() => 0)
  const fieldDocuments: number[] = fields.map(() => 0)
  const documents = records.map(record => {
    const matched = new Set<string>()
    const stats = fields.map(({ field }, i) => {
      // Separate individual aliases so a phrase cannot be formed across neighboring keyword entries.
      const value = field === 'eventQuote' ? (record.event ? record.evidence?.quote ?? '' : '')
        : field === 'keywords' ? (record.keywords ?? []).join('\0') : record[field] ?? ''
      // Characters are a cheap field-length proxy. Only tokenize fields that can contain a query term.
      const length = value.length
      fieldLengths[i]! += length
      if (length > 0) fieldDocuments[i]!++
      const counts = new Map<string, number>()
      const normalized = value.toLowerCase().replace(/\\/g, '/')
      for (const token of tokensFor(normalized, true)) {
        const key = recallTokenKey(token)
        if (!queryTerms.has(key)) continue
        const count = counts.get(key) ?? 0
        // Repeating the same phrase or any of its aliases contributes only the strongest match per field.
        counts.set(key, token.kind === 'phrase' ? Math.max(count, token.strength ?? 1) : count + 1)
        matched.add(key)
      }
      return { counts, length }
    })
    for (const term of matched) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1)
    return { record, stats }
  })

  for (const [term, kind] of queryTerms) {
    const frequency = documentFrequency.get(term) ?? 0
    const idf = Math.log1p((records.length - frequency + 0.5) / (frequency + 0.5))
    const weight = { identifier: 4, phrase: 2.5, word: 1, bigram: 0.15 }[kind]
    evidenceWeights.set(term, idf * weight)
  }
  const averages = fieldLengths.map((length, i) => length / Math.max(1, fieldDocuments[i]!) || 1)
  const matches = documents.map(({ record, stats }) => {
    const weightedCounts = new Map<string, number>()
    for (const [i, { counts, length }] of stats.entries()) {
      const { weight, normalization } = fields[i]!
      const scale = weight / (1 - normalization + normalization * length / averages[i]!)
      for (const [term, count] of counts) weightedCounts.set(term, (weightedCounts.get(term) ?? 0) + count * scale)
    }
    let score = 0
    for (const [term, count] of weightedCounts) {
      // A complete path or version is a strong signal even in a long body.
      const exact = queryTerms.get(term) === 'identifier' ? 1 : 0
      const saturated = (termFrequencySaturation + 1) * count / (termFrequencySaturation + count)
      score += evidenceWeights.get(term)! * (exact + saturated)
    }
    return { record, score: options.preferVerified && record.status === 'verified' ? score * 1.2 : score }
  }).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.record.name.localeCompare(b.record.name))
    .slice(0, 8)
  return { matches, evidenceWeights, excerptTokens }
}
