import { describe, expect, it } from 'vitest'

import { DEFAULT_SETTINGS, MAX_LABELS, type Measure, buildJob, normalizeSettings, pagesOf, placeLabel } from '../src/lib/layout'

const measure: Measure = (text, size) => text.length * size * 0.5

describe('normalizeSettings', () => {
  it('falls back per field and clamps numbers', () => {
    expect(normalizeSettings({ sheet: 'nope', fontSize: 99, skip: 40, copies: -3, parserMode: 'x', verticalAlign: 'center', boldFirstLine: 'yes' })).toEqual({
      ...DEFAULT_SETTINGS, fontSize: 14, skip: 9, copies: 1, verticalAlign: 'center',
    })
  })

  it('limits skip to one less than the labels on the chosen sheet', () => {
    expect(normalizeSettings({ sheet: '5160', skip: 100 }).skip).toBe(29)
  })
})

describe('thermal labels', () => {
  it('allows larger text than a sheet label, and never skips', () => {
    expect(normalizeSettings({ sheet: 'thermal-4x6', fontSize: 99, skip: 5 })).toMatchObject({ sheet: 'thermal-4x6', fontSize: 72, skip: 0 })
    expect(buildJob('A\nB\nC', { ...DEFAULT_SETTINGS, sheet: 'thermal-4x6', copies: 2 })).toMatchObject({ labelCount: 4, pageCount: 4 })
  })
})

describe('buildJob', () => {
  it('repeats only the first label and leaves skipped slots empty', () => {
    const job = buildJob('A\n\nB\n\nC', { ...DEFAULT_SETTINGS, copies: 3, skip: 2 })
    expect(job.slots).toEqual([null, null, ['A'], ['A'], ['A'], ['B'], ['C']])
    expect(job.labelCount).toBe(5)
    expect(job.pageCount).toBe(1)
  })

  it('pages by the sheet size', () => {
    const job = buildJob(Array.from({ length: 25 }, (_, i) => `Person ${i}`).join('\n'), { ...DEFAULT_SETTINGS, sheet: '5163' })
    expect(pagesOf(job).map((page) => page.length)).toEqual([10, 10, 5])
  })

  it('refuses a label with too many lines and a job over the label limit', () => {
    expect(buildJob(Array.from({ length: 13 }, () => 'x').join('\n'), { ...DEFAULT_SETTINGS, parserMode: 'blocks' }).error).toMatch(/at most 12/)
    expect(buildJob('A', { ...DEFAULT_SETTINGS, copies: MAX_LABELS + 1 }).error).toBeNull()
    expect(buildJob('A\nB', { ...DEFAULT_SETTINGS, copies: MAX_LABELS }).error).toMatch(/limit/)
  })
})

describe('placeLabel', () => {
  const job = buildJob('x', { ...DEFAULT_SETTINGS, sheet: '5160' })

  it('insets each label independently without moving the sheet grid', () => {
    for (const slot of [0, 4, 30]) {
      const original = placeLabel(['a'], slot, job, measure)
      for (const [horizontalMargin, verticalMargin] of [[0.125, 0], [0, 0.1], [0.125, 0.1]] as const) {
        const settings = { ...job.settings, horizontalMargin, verticalMargin }
        const placed = placeLabel(['a'], slot, { ...job, settings }, measure)
        expect(placed).toMatchObject({ left: original.left, top: original.top, width: original.width, height: original.height })
        expect(placed.lines[0]!.left).toBeCloseTo(original.lines[0]!.left + horizontalMargin)
        expect(placed.lines[0]!.top).toBeCloseTo(original.lines[0]!.top + verticalMargin)
      }
    }
  })

  it('fits text between both margins and keeps centred blocks centred', () => {
    const settings = { ...job.settings, horizontalMargin: 0.5, verticalMargin: 0.2, verticalAlign: 'center' as const }
    const placed = placeLabel(['x'.repeat(22), 'b', 'c', 'd'], 0, { ...job, settings }, measure)
    expect(placed.lines[0]!.size).toBeLessThan(7)
    expect(placed.lineHeight * 4).toBeLessThanOrEqual(0.44)
    expect(placed.lines[0]!.top + placed.lineHeight * 2).toBeCloseTo(placed.top + 0.5)
    expect(placed.innerWidthPoints).toBeCloseTo((2.625 - 2 * 0.58) * 72)
    expect(buildJob('a\nb\nc\nd', { ...settings, parserMode: 'blocks', verticalMargin: 0.35 }).error).toMatch(/vertical margin/)
  })

  it('places the slot by column and row, wrapping rows onto the next page', () => {
    expect(placeLabel(['a'], 4, job, measure)).toMatchObject({ left: 0.1875 + 2.75, top: 0.5 + 1 })
    expect(placeLabel(['a'], 30, job, measure)).toMatchObject({ left: 0.1875, top: 0.5 })
  })

  it('shrinks the font to fit, then shrinks only a line that still overflows', () => {
    const fits = placeLabel(['short'], 0, job, measure)
    expect(fits.lines[0]?.size).toBe(11)
    const long = placeLabel(['short', 'x'.repeat(200)], 0, job, measure)
    expect(long.lines[0]?.size).toBe(7)
    expect(long.lines[1]?.size).toBeLessThan(7)
    expect(long.lines[1]?.size).toBeGreaterThanOrEqual(4)
  })

  it('centres the block vertically when asked', () => {
    const top = placeLabel(['a'], 0, job, measure)
    const centred = placeLabel(['a'], 0, { ...job, settings: { ...job.settings, verticalAlign: 'center' } }, measure)
    expect(centred.lines[0]!.top).toBeGreaterThan(top.lines[0]!.top)
  })
})

describe('Letter grids', () => {
  it('includes the centre gutter and keeps fractional row pitch through the last label', () => {
    for (const sheet of ['5161', '5162', '5163', '5164', '48163']) {
      const job = buildJob('Example', { ...DEFAULT_SETTINGS, sheet })
      const first = placeLabel(['Example'], 0, job, measure)
      const last = placeLabel(['Example'], 2 * job.spec.rows - 1, job, measure)
      expect(first.left).toBeCloseTo(0.15625, 6)
      expect(last.left).toBeCloseTo(4.34375, 6)
      expect(last.top + last.height).toBeCloseTo(sheet === '5162' ? 11 - 5 / 6 : 10.5, 6)
    }
  })

  it('fits four lines on a half-inch label and rejects impossible margins or line counts', () => {
    const settings = { ...DEFAULT_SETTINGS, sheet: '5167', skip: 79, copies: 2 }
    const lines = ['One', 'Two', 'Three', 'Four']
    const job = buildJob(lines.join('\n'), { ...settings, parserMode: 'blocks' })
    expect(job.pageCount).toBe(2)
    const placed = placeLabel(lines, 79, job, measure)
    expect(placed.lines[3]!.top + placed.lineHeight).toBeLessThanOrEqual(10.5)
    expect(buildJob('A', { ...settings, horizontalMargin: 1 }).error).toMatch(/horizontal/)
    expect(buildJob('A\nB\nC\nD\nE', { ...settings, parserMode: 'blocks' }).error).toMatch(/too tall/)
  })
})
