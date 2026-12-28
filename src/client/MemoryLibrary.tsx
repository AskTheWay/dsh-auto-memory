import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { MemoryFace } from './index.ts'
import type { LibrarySearchHit } from '../recall.ts'
import { buildMemoryHistory } from '../memory-history.ts'
import { parseProcedure, PROCEDURE_SECTIONS } from '../procedure.ts'
import { MemoryHistory } from './MemoryHistory.tsx'
import { EventTimeline, eventMonthKey } from './EventTimeline.tsx'
import { PanelDialog } from './PanelDialog.tsx'
import { INITIAL_EXPANDED_KEY, LIBRARY_STACK_BREAKPOINT, orderProjects, pruneExpanded, toggleExpanded, visibleProject } from './library-groups.ts'
import type { PluginMemoryLocaleKey } from './locales.ts'
import {
  cancelDiscard, confirmDiscard, requestDiscard, type DiscardOutcome,
} from './discard-flow.ts'
import {
  entryKey, entryTitle, formatBytes, formatDate, groupName, Icon, localDateTimeValue, matchesStatus, memoryStatuses, parseLocalDateTime,
  MemoryStatus, memoryTypeLabel, memoryTypes, type PanelEntry, type PanelGroup, type PanelMemory, type Translate,
} from './panel-model.tsx'

type MemoryPatch = Partial<Parameters<MemoryFace['write']>[0]>
type BodyResult = { key: string; body: string } | { key: string; failed: true }
type SearchResult = { key: string; hits: LibrarySearchHit[] } | { key: string; failed: true }
const procedureLabels = {
  preconditions: 'procedurePreconditions', steps: 'procedureSteps',
  verification: 'procedureVerification', source: 'procedureSource',
} as const

type PendingDiscard =
  | { kind: 'refresh' }
  | { kind: 'preview' }
  | { kind: 'select'; group: PanelGroup; memory: PanelMemory }

interface LibraryProps {
  t: Translate
  groups: PanelGroup[]
  workspaceCwd: string | undefined
  revision: number
  effectiveTimeEditing: boolean
  active: boolean
  busy: boolean
  target: PanelEntry | null
  search: MemoryFace['search']
  read: MemoryFace['read']
  write: MemoryFace['write']
  del: MemoryFace['del']
  act: (request: () => Promise<Response>, failure?: string) => Promise<boolean>
  onImport: () => void
  onEditing: (editing: boolean) => void
  onRefresh: () => void
}

function LibraryFilters({ t, count, disabled, onClear, children }: {
  t: Translate
  count: number
  disabled: boolean
  onClear: () => void
  children: ReactNode
}): ReactNode {
  const id = useId()
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    if (disabled) { setOpen(false); return }
    const outside = (event: Event): void => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [open, disabled])

  return <div ref={container} className="dam-filter-menu" onKeyDown={event => {
    if (!open || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
    trigger.current?.focus()
  }}>
    <button ref={trigger} type="button" className="dam-btn dam-filter-toggle" disabled={disabled}
      aria-expanded={open} aria-controls={open ? id : undefined} data-active={count > 0 || undefined}
      onClick={() => { setOpen(value => !value) }}>
      <Icon name="filter" />{t('libraryFilters')}
      {count > 0 && <span className="dam-action-count">{count}</span>}
    </button>
    {open && <div className="dam-filter-panel" id={id} role="group" aria-label={t('libraryFilters')}>
      {children}
      <button type="button" className="dam-text-action" disabled={!count} onClick={onClear}>{t('clearFilters')}</button>
    </div>}
  </div>
}

