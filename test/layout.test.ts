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
    expect(placed.lines[0]!.roomPoints).toBeCloseTo((2.625 - 2 * 0.58) * 72)
    expect(buildJob('a\nb\nc\nd', { ...settings, parserMode: 'blocks', verticalMargin: 0.35 }).error).toMatch(/vertical margin/)
  })

  it('leaves rectangular labels exactly where they were', () => {
    const placed = placeLabel(['Jordan Example', 'x'.repeat(60)], 29, { ...job, settings: { ...job.settings, boldFirstLine: true } }, measure)
    expect(placed).toMatchObject({ width: 2.625, height: 1, lineHeight: 0.13125 })
    expect(placed.lines).toEqual([
      { text: 'Jordan Example', bold: true, size: 7, left: 5.7675, top: 9.58, roomPoints: expect.closeTo(177.48) },
      { text: 'x'.repeat(60), bold: false, size: expect.closeTo(5.916), left: 5.7675, top: 9.71125, roomPoints: expect.closeTo(177.48) },
    ])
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

describe('round labels', () => {
  const lines = ['Jordan Example', '120 Market Street', 'Apartment 4', 'Springfield, IL 62701', 'United States', 'Attention: mail room', 'Seven', 'Eight']
  const settings = { ...DEFAULT_SETTINGS, boldFirstLine: true, fontSize: 14 }
  // Diameter, and the centre of the last label from the page's top left, in inches.
  const cases = [['6450', 1, 7.5, 10], ['5293', 1.625, 7.25, 9.6458], ['22807', 2, 6.875, 9.375], ['94513', 3, 6.375, 8.875], ['L3415', 40 / 25.4, 174 / 25.4, 263.5 / 25.4]] as const

  it('keeps every corner of the text inside the padded circle for one to eight lines', () => {
    for (const [sheet, diameter, centreX, centreY] of cases) {
      for (let count = 1; count <= (diameter > 1 ? 8 : 5); count++) {
        const text = lines.slice(0, count)
        const job = buildJob(text.join('\n'), { ...settings, sheet, parserMode: 'blocks' })
        expect(job.error).toBeNull()
        const placed = placeLabel(text, job.spec.rows * job.spec.columns - 1, job, measure)
        for (const line of placed.lines) {
          const width = measure(line.text, line.size, line.bold) / 72
          expect(line.size).toBeGreaterThanOrEqual(4)
          expect(line.left + width / 2).toBeCloseTo(centreX, 3)
          for (const x of [line.left, line.left + width]) {
            for (const y of [line.top, line.top + placed.lineHeight]) {
              expect(Math.hypot(x - centreX, y - centreY), `${sheet} ${count} ${line.text}`).toBeLessThanOrEqual(diameter / 2 - 0.08 + 1e-3)
            }
          }
        }
        expect((placed.lines[0]!.top + placed.lines.at(-1)!.top + placed.lineHeight) / 2).toBeCloseTo(centreY, 3)
      }
    }
  })

  it('uses the width at each line and does not shrink text that already fits', () => {
    const job = buildJob('x', { ...settings, sheet: '22807' })
    const [first, second, third] = placeLabel(['x', 'x', 'x'], 0, job, measure).lines
    expect(first!.size).toBe(14)
    expect(first!.roomPoints).toBeCloseTo(2 * Math.sqrt(0.92 ** 2 - 0.39375 ** 2) * 72)
    expect(second!.roomPoints).toBeGreaterThan(first!.roomPoints)
    expect(third!.roomPoints).toBeCloseTo(first!.roomPoints)
  })

  it('takes extra margins off the chord and the height, and says when nothing fits', () => {
    const job = (patch: object, count = 1) => buildJob(lines.slice(0, count).join('\n'), { ...settings, sheet: '6450', parserMode: 'blocks', ...patch })
    const room = (patch: object) => placeLabel(['x'], 0, { ...job({}), settings: { ...settings, sheet: '6450', ...patch } }, measure).lines[0]!.roomPoints
    expect(room({}) - room({ horizontalMargin: 0.1 })).toBeCloseTo(14.4)
    expect(placeLabel(['x', 'x', 'x'], 0, { ...job({}), settings: { ...settings, verticalMargin: 0.2 } }, measure).lineHeight * 3).toBeLessThanOrEqual(0.44)
    expect(job({ horizontalMargin: 0.5 }).error).toMatch(/horizontal margin/)
    expect(job({ verticalMargin: 0.35 }, 3).error).toMatch(/too tall/)
    expect(job({ horizontalMargin: 0.3 }, 8).error).toMatch(/too tall/)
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
