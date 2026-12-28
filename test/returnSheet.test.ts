import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { expect, it } from 'vitest'

import { blankDesign, onSheet, parseDesign } from '../src/lib/design'
import { calibrationPdf, repeatPdf } from '../src/lib/pdf'
import { parseSheet, returnSpec, sheetKey } from '../src/lib/returnSheet'
import { designZpl } from '../src/lib/zpl'

const stock = { pageWidth: 6, pageHeight: 4, labelWidth: 2.5, labelHeight: 1, leftMargin: 0.25, topMargin: 0.25, columns: 2, rows: 3, gapX: 0.5, gapY: 0.25 }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

it('persists only matching sheet geometry and keeps artwork on stock changes', () => {
  const design = onSheet(blankDesign(), stock)
  expect(parseDesign({ ...design, returnSheet: { ...stock, extra: 1 } })).toEqual(design)
  expect(parseDesign({ ...design, width: 3 })).toBeNull()
  expect(parseDesign({ ...design, landscape: true })).toBeNull()
  for (const invalid of ['thermal-4x6', 'toString', 5160, {}, null, ...[
    { gapX: 0.8 }, { gapY: -1 }, { rows: 0 }, { columns: 1.5 }, { pageWidth: Infinity }, { labelWidth: 0.2 },
  ].map((patch) => ({ ...stock, ...patch }))]) expect(parseSheet(invalid)).toBeNull()
  expect(sheetKey(stock)).not.toBe(sheetKey({ ...stock, gapY: 0 }))
  const element = design.elements[0]!
  if (element.type !== 'text') throw new Error('Expected an address')
  element.text = 'Example\n12 Market St\nExample City'
  const next = onSheet(design, '5167')
  expect(parseDesign(next)).toEqual(next)
  const result = designZpl(next, 12, (s, size) => s.length * size * 0.5)
  expect(result.zpl).toContain('12 Market St')
  expect(result.problems).toEqual([])
  expect(result.bounds.get(element.id)!.h).toBeLessThanOrEqual(0.5)
})

it('places every copy on each calibrated custom page at actual size, including the last corner', async () => {
  for (const n of [0, 1.2, 101, Infinity]) await expect(repeatPdf(png, stock, n)).rejects.toThrow('count')
  const pdf = await PDFDocument.load(await repeatPdf(png, stock, 3, { x: 2.54, y: 0 }))
  expect(pdf.getPageCount()).toBe(3)
  for (const page of pdf.getPages()) {
    expect(page.getSize()).toEqual({ width: 432, height: 288 })
    const stream = (page.node.Contents() as PDFArray).lookup(0, PDFRawStream)
    const commands = new TextDecoder().decode(decodePDFRawStream(stream).decode())
    expect(Number(commands.split(' ')[4])).toBeCloseTo(7.2)
    expect(commands.match(/ Do/g)).toHaveLength(6)
    expect(commands).toContain('18 198 cm')
    expect(commands).toContain('234 18 cm')
    expect(commands).toContain('180 0 0 72 0 0 cm')
  }
  const target = await PDFDocument.load(await calibrationPdf(sheetKey(stock), returnSpec(stock)))
  expect(target.getPage(0).getSize()).toEqual(pdf.getPage(0).getSize())
})

it('leaves the used labels of the first sheet empty and fills every later sheet', async () => {
  const placed = async (...args: Parameters<typeof repeatPdf>) => (await PDFDocument.load(await repeatPdf(...args))).getPages().map((page) => {
    const commands = new TextDecoder().decode(decodePDFRawStream((page.node.Contents() as PDFArray).lookup(0, PDFRawStream)).decode())
    return [...commands.matchAll(/^q\n1 0 0 1 (\S+) (\S+) cm$/gm)].map(([, x, y]) => [Number(x), Number(y)])
  })
  // Left to right, then down: two columns 3" apart, three rows 1.25" apart.
  const full = [[18, 198], [234, 198], [18, 108], [234, 108], [18, 18], [234, 18]]
  expect(await placed(png, stock, 2)).toEqual([full, full])
  expect(await placed(png, stock, 2, undefined, 0)).toEqual([full, full])
  expect(await placed(png, stock, 2, undefined, 3)).toEqual([[[234, 108], [18, 18], [234, 18]], full])
  expect(await placed(png, stock, 1, undefined, 5)).toEqual([[[234, 18]]])
  // A calibrated page is shifted as a whole, before any label is placed.
  expect(await placed(png, stock, 2, { x: 2.54, y: 0 }, 3)).toEqual([full.slice(3), full])
  const avery = await placed(png, '5167', 2, undefined, 79)
  expect(avery.map((page) => page.length)).toEqual([1, 80])
  expect(avery[0]![0]).toEqual(avery[1]![79])

  for (const skip of [-1, 6, 1.5, NaN, Infinity]) await expect(repeatPdf(png, stock, 2, undefined, skip)).rejects.toThrow('skip')
  await expect(repeatPdf(png, '5167', 1, undefined, 80)).rejects.toThrow('skip')
  await expect(repeatPdf(png, '5165', 1, undefined, 1)).rejects.toThrow('skip')
  expect((await placed(png, '5165', 1, undefined, 0))[0]).toHaveLength(1)
})