export function MemoryLibrary({ t, groups, workspaceCwd, revision, effectiveTimeEditing, active, busy, target, search, read, write, del, act, onImport, onEditing, onRefresh }: LibraryProps): ReactNode {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('all')
  const [kind, setKind] = useState('all')
  const [month, setMonth] = useState('all')
  const timeline = kind === 'event'
  const [status, setStatus] = useState('all')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [showDetail, setShowDetail] = useState(false)
  const [indexPreviewKey, setIndexPreviewKey] = useState<string | null>(null)
  const [historyKey, setHistoryKey] = useState<string | null>(null)
  const [bodyResult, setBodyResult] = useState<BodyResult | null>(null)
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null)
  const [readRetry, setReadRetry] = useState(0)
  const [editing, setEditing] = useState<{ entry: PanelEntry; body: string; cwd: string | undefined } | null>(null)
  const [deleteKey, setDeleteKey] = useState<string | null>(null)
  const [returnFocus, setReturnFocus] = useState(false)
  // Two-panel view state: the single expanded project (accordion, null = all
  // collapsed), editor dirty flag, a transient saved badge, and a pending
  // destructive action awaiting inline confirmation.
  const [expandedKey, setExpandedKey] = useState<string | null>(INITIAL_EXPANDED_KEY)
  const [filteredExpansion, setFilteredExpansion] = useState<{ filter: string; key: string | null } | null>(null)
  const [searchProject, setSearchProject] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const recordsRef = useRef<HTMLUListElement>(null)
  const beforeSearch = useRef<{
    scope: string; kind: string; status: string; month: string
    selection: string | null; expansion: typeof filteredExpansion; detail: boolean
    listTop: number; recordsTop: number
  } | null>(null)
  const [narrowLayout, setNarrowLayout] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [pending, setPending] = useState<PendingDiscard | null>(null)
  const lastTarget = useRef<PanelEntry | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const inspectorRef = useRef<HTMLElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const keepButtonRef = useRef<HTMLButtonElement>(null)
  const pendingTrigger = useRef<HTMLElement | null>(null)
  const pendingRestore = useRef(false)
  const total = groups.reduce((n, g) => n + g.memories.length, 0)
  const needle = query.trim().toLowerCase()
  const filterCount = [scope, kind, status].filter(value => value !== 'all').length
  const filtering = needle.length > 0 || filterCount > 0 || month !== 'all'
  const filter = filtering ? JSON.stringify([needle, scope, kind, status, month]) : ''
  const searchUser = scope === 'all' || scope === 'user'
  const selectedWorkspace = groups.find(group => scope === `workspace:${group.key}`)
  const searchCwd = selectedWorkspace?.workspaceCwd
    ?? (scope === 'all' || scope === 'current' || scope === 'project' ? workspaceCwd : undefined)
  const searchKey = JSON.stringify([needle, searchUser, searchCwd, revision])
  const needsSearch = needle.length > 0 && (searchUser || searchCwd !== undefined)
  const currentSearch = needsSearch && searchResult?.key === searchKey ? searchResult : null
  const searching = needsSearch && currentSearch === null

  useEffect(() => {
    if (!active || !needsSearch) return
    const request = new AbortController()
    const timer = setTimeout(() => {
      void search({ query: needle, user: searchUser, cwd: searchCwd }, request.signal)
        .then(({ hits }) => { if (!request.signal.aborted) setSearchResult({ key: searchKey, hits }) })
        .catch(() => { if (!request.signal.aborted) setSearchResult({ key: searchKey, failed: true }) })
    }, 180)
    return () => { clearTimeout(timer); request.abort() }
  }, [active, needsSearch, needle, searchUser, searchCwd, searchKey, search])

  const searchHits = useMemo(() => new Map(currentSearch !== null && 'hits' in currentSearch
    ? currentSearch.hits.map(hit => [JSON.stringify([hit.scope, hit.slug, hit.name]), hit])
    : []), [currentSearch])

  const filtered = useMemo(() => groups
    .filter(group => scope === 'all' || group.scope === scope || (scope === 'current' && group.current)
      || scope === `workspace:${group.key}`)
    .map(group => {
      const projectMatch = needle && groupName(group, workspaceCwd, t).toLowerCase().includes(needle)
      return { group, memories: group.memories.filter(memory =>
        (kind === 'all' || (kind === 'event' ? memory.event === true : kind === 'procedure' ? memory.procedure === true : memory.type === kind))
        && matchesStatus(memory, status)
        && (!needle || projectMatch || `${entryTitle(memory)}
${memory.description}
${memory.name}`.toLowerCase().includes(needle)
          || searchHits.has(JSON.stringify([group.scope, group.slug, memory.name]))),
      ) }
    })
    .filter(result => result.memories.length > 0), [groups, scope, kind, status, needle, searchHits, workspaceCwd, t])

  const timelineRecords = useMemo(() => timeline ? filtered.flatMap(row => row.memories) : [], [timeline, filtered])
  const results = useMemo(() => timeline ? filtered.map(row => ({
    group: row.group,
    memories: row.memories.filter(memory => month === 'all' || eventMonthKey(memory) === month)
      .toSorted((a, b) => (b.occurredOn ?? '').localeCompare(a.occurredOn ?? '')
        || (b.createdMs ?? 0) - (a.createdMs ?? 0) || a.name.localeCompare(b.name)),
  })).filter(row => row.memories.length > 0) : filtered, [filtered, month, timeline])

  const projectRows = useMemo(() => orderProjects(results, group => groupName(group, workspaceCwd, t), searchProject),
    [results, workspaceCwd, t, searchProject])
  const openProject = visibleProject(projectRows.map(row => row.group.key), expandedKey, filter, filteredExpansion, searchProject)
  useEffect(() => { setExpandedKey(prev => pruneExpanded(prev, groups.map(group => group.key))) }, [groups])
  // Keep temporary search navigation separate from the original list position.
  useLayoutEffect(() => {
    const previous = beforeSearch.current
    if (listRef.current) listRef.current.scrollTop = needle ? 0 : previous?.listTop ?? 0
    if (recordsRef.current) recordsRef.current.scrollTop = needle ? 0 : previous?.recordsTop ?? 0
    if (!needle) beforeSearch.current = null
  }, [needle])

  const matches = results.reduce((n, row) => n + row.memories.length, 0)
  const first = projectRows.find(row => row.group.key === openProject) ?? projectRows[0]
  const selectedGroup = projectRows.find(({ group, memories }) => (openProject === null || group.key === openProject)
    && memories.some(memory => entryKey(group, memory.name) === selectedKey))

  const selectedMemory = selectedGroup?.memories.find(memory => entryKey(selectedGroup.group, memory.name) === selectedKey)
  const entry = editing?.entry ?? (selectedGroup && selectedMemory
    ? { group: selectedGroup.group, memory: selectedMemory }
    : first === undefined ? null : { group: first.group, memory: first.memories[0]! })
  const activeKey = entry === null ? null : entryKey(entry.group, entry.memory.name)
  const name = entry?.memory.name
  const groupMemories = entry?.group.memories
  const history = useMemo(() => groupMemories !== undefined && name !== undefined ? buildMemoryHistory(groupMemories, name) : null, [groupMemories, name])
  const entryScope = entry?.group.scope
  const entryCwd = editing !== null ? editing.cwd : entryScope === 'project' && entry?.group.current ? workspaceCwd : undefined
  const editable = entryScope === 'user' || entryCwd !== undefined
  const requestKey = `${revision}:${readRetry}:${activeKey ?? ''}:${entryCwd ?? ''}`
  const currentBody = bodyResult?.key === requestKey ? bodyResult : null
  const bodyFailed = currentBody !== null && 'failed' in currentBody
  const canEdit = editable && currentBody !== null && 'body' in currentBody
  const procedure = entry?.memory.procedure && currentBody !== null && 'body' in currentBody
    ? parseProcedure(currentBody.body) : undefined

  useEffect(() => {
    if (!active || !editable || name === undefined || entryScope === undefined) return
    let canceled = false
    void read({ name, scope: entryScope, cwd: entryCwd })
      .then(detail => { if (!canceled) setBodyResult({ key: requestKey, body: detail.body }) })
      .catch(() => { if (!canceled) setBodyResult({ key: requestKey, failed: true }) })
    return () => { canceled = true }
  }, [active, editable, name, entryScope, entryCwd, requestKey, read])

  useEffect(() => {
    if (target === null || target === lastTarget.current || editing !== null) return
    lastTarget.current = target
    beforeSearch.current = null
    setFilteredExpansion(null)
    setSearchProject(null)
    setQuery('')
    setScope('all')
    setKind('all')
    setMonth('all')
    setStatus('all')
    setExpandedKey(target.group.key)
    setSelectedKey(entryKey(target.group, target.memory.name))
    setDeleteKey(null)
    setJustSaved(false)
    setShowDetail(true)
  }, [target, editing])

  useEffect(() => {
    const node = gridRef.current
    if (node === null) return
    const measure = (): void => { setNarrowLayout(node.getBoundingClientRect().width <= LIBRARY_STACK_BREAKPOINT) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [total])

  useEffect(() => {
    if (inspectorRef.current) inspectorRef.current.scrollTop = 0
  }, [activeKey])

  // Only pull focus into the detail pane when the list is actually hidden on a
  // narrow layout; in the wide two-panel layout focus stays on the chosen row.
  useEffect(() => {
    if (!showDetail || !active || activeKey === null || !narrowLayout) return
    headingRef.current?.focus({ preventScroll: true })
  }, [showDetail, active, activeKey, target, narrowLayout])

  useEffect(() => {
    if (!active || !returnFocus) return
    const row = activeKey === null ? null : document.getElementById(`dam-record-${activeKey}`)
    if (row === null) searchRef.current?.focus()
    else row.focus({ preventScroll: true })
    setReturnFocus(false)
  }, [returnFocus, active, activeKey])

  // "Saved" is transient: it expires after a few seconds and on any other write.
  useEffect(() => {
    if (!justSaved || editing !== null || busy) return
    const timer = setTimeout(() => { setJustSaved(false) }, 4000)
    return () => { clearTimeout(timer) }
  }, [justSaved, editing, busy, activeKey])

  // Drop the selection and saved note when a refresh no longer returns that record.
  useEffect(() => {
    if (editing !== null || selectedKey === null) return
    const present = groups.some(group => group.memories.some(memory => entryKey(group, memory.name) === selectedKey))
    if (!present) { setSelectedKey(null); setJustSaved(false) }
  }, [groups, selectedKey, editing])

  // Move focus to the safe choice; restore it on dismissal.
  useEffect(() => {
    if (pending !== null) {
      const current = document.activeElement
      pendingTrigger.current = current instanceof HTMLElement ? current : null
      pendingRestore.current = false
      keepButtonRef.current?.focus()
      return
    }
    if (!pendingRestore.current) return
    pendingRestore.current = false
    const trigger = pendingTrigger.current
    pendingTrigger.current = null
    if (trigger !== null && trigger.isConnected && !(trigger instanceof HTMLButtonElement && trigger.disabled)) trigger.focus({ preventScroll: true })
  }, [pending])

  useEffect(() => {
    if (pending === null) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      pendingRestore.current = true
      setPending(null)
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [pending])

  const expand = (key: string | null): void => {
    if (filter) setFilteredExpansion({ filter, key })
    else setExpandedKey(key)
  }

  const choose = (group: PanelGroup, memory: PanelMemory): void => {
    setSelectedKey(entryKey(group, memory.name))
    setDeleteKey(null)
    setJustSaved(false)
    setShowDetail(true)
  }

  const runOutcome = (action: PendingDiscard, outcome: DiscardOutcome): void => {
    if (outcome.closeEditor) finishEdit()
    if (action.kind === 'select' && outcome.run === 'select') expand(action.group.key)
    if (outcome.run === 'refresh') onRefresh()
    else if (outcome.run === 'select' && action.kind === 'select') choose(action.group, action.memory)
  }

  // Every destructive navigation request goes through the same guard: refresh,
  // returning to preview, and switching records all confirm before dropping edits.
  const requestDiscardAction = (action: PendingDiscard): void => {
    const outcome = requestDiscard({ editing: editing !== null, dirty, pending: pending === null ? null : pending.kind }, action.kind)
    if (outcome.pending !== null) { setPending(action); return }
    runOutcome(action, outcome)
  }

  const selectRecord = (group: PanelGroup, memory: PanelMemory): void => {
    if (busy) return
    if (entryKey(group, memory.name) === activeKey) { setSelectedKey(activeKey); setShowDetail(true); return }
    requestDiscardAction({ kind: 'select', group, memory })
  }

  const back = (): void => {
    setShowDetail(false)
    setDeleteKey(null)
    setReturnFocus(true)
  }

  const changeQuery = (value: string): void => {
    setFilteredExpansion(null)
    setQuery(value)
    setDeleteKey(null)
    setShowDetail(false)
    if (!needle && value.trim()) {
      setSearchProject(openProject)
      beforeSearch.current = {
        scope, kind, status, month, selection: activeKey, expansion: filteredExpansion, detail: showDetail,
        listTop: listRef.current?.scrollTop ?? 0, recordsTop: recordsRef.current?.scrollTop ?? 0,
      }
    }
    if (needle && !value.trim()) {
      const previous = beforeSearch.current
      setSearchProject(null)
      if (previous && previous.scope === scope && previous.kind === kind && previous.status === status) {
        setSelectedKey(previous.selection)
        setFilteredExpansion(previous.expansion)
        setMonth(previous.month)
        setShowDetail(previous.detail)
        return
      }
      beforeSearch.current = null
    }
    setMonth('all')
  }

  const resetResults = (): void => {
    setFilteredExpansion(null)
    setMonth('all')
    setDeleteKey(null)
    setShowDetail(false)
  }

  const clearFilters = (): void => {
    setScope('all')
    setKind('all')
    setStatus('all')
    resetResults()
  }

  const focusAfterEdit = (): void => {
    const editButton = editButtonRef.current
    if (editButton !== null && editButton.isConnected && !editButton.disabled) editButton.focus({ preventScroll: true })
    else headingRef.current?.focus({ preventScroll: true })
  }

  const beginEdit = (): void => {
    if (editing !== null || entry === null || currentBody === null || !('body' in currentBody)) return
    setSelectedKey(activeKey)
    setShowDetail(true)
    setEditing({ entry, body: currentBody.body, cwd: entryCwd })
    setDeleteKey(null)
    setJustSaved(false)
    setDirty(false)
    onEditing(true)
  }

  const finishEdit = (): void => {
    setPending(null)
    if (editing && openProject !== null && openProject !== editing.entry.group.key) expand(editing.entry.group.key)
    setEditing(null)
    setDirty(false)
    onEditing(false)
    focusAfterEdit()
  }

  const requestRefresh = (): void => { requestDiscardAction({ kind: 'refresh' }) }

  const requestPreview = (): void => {
    if (editing === null) return
    requestDiscardAction({ kind: 'preview' })
  }

  const confirmPending = (): void => {
    const action = pending
    if (action === null) return
    const outcome = confirmDiscard({ editing: editing !== null, dirty, pending: action.kind })
    pendingRestore.current = action.kind === 'select'
    setPending(null)
    runOutcome(action, outcome)
  }

  const dismissPending = (): void => {
    const outcome = cancelDiscard()
    pendingRestore.current = outcome.pending === null
    setPending(null)
  }

  const update = (patch: MemoryPatch, keepBody: boolean): Promise<boolean> => {
    if (!entry || !editable) return Promise.resolve(false)
    setJustSaved(false)
    const { group, memory } = entry
    const snapshot = { name: memory.name, scope: group.scope, cwd: entryCwd }
    return act(async () => {
      const body = keepBody ? (await read(snapshot)).body : patch.body ?? ''
      const flags = memory.procedure && patch.status === 'verified' && !keepBody ? {} : { pinned: memory.pinned, disabled: memory.disabled }
      return write({ ...snapshot, title: memory.title, description: memory.description, type: memory.type, body,
        ...flags, ...patch })
    })
  }

  const verify = (): void => {
    if (!entry?.memory.procedure) {
      void update({ status: 'verified' }, true)
    } else if (procedure !== undefined && currentBody !== null && 'body' in currentBody) {
      void update({ status: 'verified', body: currentBody.body }, false)
    }
  }

  const toggleProject = (group: PanelGroup, memory: PanelMemory): void => {
    const key = toggleExpanded(openProject, group.key)
    expand(key)
    if (group.scope === 'user' && listRef.current) listRef.current.scrollTop = 0
    if (key !== null && editing === null && entry?.group.key !== key) {
      setSelectedKey(entryKey(group, memory.name))
      setDeleteKey(null)
      setJustSaved(false)
    }
  }

  const renderRecord = (group: PanelGroup, memory: PanelMemory): ReactNode => {
    const key = entryKey(group, memory.name)
    const hit = searchHits.get(JSON.stringify([group.scope, group.slug, memory.name]))
    const summary = hit === undefined ? memory.description : `${t(hit.field === 'body' ? 'searchHitBody' : 'searchHitKeyword')} · ${hit.excerpt}`
    return <li key={key}><button type="button" className="dam-record" id={`dam-record-${key}`} data-kind={memory.type} aria-current={key === activeKey ? 'true' : undefined}
      disabled={busy || pending !== null} title={entryTitle(memory)} onClick={() => { selectRecord(group, memory) }}>
      <span className="dam-record-main">
        <span className="dam-record-title">
          <span className="dam-ellipsize" title={entryTitle(memory)}>{entryTitle(memory)}</span>{memory.pinned && <Icon name="pin" size={13} />}
        </span>
        <span className="dam-record-summary"><span className="dam-ellipsize" title={summary}>{summary}</span></span>
      </span>
      <span className="dam-record-meta">
        <span className="dam-record-kind">{memory.event ? memory.occurredOn ?? t('eventUnknownDate') : memory.procedure ? t('procedureLabel') : memoryTypeLabel(memory.type, t)}</span>
        <MemoryStatus memory={memory} t={t} />
      </span>
    </button></li>
  }

  return total === 0 ? <div className="dam-empty">
    <h2>{t('emptyTitle')}</h2><p>{t('emptyLibrary')}</p>
    <button type="button" className="dam-btn" onClick={onImport}>{t('importBtn')}</button>
  </div> : <div className="dam-library">
    <div className="dam-library-tools">
      <div className="dam-search">
        <Icon name="search" size={16} />
        <input ref={searchRef} type="search" name="memory-search" autoComplete="off" spellCheck={false} maxLength={256}
          value={query} placeholder={t('searchPlaceholder')} aria-label={t('searchPlaceholder')}
          disabled={editing !== null} onChange={event => { changeQuery(event.target.value) }} />
        {query && <button type="button" className="dam-icon-btn" aria-label={t('clearSearch')} disabled={editing !== null}
          onClick={() => { changeQuery(''); searchRef.current?.focus() }}><Icon name="close" size={14} /></button>}
      </div>
      <LibraryFilters t={t} count={filterCount} disabled={editing !== null || !active} onClear={clearFilters}>
        <label><span>{t('filterScope')}</span>
          <select className="dam-select" aria-label={t('scopeFilter')} value={scope} disabled={editing !== null}
            onChange={event => { setScope(event.target.value); resetResults() }}>
            <option value="all">{t('allScopes')}</option>
            <option value="user">{t('userScopeShort')}</option>
            <option value="current">{t('currentScope')}</option>
            <option value="project">{t('projectScope')}</option>
            {groups.some(g => g.scope === 'project' && !g.current) && <optgroup label={t('auditWorkspace')}>
              {groups.filter(g => g.scope === 'project' && !g.current).map(g => <option key={g.key} value={`workspace:${g.key}`}>{groupName(g, workspaceCwd, t)}</option>)}
            </optgroup>}
          </select>
        </label>
        <label><span>{t('filterType')}</span>
          <select className="dam-select" aria-label={t('typeFilter')} value={kind} disabled={editing !== null}
            onChange={event => { setKind(event.target.value); resetResults() }}>
            <option value="all">{t('allTypes')}</option>
            {groups.some(group => group.memories.some(memory => memory.event)) && <option value="event">{t('eventTimeline')}</option>}
            {Object.entries(memoryTypes).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
            {groups.some(group => group.memories.some(memory => memory.procedure)) && <option value="procedure">{t('procedureLabel')}</option>}
          </select>
        </label>
        <label><span>{t('memoryState')}</span>
          <select className="dam-select" aria-label={t('statusFilter')} value={status} disabled={editing !== null}
            onChange={event => { setStatus(event.target.value); resetResults() }}>
            <option value="all">{t('allStatuses')}</option>
            {Object.entries(memoryStatuses).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
      </LibraryFilters>
    </div>
    {needle && <p className="dam-note dam-search-status">{t(searching ? 'searchingBodies'
      : currentSearch !== null && 'failed' in currentSearch ? 'searchBodyFailed'
        : !needsSearch ? 'searchMetadataOnly' : 'searchBodyScope')}</p>}
    {timeline && timelineRecords.length > 0 && <EventTimeline t={t} records={timelineRecords} value={month} disabled={editing !== null}
      onChange={value => { setMonth(value); setFilteredExpansion(null); setShowDetail(false); setDeleteKey(null) }} />}
    <div className="dam-library-grid" ref={gridRef} data-detail={showDetail && entry !== null ? 'open' : 'closed'}>
      <section className="dam-record-list" aria-label={t('resultList')}>
        <header className="dam-sidebar-head">
          <div className="dam-sidebar-heading">
            <h2 className="dam-sidebar-title">{t('resourceManager')}</h2>
            {busy && <span className="dam-note dam-sidebar-loading" role="status">{t('loadingLibrary')}</span>}
          </div>
          <div className="dam-sidebar-count">
            <span aria-live="polite">{filtering ? t('filteredCount', { n: matches, total }) : t('memoryCount', { n: total })}</span>
          </div>
        </header>
        <div ref={listRef} className="dam-project-list">
          {filtering && matches === 0 ? <div className="dam-empty dam-empty-inline">
            <p>{t(searching ? 'searchingBodies' : 'noSearchHits')}</p>
          </div> : projectRows.map(({ group, memories }) => {
            const expanded = group.key === openProject
            const name = groupName(group, workspaceCwd, t)
            const headId = `dam-project-head-${group.key}`
            const listId = `dam-project-list-${group.key}`
            return <section className="dam-project-group" key={group.key} data-scope={group.scope} data-open={expanded || undefined} role="group" aria-labelledby={headId}>
              <button type="button" id={headId} className="dam-project-head" data-scope={group.scope === 'user' ? 'user' : group.current ? 'current' : group.scope} aria-expanded={expanded}
                aria-controls={expanded ? listId : undefined} disabled={busy || pending !== null}
                aria-label={t('projectGroupCount', { name, n: memories.length })} title={group.workspaceCwd ?? name}
                onClick={() => { toggleProject(group, memories[0]!) }}>
                <span className="dam-project-chevron"><Icon name="chevron" size={14} /></span>
                <Icon name={group.scope === 'user' ? 'user' : 'folder'} size={15} />
                <span className="dam-ellipsize dam-project-name">{name}</span>
                {group.current && <span className="dam-group-caption">{t('currentBadge')}</span>}
                {group.scope === 'project' && !group.current && <span className="dam-group-caption">{t('readonlyBadge')}</span>}
                <span className="dam-project-count">{memories.length}</span>
              </button>
              {expanded && <ul ref={recordsRef} id={listId} className="dam-records">{memories.map(memory => renderRecord(group, memory))}</ul>}
            </section>
          })}
        </div>
      </section>

      <aside ref={inspectorRef} className="dam-inspector" aria-label={t('recordDetails')}>
        {entry === null ? <p className="dam-note">{t('pickMemory')}</p> : <>
          <button type="button" className="dam-btn dam-btn-quiet dam-back" disabled={editing !== null} onClick={back}><Icon name="back" />{t('backToList')}</button>
          <header className="dam-inspector-head">
            <div className="dam-inspector-location"><Icon name={entry.group.scope === 'user' ? 'user' : 'folder'} size={14} />
              <span className="dam-ellipsize" title={entry.group.workspaceCwd ?? groupName(entry.group, workspaceCwd, t)}>{groupName(entry.group, workspaceCwd, t)}</span>
              <span className="dam-inspector-kind" data-kind={entry.memory.type}>{entry.memory.event ? t('trackedEvent') : entry.memory.procedure ? t('procedureLabel') : memoryTypeLabel(entry.memory.type, t)}</span></div>
            <div className="dam-inspector-titlebar">
              <h2 ref={headingRef} tabIndex={-1}>{entryTitle(entry.memory)}</h2>
              <span className="dam-inspector-meta">
                <span>{formatBytes(entry.memory.bytes)}</span>
                {entry.memory.updatedMs !== undefined && <time dateTime={new Date(entry.memory.updatedMs).toISOString()} title={t('recordUpdated')}>{formatDate(entry.memory.updatedMs)}</time>}
              </span>
            </div>
            {entry.memory.description ? <p>{entry.memory.description}</p> : null}
            <div className="dam-detail-badges" aria-live="polite">
              <MemoryStatus memory={entry.memory} t={t} includeTrust />
              {entry.memory.importance !== undefined && <span className="dam-badge" data-badge="importance" title={t('importanceLabel')}>{t('importanceLabel')} {entry.memory.importance}</span>}
              {editing !== null && dirty && <span className="dam-badge" data-badge="dirty">{t('unsavedBadge')}</span>}
              {editing === null && !dirty && justSaved && <span className="dam-badge" data-badge="saved">{t('savedBadge')}</span>}
            </div>
          </header>
          <div className="dam-detail-toolbar">
            <div className="dam-mode-toggle" role="group" aria-label={t('viewMode')}>
              <button type="button" className="dam-mode-btn" aria-pressed={editing === null} onClick={requestPreview}>{t('preview')}</button>
              <button ref={editButtonRef} type="button" className="dam-mode-btn" aria-pressed={editing !== null} disabled={!canEdit || editing !== null}
                title={!editable ? t('projectNeedsSession') : bodyFailed ? t('bodyLoadFailed') : !canEdit ? t('bodyLoading') : undefined} onClick={beginEdit}>{t('edit')}</button>
            </div>
            <button type="button" className="dam-icon-btn" title={t('refresh')} aria-label={t('refresh')} disabled={busy}
              onClick={requestRefresh}><Icon name="refresh" /></button>
          </div>
          {pending !== null && <div className="dam-notice dam-discard-confirm" role="alertdialog" aria-labelledby="dam-discard-message">
            <span id="dam-discard-message">{t('confirmDiscard')}</span><div className="dam-actions">
              <button type="button" className="dam-btn dam-btn-danger" disabled={busy} onClick={confirmPending}>{t('discardAction')}</button>
              <button ref={keepButtonRef} type="button" className="dam-btn" disabled={busy} onClick={dismissPending}>{t('cancel')}</button>
            </div>
          </div>}
          {bodyFailed && editing === null && <div className="dam-notice" role="alert" data-error="true">
            <span>{t('bodyLoadFailed')}</span>
            <button type="button" className="dam-btn" onClick={() => { setReadRetry(n => n + 1) }}>{t('retry')}</button>
          </div>}
          {editing !== null ? <MemoryEditor key={activeKey} t={t} memory={editing.entry.memory} body={editing.body}
            effectiveTimeEditing={effectiveTimeEditing} busy={busy || pending !== null || !active} onDirtyChange={setDirty}
            onCancel={requestPreview} onSave={async patch => { if (await update(patch, false)) { setJustSaved(true); finishEdit() } }} /> : <>
            <section className="dam-body-section"><h3>{t(entry.memory.procedure ? 'procedureLabel' : 'bodyField')}</h3>
              {!editable ? <p className="dam-note">{t('projectNeedsSession')}</p>
                : currentBody === null ? <p className="dam-note" role="status">{t('bodyLoading')}</p>
                  : 'failed' in currentBody ? <p className="dam-note">{t('bodyLoadFailed')}</p>
                    : procedure === undefined ? <>
                      {entry.memory.procedure && <p className="dam-danger-text">{t('procedureFormatInvalid')}</p>}
                      <pre className="dam-body">{currentBody.body || '—'}</pre>
                    </> : <dl className="dam-procedure-body">
                      {PROCEDURE_SECTIONS.map(section => <div key={section}>
                        <dt>{t(procedureLabels[section])}</dt><dd><pre className="dam-body">{procedure[section]}</pre></dd>
                      </div>)}
                    </dl>}
            </section>

            <dl className="dam-record-facts">
              {entry.memory.event && <div><dt>{t('eventOccurredOn')}</dt><dd>{entry.memory.occurredOn
                ? <time dateTime={entry.memory.occurredOn}>{entry.memory.occurredOn}</time> : t('eventUnknownDate')}</dd></div>}
              <div><dt>{t('memoryReads')}</dt><dd>{entry.memory.reads}</dd></div>
              {(entry.memory.legacyReads ?? 0) > 0 && <div><dt>{t('memoryLegacyReads')}</dt><dd>{entry.memory.legacyReads}</dd></div>}
              {entry.memory.indexed !== undefined && <div><dt>{t('diskIndex')}</dt><dd>{t(entry.memory.indexed ? 'indexIncluded' : 'indexExcluded')}</dd></div>}
              {entry.memory.validUntilMs !== undefined && <div><dt>{t('recordValidity')}</dt><dd>{formatDate(entry.memory.validUntilMs)}</dd></div>}
              {entry.memory.validFromMs !== undefined && <div><dt>{t('effectiveTime')}</dt><dd>{formatDate(entry.memory.validFromMs)}</dd></div>}
            </dl>
            {history && (history.versions.length > 1 || history.issues.length > 0 || entry.memory.validFromMs !== undefined) && <>
              <button type="button" className="dam-btn dam-history-button" aria-haspopup="dialog"
                onClick={() => { setShowDetail(true); setHistoryKey(activeKey) }}>{t('historyTitle')}</button>
              {historyKey !== null && historyKey === activeKey && <MemoryHistory t={t} anchor={entry.memory.name} history={history}
                timeLookup={effectiveTimeEditing}
                onClose={() => setHistoryKey(null)} onLocate={memory => {
                  setHistoryKey(null)
                  beforeSearch.current = null
                  setSearchProject(null)
                  setQuery('')
                  clearFilters()
                  setExpandedKey(entry.group.key)
                  choose(entry.group, memory)
                }} />}
            </>}

            {(entry.memory.status === 'candidate' || entry.memory.status === 'disputed' || entry.memory.evidence !== undefined) && <section className="dam-evidence-box" data-state={entry.memory.status}>
              <h3>{t('evidenceTitle')}</h3>
              {entry.memory.evidence === undefined ? !entry.memory.procedure && <p className="dam-note">{t('reviewEvidenceMissing')}</p> : <>
                <blockquote>{entry.memory.evidence.quote}</blockquote>
                <p className="dam-evidence-source"><span>{t('sourceSession')}</span><code title={entry.memory.evidence.sessionId}>{entry.memory.evidence.sessionId}</code></p>
              </>}
              {entry.memory.status === 'candidate' && <p className="dam-note">{t(entry.memory.procedure ? 'reviewProcedureHint' : entry.memory.aging ? 'reviewCandidateAging' : 'reviewCandidateHint')}</p>}
              {entry.memory.status === 'disputed' && <p className="dam-note">{t('reviewDisputedHint')}</p>}
              {editable && entry.memory.status === 'candidate' && <div className="dam-actions">
                <button type="button" className="dam-btn dam-btn-primary" disabled={busy || (entry.memory.procedure && procedure === undefined)}
                  onClick={verify}><Icon name="check" />{t('verifyAction')}</button>
                <button type="button" className="dam-btn" disabled={busy} onClick={() => { void update({ status: 'disputed' }, true) }}>{t('disputeAction')}</button>
              </div>}
              {editable && entry.memory.status === 'disputed' && <button type="button" className="dam-btn" disabled={busy}
                onClick={() => { void update({ status: 'candidate' }, true) }}>{t('restoreAction')}</button>}
            </section>}

            {entry.memory.importedFrom && <p className="dam-note">{t('importedBadge')}</p>}
            {entry.group.indexText && !editable && <>
              <button type="button" className="dam-btn dam-index-preview-button" aria-haspopup="dialog"
                onClick={() => { setShowDetail(true); setIndexPreviewKey(activeKey) }}>{t('indexPreview')}</button>
              {indexPreviewKey !== null && indexPreviewKey === activeKey && <PanelDialog t={t} title={t('indexPreview')}
                wide onClose={() => setIndexPreviewKey(null)}>
                <pre className="dam-body dam-index-preview" tabIndex={0} aria-label={t('indexPreview')}>{entry.group.indexText}</pre>
              </PanelDialog>}
            </>}

            {editable && <div className="dam-inspector-actions">
              <div className="dam-actions">
                <button type="button" className="dam-btn" disabled={busy} onClick={() => { void update({ pinned: !entry.memory.pinned }, true) }}>{t(entry.memory.pinned ? 'unpinAction' : 'pinAction')}</button>
                <button type="button" className="dam-btn" disabled={busy} onClick={() => { void update({ disabled: !entry.memory.disabled }, true) }}>{t(entry.memory.disabled ? 'unmuteAction' : 'muteAction')}</button>
                {entry.memory.status === 'superseded' && <button type="button" className="dam-btn" disabled={busy}
                  onClick={() => { void update({ status: 'candidate', supersedes: '' }, true) }}>{t('restoreAction')}</button>}
                <button type="button" className="dam-btn dam-btn-quiet dam-danger-text" disabled={busy}
                  onClick={() => { setDeleteKey(activeKey) }}>{t('delete')}</button>
              </div>
              {deleteKey !== null && deleteKey === activeKey && <div className="dam-delete-confirm">
                <p>{t('confirmDelete')}</p><div className="dam-actions">
                  <button type="button" className="dam-btn dam-btn-danger" disabled={busy} onClick={() => {
                    void act(() => del({ name: entry.memory.name, scope: entry.group.scope, cwd: entryCwd }), t('deleteFailed'))
                      .then(success => { if (success) { setSelectedKey(null); back() } })
                  }}>{t('delete')}</button>
                  <button type="button" className="dam-btn" disabled={busy} onClick={() => { setDeleteKey(null) }}>{t('cancel')}</button>
                </div>
              </div>}
            </div>}
          </>}
        </>}
      </aside>
    </div>
  </div>
}

function MemoryEditor({ t, memory, body, effectiveTimeEditing, busy, onDirtyChange, onCancel, onSave }: {
  t: Translate
  memory: PanelMemory
  body: string
  effectiveTimeEditing: boolean
  busy: boolean
  onDirtyChange: (dirty: boolean) => void
  onCancel: () => void
  onSave: (patch: MemoryPatch) => Promise<void>
}): ReactNode {
  const [title, setTitle] = useState(memory.title ?? '')
  const [description, setDescription] = useState(memory.description)
  const [draft, setDraft] = useState(body)
  const [initialDays] = useState(() => {
    const remaining = Math.ceil(((memory.validUntilMs ?? 0) - Date.now()) / 86_400_000)
    return remaining > 0 ? String(remaining) : ''
  })
  const [days, setDays] = useState(initialDays)
  const [initialFrom] = useState(() => localDateTimeValue(memory.validFromMs))
  const [from, setFrom] = useState(initialFrom)
  const [invalidFrom, setInvalidFrom] = useState(false)
  const [formError, setFormError] = useState<PluginMemoryLocaleKey | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  useEffect(() => { titleRef.current?.focus() }, [])

  // Dirty detection: compare each draft field against the stored value.
  const dirty = title !== (memory.title ?? '') || description !== memory.description || draft !== body
    || days !== initialDays || from !== initialFrom
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  const revert = (): void => {
    setTitle(memory.title ?? '')
    setDescription(memory.description)
    setDraft(body)
    setDays(initialDays)
    setFrom(initialFrom)
    setInvalidFrom(false)
  }

  const submit = (): void => {
    if (busy) return
    if (!description.trim()) { setFormError('descriptionRequired'); return }
    const parsedDays = Number(days)
    if (days !== '' && (!Number.isSafeInteger(parsedDays) || parsedDays <= 0)) { setFormError('validityInvalid'); return }
    setFormError(null)
    const validUntilMs = days === initialDays ? undefined : days === '' ? 0 : Date.now() + parsedDays * 86_400_000
    const timeChanged = effectiveTimeEditing && from !== initialFrom
    const validFromMs = !timeChanged ? undefined : from === '' ? 0 : parseLocalDateTime(from)
    const expiry = validUntilMs ?? memory.validUntilMs
    if (timeChanged && (validFromMs === undefined || validFromMs > Date.now()
      || (validFromMs > 0 && expiry !== undefined && expiry > 0 && validFromMs >= expiry))) {
      setInvalidFrom(true)
      return
    }
    void onSave({ title: title.trim() || undefined, description: description.trim(), body: draft,
      ...(validUntilMs === undefined ? {} : { validUntilMs }), ...(validFromMs === undefined ? {} : { validFromMs }) })
  }

  // Ctrl/Cmd+S saves while the editor is active; the listener lives only for the
  // editor's lifetime and always invokes the latest submit via a ref.
  const submitRef = useRef(submit)
  submitRef.current = submit
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (busy || event.repeat || event.isComposing || event.shiftKey || event.altKey) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); submitRef.current() }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [busy])

  return <form className="dam-editor" onSubmit={event => { event.preventDefault(); submit() }}>
    <label>{t('titleField')}<input ref={titleRef} name="title" autoComplete="off" maxLength={80} value={title} disabled={busy} onChange={e => { setTitle(e.target.value) }} /></label>
    <label>{t('descriptionField')}<textarea name="description" required maxLength={160} rows={2} value={description} disabled={busy} onChange={e => { setDescription(e.target.value) }} /></label>
    <label>{t('bodyField')}<textarea name="body" rows={7} value={draft} spellCheck={false} aria-label={t('editorLabel')} disabled={busy} onChange={e => { setDraft(e.target.value) }} /></label>
    <label>{t('validUntilField')}<input name="validity" type="number" min={1} step={1} value={days} disabled={busy}
      placeholder={t(memory.expired ? 'expiredBadge' : 'validUntilNone')} title={t('validUntilHint')} onChange={e => { setDays(e.target.value) }} /></label>
    {effectiveTimeEditing && <>
      <label>{t('effectiveTimeLocal')}<input name="effective-from" type="datetime-local" step="0.001" value={from} disabled={busy}
        aria-describedby="dam-effective-time-help" aria-invalid={invalidFrom || undefined}
        onChange={event => { setFrom(event.target.value); setInvalidFrom(false) }} /></label>
      <p id="dam-effective-time-help" className="dam-note">{t('effectiveTimeHelp')}</p>
      {invalidFrom && <p className="dam-danger-text" role="alert">{t('effectiveTimeInvalid')}</p>}
    </>}
    {formError !== null && <p className="dam-danger-text" role="alert">{t(formError)}</p>}
    <div className="dam-actions">
      <button type="submit" className="dam-btn dam-btn-primary" disabled={busy}>{t('save')}</button>
      <button type="button" className="dam-btn" disabled={busy || !dirty} onClick={revert}>{t('revertAction')}</button>
      <button type="button" className="dam-btn" disabled={busy} onClick={onCancel}>{t('cancel')}</button>
    </div>
  </form>
}
