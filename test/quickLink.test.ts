import { describe, expect, it } from 'vitest'

import { quickLinkHash, readQuickLinkHash } from '../src/lib/quickLink'

describe('quick-label links', () => {
  it('round-trips addresses and settings, including non-Latin text', () => {
    const quick = { labels: [['Zoë Brontë', 'ул. Тверская, д. 7'], ['山田太郎']], settings: { sheet: '5160', copies: 2 } }
    const hash = quickLinkHash(quick)
    expect(hash).toMatch(/^#labels=[A-Za-z0-9_-]+$/)
    expect(readQuickLinkHash(hash)).toEqual(quick)
  })

  it('cleans what it reads and ignores anything else', () => {
    const encode = (value: unknown) => `#labels=${btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
    expect(readQuickLinkHash(encode({ v: 1, labels: [['  Jane\u0007 ', '', '1 Main St'], [], 'x'], settings: [] }))).toEqual({ labels: [['Jane', '1 Main St']], settings: {} })
    expect(readQuickLinkHash(encode({ v: 2, labels: [['Jane']] }))).toBeNull()
    expect(readQuickLinkHash(encode({ v: 1, labels: Array.from({ length: 1001 }, () => ['a']) }))).toBeNull()
    expect(readQuickLinkHash('#labels=%%%')).toBeNull()
    expect(readQuickLinkHash('#other')).toBeNull()
  })
})
