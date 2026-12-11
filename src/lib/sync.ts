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
        // A change that does not apply to what is on screen (a double click on a removed row) is dropped.
        if (!current || !applyOps(current, event.ops, actor, new Date().toISOString()).ok) {
          return state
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
