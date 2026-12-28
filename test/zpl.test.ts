import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { type Design, type DesignElement, parseDesign, storageBoxDesign, blankDesign } from '../src/lib/design'
import { historyReducer, newHistory } from '../src/lib/history'
import { DEFAULT_SETTINGS, type Measure, buildJob } from '../src/lib/layout'
import { code128Modules, designZpl, fieldData, jobZpl, qrModules, wrapText } from '../src/lib/zpl'

const measure: Measure = (text, size) => text.length * size * 0.5
const thermal = { ...DEFAULT_SETTINGS, sheet: 'thermal-4x6' }

function design(elements: Partial<DesignElement>[], more: Partial<Design> = {}): Design {
  return { v: 1, width: 4, height: 6, landscape: false, ...more, elements: elements.map((element, index) => ({ id: `element-${index}`, x: 0, y: 0, w: 2, ...element }) as DesignElement) }
}

const commands = (zpl: string) => zpl.match(/[\^~][A-Z][A-Z0-9]/g)

describe('field data', () => {
  it('cannot start a printer command or end the field', () => {
    const data = fieldData('A^XZ~JR_B\\C\nD\u0000')
    expect(data).toBe('^FH^FD' + 'A_5EXZ_7EJR_5FB_5CC D ' + '^FS')
    expect(jobZpl(buildJob('^XZ^XA^JUS~JR', thermal), 8, measure).zpl).not.toMatch(/\^JU|~JR|\^XZ\^XA/)
  })
})

describe('jobZpl', () => {
  it('makes one format per label at the printer resolution, with copies of the first as a quantity', () => {
    const { zpl, cut, unsupported } = jobZpl(buildJob('Jane\n\nJohn', { ...thermal, copies: 3 }), 8, measure)
    expect(zpl.match(/\^XA/g)).toHaveLength(2)
    expect(zpl.match(/\^PQ\d+/g)).toEqual(['^PQ3'])
    expect(zpl).toContain('^PW812\n^LL1219\n')
    expect(jobZpl(buildJob('Jane', thermal), 12, measure).zpl).toContain('^PW1219\n^LL1828\n')
    expect({ cut, unsupported }).toEqual({ cut: [], unsupported: [] })
  })

  it('sends only commands that leave the printer’s saved settings alone', () => {
    const { zpl } = jobZpl(buildJob('Jane\n1 Main St', { ...thermal, boldFirstLine: true }), 8, measure)
    expect(new Set(commands(zpl))).toEqual(new Set(['^XA', '^CI', '^PW', '^LL', '^LH', '^FO', '^A0', '^FH', '^FD', '^FS', '^XZ']))
  })

  it('names labels that do not fit or need characters the printer may lack', () => {
    const { cut, unsupported } = jobZpl(buildJob(`José\n\n${'W'.repeat(500)}\n\nŁódź`, { ...thermal, parserMode: 'blocks' }), 8, measure)
    expect({ cut, unsupported }).toEqual({ cut: [2], unsupported: [3] })
  })
})

describe('designZpl', () => {
  it('wraps at spaces, breaks words that are too long and keeps blank lines', () => {
    expect(wrapText('one two three\n\nabcdefghijkl', 10, 40, measure)).toEqual(['one two', 'three', '', 'abcdefgh', 'ijkl'])
  })

  it('knows the size of its codes', () => {
    expect(code128Modules('ABC-1234')).toBe(123)
    expect([1, 14, 15, 42, 43].map(qrModules)).toEqual([21, 21, 25, 29, 33])
  })

  it('fits codes to their width and says how big they are', () => {
    const { zpl, bounds, problems } = designZpl(design([
      { type: 'barcode', text: 'A>B', h: 0.5, caption: false, w: 1 },
      { type: 'qr', text: 'https://example.test/12', w: 1, y: 1 },
      { type: 'qr', text: 'é', w: 1, y: 3 },
    ]), 8, measure)
    expect(zpl).toContain('^FO0,0^BY2,3,102^BCN,102,N,N,N,N^FH^FDA>0B^FS')
    // 23 bytes in version 2, 25 squares, 8 dots each: 200 of the 203 dots asked for.
    expect(zpl).toContain('^FO0,203^BY2,3,1^BQN,2,8^FH^FDMM,B0023https://example.test/12^FS')
    // Bytes and characters differ, so no length is given.
    expect(zpl).toContain('^FH^FDMA,é^FS')
    expect(bounds.get('element-1')!.w).toBeCloseTo(200 / 203.2)
    expect(problems).toEqual([])
  })

  it('turns a landscape label a quarter turn on the stock', () => {
    const { zpl } = designZpl(design([{ type: 'box', x: 0.5, y: 1, w: 2, h: 0.25, thickness: 0.01, filled: true }], { landscape: true }), 8, measure)
    expect(zpl).toContain('^PW812\n^LL1219\n')
    // 1" down and 0.25" tall on a 4" wide feed: 812 - 203 - 51 dots from the left, 0.5" along it.
    expect(zpl).toContain('^FO558,102^GB51,406,51^FS')
  })

  it('reports elements that cannot print as drawn', () => {
    const { problems } = designZpl(design([
      { type: 'barcode', text: 'é', h: 0.5, caption: false },
      { type: 'barcode', text: 'x'.repeat(80), h: 0.5, caption: false },
      { type: 'qr', text: '' },
      { type: 'text', text: 'off', size: 12, align: 'left', y: 5.95 },
    ]), 8, measure)
    expect(problems.map((problem) => problem.id)).toEqual(['element-0', 'element-1', 'element-2', 'element-3'])
  })
})

