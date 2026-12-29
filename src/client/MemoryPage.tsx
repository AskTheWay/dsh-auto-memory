import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { withWorkspaceTitles } from './workspace-names.ts'
import type { MemoryFace } from './index.ts'
import { MemoryPanelIcon } from './MemoryPanelIcon.tsx'
import { ClaudeImport } from './ClaudeImport.tsx'
import { ConsolidationDetails, MemoryActivity } from './MemoryActivity.tsx'
import type { ConsolidationRun } from '../audit.ts'
import { MemoryLibrary } from './MemoryLibrary.tsx'
import { MemoryMaintenance } from './MemoryMaintenance.tsx'
import { MemorySettings } from './MemorySettings.tsx'
import { PanelDialog } from './PanelDialog.tsx'
import { WorktreeReference } from './WorktreeReference.tsx'
import { SessionMemoryControl } from './SessionMemoryControl.tsx'
import { formatBytes, groupName, Icon, type AuditStats, type HealthReport, type LegacyProject, type MemoryTarget, type PanelEntry, type PanelGroup, type SettingsView, type Translate } from './panel-model.tsx'

export type MemoryPageProps = PropsRuntime<'main'> & PropsLocale<'autoMemory'> & MemoryFace

const tabs = [
  ['library', 'libraryTab'], ['activity', 'activityTab'], ['maintenance', 'maintenanceTab'], ['settings', 'settingsTitle'],
] as const
type Tab = typeof tabs[number][0]

interface LibraryData {
  groups: PanelGroup[]
  budget: number
  netBudget: number
  effectiveTimeEditing: boolean
  sessionMemoryModes: boolean
  worktreeReferences: boolean
  importCount: number
  workspaceCwd: string | undefined
  revision: number
  legacyProject: LegacyProject | null
}

