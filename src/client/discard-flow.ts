/**
 * Pure guard for destructive navigation while the editor holds a draft.
 * The library keeps the pending action in component state; these helpers
 * decide when an inline confirmation is required, what confirming does, and
 * what cancelling does. Keeping the decisions here makes the flow testable
 * without a DOM.
 */
export type DiscardAction = 'refresh' | 'preview' | 'select'

export interface DiscardState {
  /** Editor form is mounted. */
  editing: boolean
  /** Draft differs from the stored record. */
  dirty: boolean
  /** Action waiting for confirmation, if any. */
  pending: DiscardAction | null
}

export interface DiscardOutcome {
  /** Pending action after this step, or null when nothing awaits confirmation. */
  pending: DiscardAction | null
  /** The editor form must close and its draft be dropped. */
  closeEditor: boolean
  /** Work to run after the state update: re-fetch, switch record, or none. */
  run: DiscardAction | null
}

const idle: DiscardOutcome = { pending: null, closeEditor: false, run: null }

/** A user-initiated request: refresh, returning to preview, or opening another record. */
export function requestDiscard(state: DiscardState, action: DiscardAction): DiscardOutcome {
  if (!state.editing) return { pending: null, closeEditor: false, run: action === 'preview' ? null : action }
  if (state.dirty) return { pending: action, closeEditor: false, run: null }
  // A clean editor can leave without confirmation; a refresh keeps it open.
  if (action === 'refresh') return { pending: null, closeEditor: false, run: 'refresh' }
  return { pending: null, closeEditor: true, run: action }
}

/** The user confirmed: drop the draft, close the editor, then run the pending action. */
export function confirmDiscard(state: DiscardState): DiscardOutcome {
  if (state.pending === null) return idle
  return { pending: null, closeEditor: true, run: state.pending }
}

/** The user declined: nothing changes and no request is made. */
export function cancelDiscard(): DiscardOutcome {
  return idle
}
