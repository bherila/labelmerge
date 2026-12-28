/// <reference lib="dom" />
import { readFile } from 'node:fs/promises'

import { type Page, expect, test } from '@playwright/test'
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'

const guest = { user: null, signInAvailable: true }
const member = { user: { name: 'Example Person', email: 'person@example.test', subject: 'example' }, signInAvailable: true }
const ID = '00000000-0000-4000-8000-000000000001'

/** With the site's own content security policy, which the test server does not send: it decides which renderers can run. */
async function open(page: Page, me: unknown) {
  const policy = /Content-Security-Policy: (.*)/.exec(await readFile('public/_headers', 'utf8'))![1]!.replace('; upgrade-insecure-requests', '')
  await page.route('http://127.0.0.1:4179/quick', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } })
  })
  await page.route('**/api/me', (route) => route.fulfill({ json: me }))
  await page.goto('/quick')
}

async function download(page: Page, name: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()])

  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) }
}

/** Share of a canvas that is dark, to tell a drawn label from a blank one. */
function ink(page: Page, label: string): Promise<number> {
  return page.getByRole('img', { name: label, exact: true }).evaluate((element) => {
    const canvas = element as HTMLCanvasElement
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    let dark = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! > 0 && data[i]! < 128) dark += 1
    }
    return dark / (canvas.width * canvas.height)
  })
}

test('an address list prints as ZPL, with the preview drawn from it', async ({ page }) => {
  await open(page, guest)
  await page.locator('#addresses').fill('Jane Doe\n1 Main St\n\nJohn Roe\n2 Oak Ave')
  await page.getByRole('combobox', { name: /^Labels/ }).selectOption('thermal-4x2')
  await expect.poll(() => ink(page, 'Preview of label 2')).toBeGreaterThan(0.001)
  await page.getByLabel('Printer resolution').selectOption('12')
  await expect(page.getByRole('img', { name: 'Preview of label 1', exact: true })).toHaveJSProperty('width', 1219)

  const zpl = await download(page, 'Download ZPL')
  expect(zpl.name).toBe('labels-thermal-4x2.zpl')
  expect(zpl.bytes.toString().match(/\^XA/g)).toHaveLength(2)
  expect(zpl.bytes.toString()).toContain('^FDJane Doe^FS')
  const proof = await PDFDocument.load((await download(page, 'Download Letter proof')).bytes)
  expect(proof.getPageCount()).toBe(2)
  expect(proof.getPage(0).getSize()).toEqual({ width: 612, height: 792 })
  expect(proof.getPage(0).getTrimBox()).toEqual({ x: 162, y: 324, width: 288, height: 144 })
  const pdf = await PDFDocument.load((await download(page, 'Download PDF')).bytes)
  expect(pdf.getPageCount()).toBe(2)
  expect(pdf.getPage(0).getSize()).toEqual({ width: 288, height: 144 })
})