export function MemoryPage({ t, workspaceNames, list, adoptLegacy, referenceSessions, getWorktreeReference, setWorktreeReference,
  getSessionMemoryMode, setSessionMemoryMode, search, read, write, del, currentCwd, importScan, importApply, auditStats, healthReport,
  exportAgents, configGet, configSet, dreamProposals, dreamApply, extractNow }: MemoryPageProps): ReactNode {
  const [libraryData, setData] = useState<LibraryData | null>(null)
  const workspaces = useSyncExternalStore(workspaceNames.subscribe, workspaceNames.getSnapshot)
  const data = useMemo(() => libraryData && {
    ...libraryData,
    groups: withWorkspaceTitles(libraryData.groups, libraryData.workspaceCwd, workspaces),
  }, [libraryData, workspaces])
  const [stats, setStats] = useState<AuditStats | null>(null)
  const [health, setHealth] = useState<HealthReport | null>(null)
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [tab, setTab] = useState<Tab>('library')
  const [target, setTarget] = useState<PanelEntry | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(true)
  const [editing, setEditing] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const refreshId = useRef(0)
  const busyRef = useRef(false)

  const load = useCallback(async () => {
    const revision = ++refreshId.current
    const workspaceCwd = currentCwd()
    const isCurrent = (): boolean => refreshId.current === revision
    setRefreshing(true)
    await Promise.allSettled([
      list().then(library => {
        if (!isCurrent()) return
        setData({ groups: library.groups, budget: library.maxBytes,
          netBudget: library.budgetBytes ?? library.maxBytes, importCount: library.claudeImportPending ?? 0, workspaceCwd, revision,
          effectiveTimeEditing: library.effectiveTimeEditing === true,
          sessionMemoryModes: library.sessionMemoryModes === true,
          worktreeReferences: library.worktreeReferences === true,
          legacyProject: library.legacyProject ?? null })
        setError(false)
      }).catch(() => { if (isCurrent()) setError(true) }),
      auditStats().then(audit => { if (isCurrent()) setStats(audit) }),
      healthReport().then(report => { if (isCurrent()) setHealth(report) }),
      configGet().then(config => { if (isCurrent()) setSettings(config) }),
    ])
    if (isCurrent()) setRefreshing(false)
  }, [list, currentCwd, auditStats, healthReport, configGet])

  useEffect(() => {
    void load()
    return () => { refreshId.current++ }
  }, [load])

  useEffect(() => { rootRef.current?.scrollTo({ top: 0 }) }, [tab])

  const act = async (request: () => Promise<Response>, failure = t('saveFailed')): Promise<boolean> => {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setNotice(null)
    try {
      const response = await request()
      if (!response.ok) {
        const detail = await response.json().catch(() => null) as { code?: string; fields?: unknown; length?: number; limit?: number } | null
        if (detail?.code === 'memory-body-too-long' && typeof detail.length === 'number' && typeof detail.limit === 'number') {
          setNotice({ text: t('bodyTooLong', { length: String(detail.length), limit: String(detail.limit) }), error: true })
          return false
        }
        if (detail?.code === 'invalid-settings-values' && Array.isArray(detail.fields) && detail.fields.every(field => typeof field === 'string')) {
          setNotice({ text: t('setInvalidValues', { fields: detail.fields.join(', ') }), error: true })
          return false
        }
        if (detail?.code === 'settings-busy' || detail?.code === 'settings-storage-failed') {
          setNotice({ text: t(detail.code === 'settings-busy' ? 'setBusy' : 'setStorageFailed'), error: true })
          return false
        }
        throw new Error(String(response.status))
      }
      await load()
      return true
    } catch {
      setNotice({ text: failure, error: true })
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const find = (target: MemoryTarget): PanelEntry | null => {
    const candidates = (data?.groups ?? [])
      .filter(group => group.scope === target.scope && (target.slug === undefined || group.slug === target.slug))
      .flatMap(group => group.memories.filter(memory => memory.name === target.name).map(memory => ({ group, memory })))
    return candidates.length === 1 ? candidates[0]! : null
  }

  const locate = (record: MemoryTarget): void => {
    if (editing) { setTab('library'); setNotice({ text: t('keepEditing') }); return }
    const entry = find(record)
    if (!entry) return
    setTarget(entry)
    setTab('library')
    rootRef.current?.scrollTo({ top: 0 })
  }

  const canRenew = (record: MemoryTarget): boolean => find(record) !== null

  const renew = async (record: MemoryTarget): Promise<void> => {
    const entry = find(record)
    if (!entry) return
    const { group, memory } = entry
    const key = { name: memory.name, scope: group.scope, slug: group.scope === 'project' ? group.slug : undefined }
    await act(async () => write({ ...key, title: memory.title, description: memory.description, type: memory.type,
      body: (await read(key)).body, pinned: memory.pinned, disabled: memory.disabled, status: memory.status,
      validUntilMs: Date.now() + 90 * 86_400_000,
    }), t('renewFailed'))
  }

  const copyLegacy = async (cwd: string, slug: string): Promise<void> => {
    if (currentCwd() !== cwd || editing) return
    let result: { copied: number; conflicts: string[]; skipped: number } | undefined
    const ok = await act(async () => {
      const response = await adoptLegacy(cwd, slug)
      if (response.ok) result = await response.json() as typeof result
      return response
    }, t('legacyAdoptFailed'))
    if (ok && result !== undefined) setNotice({ text: t('legacyAdopted', {
      copied: result.copied, conflicts: result.conflicts.length, skipped: result.skipped,
    }) })
  }

  const queue = data?.groups.flatMap(group => group.memories.filter(memory => memory.status === 'candidate' || memory.status === 'disputed')
    .map(memory => ({ group, memory }))) ?? []

  const copy = (): void => {
    void exportAgents().then(result => navigator.clipboard.writeText(result.content))
      .then(() => { setNotice({ text: t('exportDone') }) }).catch(() => { setNotice({ text: t('exportFailed'), error: true }) })
  }

  return <div className="dam-root" ref={rootRef}>
    <div className="dam-shell">
      <header className="dam-header">
        <div className="dam-brand"><span className="dam-brand-icon"><MemoryPanelIcon /></span><h1>{t('title')}</h1></div>
        <nav className="dam-tabs" role="tablist" aria-label={t('panel')}>
          {tabs.map(([key, label], index) => <button key={key} type="button" className="dam-tab" id={`dam-tab-${key}`} role="tab"
            aria-selected={tab === key} aria-controls={`dam-pane-${key}`} tabIndex={tab === key ? 0 : -1}
            onClick={() => { setNotice(null); setTab(key) }} onKeyDown={event => {
              const length = tabs.length
              const next = event.key === 'ArrowRight' ? (index + 1) % length : event.key === 'ArrowLeft' ? (index + length - 1) % length
                : event.key === 'Home' ? 0 : event.key === 'End' ? length - 1 : null
              if (next === null) return
              event.preventDefault()
              const nextTab = tabs[next]![0]
              setNotice(null)
              setTab(nextTab)
              document.getElementById(`dam-tab-${nextTab}`)?.focus()
            }}>
            {t(label)}{key === 'maintenance' && queue.length > 0 && <span className="dam-tab-count">{queue.length}</span>}
          </button>)}
        </nav>
        <div className="dam-header-actions">
          <button type="button" className="dam-icon-btn" title={t('refresh')} aria-label={t('refresh')} disabled={busy || refreshing || editing}
            onClick={() => { setNotice(null); void load() }}><Icon name="refresh" /></button>
          <button type="button" className="dam-btn dam-btn-quiet" title={t('exportTip')} disabled={busy} onClick={copy}><Icon name="copy" size={15} />{t('exportShort')}</button>
          <button type="button" className="dam-btn dam-btn-primary" disabled={busy || editing} onClick={() => { setImportOpen(true) }}>
            <Icon name="download" size={15} />{t('importShort')}{data !== null && data.importCount > 0 && <span className="dam-action-count" title={t('importHint', { n: data.importCount })}>{data.importCount}</span>}
          </button>
        </div>
      </header>

      {notice && <div className="dam-notice" role={notice.error ? 'alert' : 'status'} data-error={notice.error ? 'true' : undefined}>
        <span>{notice.text}</span><button type="button" className="dam-icon-btn" aria-label={t('dismissAction')} onClick={() => { setNotice(null) }}><Icon name="close" size={14} /></button>
      </div>}

      {error && <div className="dam-notice" role="alert" data-error="true"><span>{t('error')}</span><button type="button" className="dam-btn" disabled={refreshing}
        onClick={() => { void load() }}>{t('retry')}</button></div>}

      <section className="dam-pane" id="dam-pane-library" aria-labelledby="dam-tab-library" role="tabpanel" hidden={tab !== 'library'}>
        {data === null ? refreshing && <p className="dam-note" role="status">{t('loading')}</p> : <>
          {data.legacyProject?.state === 'available' && data.workspaceCwd && <LegacyAdoption key={data.workspaceCwd}
            t={t} cwd={data.workspaceCwd} slug={data.legacyProject.slug} disabled={busy || editing} onCopy={copyLegacy} />}
          {data.legacyProject?.state === 'claimed' && <p className="dam-note">{t('legacyClaimed')}</p>}
          <MemoryLibrary t={t} groups={data.groups} workspaceCwd={data.workspaceCwd} revision={data.revision} active={tab === 'library'} busy={busy} target={target}
            indexUsage={<IndexBudget t={t} data={data} />} effectiveTimeEditing={data.effectiveTimeEditing}
            search={search} read={read} write={write} del={del} act={act} onImport={() => { if (!editing && !busy) setImportOpen(true) }} onEditing={setEditing} onRefresh={load} />
        </>}
      </section>

      <section className="dam-pane" id="dam-pane-activity" aria-labelledby="dam-tab-activity" role="tabpanel" hidden={tab !== 'activity'}>
        {stats === null ? <p className="dam-note" role="status">{t(refreshing ? 'loading' : 'actionUnavailable')}</p>
          : <MemoryActivity t={t} stats={stats} groups={data?.groups ?? []} budget={data?.budget ?? 0} active={tab === 'activity'}
            extraction={stats.manualConsolidation && <ManualExtraction t={t} sessions={tab === 'activity' ? referenceSessions() : []}
              extractNow={extractNow} refresh={load} />} loadWorkspace={auditStats} onLocate={locate} canLocate={target => find(target) !== null} />}
      </section>

      <section className="dam-pane" id="dam-pane-maintenance" aria-labelledby="dam-tab-maintenance" role="tabpanel" hidden={tab !== 'maintenance'}>
        {data === null ? <p className="dam-note" role="status">{t(refreshing ? 'loading' : 'actionUnavailable')}</p>
          : <MemoryMaintenance t={t} queue={queue} health={health} workspaceCwd={data.workspaceCwd} revision={data.revision} busy={busy}
            onLocate={locate} canLocate={record => find(record) !== null} canRenew={canRenew} onRenew={renew} dreamProposals={dreamProposals} dreamApply={dreamApply} act={act} />}
      </section>

      <section className="dam-pane" id="dam-pane-settings" aria-labelledby="dam-tab-settings" role="tabpanel" hidden={tab !== 'settings'}>
        {(data?.sessionMemoryModes || data?.worktreeReferences) && <div className="dam-workspace-tools">
          <h2>{t('workspaceTools')}</h2>
          {data.sessionMemoryModes && <SessionMemoryControl t={t} sessions={referenceSessions}
            getMode={getSessionMemoryMode} setMode={setSessionMemoryMode} />}
          {data.worktreeReferences && <WorktreeReference t={t} sessions={referenceSessions()}
            getWorktreeReference={getWorktreeReference} setWorktreeReference={setWorktreeReference} />}
        </div>}
        {settings === null ? <p className="dam-note" role="status">{t(refreshing ? 'loading' : 'actionUnavailable')}</p>
          : <MemorySettings t={t} settings={settings} busy={busy} configSet={configSet} act={act} />}
      </section>

      {importOpen && <ClaudeImport t={t} scan={importScan} apply={importApply} reload={load} onClose={() => { setImportOpen(false) }} />}
    </div>
  </div>
}

const extractionErrors = {
  'session-blocked': 'extractBlocked', unsupported: 'extractUnsupported', busy: 'extractBusy',
  'no-transcript': 'extractNoTranscript', 'already-processed': 'extractAlreadyProcessed', 'session-not-live': 'extractNotLive',
} as const satisfies Record<string, Parameters<Translate>[0]>

function ManualExtraction({ t, sessions, extractNow, refresh }: {
  t: Translate
  sessions: ReturnType<MemoryFace['referenceSessions']>
  extractNow: MemoryFace['extractNow']
  refresh: () => Promise<void>
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [result, setResult] = useState<{ run: ConsolidationRun } | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const sessionId = sessions.some(session => session.id === selected) ? selected : ''
  const run = async (): Promise<void> => {
    if (!sessionId || running.current) return
    running.current = true
    setBusy(true)
    setResult(null)
    try {
      const response = await extractNow(sessionId)
      const payload = await response.json() as { code?: unknown; run?: ConsolidationRun }
      if (response.ok && payload.run !== undefined) {
        setResult({ run: payload.run })
        await refresh()
      } else {
        const code = payload.code
        const key = typeof code === 'string' && Object.hasOwn(extractionErrors, code)
          ? extractionErrors[code as keyof typeof extractionErrors] : 'auditRunFailed'
        setResult({ error: t(key) })
      }
    } catch {
      setResult({ error: t('auditRunFailed') })
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return <>
    <button type="button" className="dam-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>{t(busy ? 'extractRunning' : 'extractManual')}</button>
    {open && <PanelDialog t={t} title={t('extractManual')} onClose={() => setOpen(false)}>
      <div className="dam-extract-form">
        <p className="dam-note">{t('extractHint')}</p>
        <div className="dam-actions">
          <label htmlFor="dam-extract-session">{t('auditSession')}</label>
          <select id="dam-extract-session" className="dam-select" value={sessionId} disabled={busy}
            onChange={event => { setSelected(event.target.value); setResult(null) }}>
            <option value="">{t('extractSelect')}</option>
            {sessions.map(session => <option key={session.id} value={session.id}>{session.title || session.id} · {session.cwd}</option>)}
          </select>
          <button className="dam-btn dam-btn-primary" type="button" disabled={!sessionId || busy} onClick={() => { void run() }}>
            {t(busy ? 'extractRunning' : 'extractManual')}
          </button>
        </div>
        {result && ('run' in result ? <div role="status"><ConsolidationDetails run={result.run} enabled t={t} /></div>
          : <p className="dam-note" role="alert">{result.error}</p>)}
      </div>
    </PanelDialog>}
  </>
}

function IndexBudget({ t, data }: { t: Translate; data: LibraryData }): ReactNode {
  const [open, setOpen] = useState(false)
  const groups = data.groups.filter(group => (group.current || group.scope === 'user') && group.indexBytes > 0)
  const size = groups.reduce((sum, group) => sum + group.indexBytes, 0)
  const fixed = size === 0 ? 0 : Math.max(0, data.budget - data.netBudget)
  const over = Math.max(0, size + fixed - data.budget)
  const budget = Math.max(1, data.budget)
  const fixedPct = Math.min(100, fixed * 100 / budget)
  const contentPct = Math.min(100 - fixedPct, size * 100 / budget)

  return <>
    <button type="button" className="dam-index-usage" title={t('indexEstimate')} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <span className="dam-index-label">{t('indexPreview')}</span>
      {size > 0 && <>
        <span className="dam-index-meter" aria-hidden="true" data-over={over > 0 ? 'true' : undefined}>
          <i style={{ width: `${contentPct}%` }} /><i style={{ width: `${fixedPct}%` }} />
        </span>
        <span className="dam-index-size">{formatBytes(size + fixed)} / {formatBytes(data.budget)}</span>
      </>}
      <Icon name="chevron" size={14} />
    </button>
    {open && <PanelDialog t={t} title={t('indexPreview')} wide onClose={() => setOpen(false)}>
      <div className="dam-index-body">
        <h3>{t('indexEstimate')} · {formatBytes(size + fixed)} / {formatBytes(data.budget)}</h3>
        <p className="dam-note">{t('indexNote')}</p>
        {groups.length === 0 && <p className="dam-note">{t('indexNoRows')}</p>}
        {over > 0 && <p className="dam-danger-text">{t('overBudget', { bytes: formatBytes(over) })}</p>}
        {fixed > 0 && <p className="dam-note">{t('fixedAllowance')} {formatBytes(fixed)}</p>}
        {groups.length > 0 && <ul className="dam-index-scopes">{groups.map(group => <li key={group.key}>{groupName(group, data.workspaceCwd, t)} · {formatBytes(group.indexBytes)}</li>)}</ul>}
        {data.groups.length > 0 && <IndexContents t={t} groups={data.groups} workspaceCwd={data.workspaceCwd} />}
      </div>
    </PanelDialog>}
  </>
}

function IndexContents({ t, groups, workspaceCwd }: { t: Translate; groups: PanelGroup[]; workspaceCwd: string | undefined }): ReactNode {
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const selected = groups.find(group => group.key === selectedKey) ?? groups[0]!
  return <div className="dam-split dam-index-split">
    <div className="dam-split-nav" role="group" aria-label={t('scopeFilter')}>
      {groups.map(group => <button type="button" className="dam-split-option" key={group.key} aria-pressed={group.key === selected.key}
        onClick={() => setSelectedKey(group.key)}>
        <span>{groupName(group, workspaceCwd, t)}</span><span className="dam-index-size">{formatBytes(group.indexBytes)}</span>
      </button>)}
    </div>
    <pre className="dam-body dam-index-preview" key={selected.key} tabIndex={0} aria-label={t('indexPreview')}>{selected.indexText ?? '—'}</pre>
  </div>
}

function LegacyAdoption({ t, cwd, slug, disabled, onCopy }: {
  t: Translate; cwd: string; slug: string; disabled: boolean; onCopy: (cwd: string, slug: string) => Promise<void>
}): ReactNode {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="dam-btn dam-legacy-button" aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>{t('legacyAdoptReview')}</button>
    {open && <PanelDialog t={t} title={t('legacyAdoptReview')} onClose={() => setOpen(false)}>
      <div className="dam-index-body">
        <p className="dam-note">{t('legacyAdoptDetails', { cwd, slug })}</p>
        <button type="button" className="dam-btn dam-btn-primary" disabled={disabled}
          onClick={() => { setOpen(false); void onCopy(cwd, slug) }}>{t('legacyAdoptConfirm')}</button>
      </div>
    </PanelDialog>}
  </>
}
