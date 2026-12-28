import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { readProfiles, stockKey } from '../src/lib/calibration'
import { DEFAULT_SETTINGS, buildJob } from '../src/lib/layout'
import { calibrationPdf, imagePdf, labelsPdf } from '../src/lib/pdf'
import { SHEETS } from '../src/lib/sheets'
import { calibrationZpl } from '../src/lib/zpl'

async function contents(bytes: Uint8Array) {
  return (await PDFDocument.load(bytes)).getPages().map((page) => {
    const streams = page.node.Contents() as PDFArray
    return new TextDecoder().decode(decodePDFRawStream(streams.lookup(0, PDFRawStream)).decode())
  })
}

describe('printer profiles', () => {
  it('isolates stock and density, and ignores malformed corrections', () => {
    expect(new Set([
      stockKey({ sheet: '5160' }), stockKey({ sheet: '8160' }),
      stockKey({ width: 4, height: 6, density: 8 }), stockKey({ width: 6, height: 4, density: 8 }),
      stockKey({ width: 4, height: 6, density: 12 }),
    ]).size).toBe(5)
    const valid = { name: 'Test', x: -5, y: 5 }
    expect(readProfiles({ active: 'Test', printers: [valid] }).active).toBe('Test')
    for (const x of [5.1, -5.1, '2', null, NaN, 0.05, Infinity]) {
      expect(readProfiles({ active: 'Test', printers: [{ ...valid, x }] }).active).toBe('')
    }
    expect(readProfiles({ active: 'Test', printers: [valid, valid] }).active).toBe('')
  })

  it('moves all PDF pages and the Avery target without moving the proof or changing the layout', async () => {
    const offset = { x: 2.5, y: -1 }
    const sheet = buildJob('One\n\nTwo', { ...DEFAULT_SETTINGS, sheet: '5160', skip: 29 })
    const native = buildJob('One\n\nTwo', { ...DEFAULT_SETTINGS, sheet: 'thermal-4x6' })
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    const pages = [
      ...await contents(await calibrationPdf('5160', SHEETS['5160']!, offset)),
      ...await contents((await labelsPdf(sheet, undefined, false, offset)).bytes),
      ...await contents((await labelsPdf(native, undefined, false, offset)).bytes),
      ...await contents(await imagePdf([png, png], 4, 6, false, offset)),
    ]
    expect(pages).toHaveLength(7)
    for (const page of pages) {
      const matrix = page.split('\n')[0]!.split(' ')
      expect(matrix.slice(0, 4)).toEqual(['1', '0', '0', '1'])
      expect(Number(matrix[4])).toBeCloseTo(7.086614, 5)
      expect(Number(matrix[5])).toBeCloseTo(2.834646, 5)
      expect(matrix[6]).toBe('cm')
    }
    expect(await contents((await labelsPdf(native, undefined, true, offset)).bytes))
      .toEqual(await contents((await labelsPdf(native, undefined, true)).bytes))
    expect(await contents(await imagePdf([png], 4, 6, true, offset))).toEqual(await contents(await imagePdf([png], 4, 6, true)))
  })

  it('centres a single test cross at the selected density, even on small stock', () => {
    expect(calibrationZpl(4, 6, 8)).toContain('^FO44,608^GB724,2,2^FS\n^FO405,44^GB2,1131,2^FS')
    for (const density of [8, 12, 24] as const) {
      const size = Math.floor(12.7 * density)
      const result = calibrationZpl(0.5, 0.5, density, { x: -5, y: 5 })
      const boxes = [...result.matchAll(/\^FO(\d+),(\d+)\^GB(\d+),(\d+)/g)]
      expect(boxes).toHaveLength(2)
      for (const box of boxes) {
        expect(Number(box[1]) + Number(box[3])).toBeLessThanOrEqual(size)
        expect(Number(box[2]) + Number(box[4])).toBeLessThanOrEqual(size)
      }
    }
  })
})
