import { describe, expect, it, vi } from 'vitest'

import { type ListDocument, type Op, MAX_ENTRIES, applyOps, cleanLines, parseOps, printableLabels } from '../src/lib/entries'
import { DEFAULT_SETTINGS } from '../src/lib/layout'

const at = '2026-12-11T00:00:00.000Z'
const entry = (id: string, rev = 1, lines = [id]) => ({ id, lines, include: true, rev, updatedBy: 'a', updatedAt: at })
const doc = (...ids: string[]): ListDocument => ({
  name: 'List',
  settings: { sheet: DEFAULT_SETTINGS.sheet, fontSize: 11, verticalAlign: 'top', boldFirstLine: false, horizontalMargin: 0, verticalMargin: 0 },
  entries: ids.map((id) => entry(id)),
})

describe('applyOps', () => {
  it('adds after an anchor, at the start, and at the end when the anchor is gone', () => {
    const result = applyOps(doc('entry-aa', 'entry-bb'), [
      { op: 'add', id: 'entry-cc', after: 'entry-aa', lines: ['C'] },
      { op: 'add', id: 'entry-dd', after: null, lines: ['D'] },
      { op: 'add', id: 'entry-ee', after: 'entry-zz', lines: ['E'] },
    ], 'b', at)
    expect(result.ok && result.document.entries.map((e) => e.id)).toEqual(['entry-dd', 'entry-aa', 'entry-cc', 'entry-bb', 'entry-ee'])
  })

  it('updates only from the revision the editor saw, and bumps it', () => {
    const ok = applyOps(doc('entry-aa'), [{ op: 'update', id: 'entry-aa', rev: 1, lines: ['New'], include: false }], 'b', at)
    expect(ok.ok && ok.document.entries[0]).toMatchObject({ lines: ['New'], include: false, rev: 2, updatedBy: 'b' })
    expect(applyOps(doc('entry-aa'), [{ op: 'update', id: 'entry-aa', rev: 2, lines: ['X'] }], 'b', at)).toEqual({ ok: false, conflict: { entryId: 'entry-aa', reason: 'changed' } })
    expect(applyOps(doc(), [{ op: 'update', id: 'entry-aa', rev: 1, lines: ['X'] }], 'b', at)).toEqual({ ok: false, conflict: { entryId: 'entry-aa', reason: 'missing' } })
  })

  it('treats removing an already removed entry as done, but not removing a changed one', () => {
    expect(applyOps(doc(), [{ op: 'remove', id: 'entry-aa', rev: 1 }], 'b', at).ok).toBe(true)
    const changed = { ...doc(), entries: [entry('entry-aa', 3)] }
    expect(applyOps(changed, [{ op: 'remove', id: 'entry-aa', rev: 1 }], 'b', at).ok).toBe(false)
  })

  it('applies all operations or none', () => {
    const original = doc('entry-aa')
    const result = applyOps(original, [{ op: 'rename', name: 'Renamed' }, { op: 'add', id: 'entry-aa', after: null, lines: ['dup'] }], 'b', at)
    expect(result.ok).toBe(false)
    expect(original.name).toBe('List')
  })

  it('moves entries and stops at the size limit', () => {
    const moved = applyOps(doc('entry-aa', 'entry-bb', 'entry-cc'), [{ op: 'move', id: 'entry-cc', after: null }], 'b', at)
    expect(moved.ok && moved.document.entries.map((e) => e.id)).toEqual(['entry-cc', 'entry-aa', 'entry-bb'])
    const full = { ...doc(), entries: Array.from({ length: MAX_ENTRIES }, (_, i) => entry(`entry-${String(i).padStart(4, '0')}`)) }
    expect(applyOps(full, [{ op: 'add', id: 'entry-new1', after: null, lines: ['x'] }], 'b', at)).toEqual({ ok: false, conflict: { entryId: null, reason: 'too_many' } })
  })

  it('applies a full import and bulk untick without repeated array searches', () => {
    const ids = Array.from({ length: MAX_ENTRIES }, (_, i) => `entry-${i + 1000}`)
    const ops = [
      ...ids.map((id, i) => ({ op: 'add' as const, id, after: ids[i - 1] ?? null, lines: [id] })),
      ...ids.map((id) => ({ op: 'update' as const, id, rev: 1, include: false })),
    ]
    const scans = vi.spyOn(Array.prototype, 'findIndex')
    try {
      const result = applyOps(doc(), ops, 'b', at)
      const count = scans.mock.calls.length
      expect(result.ok && result.document.entries.map((e) => e.id)).toEqual(ids)
      expect(result.ok && result.document.entries.every((e) => e.rev === 2 && !e.include)).toBe(true)
      expect(count).toBeLessThan(5)
    } finally {
      scans.mockRestore()
    }
  })

  it('preserves anchors and revisions across moves, removal, reuse and a late conflict', () => {
    const original = doc('entry-aa', 'entry-bb', 'entry-cc')
    const ops = [
      { op: 'move', id: 'entry-aa', after: 'entry-cc' },
      { op: 'remove', id: 'entry-cc', rev: 1 },
      { op: 'move', id: 'entry-bb', after: 'entry-cc' },
      { op: 'add', id: 'entry-cc', after: 'entry-aa', lines: ['New'] },
      { op: 'move', id: 'entry-bb', after: 'entry-bb' },
      { op: 'update', id: 'entry-cc', rev: 1, include: false },
    ] satisfies Op[]
    const result = applyOps(original, ops, 'b', at)
    expect(result.ok && result.document.entries.map((e) => e.id)).toEqual(['entry-bb', 'entry-aa', 'entry-cc'])
    expect(result.ok && result.document.entries[2]).toMatchObject({ lines: ['New'], rev: 2, include: false })
    expect(applyOps(original, [...ops, { op: 'remove', id: 'entry-cc', rev: 1 }], 'b', at)).toEqual({
      ok: false, conflict: { entryId: 'entry-cc', reason: 'changed' },
    })
    expect(original).toEqual(doc('entry-aa', 'entry-bb', 'entry-cc'))
  })

  it('prints only ticked entries, in order', () => {
    const list = { ...doc('entry-aa', 'entry-bb'), entries: [entry('entry-aa'), { ...entry('entry-bb'), include: false }] }
    expect(printableLabels(list.entries)).toEqual([['entry-aa']])
  })
})

