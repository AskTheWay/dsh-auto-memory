import type { ReactNode } from 'react'
import type { PanelMemory, Translate } from './panel-model.tsx'

export function eventMonthKey(memory: Pick<PanelMemory, 'occurredOn'>): string {
  return memory.occurredOn?.slice(0, 7) ?? 'unknown'
}

export function eventMonthCounts(records: ReadonlyArray<Pick<PanelMemory, 'occurredOn'>>): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const record of records) {
    const key = eventMonthKey(record)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const months = [...counts].filter(([key]) => key !== 'unknown').sort(([a], [b]) => b.localeCompare(a))
  const unknown = counts.get('unknown')
  if (unknown !== undefined) months.push(['unknown', unknown])
  return months
}

interface TimelineProps {
  t: Translate
  records: readonly PanelMemory[]
  value: string
  disabled: boolean
  onChange: (month: string) => void
}

export function EventTimeline({ t, records, value, disabled, onChange }: TimelineProps): ReactNode {
  const months = eventMonthCounts(records)
  const peak = months.reduce((largest, [, count]) => Math.max(largest, count), 1)
  return <section className="dam-event-timeline" aria-label={t('eventTimeline')}>
    <h3>{t('eventOccurredOn')}</h3>
    <div className="dam-event-months">
      <button type="button" className="dam-btn dam-event-month" aria-pressed={value === 'all'} disabled={disabled}
        onClick={() => onChange('all')}>{t('eventAllMonths', { n: records.length })}</button>
      {months.map(([month, count]) => <button key={month} type="button" className="dam-btn dam-event-month"
        aria-pressed={value === month} disabled={disabled} onClick={() => onChange(month)}>
        {t(month === 'unknown' ? 'eventUnknownMonth' : 'eventMonth', { month, n: count })}
        <span className="dam-event-month-bar" style={{ width: String(count / peak * 100) + '%' }} aria-hidden="true" />
      </button>)}
    </div>
  </section>
}
