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
