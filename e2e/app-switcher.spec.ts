import { expect, test } from '@playwright/test'

const providerUrl = 'https://identity.example.test'
const user = { name: 'Example Person', email: 'person@example.test', subject: 'example' }

test('the switcher stays hidden for guests', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: { signInAvailable: true, user: null } }))
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Sign in to save lists' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Switch apps' })).toHaveCount(0)
})

test('an existing session can open the directory and account without any shortcuts', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: {
    signInAvailable: true, user, switcher: { providerUrl, applications: [] },
  } }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Switch apps' }).click()
  const panel = page.getByRole('navigation', { name: 'Your applications' })
  await expect(panel.getByRole('link')).toHaveCount(2)
  await expect(panel.getByRole('link', { name: 'All applications' })).toHaveAttribute('href', providerUrl + '/applications')
  await expect(panel.getByRole('link', { name: 'Account and security' })).toHaveAttribute('href', providerUrl + '/settings')
  await page.getByRole('heading').first().click()
  await expect(panel).toHaveCount(0)
})

for (const width of [375, 1280]) {
  test(`signed-in switcher uses ordinary cross-site links at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.emulateMedia({ colorScheme: width === 375 ? 'dark' : 'light' })
    const applications = [
      { key: 'notes', name: 'Notes', url: 'https://notes.example.test/sign-in' },
      { key: 'calendar', name: 'Calendar', url: 'https://calendar.example.test/launch' },
    ]
    const notes = '/api/application-icons/' + 'a'.repeat(64) + '.png'
    const missing = '/api/application-icons/' + 'b'.repeat(64) + '.png'
    const artwork = {
      [applications[0]!.url]: { key: 'notes', src: notes },
      [applications[1]!.url]: { key: 'calendar', src: missing },
    }
    let lookups = 0
    await page.route('**/api/application-artwork', route => {
      lookups++
      return route.fulfill({ json: { artwork } })
    })
    await page.route('**' + notes, route => route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    }))
    await page.route('**' + missing, route => route.fulfill({ status: 404 }))
    const external: string[] = []
    await page.route(url => url.protocol === 'https:', route => {
      external.push(route.request().url())
      return route.fulfill({ contentType: 'text/html', body: '<h1>Application directory</h1>' })
    })
    await page.route('**/api/me', route => route.fulfill({ json: {
      signInAvailable: true, user, switcher: { providerUrl, applications },
    } }))
    await page.goto('/')
    const trigger = page.getByRole('button', { name: 'Switch apps' })
    await expect(trigger).toBeVisible()
    expect(lookups).toBe(0)
    await trigger.click()
    const panel = page.getByRole('navigation', { name: 'Your applications' })
    const box = await panel.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    await expect(panel.getByRole('link', { name: 'Account and security' })).toHaveAttribute('href', providerUrl + '/settings')
    await expect(panel.getByRole('link', { name: 'Notes' })).toHaveAttribute('href', applications[0]!.url)
    await expect(panel.getByRole('link', { name: 'Notes' }).locator('img')).toHaveJSProperty('naturalWidth', 1)
    const calendar = panel.getByRole('link', { name: 'Calendar' })
    await expect(calendar.locator('img')).toHaveCount(0)
    await expect(calendar.locator('svg')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(panel).toHaveCount(0)
    expect(external).toEqual([])
    expect(lookups).toBe(1)
    await trigger.click()
    await panel.getByRole('link', { name: 'All applications' }).click()
    await expect(page).toHaveURL(providerUrl + '/applications')
  })
}

test('a slow or missing artwork service leaves shortcut navigation available', async ({ page }) => {
  const applications = [{ key: 'notes', name: 'Notes', url: 'https://notes.example.test/' }]
  await page.route('**/api/me', route => route.fulfill({ json: {
    signInAvailable: true, user, switcher: { providerUrl, applications },
  } }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/application-artwork', async route => {
    await pending
    await route.fulfill({ status: 503 })
  })
  await page.goto('/')
  const lookup = page.waitForRequest('**/api/application-artwork')
  await page.getByRole('button', { name: 'Switch apps' }).click()
  await lookup
  const link = page.getByRole('link', { name: 'Notes' })
  await expect(link).toBeVisible()
  const done = page.waitForResponse('**/api/application-artwork')
  release()
  await done
  await expect(link).toHaveAttribute('href', applications[0]!.url)
  await expect(link.locator('svg')).toBeVisible()
})
