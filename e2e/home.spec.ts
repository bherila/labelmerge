import { expect, test } from '@playwright/test'

import { quickLinkHash } from '../src/lib/quickLink'

test.beforeEach(async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: { user: null, signInAvailable: true } }))
})

test('the demo previews what is typed and hands it to Quick labels without sending it', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url() + (request.postData() ?? '')))
  await page.goto('/')
  await page.getByLabel('Try it: edit these rows').fill('Demo Person\t1 Example St\nSecond Person\t2 Example St')
  await expect(page.getByText('Demo Person', { exact: true })).toBeVisible()
  await page.getByLabel('Thermal, 4" × 2"').check()
  await expect(page.getByRole('img', { name: 'Preview of label 1', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Print these labels' }).click()
  await expect(page).toHaveURL(/\/quick$/)
  await expect(page.locator('#addresses')).toHaveValue('Demo Person\n1 Example St\n\nSecond Person\n2 Example St')
  await expect(page.getByRole('button', { name: 'Download ZPL' })).toBeFocused()
  expect(requests.filter((request) => /Demo|labels=/.test(request))).toEqual([])
})

test('links with addresses made for the old address still open them', async ({ page }) => {
  await page.goto('/?print=1' + quickLinkHash({ labels: [['Old Link']], settings: {} }))
  await expect(page).toHaveURL(/\/quick\?print=1$/)
  await expect(page.locator('#addresses')).toHaveValue('Old Link')
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Paste addresses. Print labels.')
  await page.evaluate((hash) => { window.location.hash = hash }, quickLinkHash({ labels: [['Same Tab']], settings: {} }))
  await expect(page.locator('#addresses')).toHaveValue('Same Tab')
})
