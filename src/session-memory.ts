import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionMemoryMode } from './types.ts'

export function isSessionMemoryMode(input: unknown): input is SessionMemoryMode {
  return input === 'default' || input === 'workspace' || input === 'off'
}

function isChild(session: Session): boolean {
  return session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0
}

/** Local sidecars keep the choice durable without adding events to the host transcript. */
export class SessionMemoryModes {
  private readonly dir: string
  private readonly saved = new WeakMap<Session, SessionMemoryMode | null>()
  private readonly started = new WeakSet<Session>()
  private readonly findSession: (id: SessionId) => Session | undefined

  constructor(root: string, findSession: (id: SessionId) => Session | undefined) {
    this.dir = join(root, 'session-memory-modes')
    this.findSession = findSession
  }

  mode(session?: Session): SessionMemoryMode {
    if (session === undefined) return 'default'
    const own = this.load(session)
    return own ?? (isChild(session) ? this.resolve(session, new Set()) : 'default')
  }

  editable(session: Session, running = false): boolean {
    return !running && !isChild(session) && !session.header.isSeeded && !this.started.has(session)
      && session.requestHeader?.() === undefined && (session.surface?.nodes.length ?? session.seq) === 0
  }

  markStarted(session: Session): void {
    this.started.add(session)
  }

  set(session: Session, mode: SessionMemoryMode, running = false): void {
    if (!this.editable(session, running)) throw new Error('Session memory mode is locked after the first turn.')
    this.save(session, mode)
  }

  bindChild(session: Session): void {
    if (isChild(session) && this.load(session) === null) this.save(session, this.mode(session))
  }

  private resolve(session: Session, seen: Set<SessionId>): SessionMemoryMode {
    const own = this.load(session)
    if (own !== null) return own
    if (!isChild(session)) return 'default'
    const parentId = session.header.parentSession
    seen.add(session.id)
    if (parentId === undefined || seen.has(parentId)) return 'off'
    const parent = this.findSession(parentId)
    return parent === undefined ? this.read(parentId) ?? 'off' : this.resolve(parent, seen)
  }

  private file(id: SessionId): string {
    return join(this.dir, createHash('sha256').update(id).digest('hex') + '.json')
  }

  private read(id: SessionId): SessionMemoryMode | null {
    try {
      const value = JSON.parse(readFileSync(this.file(id), 'utf8')) as unknown
      return isSessionMemoryMode(value) ? value : 'off'
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'off'
    }
  }

  private load(session: Session): SessionMemoryMode | null {
    const cached = this.saved.get(session)
    if (cached !== undefined) return cached
    const value = this.read(session.id)
    this.saved.set(session, value)
    return value
  }

  private save(session: Session, mode: SessionMemoryMode): void {
    // This small transaction is synchronous so the first turn cannot race a pending write.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const file = this.file(session.id)
    const temporary = file + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temporary, JSON.stringify(mode), { mode: 0o600, flag: 'wx', flush: true })
      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
    this.saved.set(session, mode)
  }
}
