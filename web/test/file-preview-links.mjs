import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.TEST_URL || 'http://127.0.0.1:5173'
const files = {
  'docs/guide.md': '[Jump to setup](#setup) · [Open notes](../notes.md) · [Open website](https://example.test/guide)\n\n' +
    'Filler paragraph.\n\n'.repeat(60) + '## Setup\n\nSetup instructions.',
  'notes.md': '# Linked notes',
}
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  await page.context().route('https://example.test/**', route => route.fulfill({ contentType: 'text/plain', body: 'External guide' }))
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    const file = files[url.searchParams.get('path')]
    if (url.pathname === '/api/fs/stat' && file) return route.fulfill({ json: { size: file.length, mime: 'text/markdown' } })
    if (url.pathname === '/api/fs/raw' && file) return route.fulfill({ contentType: 'text/plain', body: file })
    if (url.pathname === '/api/fs/diff') return route.fulfill({ json: null })
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 'u', username: 'Tester', role: 'user' } } })
    return route.fulfill({ json: { moves: [], requests: [], chats: [], interactions: [], watches: [], models: [], harnesses: [], projects: [{ id: 'general', name: 'General', general: true, folder: '', links: [] }], tenants: [], jobs: [], applets: [], sessions: [], users: [], entries: [], folders: [], chatFolder: '' } })
  })

  const preview = `${base}/#file=docs%2Fguide.md`
  await page.goto(preview)
  await page.getByRole('link', { name: 'Jump to setup' }).click()
  assert.equal(page.url(), preview, 'a heading link must not replace the file route')
  const heading = page.getByRole('heading', { name: 'Setup', exact: true })
  await heading.waitFor()
  assert.equal(await heading.evaluate(el => document.activeElement === el), true, 'the jump should focus the heading')

  const popup = page.waitForEvent('popup')
  await page.getByRole('link', { name: 'Open website' }).click()
  const external = await popup
  await external.waitForURL('https://example.test/guide', { timeout: 5000 })
  await external.close()
  assert.equal(page.url(), preview, 'external links must leave the file preview open')

  await page.getByRole('link', { name: 'Open notes' }).click()
  await page.waitForURL(`${base}/#file=notes.md`)
  await page.getByRole('heading', { name: 'Linked notes' }).waitFor()
  console.log('PASS: Markdown preview links jump to headings, open external sites in a new tab, and open relative files in Beezy')
} finally { await browser.close() }
