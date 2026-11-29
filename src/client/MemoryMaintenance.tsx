import { useEffect, useState, type ReactNode } from 'react'
import type { MemoryFace } from './index.ts'
import { entryKey, entryTitle, groupName, Icon, MemoryStatus, type HealthReport, type MemoryTarget, type PanelEntry, type Translate } from './panel-model.tsx'

type MaintenanceProps = {
  t: Translate
  queue: PanelEntry[]
  health: HealthReport | null
  workspaceCwd: string | undefined
  revision: number
  busy: boolean
  onLocate: (target: MemoryTarget) => void
  canLocate: (target: MemoryTarget) => boolean
  canRenew: (target: MemoryTarget) => boolean
  onRenew: (target: MemoryTarget) => Promise<void>
  dreamProposals: MemoryFace['dreamProposals']
  dreamApply: MemoryFace['dreamApply']
  act: (request: () => Promise<Response>, failure?: string) => Promise<boolean>
}

const sections = [
  ['queue', 'queueTitle'], ['expired', 'maintenanceExpired'], ['conflicts', 'maintenanceConflicts'],
  ['idle', 'maintenanceIdle'], ['links', 'maintenanceLinks'], ['suggestions', 'dreamTitle'],
] as const

export function MemoryMaintenance({ t, queue, health, workspaceCwd, revision, busy, onLocate, canLocate, canRenew, onRenew, dreamProposals, dreamApply, act }: MaintenanceProps): ReactNode {
  const [section, setSection] = useState<typeof sections[number][0]>('queue')
  const locate = (target: MemoryTarget, label = t('maintenanceInspect')): ReactNode => <button type="button" className="dam-btn dam-btn-quiet"
    disabled={!canLocate(target) || busy} onClick={() => { onLocate(target) }}>{label}<Icon name="chevron" size={13} /></button>

  const counts = { queue: queue.length, expired: health?.expired.length, conflicts: health?.conflicts.length,
    idle: health?.zombies.length, links: health?.deadLinks.length, suggestions: undefined }
  const queueOrder = section === 'queue' ? queue.toSorted((a, b) => Number(b.memory.status === 'disputed') - Number(a.memory.status === 'disputed')) : []
  return <div className="dam-split dam-maintenance">
    <div className="dam-split-nav" role="group" aria-label={t('maintenanceTab')}>
      {sections.map(([key, label]) => <button type="button" key={key} className="dam-split-option"
        aria-pressed={section === key} aria-controls="dam-maintenance-content" onClick={() => setSection(key)}>
        <span>{t(label)}</span>
        {counts[key] !== undefined && <span className="dam-list-count">{counts[key]}</span>}
      </button>)}
    </div>
    <div id="dam-maintenance-content" className="dam-maintenance-content">
      {section === 'queue' && <section className="dam-surface" aria-labelledby="dam-queue-title">
        <header className="dam-section-head"><h2 id="dam-queue-title">{t('queueTitle')}</h2></header>
        {queueOrder.length === 0 ? <p className="dam-note dam-section-empty">{t('queueEmpty')}</p> : <ul className="dam-review-list">
          {queueOrder.map(({ group, memory }) => <li key={entryKey(group, memory.name)}>
            <div className="dam-review-main">
              <span className="dam-review-name">{entryTitle(memory)}</span>
              <span className="dam-note dam-ellipsize">{groupName(group, workspaceCwd, t)}</span>
            </div>
            <MemoryStatus memory={memory} t={t} />
            {locate({ name: memory.name, scope: group.scope, slug: group.slug })}
          </li>)}
        </ul>}
      </section>}

      {health === null && section !== 'queue' && section !== 'suggestions' && <p className="dam-note dam-section-empty" role="status">{t('actionUnavailable')}</p>}
      {health !== null && <>
        {section === 'expired' && <CheckList label={t('maintenanceExpired')} count={health.expired.length} empty={t('healthNone')}>
          {health.expired.map(item => <li key={JSON.stringify([item.scope, item.slug, item.name])}>
            <div className="dam-review-main"><span className="dam-review-name">{item.name}</span><span className="dam-note">{t('expiredAgo', { n: item.expiredDays })}</span></div>
            <div className="dam-actions">
              {canRenew(item) && <button type="button" className="dam-btn" disabled={busy} onClick={() => { void onRenew(item) }}>{t('renewAction')}</button>}
              {locate(item)}
            </div>
          </li>)}
        </CheckList>}
        {section === 'conflicts' && <CheckList label={t('maintenanceConflicts')} count={health.conflicts.length} empty={t('healthNone')}>
          {health.conflicts.map(({ kind, a, b }, index) => <li key={JSON.stringify([a, b, index])}>
            <div className="dam-review-main"><span className="dam-review-name">{a.name} / {b.name}</span>
              <span className="dam-note">{t(kind === 'cross-scope' ? 'healthCrossScope' : 'healthNearDup')}</span></div>
            <div className="dam-actions">{locate(a, t(a.scope === 'user' ? 'scopeUser' : 'scopeProject'))}{locate(b, t(b.scope === 'user' ? 'scopeUser' : 'scopeProject'))}</div>
          </li>)}
        </CheckList>}
        {section === 'idle' && <CheckList label={t('maintenanceIdle')} count={health.zombies.length} empty={t('healthNone')}>
          {health.zombies.map(item => <li key={JSON.stringify([item.scope, item.slug, item.name])}>
            <div className="dam-review-main"><span className="dam-review-name">{item.name}</span><span className="dam-note">{t('maintenanceIdleMeta', { n: item.ageDays })}</span></div>
            {locate(item)}
          </li>)}
        </CheckList>}
        {section === 'links' && <CheckList label={t('maintenanceLinks')} count={health.deadLinks.length} empty={t('healthNone')}>
          {health.deadLinks.map(item => <li key={JSON.stringify([item.scope, item.slug, item.from, item.target])}>
            <div className="dam-review-main"><span className="dam-review-name">{item.from}</span><code>{item.target}</code></div>
            {locate({ name: item.from, scope: item.scope, slug: item.slug })}
          </li>)}
        </CheckList>}
      </>}

      <MaintenanceSuggestions t={t} revision={revision} workspaceCwd={workspaceCwd} busy={busy} visible={section === 'suggestions'}
        fetchSuggestions={dreamProposals} applySuggestion={dreamApply} act={act} />
    </div>
  </div>
}