test('a guest designs a label by hand and keeps it through signing in', async ({ page }) => {
  await open(page, guest)
  await page.getByRole('link', { name: 'Single labels' }).click()
  await page.getByRole('button', { name: 'a storage box label' }).click()
  await page.getByLabel('Label name').fill('Garage 1')
  const canvas = page.getByRole('region', { name: 'Label', exact: true }).last()
  const title = canvas.getByRole('button', { name: 'Text: BOX 1' })
  await title.click()
  await page.getByRole('textbox', { name: /^Text/ }).fill('CAMP')
  const frame = canvas.getByRole('button', { name: 'Text: CAMP' })
  await expect.poll(() => ink(page, 'Preview of the label')).toBeGreaterThan(0.005)

  const before = (await frame.boundingBox())!
  await page.mouse.move(before.x + 40, before.y + 20)
  await page.mouse.down()
  await page.mouse.move(before.x + 40, before.y + 120, { steps: 5 })
  await page.mouse.up()
  expect((await frame.boundingBox())!.y - before.y).toBeCloseTo(100, -1)
  await page.getByRole('button', { name: 'Undo' }).click()
  expect((await frame.boundingBox())!.y).toBeCloseTo(before.y, 0)

  const handle = (await frame.locator('[data-resize]').boundingBox())!
  await page.mouse.move(handle.x + 5, handle.y + 5)
  await page.mouse.down()
  await page.mouse.move(handle.x - 95, handle.y + 5, { steps: 5 })
  await page.mouse.up()
  expect(before.width - (await frame.boundingBox())!.width).toBeCloseTo(100, -1)

  await page.getByRole('button', { name: 'QR code', exact: true }).click()
  await page.getByLabel('QR code holds').fill('https://example.test/box/1')
  const drawn = await ink(page, 'Preview of the label')
  await page.getByLabel('QR code holds').fill('https://example.test/café/^~\\_')
  await expect.poll(() => ink(page, 'Preview of the label')).not.toBe(drawn)
  await expect(page.getByText('The preview could not be drawn')).toHaveCount(0)
  await canvas.getByRole('button', { name: /^QR code/ }).press('ArrowRight')
  await page.getByLabel('Copies').fill('2')
  const zpl = await download(page, 'Download ZPL')
  expect(zpl.name).toBe('garage-1.zpl')
  expect(zpl.bytes.toString()).toContain('^FDCAMP^FS')
  expect(zpl.bytes.toString()).toContain('^PQ2')
  const proof = await PDFDocument.load((await download(page, 'Download Letter proof')).bytes)
  expect(proof.getPageCount()).toBe(1)
  expect(proof.getPage(0).getSize()).toEqual({ width: 612, height: 792 })
  expect(proof.getPage(0).getTrimBox()).toEqual({ x: 162, y: 180, width: 288, height: 432 })
  const pdf = await PDFDocument.load((await download(page, 'Download PDF')).bytes)
  expect(pdf.getPage(0).getSize()).toEqual({ width: 288, height: 432 })

  // The stub signs the person in and sends them back, as the Worker does.
  await page.route('**/auth/login**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Identity provider</h1>' }))
  await page.getByRole('link', { name: 'Sign in to save this label' }).click()
  await expect(page.getByRole('heading', { name: 'Identity provider' })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('return')).toBe('/labels/new')
  await open(page, member)
  await page.getByRole('link', { name: 'Quick labels' }).waitFor()
  await page.evaluate(() => { history.pushState(null, '', '/labels/new'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(page.getByLabel('Label name')).toHaveValue('Garage 1')
  await expect(page.getByRole('list').getByRole('button', { name: 'Text: CAMP' })).toBeVisible()
})

test('a label is saved, reopened, and a save over a newer version is refused without losing work', async ({ page }) => {
  let stored: { name: string, design: unknown, version: number } | null = null
  const label = () => ({ label: { id: ID, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...stored } })
  await page.route('**/api/labels', (route) => {
    if (route.request().method() === 'POST') {
      stored = { ...route.request().postDataJSON(), version: 1 }
      return route.fulfill({ status: 201, json: label() })
    }
    return route.fulfill({ json: { labels: stored ? [{ id: ID, name: stored.name, width: 4, height: 6, updatedAt: '2026-01-01T00:00:00Z' }] : [] } })
  })
  let conflict = false
  await page.route(`**/api/labels/${ID}`, (route) => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: label() })
    if (conflict) return route.fulfill({ status: 409, json: { error: 'conflict', message: 'This label was changed in another tab.' } })
    const { version, ...body } = route.request().postDataJSON()
    stored = { ...body, version: version + 1 }
    return route.fulfill({ json: label() })
  })
  await open(page, member)
  await page.getByRole('link', { name: 'Single labels' }).click()
  await page.getByRole('link', { name: 'New label' }).click()
  await page.getByRole('button', { name: 'an address label' }).click()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await page.getByLabel('Label name').fill('Return address')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/labels/${ID}$`))
  await expect(page.getByText('Saved to your account.')).toBeVisible()

  await page.getByLabel('Sideways (landscape)').check()
  await expect(page.getByText('Changes not saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved to your account.')).toBeVisible()
  expect(stored).toMatchObject({ name: 'Return address', version: 2, design: { landscape: true } })

  conflict = true
  await page.getByLabel('Label name').fill('Mine')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save mine as a new label' })).toBeVisible()
  await expect(page.getByLabel('Label name')).toHaveValue('Mine')

  const leave = async (accept: boolean) => {
    const answered = page.waitForEvent('dialog').then((dialog) => accept ? dialog.accept() : dialog.dismiss())
    await page.getByRole('link', { name: 'All labels' }).click()
    await answered
  }
  await leave(false)
  await expect(page.getByLabel('Label name')).toHaveValue('Mine')
  await leave(true)
  await page.getByRole('region', { name: 'Your labels' }).getByRole('link', { name: 'Return address', exact: true }).click()
  await expect(page.getByLabel('Label name')).toHaveValue('Return address')
})

async function openSavedZpl(page: Page, zpl: string) {
  const design = { v: 1, kind: 'zpl', zpl, bytes: false, density: 8, width: 4, height: 3, leaveOut: true }
  const label = { id: ID, name: 'Example shipment', design, version: 1 }
  await page.route('**/api/me', route => route.fulfill({ json: member }))
  await page.route('**/api/labels', route => route.fulfill({ json: { labels: [] } }))
  await page.route(`**/api/labels/${ID}`, route => route.fulfill({ json: { label } }))
  await page.goto(`/labels/${ID}`)
  await expect(page.getByRole('button', { name: 'Edit ZPL' })).toBeEnabled()
}

test('unapplied ZPL edits on a saved label guard reload and navigation until cancelled', async ({ page }) => {
  const original = '^XA^FO20,20^FDOriginal^FS^XZ'
  await openSavedZpl(page, original)
  const canUnload = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  const source = page.getByLabel('ZPL source')
  const back = page.getByRole('link', { name: 'All labels' })
  await page.getByRole('button', { name: 'Edit ZPL' }).click()
  expect(await canUnload()).toBe(true)
  await source.fill('unfinished')
  await expect.poll(canUnload).toBe(false)
  await expect(page.getByText(/Changes not saved\./)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  const prompts: string[] = []
  page.on('dialog', dialog => {
    prompts.push(dialog.type())
    return dialog.dismiss()
  })
  await back.click()
  await expect.poll(() => prompts).toEqual(['confirm'])
  await expect(source).toHaveValue('unfinished')
  await source.fill(original)
  await expect.poll(canUnload).toBe(true)
  await source.fill('unfinished')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(canUnload).toBe(true)
  await back.click()
  await expect(page).toHaveURL(/\/labels$/)
  expect(prompts).toEqual(['confirm'])
})

test('saving a conflicting label as a copy waits for pending ZPL edits', async ({ page }) => {
  await openSavedZpl(page, '^XA^FO20,20^FDOriginal^FS^XZ')
  await page.route(`**/api/labels/${ID}`, route => route.fulfill({ status: 409, json: { error: 'conflict', message: 'Changed in another tab.' } }))
  await page.getByLabel('Label name').fill('My copy')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const copy = page.getByRole('button', { name: 'Save mine as a new label' })
  await expect(copy).toBeEnabled()
  await page.getByRole('button', { name: 'Edit ZPL' }).click()
  await page.getByLabel('ZPL source').fill('^XA^FO20,20^FDChanged^FS^XZ')
  await expect(copy).toBeDisabled()
  await page.getByRole('button', { name: 'Apply changes' }).click()
  await expect(copy).toBeEnabled()
})

test('applying shorter ZPL from page two renders the remaining label', async ({ page }) => {
  const first = '^XA^PW812^LL609^FO20,20^A0N,60,60^FDFirst^FS^XZ'
  await openSavedZpl(page, first + first.replace('First', 'Second'))
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Label 2 of 2')).toBeVisible()
  await expect.poll(() => ink(page, 'Preview of label 2')).toBeGreaterThan(0.001)
  await page.getByRole('button', { name: 'Edit ZPL' }).click()
  await page.getByLabel('ZPL source').fill(first)
  await page.getByRole('button', { name: 'Apply changes' }).click()
  await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'Preview of label 1' })).toHaveAttribute('aria-busy', 'false')
  await expect.poll(() => ink(page, 'Preview of label 1')).toBeGreaterThan(0.001)
  await expect(page.getByText(/This label could not be drawn/)).toHaveCount(0)
})

test('an uploaded ZPL file is shown label by label, printed and kept through signing in', async ({ page }) => {
  await open(page, guest)
  await page.getByRole('link', { name: 'Single labels' }).click()
  await page.getByRole('link', { name: 'Upload ZPL' }).click()
  const choose = (name: string, content: string | Buffer) => page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content as string) })
  await choose('notes.txt', 'Jane Doe')
  await expect(page.getByRole('alert')).toContainText('No ZPL label was found')

  // Label 2 uses what label 1 stored, a picture only the printer has, and a byte that is not UTF-8.
  const source = Buffer.concat([
    Buffer.from('^XA^MD10^JUS^XZ^XA^PW812^LL609^CF0,60^FO20,20^FDFirst^FS^PQ2^XZ^XA^FO20,20^FDM'), Buffer.from([0xfc]),
    Buffer.from('ller^FS^FO20,200^XGE:LOGO.GRF,1,1^FS^XZ'),
  ])
  await choose('Shelf 9.zpl', source)
  await expect(page.getByLabel('Label name')).toHaveValue('Shelf 9')
  await expect(page.getByRole('combobox', { name: /^Size/ })).toHaveValue('thermal-4x3')
  await expect.poll(() => ink(page, 'Preview of label 1')).toBeGreaterThan(0.001)
  await expect(page.getByText('The print may differ')).toHaveCount(0)
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Label 2 of 2')).toBeVisible()
  await expect.poll(() => ink(page, 'Preview of label 2')).toBeGreaterThan(0.001)
  await expect(page.getByText('The picture E:LOGO.GRF is stored in the printer')).toBeVisible()

  await page.locator('summary').filter({ hasText: 'Printer alignment' }).click()
  await page.getByLabel('Printer name').fill('PDF printer')
  await page.getByLabel('X · right').fill('1')
  await page.getByRole('button', { name: 'Save and apply' }).click()
  await expect(page.getByText(/Uploaded ZPL stays unchanged/)).toBeVisible()
  const zpl = await download(page, 'Download ZPL')
  expect(zpl.name).toBe('shelf-9.zpl')
  expect(zpl.bytes.equals(source)).toBe(true)
  const proof = await PDFDocument.load((await download(page, 'Download Letter proof')).bytes)
  expect(proof.getPageCount()).toBe(2)
  expect(proof.getPage(0).getSize()).toEqual({ width: 612, height: 792 })
  expect(proof.getPage(0).getTrimBox()).toEqual({ x: 162, y: 288, width: 288, height: 216 })
  const pdf = await PDFDocument.load((await download(page, 'Download PDF')).bytes)
  expect(pdf.getPages().map((sheet) => sheet.getSize())).toEqual([{ width: 288, height: 216 }, { width: 288, height: 216 }])

  await expect(page.getByText('print speed or darkness')).toBeVisible()
  await page.getByLabel('Leave these commands out when printing').check()
  await page.getByLabel('Copies').fill('3')
  const changed = (await download(page, 'Download ZPL')).bytes.toString('latin1')
  expect(changed).not.toMatch(/\^MD|\^JU/)
  expect(changed).toContain('^PQ6')
  expect(changed).toContain('Müller')

  await page.getByLabel('Made for a printer with').selectOption('12')
  await expect(page.getByLabel('Width (in)')).toHaveValue('2.66')
  await page.route('**/auth/login**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Identity provider</h1>' }))
  await page.getByRole('link', { name: 'Sign in to save this label' }).click()
  expect(new URL(page.url()).searchParams.get('return')).toBe('/labels/upload')
  let sent: unknown
  await page.route('**/api/labels', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ status: 500, json: { error: 'failed', message: 'Stubbed.' } })
  })
  await open(page, member)
  await page.getByRole('link', { name: 'Quick labels' }).waitFor()
  await page.evaluate(() => { history.pushState(null, '', '/labels/upload'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(page.getByLabel('Label name')).toHaveValue('Shelf 9')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Stubbed.')).toBeVisible()
  expect(sent).toEqual({ name: 'Shelf 9', design: { v: 1, kind: 'zpl', zpl: source.toString('latin1'), bytes: true, density: 12, width: 2.66, height: 2, leaveOut: true } })
})

test('alignment follows the local printer, media and resolution across visits', async ({ page }) => {
  await open(page, guest)
  const stock = page.getByRole('combobox', { name: /^Labels/ })
  const printer = page.getByLabel('Printer profile')
  const alignment = page.locator('summary').filter({ hasText: 'Printer alignment' })
  await stock.selectOption('thermal-4x6')
  await page.locator('#addresses').fill('Sample')
  const original = await download(page, 'Download ZPL')
  await alignment.click()
  await page.getByLabel('Printer name').fill('Desk')
  await page.getByLabel('X · right').fill('1')
  await page.getByLabel('Y · down').fill('-0.5')
  await page.getByRole('button', { name: 'Save and apply' }).click()
  await expect(alignment).toContainText('Desk')
  const adjusted = await download(page, 'Download ZPL')
  expect(adjusted.bytes.toString()).toBe(original.bytes.toString().replace(/\^FO(\d+),(\d+)/g, (_, x, y) => `^FO${Number(x) + 8},${Number(y) - 4}`))
  expect((await download(page, 'Test ZPL')).bytes.toString()).toContain('^FO52,604^GB')
  const target = await PDFDocument.load((await download(page, 'Test PDF')).bytes)
  expect(target.getPage(0).getSize()).toEqual({ width: 288, height: 432 })
  await page.getByLabel('Printer resolution').selectOption('12')
  await expect(printer).toHaveValue('')
  await page.getByLabel('Printer resolution').selectOption('8')
  await expect(printer).toHaveValue('Desk')
  await stock.selectOption('5160')
  await expect(printer).toHaveValue('')
  await page.reload()
  await stock.selectOption('thermal-4x6')
  await alignment.click()
  await expect(printer).toHaveValue('Desk')
  await page.getByRole('button', { name: 'New profile' }).click()
  await page.getByLabel('Printer name').fill('Spare')
  await page.getByRole('button', { name: 'Save and apply' }).click()
  await expect(printer).toHaveValue('Spare')
  await printer.selectOption('Desk')
  await expect(page.getByLabel('X · right')).toHaveValue('1')
  await page.getByRole('button', { name: 'Remove profile' }).click()
  await expect(printer).toHaveValue('')
  await expect(printer.locator('option')).toHaveCount(2)
})

test('return address designer repeats one address on Avery and custom sheets', async ({ page }) => {
  await open(page, guest)
  await page.getByRole('link', { name: 'Single labels' }).click()
  await page.getByRole('button', { name: 'Return address label' }).click()
  const pdf = page.getByRole('button', { name: 'Download PDF' })
  await expect(pdf).toBeDisabled()
  await page.getByRole('textbox', { name: 'Return address', exact: true }).fill('Example\n12 Market St\nExample City')
  await page.getByText('Find an Avery template').click()
  await page.getByRole('searchbox', { name: 'Search templates' }).fill('8167')
  await page.getByRole('button', { name: /Return address Avery 8167/ }).click()
  await expect(page.getByRole('combobox', { name: /^Labels/ })).toHaveValue('8167')
  const count = page.getByRole('spinbutton', { name: 'Sheets' })
  await count.fill('1.5')
  await expect(pdf).toBeDisabled()
  await count.fill('2')
  await expect(page.getByText('2 × 80 = 160 labels')).toBeVisible()
  const letter = await PDFDocument.load((await download(page, 'Download PDF')).bytes)
  expect(letter.getPageCount()).toBe(2)
  expect(letter.getPage(0).getSize()).toEqual({ width: 612, height: 792 })
  await page.getByRole('button', { name: 'Custom paper' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Paper height').fill('6')
  await dialog.getByRole('button', { name: 'Use this paper' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByLabel('Rows').fill('10')
  await dialog.getByRole('button', { name: 'Use this paper' }).click()
  await expect(page.getByText('2 × 40 = 80 labels')).toBeVisible()
  const custom = await PDFDocument.load((await download(page, 'Download PDF')).bytes)
  expect(custom.getPageCount()).toBe(2)
  expect(custom.getPage(1).getSize()).toEqual({ width: 612, height: 432 })
})

test('a partly used return address sheet prints only on the labels that are left', async ({ page }) => {
  await open(page, guest)
  await page.getByRole('link', { name: 'Single labels' }).click()
  await page.getByRole('button', { name: 'Return address label' }).click()
  await page.getByRole('textbox', { name: 'Return address', exact: true }).fill('Example\n12 Market St\nExample City')
  const skip = page.getByRole('spinbutton', { name: 'Skip labels on the first sheet' })
  const used = page.locator('rect[data-used]')
  const pdf = page.getByRole('button', { name: 'Download PDF' })
  const stock = page.getByRole('combobox', { name: /^Labels/ })
  const perPage = async () => (await PDFDocument.load((await download(page, 'Download PDF')).bytes)).getPages().map((sheet) =>
    new TextDecoder().decode(decodePDFRawStream((sheet.node.Contents() as PDFArray).lookup(0, PDFRawStream)).decode()).match(/ Do/g)!.length)

  await expect(skip).toHaveValue('0')
  await expect(used).toHaveCount(0)
  await page.getByRole('spinbutton', { name: 'Sheets' }).fill('2')
  await skip.fill('5')
  await expect(page.getByText('2 × 80 − 5 used = 155 labels')).toBeVisible()
  await expect(used).toHaveCount(5)
  // The fifth used label starts the second row of four, under the first.
  expect(await used.nth(4).getAttribute('x')).toBe(await used.nth(0).getAttribute('x'))
  expect(await perPage()).toEqual([75, 80])

  for (const invalid of ['80', '-1', '1.5', '']) {
    await skip.fill(invalid)
    await expect(page.getByText('Skip labels: enter a whole number from 0 to 79.')).toBeVisible()
    await expect(pdf).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Open PDF' })).toBeDisabled()
    await expect(used).toHaveCount(0)
  }
  await skip.fill('79')
  await expect(page.getByText('2 × 80 − 79 used = 81 labels')).toBeVisible()
  await expect(pdf).toBeEnabled()

  // It counts labels on the sheet in hand, so any choice of stock starts full, even the same stock again.
  await stock.selectOption('5195')
  await expect(skip).toHaveValue('0')
  await expect(page.getByText('2 × 60 = 120 labels')).toBeVisible()
  expect(await perPage()).toEqual([60, 60])
  await stock.selectOption('5167')
  await expect(skip).toHaveValue('0')
  await expect(page.getByText('2 × 80 = 160 labels')).toBeVisible()
  await skip.fill('79')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(stock).toHaveValue('5195')
  await expect(skip).toHaveValue('0')
  await stock.selectOption('5165')
  await expect(skip).toHaveCount(0)
  await expect(page.getByText('2 × 1 = 2 labels')).toBeVisible()
  await expect(pdf).toBeEnabled()

  await stock.selectOption('5167')
  await page.getByRole('button', { name: 'Custom paper' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Paper height').fill('6')
  await dialog.getByLabel('Rows').fill('10')
  await dialog.getByRole('button', { name: 'Use this paper' }).click()
  await expect(skip).toHaveValue('0')
  await skip.fill('39')
  await expect(page.getByText('2 × 40 − 39 used = 41 labels')).toBeVisible()
  expect(await perPage()).toEqual([1, 40])
})
