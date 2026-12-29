import { describe, expect, it } from 'vitest'
import { cancelDiscard, confirmDiscard, requestDiscard, type DiscardOutcome, type DiscardState } from '../src/client/discard-flow.ts'

const edited: DiscardState = { editing: true, dirty: true, pending: null }
const cleanEditor: DiscardState = { editing: true, dirty: false, pending: null }
const viewing: DiscardState = { editing: false, dirty: false, pending: null }

/** Mirrors the component: a pending outcome becomes state; a closing outcome unmounts the draft. */
function after(state: DiscardState, outcome: DiscardOutcome): DiscardState {
  return { editing: outcome.closeEditor ? false : state.editing, dirty: outcome.closeEditor ? false : state.dirty, pending: outcome.pending }
}

describe('requestDiscard', () => {
  it('asks before refreshing away unsaved edits and issues no request yet', () => {
    const outcome = requestDiscard(edited, 'refresh')
    expect(outcome).toEqual({ pending: 'refresh', closeEditor: false, run: null })
  })

  it('refreshes directly when there is nothing to lose', () => {
    expect(requestDiscard(viewing, 'refresh')).toEqual({ pending: null, closeEditor: false, run: 'refresh' })
    expect(requestDiscard(cleanEditor, 'refresh')).toEqual({ pending: null, closeEditor: false, run: 'refresh' })
  })

  it('asks before switching records or leaving the editor with unsaved edits', () => {
    expect(requestDiscard(edited, 'select').pending).toBe('select')
    expect(requestDiscard(edited, 'preview').pending).toBe('preview')
  })

  it('closes a clean editor when switching records or returning to preview', () => {
    expect(requestDiscard(cleanEditor, 'select')).toEqual({ pending: null, closeEditor: true, run: 'select' })
    expect(requestDiscard(cleanEditor, 'preview')).toEqual({ pending: null, closeEditor: true, run: 'preview' })
  })
})

describe('confirmDiscard / cancelDiscard', () => {
  it('edit -> refresh -> confirm closes the editor and then refreshes', () => {
    const asked = requestDiscard(edited, 'refresh')
    const waiting = after(edited, asked)
    expect(waiting).toEqual({ editing: true, dirty: true, pending: 'refresh' })

    const confirmation = confirmDiscard(waiting)
    expect(confirmation).toEqual({ pending: null, closeEditor: true, run: 'refresh' })
    expect(after(waiting, confirmation)).toEqual({ editing: false, dirty: false, pending: null })
  })

  it('edit -> refresh -> cancel keeps the editor and the draft, with no request', () => {
    const waiting = after(edited, requestDiscard(edited, 'refresh'))
    const outcome = cancelDiscard()
    expect(outcome).toEqual({ pending: null, closeEditor: false, run: null })
    expect(after(waiting, outcome)).toEqual({ editing: true, dirty: true, pending: null })
  })

  it('confirming a record switch closes the editor and runs the switch', () => {
    const waiting = after(edited, requestDiscard(edited, 'select'))
    expect(confirmDiscard(waiting)).toEqual({ pending: null, closeEditor: true, run: 'select' })
  })

  it('confirming with nothing pending is a no-op', () => {
    expect(confirmDiscard(edited)).toEqual({ pending: null, closeEditor: false, run: null })
  })
})
