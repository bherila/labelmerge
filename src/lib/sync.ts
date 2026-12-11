import type { ListDetail } from './api'
import { type Op, applyOps } from './entries'

/**
 * The list editor's state: the last version the server confirmed, plus changes made here that
 * are not confirmed yet. Batches go to the server one at a time, in order; what the editor shows
 * is the confirmed list with the queued batches applied on top.
 */
export interface SyncState {
  confirmed: ListDetail | null
  queue: Op[][]
  sending: boolean
  /** Set when a send failed for a reason other than a conflict; the queue is kept for a retry. */
  failure: string | null
  /** Shown once after the server refused a change because someone else changed the same thing. */
  notice: string | null
}

export type SyncEvent =
  | { type: 'loaded', list: ListDetail }
  | { type: 'change', ops: Op[] }
  | { type: 'sending' }
  | { type: 'sent', list: ListDetail }
  | { type: 'conflict', list: ListDetail, message: string }
  | { type: 'failed', message: string }
  | { type: 'retry' }
  | { type: 'dismiss' }

export const initialSync: SyncState = { confirmed: null, queue: [], sending: false, failure: null, notice: null }

export function view(state: SyncState, actor: string): ListDetail | null {
  const { confirmed } = state
  if (!confirmed) {
    return null
  }
  const result = applyOps(confirmed, state.queue.flat(), actor, new Date().toISOString())

  return result.ok ? { ...confirmed, ...result.document } : confirmed
}

export function syncReducer(actor: string) {
  return (state: SyncState, event: SyncEvent): SyncState => {
    switch (event.type) {
      case 'loaded':
        // A reload (say, when the tab regains focus) never discards changes still waiting to go.
        return state.queue.length > 0 || state.sending ? state : { ...state, confirmed: event.list, failure: null }
      case 'change': {
        const current = view(state, actor)
        if (!current) {
          return state
        }
        // A change that no longer applies to what is on screen (the address was changed or removed
        // by someone else since editing began) is not sent, and the person is told why.
        const result = applyOps(current, event.ops, actor, new Date().toISOString())
        if (!result.ok) {
          return { ...state, notice: result.conflict.reason === 'too_many'
            ? 'A list can have at most 1,000 addresses.'
            : 'Someone changed or removed this address while you were editing it, so your change was not saved. The list shows their version.' }
        }
        return { ...state, queue: [...state.queue, event.ops], notice: null }
      }
      case 'sending':
        return { ...state, sending: true }
      case 'sent':
        return { ...state, confirmed: event.list, queue: state.queue.slice(1), sending: false, failure: null }
      case 'conflict':
        // Later batches were built on top of the refused one, so they are dropped with it rather
        // than replayed onto someone else's edit.
        return { confirmed: event.list, queue: [], sending: false, failure: null, notice: event.message }
      case 'failed':
        return { ...state, sending: false, failure: event.message }
      case 'retry':
        return { ...state, failure: null }
      case 'dismiss':
        return { ...state, notice: null }
    }
  }
}
