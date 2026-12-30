import type { Session, SessionId } from '@deepseek-ai/dsh-session'

export interface TestSessionOptions {
  cwd?: string
  parentSession?: SessionId
  isSeeded?: boolean
}

/** Minimal Session shape for unit tests that only read header/id and mode state. */
export function testSession(id: string, options: TestSessionOptions = {}): Session {
  const { cwd, parentSession, isSeeded = false } = options
  return {
    id: id as SessionId,
    header: {
      id: id as SessionId,
      createdAt: 1,
      isSeeded,
      ...(cwd === undefined ? {} : { cwd }),
      ...(parentSession === undefined ? {} : {
        parentSession,
        origin: 'subagent',
        delegationDepth: 1,
      }),
    },
    seq: 0,
    requestHeader: () => undefined,
  } as unknown as Session
}