describe('parseDesign', () => {
  it('keeps what the editor makes and drops unknown fields', () => {
    const box = storageBoxDesign(blankDesign())
    expect(parseDesign(JSON.parse(JSON.stringify(box)))).toEqual(box)
    expect(parseDesign({ ...box, extra: 1, elements: [{ ...box.elements[0], extra: 1 }] })).toEqual({ ...box, elements: [box.elements[0]] })
  })

  it.each([
    ['another version', { v: 2 }],
    ['a size no label has', { height: 1000 }],
    ['an unknown element', { elements: [{ id: 'element-0', type: 'zpl', x: 0, y: 0, w: 1 }] }],
    ['too many elements', { elements: Array.from({ length: 61 }, (_, i) => ({ id: `element-${i}`, type: 'qr', x: 0, y: 0, w: 1, text: 'x' })) }],
    ['two elements with one id', { elements: [0, 1].map(() => ({ id: 'element-0', type: 'qr', x: 0, y: 0, w: 1, text: 'x' })) }],
    ['a position that is not a number', { elements: [{ id: 'element-0', type: 'qr', x: null, y: 0, w: 1, text: 'x' }] }],
  ])('refuses %s', (_, change) => {
    expect(parseDesign({ ...blankDesign(), ...change })).toBeNull()
  })
})

describe('undo', () => {
  it('undoes a drag as one step and a later drag as another', () => {
    const set = (value: number) => ({ type: 'change', change: () => value, group: 'drag' }) as const
    let state = newHistory(0)
    for (const event of [set(1), set(2), { type: 'settle' } as const, set(3), set(4)]) {
      state = historyReducer(state, event)
    }
    state = historyReducer(state, { type: 'undo' })
    expect(state.present).toBe(2)
    state = historyReducer(state, { type: 'undo' })
    expect(state.present).toBe(0)
    expect(historyReducer(historyReducer(state, { type: 'redo' }), { type: 'redo' }).present).toBe(4)
  })
})

it('ships the current licence notices of the ZPL renderer', async () => {
  const notices = await readFile('public/third-party-notices.txt', 'utf8')
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    expect(notices).toContain((await readFile(`node_modules/zplr/${file}`, 'utf8')).trim())
  }
})

describe('print calibration', () => {
  const shift = { x: 1, y: -0.5 }

  it('moves every address field in dots without altering copies, size or escaped data', () => {
    const job = buildJob('Line^FO99,33\n\nTwo', { ...thermal, copies: 3, boldFirstLine: true })
    const normal = jobZpl(job, 12, measure).zpl
    const adjusted = jobZpl(job, 12, measure, shift).zpl
    const origins = [...normal.matchAll(/\^FO(\d+),(\d+)/g)]
    expect(origins.length).toBeGreaterThanOrEqual(4)
    expect(adjusted).toBe(normal.replace(/\^FO(\d+),(\d+)/g, (_, x, y) => `^FO${Number(x) + 12},${Number(y) - 6}`))
    expect(adjusted).toContain('_5EFO99,33')
  })

  it('moves landscape artwork in feed coordinates and refuses a negative origin', () => {
    const label = design([{ type: 'box', x: 1, y: 1, w: 1, h: 1, filled: true }], { landscape: true })
    expect(designZpl(label, 8, measure, 2, shift).zpl).toContain('^FO414,199^GB203,203,203^FS')
    const edge = design([{ type: 'box', x: 0, y: 0, h: 1, filled: true }])
    expect(() => designZpl(edge, 8, measure, 1, shift)).toThrow(/calibration/i)
  })
})
