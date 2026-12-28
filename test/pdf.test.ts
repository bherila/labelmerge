import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFPage, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'

import { DEFAULT_SETTINGS, buildJob } from '../src/lib/layout'
import { type LoadUnicodeFont, calibrationPdf, imagePdf, labelsPdf } from '../src/lib/pdf'
import { SHEETS, isA4 } from '../src/lib/sheets'

function commands(page: PDFPage): string {
  const contents = page.node.Contents() as PDFArray
  return contents.asArray().map((_, i) => new TextDecoder().decode(decodePDFRawStream(contents.lookup(i, PDFRawStream)).decode())).join('\n')
}

describe('labelsPdf', () => {
  it('reports a line that cannot fit inside the extra horizontal margin at the font floor', async () => {
    const job = buildJob('W'.repeat(20), { ...DEFAULT_SETTINGS, sheet: '5160', horizontalMargin: 1, skip: 2 })
    await expect(labelsPdf(job)).rejects.toThrow(/Label 1.*horizontal margin/)
  })

  it('makes one page per sheet of labels, or per thermal label, at the size of the stock', async () => {
    for (const sheet of Object.keys(SHEETS)) {
      const job = buildJob(Array.from({ length: 31 }, (_, i) => `Person ${i}\t${i} Main St`).join('\n'), { ...DEFAULT_SETTINGS, sheet, boldFirstLine: true })
      const { bytes } = await labelsPdf(job)
      const pdf = await PDFDocument.load(bytes)
      expect(pdf.getPageCount()).toBe(job.pageCount)
      expect(pdf.getPage(0).getSize()).toEqual({ width: job.spec.pageWidth * 72, height: job.spec.pageHeight * 72 })
      expect(job.spec.thermal || isA4(job.spec) || (job.spec.pageWidth === 8.5 && job.spec.pageHeight === 11)).toBe(true)
    }
  })

  it('makes a true A4 page with text in the last label, measured in mm', async () => {
    const job = buildJob('Example', { ...DEFAULT_SETTINGS, sheet: 'L7160', skip: 20 })
    const page = (await PDFDocument.load((await labelsPdf(job)).bytes)).getPage(0)
    expect(page.getWidth()).toBeCloseTo(595.2756, 3)
    expect(page.getHeight()).toBeCloseTo(841.8898, 3)
    const [, x, y] = /1 0 0 1 ([\d.]+) ([\d.]+) Tm/.exec(commands(page))!.map(Number)
    // The label starts 139.25 mm across and 243.75 mm down; text is inset by 0.08 in (2.03 mm).
    expect(x! * 25.4 / 72).toBeCloseTo(141.3, 1)
    const baseline = 297 - y! * 25.4 / 72
    expect(baseline).toBeGreaterThan(245.8)
    expect(baseline).toBeLessThan(250.9)
  })

  it('refuses text too wide for a round label', async () => {
    const job = buildJob('W'.repeat(60), { ...DEFAULT_SETTINGS, sheet: '6450' })
    await expect(labelsPdf(job)).rejects.toThrow(/Label 1 is too wide/)
  })

  it('replaces characters the standard font cannot show and reports the labels', async () => {
    const job = buildJob('José Müller\n\n山田太郎\n\nPlain', { ...DEFAULT_SETTINGS, skip: 3 })
    const result = await labelsPdf(job)
    expect(result.replacedLabels).toEqual([2])
    expect(new TextDecoder().decode(result.bytes.slice(0, 5))).toBe('%PDF-')
  })
})

const resolve = createRequire(import.meta.url).resolve
const loadNotoSans: LoadUnicodeFont = async (weight) => new Uint8Array(await readFile(resolve(
  weight === 'bold' ? '@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf' : '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf',
)))

async function fontsOnFirstPage(bytes: Uint8Array): Promise<string[]> {
  const pdf = await PDFDocument.load(bytes)
  const fonts = pdf.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict)

  const names = (fonts?.values() ?? []).map((ref) => pdf.context.lookup(ref, PDFDict).lookup(PDFName.of('BaseFont'), PDFName).decodeText())

  return [...new Set(names)].sort()
}

