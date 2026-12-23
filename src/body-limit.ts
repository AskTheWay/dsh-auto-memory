export const DEFAULT_MEMORY_BODY_LENGTH = 2_000
export const MEMORY_BODY_LENGTH_SETTING = { kind: 'number', min: DEFAULT_MEMORY_BODY_LENGTH, max: 16_000, step: 1 } as const

export function memoryBodyLimit(configured: unknown): number {
  return typeof configured === 'number' && Number.isSafeInteger(configured)
    && configured >= MEMORY_BODY_LENGTH_SETTING.min && configured <= MEMORY_BODY_LENGTH_SETTING.max
    ? configured : DEFAULT_MEMORY_BODY_LENGTH
}

export function memoryBodyLengthError(body: string, configured?: unknown) {
  const length = body.length
  const limit = memoryBodyLimit(configured)
  if (length <= limit) return undefined
  return {
    code: 'memory-body-too-long',
    length,
    limit,
    error: `Memory body is ${String(length)} UTF-16 code units; the limit is ${String(limit)}. Shorten it or split the content into separate memories.`,
  } as const
}
