export const MAX_MEMORY_BODY_LENGTH = 2_000

export function memoryBodyLengthError(body: string) {
  const length = body.length
  const limit = MAX_MEMORY_BODY_LENGTH
  if (length <= limit) return undefined
  return {
    code: 'memory-body-too-long',
    length,
    limit,
    error: `Memory body is ${String(length)} UTF-16 code units; the limit is ${String(limit)}. Shorten it or split the content into separate memories.`,
  } as const
}