describe('parseOps', () => {
  it('cleans values and rejects anything malformed', () => {
    expect(parseOps([{ op: 'rename', name: '  Holiday   cards ' }])).toEqual([{ op: 'rename', name: 'Holiday cards' }])
    expect(parseOps([{ op: 'settings', settings: { fontSize: 99, skip: 3 } }])).toEqual([{ op: 'settings', settings: { sheet: '48163', fontSize: 14, verticalAlign: 'top', boldFirstLine: false, horizontalMargin: 0, verticalMargin: 0 } }])
    for (const bad of [[], 'x', [{ op: 'drop' }], [{ op: 'add', id: 'short', after: null, lines: ['x'] }], [{ op: 'update', id: 'entry-aa', rev: 0, lines: ['x'] }],
      [{ op: 'update', id: 'entry-aa', rev: 1 }], [{ op: 'add', id: 'entry-aa', after: null, lines: Array(13).fill('x') }], [{ op: 'rename', name: '' }]]) {
      expect(parseOps(bad)).toBeNull()
    }
  })

  it('keeps inner blank lines but not trailing ones or control characters', () => {
    expect(cleanLines([' Jane ', '', 'A\u0007B', '', ' '])).toEqual(['Jane', '', 'A B'])
    expect(cleanLines(['', ' '])).toBeNull()
    expect(cleanLines(['x'.repeat(201)])).toBeNull()
  })
})
