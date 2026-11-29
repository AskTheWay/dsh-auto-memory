import type { MemoryRecord } from './types.ts'

export const PROCEDURE_SECTIONS = ['preconditions', 'steps', 'verification', 'source'] as const
export type Procedure = Record<typeof PROCEDURE_SECTIONS[number], string>

const headings = /^[ \t]{0,3}##[ \t]+(Preconditions|前置条件|Steps|步骤|Verification|验证|Source|来源)[ \t]*\r?$/gim
const labels: Record<string, keyof Procedure> = {
  preconditions: 'preconditions', 前置条件: 'preconditions', steps: 'steps', 步骤: 'steps',
  verification: 'verification', 验证: 'verification', source: 'source', 来源: 'source',
}

/** A small Markdown convention shared by the editor, storage, and Agent tools. */
export function parseProcedure(body: string): Procedure | undefined {
  const matches = [...body.matchAll(headings)]
  if (matches.length !== PROCEDURE_SECTIONS.length || body.slice(0, matches[0]!.index).trim() !== '') return undefined
  const result = {} as Procedure
  for (const [index, match] of matches.entries()) {
    const section = PROCEDURE_SECTIONS[index]!
    const text = body.slice(match.index + match[0].length, matches[index + 1]?.index).trim()
    if (labels[match[1]!.toLowerCase()] !== section || !/[\p{L}\p{N}]/u.test(text)) return undefined
    result[section] = text
  }
  return result
}

type ProcedureRecord = Pick<MemoryRecord, 'procedure' | 'type' | 'body' | 'status' | 'disabled' | 'supersededBy' | 'validUntil'>

/** Human review applies to a specific version of a complete procedure. */
export function availableForRecall(record: ProcedureRecord, now: number): boolean {
  return record.procedure !== true || (record.type === 'feedback' && record.status === 'verified'
    && record.disabled !== true && record.supersededBy === undefined
    && (record.validUntil === undefined || record.validUntil > now) && parseProcedure(record.body) !== undefined)
}
