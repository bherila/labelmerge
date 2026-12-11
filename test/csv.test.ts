import { describe, expect, it } from 'vitest'

import { toCsv } from '../src/lib/csv'

describe('toCsv', () => {
  it('quotes separators and quotes', () => {
    expect(toCsv([['Jane "J" Doe', 'Springfield, IL'], ['Plain']])).toBe('"Jane ""J"" Doe","Springfield, IL"\r\nPlain\r\n')
  })

  it('makes formula-like cells literal text, not just quoted', () => {
    expect(toCsv([['=HYPERLINK("http://x.example.test")', '+1 555', '-2', '@SUM(A1)', '\tx']]))
      .toBe(`"'=HYPERLINK(""http://x.example.test"")",'+1 555,'-2,'@SUM(A1),'\tx\r\n`)
  })
})