describe('labelsPdf with Unicode fonts', () => {
  it('keeps the standard fonts, without loading anything, when they cover every label', async () => {
    const load = vi.fn(loadNotoSans)
    const job = buildJob('José Müller\n“Accounts” — 5 €\n\nPlain', { ...DEFAULT_SETTINGS, boldFirstLine: true })
    const result = await labelsPdf(job, load)
    expect(load).not.toHaveBeenCalled()
    expect(result).toMatchObject({ embeddedFonts: false, replacedLabels: [] })
    expect(await fontsOnFirstPage(result.bytes)).toEqual(['Helvetica', 'Helvetica-Bold'])
  })

  it('embeds only regular Noto when bold is off and keeps replacement numbering after a skip', async () => {
    const job = buildJob('Łucja Example\n\n山田太郎', { ...DEFAULT_SETTINGS, skip: 2 })
    const result = await labelsPdf(job, loadNotoSans)
    expect(result.replacedLabels).toEqual([2])
    expect(result.bytes.length).toBeLessThan(400_000)
    expect(await fontsOnFirstPage(result.bytes)).toEqual([expect.stringMatching(/^NotoSans-Regular/)])
  })

  it('switches to the embedded fonts when a label needs them and still reports what they lack', async () => {
    const job = buildJob('Łukasz Wiśniewski\nul. Marszałkowska 12\n\nОльга Иванова\nМосква\n\n27 Lê Lợi, Hà Nội\n\n山田太郎\n\nPlain', { ...DEFAULT_SETTINGS, boldFirstLine: true })
    const result = await labelsPdf(job, loadNotoSans)
    expect(result.embeddedFonts).toBe(true)
    expect(result.replacedLabels).toEqual([4])
    const fonts = await fontsOnFirstPage(result.bytes)
    expect(fonts.map((name) => name.replace(/-\d+$/, ''))).toEqual(['NotoSans-Bold', 'NotoSans-Regular'])
    // Embedded whole: subsetting drops glyphs from this font.
    expect(result.bytes.length).toBeGreaterThan(500_000)
  })
})

describe('calibrationPdf', () => {
  it('is a single letter page', async () => {
    const pdf = await PDFDocument.load(await calibrationPdf('5160', SHEETS['5160']!))
    expect(pdf.getPageCount()).toBe(1)
    expect(commands(pdf.getPage(0))).not.toMatch(/ c$/m)
  })

  it('outlines and clips each round label, on the paper it is for', async () => {
    const page = (await PDFDocument.load(await calibrationPdf('L3415', SHEETS.L3415!))).getPage(0)
    expect(page.getSize().width).toBeCloseTo(595.2756, 3)
    const drawn = commands(page)
    expect(drawn.match(/^W$/gm)).toHaveLength(24)
    // Four curves to clip the grid lines and four for the outline.
    expect(drawn.match(/ c$/gm)).toHaveLength(24 * 8)
  })
})

describe('thermal proofs on US Letter', () => {
  it('refuses oversized image proofs before decoding or scaling the picture', async () => {
    for (const [w, h] of [[7.51, 10], [7.5, 10.01]] as const) {
      await expect(imagePdf([new Uint8Array()], w, h, true)).rejects.toThrow(/too large/)
    }
  })

  it('centres every label without resizing it or changing the normal export', async () => {
    const job = buildJob('Alpha\tOne\nBeta\tTwo', { ...DEFAULT_SETTINGS, sheet: 'thermal-4x6' })
    const proof = await PDFDocument.load((await labelsPdf(job, undefined, true)).bytes)
    expect(proof.getPageCount()).toBe(2)
    for (const page of proof.getPages()) {
      expect(page.getSize()).toEqual({ width: 612, height: 792 })
      expect(page.getTrimBox()).toEqual({ x: 162, y: 180, width: 288, height: 432 })
    }
    const native = await PDFDocument.load((await labelsPdf(job)).bytes)
    expect(native.getPage(0).getSize()).toEqual({ width: 288, height: 432 })
  })
})