function CheckList({ label, count, empty, children }: { label: string; count: number; empty: string; children: ReactNode }): ReactNode {
  return <section className="dam-surface" aria-labelledby="dam-checklist-title">
    <header className="dam-section-head"><h2 id="dam-checklist-title">{label}</h2></header>
    {count > 0 ? <ul className="dam-review-list">{children}</ul> : <p className="dam-note dam-section-empty">{empty}</p>}
  </section>
}

function MaintenanceSuggestions({ t, revision, workspaceCwd, busy, visible, fetchSuggestions, applySuggestion, act }: {
  t: Translate
  revision: number
  workspaceCwd: string | undefined
  busy: boolean
  visible: boolean
  fetchSuggestions: MemoryFace['dreamProposals']
  applySuggestion: MemoryFace['dreamApply']
  act: MaintenanceProps['act']
}): ReactNode {
  const [data, setData] = useState<Awaited<ReturnType<MemoryFace['dreamProposals']>> | null>(null)
  const [failed, setFailed] = useState(false)
  const [confirmed, setConfirmed] = useState<string | null>(null)
  useEffect(() => {
    let canceled = false
    void fetchSuggestions().then(result => { if (!canceled) { setData(result); setFailed(false) } })
      .catch(() => { if (!canceled) setFailed(true) })
    return () => { canceled = true }
  }, [fetchSuggestions, revision])

  return <section className="dam-surface" aria-labelledby="dam-suggestions-title" hidden={!visible}>
    <header className="dam-section-head"><h2 id="dam-suggestions-title">{t('dreamTitle')}</h2></header>
    {failed ? <p className="dam-note dam-section-empty">{t('maintenanceProposalUnavailable')}</p>
      : data === null ? <p className="dam-note dam-section-empty" role="status">{t('loading')}</p>
        : data.stale ? <p className="dam-note dam-section-empty">{t('dreamStale')}</p>
          : data.proposals.length === 0 ? <p className="dam-note dam-section-empty">{t('dreamEmpty')}</p>
            : <ul className="dam-review-list">{data.proposals.map(proposal => <li key={proposal.id}>
              <div className="dam-review-main">
                <span className="dam-review-name">{proposal.summary}</span>
                <span className="dam-note">{proposal.reason}</span>
                <code>{proposal.targets.join(', ')}</code>
              </div>
              <button type="button" className="dam-btn" disabled={busy || confirmed === proposal.id} onClick={() => {
                void act(() => applySuggestion({ id: proposal.id, cwd: workspaceCwd }), t('dreamFailed'))
                  .then(success => { if (success) setConfirmed(proposal.id) })
              }}>{confirmed === proposal.id ? t('dreamApplied') : t(proposal.kind === 'merge' ? 'dreamMerge' : proposal.kind === 'promote' ? 'dreamPromote' : 'dreamRetire')}</button>
            </li>)}</ul>}
  </section>
}
