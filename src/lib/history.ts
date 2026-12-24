/** Undo and redo. Changes sharing a `group` (one drag, one stretch of typing) undo together. */
export interface History<T> {
  past: T[]
  present: T
  future: T[]
  group: string | null
}

export type HistoryEvent<T> =
  | { type: 'change', change: (present: T) => T, group?: string }
  /** The next change starts a new undo step, even in the same group. */
  | { type: 'settle' }
  | { type: 'undo' }
  | { type: 'redo' }

const MAX_STEPS = 100

export function newHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], group: null }
}

export function historyReducer<T>(state: History<T>, event: HistoryEvent<T>): History<T> {
  switch (event.type) {
    case 'change': {
      const present = event.change(state.present)
      if (present === state.present) {
        return state
      }
      const group = event.group ?? null
      const past = group !== null && group === state.group ? state.past : [...state.past, state.present].slice(-MAX_STEPS)

      return { past, present, future: [], group }
    }
    case 'settle':
      return state.group === null ? state : { ...state, group: null }
    case 'undo': {
      const previous = state.past.at(-1)

      return previous === undefined ? state : { past: state.past.slice(0, -1), present: previous, future: [state.present, ...state.future], group: null }
    }
    case 'redo': {
      const [next, ...future] = state.future

      return next === undefined ? state : { past: [...state.past, state.present], present: next, future, group: null }
    }
  }
}
