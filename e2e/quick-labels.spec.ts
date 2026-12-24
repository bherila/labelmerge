import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'

import { quickLinkHash } from '../src/lib/quickLink'

test.beforeEach(async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: { user: null, signInAvailable: true } }))
})

test('typing and importing are temporary, remembering and forgetting are explicit', async ({ page }) => {
  await page.goto('/quick')
  const input = page.locator('#addresses')
  await input.fill('Temporary Example')
  await page.getByLabel('Bold first line').check()
  await page.reload()
  await expect(input).toHaveValue('')
  await page.locator('input[type=file]').setInputFiles({
    name: 'labels.csv', mimeType: 'text/csv', buffer: Buffer.from('Sample Person,1 Example St'),
  })
  await expect(input).toHaveValue(/Sample Person/)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Sample Person')
  await page.getByRole('button', { name: 'Remember this draft' }).click()
  await input.fill('Unsaved change')
  await page.reload()
  await expect(input).toHaveValue(/Sample Person/)
  await page.getByRole('button', { name: 'Forget draft' }).click()
  await expect(input).toHaveValue(/Sample Person/)
  await page.reload()
  await expect(input).toHaveValue('')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Sample Person')
})

test('initial and same-tab links stay temporary even with a remembered draft', async ({ page }) => {
  await page.goto('/quick')
  const input = page.locator('#addresses')
  await input.fill('Keep this')
  await page.getByRole('button', { name: 'Remember this draft' }).click()
  const saved = await page.evaluate(() => JSON.stringify(localStorage))
  for (const name of ['One', 'Two']) {
    const hash = quickLinkHash({ labels: [[name]], settings: { copies: 2 } })
    await page.goto('/quick?print=1' + hash)
    await expect(input).toHaveValue(name)
    await expect(page).toHaveURL(/\/quick\?print=1$/)
    await expect(page.locator('#addresses-count')).toContainText('2 labels')
    expect(await page.evaluate(() => JSON.stringify(localStorage))).toEqual(saved)
  }
  await page.goto('/quick?print=1#labels=%%%')
  await expect(input).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeDisabled()
  await expect(page).toHaveURL(/\/quick\?print=1$/)
  await page.reload()
  await expect(input).toHaveValue('Keep this')
})

test('previous automatic drafts can be recovered once without silently opting in', async ({ page }) => {
  await page.goto('/quick')
  await page.locator('#addresses').waitFor()
  await page.evaluate(() => localStorage.setItem('labelmerge.draft.v1', JSON.stringify({ addresses: 'Previous' })))
  await page.reload()
  await page.getByRole('button', { name: 'Restore previous draft' }).click()
  await expect(page.locator('#addresses')).toHaveValue('Previous')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Previous')
  await page.reload()
  await expect(page.locator('#addresses')).toHaveValue('')
})

test('large PDF jobs run in a worker and download only the needed font', async ({ page }) => {
  const fonts: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('.ttf')) fonts.push(request.url())
  })
  await page.goto('/quick')
  await page.locator('#addresses').fill(Array.from({ length: 300 }, (_, i) => 'Łucja Example ' + i + '\t1 Main St').join('\n'))
  const worker = page.waitForEvent('worker', { timeout: 5000 })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download PDF' }).click()
  await worker
  const pdf = await PDFDocument.load(await readFile(await (await download).path()))
  expect(pdf.getPageCount()).toBe(30)
  expect(fonts).toEqual([expect.stringContaining('400Regular')])
})

test('storage failure is visible and leaves temporary labels printable', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new Error('Storage unavailable') }
  })
  await page.goto('/quick')
  await page.locator('#addresses').fill('Temporary Example')
  await page.getByRole('button', { name: 'Remember this draft' }).click()
  await expect(page.getByRole('alert')).toContainText('Could not remember')
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeEnabled()
})

test('a worker font error leaves printing available for a retry with both weights', async ({ page }) => {
  await page.route('**/*700Bold*.ttf', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto('/quick')
  await page.locator('#addresses').fill('Łucja Example\n1 Main St')
  await page.getByLabel('Bold first line').check()
  const button = page.getByRole('button', { name: 'Download PDF' })
  await button.click()
  await expect(page.getByRole('alert')).toContainText('503')
  const download = page.waitForEvent('download')
  await button.click()
  expect((await readFile(await (await download).path())).length).toBeGreaterThan(500_000)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
