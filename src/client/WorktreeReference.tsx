import { useEffect, useState, type ReactNode } from 'react'
import type { MemoryFace } from './index.ts'
import { PanelDialog } from './PanelDialog.tsx'
import type { ReferenceSession, Translate, WorktreeReferenceStatus } from './panel-model.tsx'

interface Props extends Pick<MemoryFace, 'getWorktreeReference' | 'setWorktreeReference'> {
  t: Translate
  sessions: ReferenceSession[]
}

export function WorktreeReference(props: Props): ReactNode {
  const [open, setOpen] = useState(false)
  if (props.sessions.length === 0) return null
  return <>
    <button type="button" className="dam-btn dam-reference-button" aria-haspopup="dialog"
      onClick={() => setOpen(true)}>{props.t('worktreeMode')}</button>
    {open && <PanelDialog t={props.t} title={props.t('worktreeMode')} onClose={() => setOpen(false)}>
      <WorktreeForm {...props} />
    </PanelDialog>}
  </>
}

function WorktreeForm({ t, sessions, getWorktreeReference, setWorktreeReference }: Props): ReactNode {
  const [sessionId, setSessionId] = useState(sessions[0]?.id ?? '')
  const [source, setSource] = useState('')
  const [result, setResult] = useState<{ sessionId: string; status: WorktreeReferenceStatus } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const receiver = sessions.find(session => session.id === sessionId)
  const status = result?.sessionId === sessionId ? result.status : undefined
  const candidates = status?.candidates ?? []
  const active = status?.source

  useEffect(() => {
    if (!sessionId) return
    const request = new AbortController()
    void getWorktreeReference(sessionId, request.signal).then(value => {
      if (request.signal.aborted) return
      setResult({ sessionId, status: value })
      setSource(value.source ?? '')
    }).catch(() => { if (!request.signal.aborted) setError(true) })
    return () => request.abort()
  }, [getWorktreeReference, sessionId])

  const save = async (next: string | null): Promise<void> => {
    if (!receiver || !status || busy) return
    setBusy(true)
    setError(false)
    try {
      const response = await setWorktreeReference(receiver.id, next)
      if (!response.ok) throw new Error(String(response.status))
      setResult({ sessionId, status: { ...status, source: next, active: next !== null } })
      setSource(next ?? '')
    } catch { setError(true) } finally { setBusy(false) }
  }

  return <div className="dam-reference-form">
    <p className="dam-note">{t('worktreeHelp')}</p>
    <div className="dam-reference-fields">
      <label>{t('referenceReceiver')}
        <select className="dam-select" value={receiver?.id ?? ''} disabled={busy} onChange={event => {
          setResult(null)
          setSource('')
          setError(false)
          setSessionId(event.target.value)
        }}>
          <option value="">{t('referenceSelectSession')}</option>
          {sessions.map(session => <option key={session.id} value={session.id}>{session.title ? `${session.title} · ` : ''}{session.cwd} · {session.id.slice(-8)}</option>)}
        </select>
      </label>
      <label>{t('referenceSource')}
        <select className="dam-select" value={candidates.some(row => row.slug === source) ? source : ''}
          disabled={busy || !status?.canLink || candidates.length === 0} onChange={event => setSource(event.target.value)}>
          <option value="">{t('referenceSelectSource')}</option>
          {candidates.map(row => <option key={row.slug} value={row.slug}>{row.cwd}</option>)}
        </select>
      </label>
    </div>
    <div className="dam-actions">
      <button type="button" className="dam-btn dam-reference-allow" disabled={busy || !status?.canLink || !candidates.some(row => row.slug === source)}
        onClick={() => { void save(source) }}>{t('worktreeAllow')}</button>
      {active && <button type="button" className="dam-btn" disabled={busy} onClick={() => { void save(null) }}>{t('referenceRevoke')}</button>}
    </div>
    {receiver && !status && !error && <p className="dam-note" role="status">{t('loading')}</p>}
    {status && !status.canLink && <p className="dam-note">{t('worktreeDefaultOnly')}</p>}
    {status && !status.available && <p className="dam-note">{t('worktreeUnavailable')}</p>}
    {status?.available && candidates.length === 0 && <p className="dam-note">{t('worktreeNoSources')}</p>}
    {active && <p className="dam-note" role="status">{t(status?.active ? 'worktreeActive' : 'worktreeStale', {
      project: candidates.find(row => row.slug === active)?.cwd ?? active,
    })}</p>}
    {error && <p className="dam-note" role="alert">{t('referenceFailed')}</p>}
  </div>
}
