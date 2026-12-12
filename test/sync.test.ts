import { describe, expect, it } from 'vitest'

import type { ListDetail } from '../src/lib/api'
import { type SyncState, initialSync, syncReducer, view } from '../src/lib/sync'

const at = '2026-12-11T00:00:00.000Z'
const list = (version: number, entries: [string, string, number][]): ListDetail => ({
  id: 'l', name: 'List', role: 'editor', ownerSubject: '1', version, createdAt: at, updatedAt: at, updatedBy: '1', people: {},
  settings: { sheet: '48163', fontSize: 11, verticalAlign: 'top', boldFirstLine: false, horizontalMargin: 0, verticalMargin: 0 },
  entries: entries.map(([id, line, rev]) => ({ id, lines: [line], include: true, rev, updatedBy: '1', updatedAt: at })),
})
const reduce = syncReducer('me')
const run = (state: SyncState, ...events: Parameters<typeof reduce>[1][]) => events.reduce(reduce, state)

describe('list editor sync', () => {
  const loaded = run(initialSync, { type: 'loaded', list: list(1, [['entry-aa', 'Jane', 1], ['entry-bb', 'John', 1]]) })

  it('shows queued changes on top of the confirmed list, built on each other', () => {
    const state = run(loaded,
      { type: 'change', ops: [{ op: 'update', id: 'entry-aa', rev: 1, lines: ['Jane A'] }] },
      { type: 'change', ops: [{ op: 'update', id: 'entry-aa', rev: 2, lines: ['Jane B'] }] })
    expect(state.queue).toHaveLength(2)
    expect(view(state, 'me')?.entries[0]).toMatchObject({ lines: ['Jane B'], rev: 3 })
  })

  it('does not send a change built on an older revision, and says so', () => {
    // Editing began at rev 1; a reload brought someone else's rev 2 meanwhile.
    const reloaded = run(initialSync, { type: 'loaded', list: list(2, [['entry-aa', 'Theirs', 2]]) })
    const state = run(reloaded, { type: 'change', ops: [{ op: 'update', id: 'entry-aa', rev: 1, lines: ['Mine'] }] })
    expect(state.queue).toEqual([])
    expect(state.notice).toMatch(/changed or removed this address while you were editing/)
    expect(view(state, 'me')?.entries[0]?.lines).toEqual(['Theirs'])
  })

  it('moves to the server version as each batch is confirmed', () => {
    const state = run(loaded,
      { type: 'change', ops: [{ op: 'rename', name: 'One' }] },
      { type: 'change', ops: [{ op: 'rename', name: 'Two' }] },
      { type: 'sending' },
      { type: 'sent', list: { ...list(2, [['entry-aa', 'Jane', 1]]), name: 'One' } })
    expect(state.queue).toHaveLength(1)
    expect(state.sending).toBe(false)
    expect(view(state, 'me')).toMatchObject({ version: 2, name: 'Two' })
  })

  it('drops every queued batch after a conflict, since later ones were built on the refused one', () => {
    const state = run(loaded,
      { type: 'change', ops: [{ op: 'update', id: 'entry-aa', rev: 1, lines: ['Mine'] }] },
      { type: 'change', ops: [{ op: 'update', id: 'entry-aa', rev: 2, lines: ['Mine again'] }] },
      { type: 'sending' },
      { type: 'conflict', list: list(2, [['entry-aa', 'Theirs', 2], ['entry-bb', 'John', 1]]), message: 'Changed.' })
    expect(state.queue).toEqual([])
    expect(view(state, 'me')?.entries[0]?.lines).toEqual(['Theirs'])
    expect(state.notice).toBe('Changed.')
  })

  it('keeps unsent changes across a failed send and a background reload', () => {
    const state = run(loaded,
      { type: 'change', ops: [{ op: 'rename', name: 'Kept' }] },
      { type: 'sending' },
      { type: 'failed', message: 'offline' },
      { type: 'loaded', list: list(9, []) })
    expect(state).toMatchObject({ failure: 'offline', queue: [[{ op: 'rename', name: 'Kept' }]] })
    expect(view(state, 'me')).toMatchObject({ version: 1, name: 'Kept' })
    expect(run(state, { type: 'retry' }).failure).toBeNull()
  })
})
