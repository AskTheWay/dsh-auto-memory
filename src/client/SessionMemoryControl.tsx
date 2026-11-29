import { useEffect, useState, type ReactNode } from 'react'
import type { SessionMemoryMode } from '../types.ts'
import type { MemoryFace } from './index.ts'
import { PanelDialog } from './PanelDialog.tsx'
import type { ReferenceSession, SessionMemoryStatus, Translate } from './panel-model.tsx'

const modes = [
  ['default', 'sessionModeDefault', 'sessionModeDefaultHelp'],
  ['workspace', 'sessionModeWorkspace', 'sessionModeWorkspaceHelp'],
  ['off', 'sessionModeOff', 'sessionModeOffHelp'],
] as const

interface Props {
  t: Translate
  sessions: () => ReferenceSession[]
  getMode: MemoryFace['getSessionMemoryMode']
  setMode: MemoryFace['setSessionMemoryMode']
}

export function SessionMemoryControl({ t, sessions, getMode, setMode }: Props): ReactNode {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="dam-btn dam-reference-button" aria-haspopup="dialog"
      onClick={() => setOpen(true)}>{t('sessionModeTitle')}</button>
    {open && <PanelDialog t={t} title={t('sessionModeTitle')} onClose={() => setOpen(false)}>
      <SessionMemoryForm t={t} sessions={sessions()} getMode={getMode} setMode={setMode} />
    </PanelDialog>}
  </>
}

function SessionMemoryForm({ t, sessions, getMode, setMode }: Omit<Props, 'sessions'> & { sessions: ReferenceSession[] }): ReactNode {
  const [sessionId, setSessionId] = useState('')
  const [current, setCurrent] = useState<SessionMemoryStatus | null>(null)
  const [draft, setDraft] = useState<SessionMemoryMode>('default')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'load' | 'save' | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!sessionId) return
    const request = new AbortController()
    void getMode(sessionId, request.signal).then(value => {
      if (request.signal.aborted) return
      setCurrent(value)
      setDraft(value.mode)
    }).catch(() => { if (!request.signal.aborted) setError('load') })
    return () => request.abort()
  }, [getMode, sessionId])

  async function apply(): Promise<void> {
    if (busy || !current?.editable || draft === current.mode) return
    setBusy(true)
    setSaved(false)
    setError(null)
    try {
      const response = await setMode(sessionId, draft)
      if (response.status === 409) {
        const value = await getMode(sessionId, AbortSignal.timeout(5000))
        setCurrent(value)
        setDraft(value.mode)
        return
      }
      if (!response.ok) throw new Error(String(response.status))
      const value = await response.json() as SessionMemoryStatus
      setCurrent(value)
      setDraft(value.mode)
      setSaved(true)
    } catch { setError('save') } finally { setBusy(false) }
  }

  return <form className="dam-reference-form" onSubmit={event => { event.preventDefault(); void apply() }}>
    <p className="dam-note">{t('sessionModeHelp')}</p>
    <label className="dam-session-memory-picker">{t('referenceReceiver')}
      <select className="dam-select" value={sessionId} disabled={busy || sessions.length === 0} onChange={event => {
        setError(null); setSaved(false); setCurrent(null); setSessionId(event.target.value)
      }}>
        <option value="">{t('referenceSelectSession')}</option>
        {sessions.map(session => <option key={session.id} value={session.id}>{session.title ? `${session.title} · ` : ''}{session.cwd} · {session.id.slice(-8)}</option>)}
      </select>
    </label>
    {sessionId && current === null && error === null && <p className="dam-note" role="status">{t('loading')}</p>}
    {current !== null && <>
      <fieldset className="dam-session-memory-modes" disabled={busy || !current.editable} aria-label={t('sessionModeTitle')}>
        {modes.map(([value, label, help]) => <label key={value}>
          <input type="radio" name="dam-session-mode" value={value} checked={draft === value}
            onChange={() => { setDraft(value); setSaved(false) }} />
          <span>{t(label)}<small className="dam-note">{t(help)}</small></span>
        </label>)}
      </fieldset>
      {current.editable
        ? <div className="dam-actions">
          <button type="submit" className="dam-btn dam-btn-primary" disabled={busy || draft === current.mode}>{t('save')}</button>
          {saved && <p className="dam-note" role="status">{t('sessionModeSaved')}</p>}
        </div>
        : <p className="dam-note" role="status">{t('sessionModeLocked')}</p>}
    </>}
    {error && <p className="dam-danger-text" role="alert">{t(error === 'load' ? 'sessionModeOpenRequired' : 'sessionModeSaveFailed')}</p>}
  </form>
}
