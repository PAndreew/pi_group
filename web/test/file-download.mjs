import assert from 'node:assert/strict'
import { chromium, devices, webkit } from 'playwright'

const base = process.env.TEST_URL || 'http://127.0.0.1:5173'
const { defaultBrowserType: _, ...mobile } = devices['iPhone 13']
const fixtures = {
  'Report.pdf': { mime: 'application/pdf', body: '%PDF-1.1 fixture' },
  'Plan é.html': { mime: 'text/html', body: '<!doctype html><h1>Plan</h1>' },
  'Archive.bin': { mime: 'application/octet-stream', body: 'binary\u0000fixture' },
}

async function mockFiles(page, requests) {
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const name = url.searchParams.get('path')?.split('/').pop()
    const file = fixtures[name]
    if (url.pathname === '/api/fs/download' && file) {
      requests.push({ name, navigation: request.isNavigationRequest() })
      return route.fulfill({ contentType: file.mime, body: file.body, headers: { 'Content-Disposition': 'attachment' } })
    }
    if (url.pathname === '/api/fs/raw' && file) return route.fulfill({ contentType: file.mime, body: file.body })
    if (url.pathname === '/api/fs/stat' && file) return route.fulfill({ json: { size: file.body.length, mime: file.mime } })
    if (url.pathname === '/api/fs/diff') return route.fulfill({ json: null })
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 'u', username: 'Tester', role: 'user' } } })
    return route.fulfill({ json: { moves: [], requests: [], chats: [], interactions: [], watches: [], models: [], harnesses: [], projects: [{ id: 'general', name: 'General', general: true, folder: '', links: [] }], tenants: [], jobs: [], applets: [], sessions: [], users: [], entries: [], folders: [], chatFolder: '' } })
  })
}

async function openFile(page, name) {
  await page.goto(`${base}/#file=${encodeURIComponent(`docs/${name}`)}`)
  await page.getByRole('button', { name: 'Close preview' }).waitFor()
  return page.getByRole('button', { name: 'Download file', exact: true }).or(page.getByRole('link', { name: 'Download file', exact: true }))
}

const iosBrowser = await webkit.launch()
try {
  const page = await iosBrowser.newPage({ ...mobile, serviceWorkers: 'block' })
  page.setDefaultTimeout(6000)
  const requests = []
  await mockFiles(page, requests)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => !window.rejectFile && files?.length === 1 })
    Object.defineProperty(navigator, 'share', { value: async ({ files: [file] }) => {
      const active = navigator.userActivation.isActive
      if (window.cancelShare) throw new DOMException('Canceled', 'AbortError')
      window.sharedFile = { name: file.name, type: file.type, body: await file.text(), active }
    } })
  })
  for (const [name, { mime, body }] of Object.entries(fixtures)) {
    const trigger = await openFile(page, name)
    const before = page.url()
    const requested = page.waitForRequest(request => new URL(request.url()).pathname === '/api/fs/download')
    await trigger.click()
    assert.equal((await requested).isNavigationRequest(), false, `${name}: Download must not navigate away from Beezy`)
    const dialog = page.getByRole('dialog', { name: 'Save file' })
    const save = dialog.getByRole('button', { name: 'Open share sheet' })
    if (name.endsWith('.html')) {
      await page.evaluate(() => { window.cancelShare = true })
      await save.click()
      await dialog.waitFor()
      await page.evaluate(() => { window.cancelShare = false })
    }
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.sharedFile), { name, type: mime, body, active: true })
    assert.equal(page.url(), before)
    await trigger.waitFor()
  }
  assert.deepEqual(requests, Object.keys(fixtures).map(name => ({ name, navigation: false })))
  const trigger = await openFile(page, 'Plan é.html')
  const before = page.url()
  await page.evaluate(() => { window.rejectFile = true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Save file' })
  await dialog.getByText('Open Beezy in Safari', { exact: false }).waitFor()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(page.url(), before)
  assert.equal(requests.at(-1).navigation, false)
  console.log('PASS: iOS-style WebKit shares PDF, HTML and binary files without navigating; cancel and unsupported files leave Beezy usable')
} finally { await iosBrowser.close() }

const desktop = await chromium.launch()
try {
  const page = await desktop.newPage({ serviceWorkers: 'block' })
  await mockFiles(page, [])
  const trigger = await openFile(page, 'Plan é.html')
  const downloaded = page.waitForEvent('download')
  await trigger.click()
  assert.equal((await downloaded).suggestedFilename(), 'Plan é.html')
  console.log('PASS: desktop still downloads directly with the original filename')
} finally { await desktop.close() }
