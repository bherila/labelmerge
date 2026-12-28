import { expect, it } from 'vitest'

import { AVERY, findTemplates, labelsPerPage, sheetFor } from '../src/lib/sheets'

it('maps each product to one bounded grid with room for gutters', () => {
  const products = AVERY.flatMap((item) => item.products)
  expect(new Set(products).size).toBe(products.length)
  expect(AVERY.slice(0, 5).flatMap((item) => item.products)).toHaveLength(112)
  const counts = { 5160: 30, 5161: 20, 5162: 14, 5163: 10, 5164: 6, 5167: 80, 5195: 60, 5126: 2, 5168: 4, 5266: 30, 5395: 8, 22806: 12, 5165: 1 }
  expect(Object.fromEntries(AVERY.map(({ products, spec }) => [products[0], labelsPerPage(spec)]))).toEqual(counts)
  for (const { products, spec } of AVERY) {
    for (const id of products) expect(sheetFor(id)).toBe(spec)
    expect(spec.leftMargin).toBeGreaterThanOrEqual(0)
    expect(spec.topMargin).toBeGreaterThanOrEqual(0)
    expect(spec.hPitch).toBeGreaterThanOrEqual(spec.labelWidth)
    expect(spec.vPitch).toBeGreaterThanOrEqual(spec.labelHeight)
    expect(spec.leftMargin + (spec.columns - 1) * spec.hPitch + spec.labelWidth).toBeLessThanOrEqual(8.5)
    expect(spec.topMargin + (spec.rows - 1) * spec.vPitch + spec.labelHeight).toBeLessThanOrEqual(11)
  }
})

it('finds compatible numbers, purpose and dimensions in either order', () => {
  const ids = (term: string) => findTemplates(term).map((item) => item.sheet)
  expect(ids('Avery 8164')).toEqual(['8164'])
  expect(ids('return')).toEqual(['5167', '5195'])
  expect(ids('1¾″ × ½″')).toEqual(['5167'])
  expect(ids('2/3 x 1-3/4')).toEqual(['5195'])
  expect(ids('5 x 3.5')).toEqual(['5168'])
  expect(ids('2x4')).toEqual(['5163'])
  expect(ids('unsupported')).toEqual([])
})
