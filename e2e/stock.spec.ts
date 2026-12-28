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

test('an address list prints on A4 sheets and round labels', async ({ page }) => {
  await page.goto('/quick')
  await page.locator('#addresses').fill('Jordan Example\n120 Market Street\nSpringfield, IL 62701')
  await page.getByLabel('Read the list as').selectOption('blocks')
  const labels = page.getByRole('combobox', { name: 'Labels' })
  await find(page, '63.5 x 38.1 mm', /Avery L7160 \(A4\) — 63\.5 × 38\.1 mm/)
  await expect(labels).toHaveValue('L7160')
  await expect(labels.locator('optgroup[label*="A4"] option[value="L7160"]')).toHaveCount(1)
  await expect(page.getByLabel('Vertical alignment')).toBeEnabled()
  const paper = page.locator('figure').filter({ hasText: 'Page 1 of 1' }).locator('> div')
  const box = (await paper.boundingBox())!
  expect(box.height / box.width).toBeCloseTo(297 / 210, 2)
  expect(await pageSize(page)).toEqual([595, 842])

  await labels.selectOption('22807')
  await expect(page.getByLabel('Vertical alignment')).toBeDisabled()
  await expect(page.getByLabel('Vertical alignment')).toHaveValue('center')
  // The preview's first outline is a circle, and the corners of its text are inside it.
  const inside = await paper.evaluate((element) => {
    const outline = element.querySelector('.border-dashed')!
    const circle = outline.getBoundingClientRect()
    const lines = [...element.querySelectorAll('.whitespace-pre')].map((line) => line.getBoundingClientRect())
    const [x, y, r] = [circle.x + circle.width / 2, circle.y + circle.height / 2, circle.width / 2]
    return [Math.abs(circle.width - circle.height) < 0.1, parseFloat(getComputedStyle(outline).borderTopLeftRadius) > 1000, lines.length,
      ...lines.flatMap((line) => [[line.left, line.top], [line.right, line.top], [line.left, line.bottom], [line.right, line.bottom]].map(([a, b]) => Math.hypot(a! - x, b! - y) < r))]
  })
  expect(inside).toEqual([true, true, 3, ...Array<boolean>(12).fill(true)])
  expect(await pageSize(page)).toEqual([612, 792])
})

test('a return address moves into the circle of a round label', async ({ page }) => {
  await page.goto('/labels/new?mode=return')
  await page.getByRole('textbox', { name: 'Return address', exact: true }).fill('Jordan Example\n120 Market Street\nSpringfield, IL 62701')
  const circle = page.locator('[data-circle]')
  await expect(circle).toHaveCount(0)
  await find(page, '40 mm round', /Avery L3415 \(A4\) — 40 mm round/)
  await expect(page.getByText('1 × 24 = 24 labels')).toBeVisible()
  await expect(circle).toBeVisible()
  await expect(page.getByText('outside the round label')).toHaveCount(0)
  const [label, address] = [(await circle.boundingBox())!, (await page.getByRole('region', { name: 'Label', exact: true }).last().getByRole('button', { name: 'Text: Jordan Example' }).boundingBox())!]
  expect(Math.abs(label.x + label.width / 2 - address.x - address.width / 2)).toBeLessThan(3)
  expect(await pageSize(page)).toEqual([595, 842])
})
