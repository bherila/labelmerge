import { describe, expect, it } from 'vitest'

import { parseLabels } from '../src/lib/parser'

describe('parseLabels', () => {
  it('reads blank-line separated blocks, trimming lines', () => {
    expect(parseLabels('  Jane Doe \n123 Main St\n\n\n  John Roe\n456 Oak Ave  \n')).toEqual([
      ['Jane Doe', '123 Main St'],
      ['John Roe', '456 Oak Ave'],
    ])
  })

  it('reads spreadsheet rows as tab-separated, keeping blank cells as blank lines', () => {
    expect(parseLabels('Jane\t\t123 Main\nJohn\tAcme\t456 Oak')).toEqual([
      ['Jane', '', '123 Main'],
      ['John', 'Acme', '456 Oak'],
    ])
  })

  it('reads CSV with quoted commas, escaped quotes and line breaks inside a cell', () => {
    expect(parseLabels('"Doe, Jane","Apt ""B""\n12 Main St",Springfield\r\nJohn,1 Oak,Portland')).toEqual([
      ['Doe, Jane', 'Apt "B"', '12 Main St', 'Springfield'],
      ['John', '1 Oak', 'Portland'],
    ])
  })

  it('prefers tabs when a row has as many tabs as commas', () => {
    expect(parseLabels('Smith, Jane\t1 Main St')).toEqual([['Smith, Jane', '1 Main St']])
  })

  it('skips rows with only blank cells', () => {
    expect(parseLabels('Jane,1 Main\n , \nJohn,2 Oak')).toEqual([['Jane', '1 Main'], ['John', '2 Oak']])
  })

  it('honours an explicit mode over detection', () => {
    expect(parseLabels('a,b\n\nc,d', 'delimited')).toEqual([['a', 'b'], ['c', 'd']])
    expect(parseLabels('a\nb', 'blocks')).toEqual([['a', 'b']])
  })

  it('returns nothing for blank input', () => {
    expect(parseLabels(' \n\t\n')).toEqual([])
  })
})
