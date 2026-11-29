import { useState, type ReactNode } from 'react'
import { resolveMemoryAt, type buildMemoryHistory, type MemoryAtFailure } from '../memory-history.ts'
import { PanelDialog } from './PanelDialog.tsx'
import { entryTitle, formatDate, Icon, MemoryStatus, parseLocalDateTime, type PanelMemory, type Translate } from './panel-model.tsx'

type History = ReturnType<typeof buildMemoryHistory<PanelMemory>>

const issueLabels = {
  missing: 'historyMissing', unconfirmed: 'historyUnconfirmed', conflict: 'historyConflict',
  cycle: 'historyCycle', limit: 'historyLimit',
} as const

const timeErrors = {
  'invalid-time': 'historyTimeInvalid', 'incomplete-history': 'historyTimeIncomplete', 'unconfirmed-time': 'historyTimeUnconfirmed',
  'conflicting-dates': 'historyTimeConflict', 'outside-interval': 'historyTimeOutside', disputed: 'historyTimeDisputed',
} as const satisfies Record<MemoryAtFailure, Parameters<Translate>[0]>

export function MemoryHistory({ t, history, anchor, timeLookup, onClose, onLocate }: {
  t: Translate
  history: History
  anchor: string
  timeLookup: boolean
  onClose: () => void
  onLocate: (memory: PanelMemory) => void
}): ReactNode {
  const [selectedName, setSelectedName] = useState(anchor)
  const [query, setQuery] = useState('')
  const [submitted, setSubmitted] = useState<string | null>(null)
  const snapshot = submitted === null || !timeLookup ? null : resolveMemoryAt({
    ...history, versions: history.versions.map(({ name, status, validFromMs, validUntilMs }) =>
      ({ name, status, validFrom: validFromMs, validUntil: validUntilMs })),
  }, parseLocalDateTime(submitted) ?? NaN)
  const selected = snapshot === null
    ? history.versions.find(version => version.name === selectedName) ?? history.versions[0]
    : snapshot.state === 'available' ? history.versions.find(version => version.name === snapshot.version.name) : undefined
  return <PanelDialog t={t} title={t('historyTitle')} wide onClose={onClose}>
    {history.issues.length > 0 && <ul className="dam-history-issues">
      {history.issues.map((issue, index) => <li className="dam-note" key={index}>
        {t(issueLabels[issue.kind])} <code>{issue.name}</code>
        {issue.related && <> · <code>{issue.related.join(', ')}</code></>}
      </li>)}
    </ul>}
    {history.versions.length > 0 && <>
    {timeLookup && <form className="dam-history-date" onSubmit={event => { event.preventDefault(); setSubmitted(query) }}>
      <label htmlFor="dam-history-at">{t('historyTimeLabel')}</label>
      <input id="dam-history-at" type="datetime-local" step="0.001" required value={query}
        onChange={event => { setQuery(event.target.value); setSubmitted(null) }} />
      <button type="submit" className="dam-btn">{t('historyTimeLookup')}</button>
    </form>}
    {snapshot !== null && <p className="dam-history-result dam-note" role="status">
      {snapshot.state === 'available'
        ? snapshot.until === undefined ? t('historyTimeFrom', { from: formatDate(snapshot.from) })
          : t('historyTimeRange', { from: formatDate(snapshot.from), until: formatDate(snapshot.until) })
        : t(timeErrors[snapshot.state])}
    </p>}
    <div className="dam-split dam-history-split">
      <div className="dam-split-nav" role="group" aria-label={t('historyTitle')}>
        {history.versions.map(version => <button type="button" className="dam-split-option" key={version.name}
          aria-pressed={selected?.name === version.name} onClick={() => { setSelectedName(version.name); setSubmitted(null) }}>
          <span>{entryTitle(version)}</span><MemoryStatus memory={version} t={t} />
        </button>)}
      </div>
      {selected && <section className="dam-history-version">
        <h3>{entryTitle(selected)}</h3>
        <p>{selected.description}</p>
        <div className="dam-actions">
          <MemoryStatus memory={selected} t={t} includeTrust />
          {selected.name === history.latest && <span className="dam-note">{t('historyLatest')}</span>}
        </div>
        <p className="dam-note">{selected.validFromMs === undefined
          ? t('historyTimeUnconfirmed')
          : <>{t('effectiveTime')} · {formatDate(selected.validFromMs)}</>}</p>
        {selected.validUntilMs !== undefined && <p className="dam-note">{t('recordValidity')} · {formatDate(selected.validUntilMs)}</p>}
        {selected.evidence && <div className="dam-evidence-box">
          <h4>{t('evidenceTitle')}</h4>
          <blockquote>{selected.evidence.quote}</blockquote>
          <p className="dam-evidence-source">{t('sourceSession')} <code>{selected.evidence.sessionId}</code></p>
        </div>}
        {selected.name !== anchor && <button type="button" className="dam-btn" onClick={() => onLocate(selected)}>
          {t('historyOpenRecord')}<Icon name="chevron" size={14} />
        </button>}
      </section>}
    </div>
    </>}
  </PanelDialog>
}
