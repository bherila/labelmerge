import { readFile } from 'node:fs/promises'
import { type Page, expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'

test.beforeEach(async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: { user: null, signInAvailable: true } }))
})

async function find(page: Page, query: string, result: RegExp) {
  await page.getByText('Find an Avery template').click()
  await page.getByRole('searchbox', { name: 'Search templates' }).fill(query)
  await page.getByRole('button', { name: result }).click()
}

async function pageSize(page: Page) {
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download PDF' }).click()
  const { width, height } = (await PDFDocument.load(await readFile(await (await download).path()))).getPage(0).getSize()
  return [Math.round(width), Math.round(height)]
}

test('an address list prints on A4 sheets', async ({ page }) => {
  await page.goto('/quick')
  await page.locator('#addresses').fill('Jordan Example\n120 Market Street\nSpringfield, IL 62701')
  await page.getByLabel('Read the list as').selectOption('blocks')
  const labels = page.getByRole('combobox', { name: 'Labels' })
  await find(page, '63.5 x 38.1 mm', /Avery L7160 \(A4\) — 63\.5 × 38\.1 mm/)
  await expect(labels).toHaveValue('L7160')
  await expect(labels.locator('optgroup[label*="A4"] option[value="L7160"]')).toHaveCount(1)
  const paper = page.locator('figure').filter({ hasText: 'Page 1 of 1' }).locator('> div')
  const box = (await paper.boundingBox())!
  expect(box.height / box.width).toBeCloseTo(297 / 210, 2)
  expect(await pageSize(page)).toEqual([595, 842])
})
