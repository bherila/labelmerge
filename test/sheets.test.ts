import { expect, it } from 'vitest'

import { AVERY, SHEETS, describeSheet, findTemplates, isA4, isSheetNumber, labelsPerPage, sheetFor, sheetName } from '../src/lib/sheets'

it('maps each product to one bounded grid with room for gutters', () => {
  const products = AVERY.flatMap((item) => item.products)
  expect(new Set(products).size).toBe(products.length)
  expect(AVERY.slice(0, 5).flatMap((item) => item.products)).toHaveLength(112)
  const counts = { 5160: 30, 5161: 20, 5162: 14, 5163: 10, 5164: 6, 5167: 80, 5195: 60, 5126: 2, 5168: 4, 5266: 30, 5395: 8, 22806: 12, 5165: 1,
    L7160: 21, L7159: 24, L7161: 18, L7164: 12, L7162: 16, L7163: 14, L7177: 12, L7173: 10, L7651: 65, L7165: 8, L7166: 6, L7169: 4, L7168: 2,
    3655: 2, L7172: 18, L7171: 4, L7654: 40, 3475: 24, 3474: 24, 3427: 8, L7167: 1, 3478: 1 }
  expect(Object.fromEntries(AVERY.map(({ products, spec }) => [products[0], labelsPerPage(spec)]))).toEqual(counts)
  for (const { products, spec } of AVERY) {
    for (const id of products) expect(sheetFor(id)).toBe(spec)
    expect(spec.leftMargin).toBeGreaterThanOrEqual(0)
    expect(spec.topMargin).toBeGreaterThanOrEqual(0)
    expect(spec.hPitch).toBeGreaterThanOrEqual(spec.labelWidth)
    expect(spec.vPitch).toBeGreaterThanOrEqual(spec.labelHeight)
    const [width, height] = isA4(spec) ? [210 / 25.4, 297 / 25.4] : [8.5, 11]
    expect([spec.pageWidth, spec.pageHeight]).toEqual([width, height])
    expect(spec.leftMargin + (spec.columns - 1) * spec.hPitch + spec.labelWidth).toBeLessThanOrEqual(width)
    expect(spec.topMargin + (spec.rows - 1) * spec.vPitch + spec.labelHeight).toBeLessThanOrEqual(height)
  }
})

// First and last label's left and top, as published by Label Planet for the same grids. None of these numbers are used to define the sheets.
it.each([
  ['L7160', 7.25, 15.15, 139.25, 243.75], ['L7159', 7.25, 12.9, 139.25, 250.2], ['L7161', 7.25, 8.7, 139.25, 241.7],
  ['L7164', 7.25, 4.5, 139.25, 220.5], ['L7162', 4.65, 12.9, 106.25, 250.2], ['L7163', 4.65, 15.15, 106.25, 243.75],
  ['L7177', 4.65, 21.6, 106.25, 233.1], ['L7173', 4.65, 6, 106.25, 234], ['L7651', 4.75, 10.7, 167.15, 265.1],
  ['L7165', 4.65, 13.1, 106.25, 216.2], ['L7166', 4.65, 8.85, 106.25, 195.05], ['L7169', 4.65, 9.5, 106.25, 148.5],
  ['L7168', 5.2, 5, 5.2, 148.5], ['3655', 0, 0, 0, 148.5], ['L7172', 3.75, 13.5, 106.25, 253.5], ['L7171', 5, 28.5, 5, 208.5],
  ['L7654', 9.7, 21.5, 154.6, 250.1], ['3475', 0, 4.5, 140, 256.5], ['3474', 0, 0, 140, 259.84], ['3427', 0, 0, 105, 222.75],
  ['L7167', 5.2, 3.95, 5.2, 3.95], ['3478', 0, 0, 0, 0],
] as const)('puts the first and last %s label where the die cut is, in mm', (sheet, left, top, lastLeft, lastTop) => {
  const spec = sheetFor(sheet)
  const measured = [spec.leftMargin, spec.topMargin, spec.leftMargin + (spec.columns - 1) * spec.hPitch, spec.topMargin + (spec.rows - 1) * spec.vPitch]
  const expected = [left, top, lastLeft, lastTop]
  measured.forEach((inches, i) => expect(Math.abs(inches * 25.4 - expected[i]!), `${i}`).toBeLessThan(0.2))
})

it('says which stock is A4 in the units on the packet', () => {
  expect(describeSheet('L7160')).toBe('Avery L7160 (A4) — 63.5 × 38.1 mm (21 per page)')
  expect(describeSheet('L7167')).toContain('199.6 × 289.1 mm')
  expect(describeSheet('5160')).toBe('Avery 5160 — 2.625" × 1" (30 per page)')
  expect(sheetName('5160')).toBe('Avery 5160')
  for (const sheet of Object.keys(SHEETS)) expect(isSheetNumber(sheet)).toBe(true)
  expect(isSheetNumber('l7160')).toBe(false)
})

it('finds compatible numbers, purpose and dimensions in either order', () => {
  const ids = (term: string) => findTemplates(term).map((item) => item.sheet)
  expect(ids('Avery 8164')).toEqual(['8164'])
  expect(ids('return')).toEqual(['5167', '5195', 'L7651'])
  expect(ids('1¾″ × ½″')).toEqual(['5167'])
  expect(ids('2/3 x 1-3/4')).toEqual(['5195'])
  expect(ids('5 x 3.5')).toEqual(['5168'])
  expect(ids('2x4')).toEqual(['5163'])
  expect(ids('unsupported')).toEqual([])
})

it('finds A4 stock by number, paper and millimetres', () => {
  const ids = (term: string) => findTemplates(term).map((item) => item.sheet)
  for (const term of ['L7160', 'avery l7160', '7160', '63.5 x 38.1', '38.1 × 63.5 mm', '63,5 x 38,1', 'A4 63.5 x 38.1']) expect(ids(term), term).toEqual(['L7160'])
  expect(ids('A4')).toHaveLength(22)
  expect(findTemplates('a4 address').every(({ spec }) => isA4(spec))).toBe(true)
  expect(ids('return a4')).toEqual(['L7651'])
  // Sizes such as 38.1 × 21.2 mm do not crowd into a search in inches.
  expect(ids('4 x 2')).toEqual(['5163'])
  expect(ids('1 x 2')).toEqual(['5160'])
})
