import { describe, expect, it } from 'vitest'

import { decodeZpl, encodeZpl } from '../src/lib/upload'
import { guessDensity, printableZpl, readZplFile, sizeOf } from '../src/lib/zplFile'

/** The shape of what common label software writes: a preamble, a set-up format, then the label. */
const PREAMBLE = '\u0010CT~~CD,~CC^~CT~\r\n^XA~TA000~JSN^LT0^MNW^MTT^PON^PMN^LH0,0^JMA^PR6,6~SD15^JUS^LRN^CI27^PA0,1,1,0^XZ\r\n'
const LABEL = '^XA\r\n^MMT\r\n^PW812\r\n^LL1218\r\n^FT20,80^A0N,50,50^FH\\^CI28^FDBox 1^FS^CI27\r\n^PQ2,0,1,Y\r\n^XZ\r\n'
const read = (source: string) => readZplFile(source)!
const one = (body: string) => read(`^XA${body}^FDx^FS^XZ`)

describe('readZplFile', () => {
  it('finds the labels that print, not set-up or stored formats', () => {
    expect(read(PREAMBLE + LABEL + LABEL).labels).toHaveLength(2)
    expect(read('^XA^DFR:A.ZPL^FS^FO1,1^FDstored^FS^XZ^XA^XFR:A.ZPL^FS^XZ').labels).toHaveLength(1)
    for (const source of ['', 'Jane Doe\n1 Main St', '^FDno format^FS', PREAMBLE, '%PDF-1.7']) {
      expect(readZplFile(source)).toBeNull()
    }
  })

  it('names commands that change the printer, and not ones that end with the job', () => {
    expect(Object.fromEntries(read(PREAMBLE + LABEL).changes)).toEqual({ media: ['~TA', '~JS', '^MN', '^MT', '^MM'], speed: ['^PR', '~SD'], settings: ['^JU'] })
    expect([...one('^NDW,P,192.0.2.1^IDE:*.*~JR').changes]).toEqual([['network', ['^ND']], ['files', ['^ID']], ['settings', ['~JR']]])
    expect(one('~HS^PW812^LL400^LH5,5^CF0,30^PQ2^IDR:LOGO.GRF^XB^FO1,1').changes.size).toBe(0)
  })

  it('notices changed command characters, a cut-off label and RFID', () => {
    expect(read(PREAMBLE + LABEL)).toMatchObject({ changesSyntax: false, unfinished: false, rfid: false })
    expect(read('^XA^FDx^FS^XZ^CC!')).toMatchObject({ changesSyntax: true })
    expect(read('^XA^FDx^FS')).toMatchObject({ unfinished: true })
    expect(one('^RS8')).toMatchObject({ rfid: true })
  })
})

describe('size and resolution', () => {
  it('reads the size the label sets, wherever the file sets it', () => {
    expect(sizeOf(read(PREAMBLE + LABEL), 8)).toEqual({ width: 4, height: 6 })
    expect(sizeOf(read('^XA^PW832^LL609^XZ^XA^FDx^FS^XZ'), 8)).toEqual({ width: 4, height: 3 })
    expect(sizeOf(one('^PW500^LL300'), 8)).toEqual({ width: 2.46, height: 1.48 })
    expect(sizeOf(one('^PW812'), 8)).toBeNull()
    expect(sizeOf(one('^PW812^LL32000'), 8)).toBeNull()
  })

  it('guesses the resolution from the width', () => {
    expect([406, 832, 1219, 2438].map((width) => guessDensity(one(`^PW${width}`)))).toEqual([8, 8, 12, 24])
    expect(guessDensity(one(''))).toBe(8)
  })
})

describe('printableZpl', () => {
  it('leaves the file alone unless asked', () => {
    expect(printableZpl(read(PREAMBLE + LABEL), { copies: 1, leaveOut: false })).toBe(PREAMBLE + LABEL)
  })

  it('takes out only the commands it named', () => {
    const result = printableZpl(read(PREAMBLE + LABEL), { copies: 1, leaveOut: true })
    expect(read(result).changes.size).toBe(0)
    expect(result).toContain('^LT0^PON^PMN^LH0,0^JMA^LRN^CI27^PA0,1,1,0^XZ')
    expect(result).toContain('^PW812\r\n^LL1218\r\n^FT20,80^A0N,50,50^FH\\^CI28^FDBox 1^FS^CI27')
  })

  it('takes out a format that held nothing else, which could feed a blank label', () => {
    expect(printableZpl(read('^XA^JUS^XZ^XA^FDx^FS^XZ'), { copies: 1, leaveOut: true })).toBe('^XA^FDx^FS^XZ')
  })

  it('multiplies each label’s own quantity', () => {
    const copies = (source: string) => printableZpl(read(source), { copies: 3, leaveOut: false })
    expect(copies(PREAMBLE + LABEL)).toBe(PREAMBLE + LABEL.replace('^PQ2,0,1,Y', '^PQ6,0,1,Y'))
    expect(copies('^XA^FDa^FS^XZ^XA^JUS^XZ^XA^FDb^FS^XZ')).toBe('^XA^FDa^FS^PQ3^XZ^XA^JUS^XZ^XA^FDb^FS^PQ3^XZ')
    expect(copies('^CC!!XA!FDa!FS!XZ')).toBe('^CC!!XA!FDa!FS!PQ3!XZ')
  })
})

describe('file bytes', () => {
  it('writes back exactly the bytes it read', () => {
    const files = [new TextEncoder().encode('\ufeff^XA^FDMüller 日本^FS^XZ\r\n'), Uint8Array.from({ length: 20_000 }, (_, index) => index % 256)]
    expect(files.map((file) => decodeZpl(file).bytes)).toEqual([false, true])
    for (const file of files) {
      const { zpl, bytes } = decodeZpl(file)
      expect(encodeZpl(zpl, bytes)).toEqual(file)
    }
  })
})
