import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { DEFAULT_SETTINGS, buildJob } from '../src/lib/layout'
import { calibrationPdf, labelsPdf } from '../src/lib/pdf'
import { SHEETS } from '../src/lib/sheets'

describe('labelsPdf', () => {
  it('makes one letter page per sheet of labels on every supported sheet', async () => {
    for (const sheet of Object.keys(SHEETS)) {
      const job = buildJob(Array.from({ length: 31 }, (_, i) => `Person ${i}\t${i} Main St`).join('\n'), { ...DEFAULT_SETTINGS, sheet, boldFirstLine: true })
      const { bytes } = await labelsPdf(job)
      const pdf = await PDFDocument.load(bytes)
      expect(pdf.getPageCount()).toBe(job.pageCount)
      expect(pdf.getPage(0).getSize()).toEqual({ width: 612, height: 792 })
    }
  })

  it('replaces characters the standard font cannot show and reports the labels', async () => {
    const job = buildJob('José Müller\n\n山田太郎\n\nPlain', { ...DEFAULT_SETTINGS, skip: 3 })
    const result = await labelsPdf(job)
    expect(result.replacedLabels).toEqual([2])
    expect(new TextDecoder().decode(result.bytes.slice(0, 5))).toBe('%PDF-')
  })
})

describe('calibrationPdf', () => {
  it('is a single letter page', async () => {
    const pdf = await PDFDocument.load(await calibrationPdf('5160', SHEETS['5160']!))
    expect(pdf.getPageCount()).toBe(1)
  })
})
