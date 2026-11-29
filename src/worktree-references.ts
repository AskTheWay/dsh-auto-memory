import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isProjectKey, projectKey, readProjectCwd, withLockRecovery } from './store.ts'

const exec = promisify(execFile)
interface Worktree {
  root: string
  repository: string
}

interface WorktreeGrant {
  id: string
  source: string
  proof: string
}

function digest(...data: string[]): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string | undefined> {
  if (!isAbsolute(cwd)) return undefined
  // Git environment overrides can make unrelated directories appear to share a repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  try {
    return (await exec('git', ['-C', cwd, ...args], {
      env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 128 * 1024, signal,
    })).stdout
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

async function worktree(cwd: string, signal?: AbortSignal): Promise<Worktree | undefined> {
  const result = await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], signal)
  const lines = result?.replace(/\r?\n$/, '').split(/\r?\n/)
  if (lines?.length !== 2 || !lines.every(isAbsolute)) return undefined
  try {
    const [root, common] = await Promise.all(lines.map(path => fs.realpath(path))) as [string, string]
    const stat = await fs.stat(common, { bigint: true })
    if (!stat.isDirectory()) return undefined
    return { root, repository: digest(common, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)) }
  } catch { return undefined }
}

async function registeredRoots(cwd: string, signal?: AbortSignal): Promise<Set<string>> {
  const result = await git(cwd, ['worktree', 'list', '--porcelain', '-z'], signal)
  const lines = result?.split('\0').filter(line => line.startsWith('worktree ')) ?? []
  const roots = await Promise.all(lines.map(line => fs.realpath(line.slice('worktree '.length)).catch(() => null)))
  return new Set(roots.filter(root => root !== null))
}

function contains(root: string, cwd: string): boolean {
  const path = relative(root, cwd)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

/** An explicit, durable, one-way link between two existing worktree memory directories. */
export class WorktreeReferences {
  private readonly root: string
  private readonly directory: string

  constructor(root: string) {
    this.root = root
    this.directory = join(root, 'worktree-references')
  }

  private file(cwd: string): string {
    return join(this.directory, projectKey(cwd) + '.json')
  }

  private async read(cwd: string): Promise<WorktreeGrant | undefined> {
    const file = this.file(cwd)
    try {
      const stat = await fs.lstat(file)
      if (!stat.isFile() || stat.size > 1024) return undefined
      const value = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<WorktreeGrant>
      return typeof value.source === 'string' && isProjectKey(value.source)
        && typeof value.id === 'string' && typeof value.proof === 'string' ? value as WorktreeGrant : undefined
    } catch { return undefined }
  }

  private async sourcePath(slug: string): Promise<string | undefined> {
    if (!isProjectKey(slug) || !(await fs.lstat(join(this.root, slug)).catch(() => null))?.isDirectory()) return undefined
    return readProjectCwd(this.root, slug)
  }

  private async proof(cwd: string, slug: string, signal?: AbortSignal): Promise<string | undefined> {
    if (slug === projectKey(cwd)) return undefined
    const source = await this.sourcePath(slug)
    if (source === undefined) return undefined
    const [receiving, sending] = await Promise.all([worktree(cwd, signal), worktree(source, signal)])
    if (!receiving || !sending || receiving.repository !== sending.repository || receiving.root === sending.root) return undefined
    const registered = await registeredRoots(cwd, signal)
    if (!registered.has(receiving.root) || !registered.has(sending.root)) return undefined
    return digest(receiving.repository, receiving.root, sending.root)
  }

  async current(cwd: string, grant: WorktreeGrant): Promise<boolean> {
    const current = await this.read(cwd)
    return current?.id === grant.id && current.source === grant.source && current.proof === grant.proof
  }

  async resolve(cwd: string, signal?: AbortSignal): Promise<WorktreeGrant | undefined> {
    const grant = await this.read(cwd)
    if (grant === undefined || await this.proof(cwd, grant.source, signal) !== grant.proof) return undefined
    return await this.current(cwd, grant) ? grant : undefined
  }

  async set(cwd: string, source: string | null, signal?: AbortSignal, allow: () => boolean = () => true): Promise<void> {
    const proof = source === null ? undefined : await this.proof(cwd, source, signal)
    if (source !== null && proof === undefined) throw new Error('Choose a distinct registered worktree of the same local Git repository.')
    const path = this.file(cwd)
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
    await withLockRecovery(path, async () => {
      signal?.throwIfAborted()
      if (!allow()) throw new Error('Receiving session or memory mode changed.')
      if (source === null) await fs.rm(path, { force: true })
      else await writeFileAtomic(path, JSON.stringify({ id: randomUUID(), source, proof }) + '\n', { mode: 0o600, dirMode: 0o700 })
    })
  }

  async status(cwd: string, signal?: AbortSignal): Promise<{
    available: boolean; source: string | null; active: boolean; candidates: Array<{ slug: string; cwd: string }>
  }> {
    const [grant, receiving, roots] = await Promise.all([this.read(cwd), worktree(cwd, signal), registeredRoots(cwd, signal)])
    const source = grant?.source ?? null
    const candidates: Array<{ slug: string; cwd: string }> = []
    if (receiving === undefined || !roots.has(receiving.root)) return { available: false, source, active: false, candidates }
    roots.delete(receiving.root)
    const entries = roots.size === 0 ? [] : await fs.readdir(this.root, { withFileTypes: true }).catch(() => [])
    let active = false
    for (const entry of entries) {
      signal?.throwIfAborted()
      if (!entry.isDirectory() || !isProjectKey(entry.name)) continue
      const sourceCwd = await readProjectCwd(this.root, entry.name)
      if (sourceCwd === undefined) continue
      const path = await fs.realpath(sourceCwd).catch(() => undefined)
      if (path === undefined || ![...roots].some(root => contains(root, path))) continue
      const candidate = await worktree(sourceCwd, signal)
      if (candidate === undefined || !roots.has(candidate.root) || candidate.repository !== receiving.repository) continue
      candidates.push({ slug: entry.name, cwd: sourceCwd })
      if (grant?.source === entry.name) active = grant.proof === digest(receiving.repository, receiving.root, candidate.root)
    }
    return { available: true, source, active, candidates: candidates.sort((a, b) => a.cwd.localeCompare(b.cwd)) }
  }
}
