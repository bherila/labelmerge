import { expect, it } from 'vitest'

import { switcherArtwork } from '../scripts/switcher-artwork'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const notes = { key: 'notes', url: 'https://notes.example.test', png }

it('builds local content-addressed PNGs without duplicating artwork or naming the apps', () => {
  expect(switcherArtwork().manifest).toEqual({})
  const { manifest, files } = switcherArtwork(JSON.stringify([
    notes, { key: 'files', url: 'https://files.example.test/start', png },
    { key: 'calendar', url: 'https://calendar.example.test/', png: null },
  ]))
  expect(files.size).toBe(1)
  const [file] = [...files.keys()]
  expect(file).toMatch(/^assets\/[a-f0-9]{64}\.png$/)
  expect(files.get(file!)?.toString('base64')).toBe(png)
  expect(manifest[notes.url + '/']).toEqual({ key: 'notes', src: '/' + file })
  expect(manifest['https://calendar.example.test/']).toEqual({ key: 'calendar' })
})

it('rejects bad artwork and ambiguous destinations without echoing private values', () => {
  for (const input of ['bad json', JSON.stringify([notes, { ...notes, url: notes.url + '/' }]),
    JSON.stringify([{ ...notes, png: 'bm90LWEtcG5n' }])]) {
    expect(() => switcherArtwork(input)).toThrow(/^Invalid switcher artwork configuration$/)
  }
})
