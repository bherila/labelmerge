import { expect, test } from '@playwright/test'

test('connect, open, edit and save a Shippo copy, then reopen it and disconnect', async ({ page }) => {
  const id = '0'.repeat(32)
  const savedId = '00000000-0000-4000-8000-000000000001'
  const original = '^XA^PW812^LL1218^FO25,25^A0N,30,30^FDExample^FS^XZ'
  const edited = original.replace('Example', 'Example copy')
  const profile = { name: 'Example', email: 'person@example.test', subject: 'example' }
  let connected = false
  let label: { design: { zpl: string } } | undefined
  const list = { labels: [{ id, tracking: 'EXAMPLE', date: '2026-01-05', format: 'zpl' }], hasNext: false }
  await page.route('**/api/me', route => route.fulfill({ json: { user: profile, signInAvailable: true, shippoAvailable: true } }))
  await page.route('**/api/shippo', route => {
    if (route.request().method() === 'PUT') {
      connected = true
      return route.fulfill({ json: { mode: 'test', ...list } })
    }
    if (route.request().method() === 'DELETE') {
      connected = false
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({ json: { mode: connected ? 'test' : null } })
  })
  await page.route('**/api/shippo/labels?page=1', route => route.fulfill({ json: list }))
  await page.route('**/api/shippo/labels/' + id, route => route.fulfill({ headers: { 'X-Label-Format': 'zpl' }, body: original }))
  await page.route('**/api/labels', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { labels: [] } })
    expect(route.request().headers()['x-label-owner']).toBe(profile.subject)
    label = { ...route.request().postDataJSON(), id: savedId, version: 1 }
    return route.fulfill({ status: 201, json: { label } })
  })
  await page.route('**/api/labels/' + savedId, route => route.fulfill({ json: { label } }))
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/labels')
  await page.getByRole('link', { name: 'Shippo' }).click()
  await page.getByLabel('Shippo API key').fill('synthetic')
  await page.getByRole('button', { name: 'Connect Shippo' }).click()
  await expect(page.getByLabel('Shippo API key')).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Open ZPL' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.getByRole('button', { name: 'Open ZPL' }).click()
  await page.getByRole('button', { name: 'Edit ZPL' }).click()
  await expect(page.getByLabel('ZPL source')).toHaveValue(original)
  await page.getByLabel('ZPL source').fill('unfinished')
  await page.getByRole('button', { name: 'Apply changes' }).click()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await page.getByLabel('ZPL source').fill(edited)
  await page.getByRole('button', { name: 'Apply changes' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved to your account.')).toBeVisible()
  expect(label?.design.zpl).toBe(edited)
  await page.getByRole('button', { name: 'Edit ZPL' }).click()
  await expect(page.getByLabel('ZPL source')).toHaveValue(edited)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('link', { name: 'Shippo' }).click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByRole('button', { name: 'Connect Shippo' })).toBeVisible()
  expect(connected).toBe(false)
})
