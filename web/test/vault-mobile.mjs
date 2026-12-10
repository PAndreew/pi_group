import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
  const description = `Use this token for ${'a'.repeat(240)}`
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/vault/status')) return route.fulfill({ json: { configured: true, reachable: true } })
    if (path.endsWith('/vault/secrets')) return route.fulfill({ json: { secrets: [{ key: 'API_TOKEN', description }] } })
    return route.fulfill({ json: { projects: [] } })
  })
  await page.goto(`${process.env.TEST_URL || 'http://127.0.0.1:5173'}/test/fixtures/folder-composer.html?vault`)
  const dialog = page.getByRole('dialog', { name: 'Secret vault' })
  const text = dialog.getByText(description, { exact: true })
  await text.waitFor()
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), 'vault dialog must not scroll horizontally')
  assert.ok(await text.evaluate(el => el.clientHeight > 2 * parseFloat(getComputedStyle(el).lineHeight)), 'unbroken text wraps onto multiple lines')
  const edit = await dialog.getByRole('button', { name: 'Edit API_TOKEN' }).boundingBox()
  assert.ok(edit.x >= 0 && edit.x + edit.width <= 320, 'secret actions stay on screen')
  console.log('PASS: long vault description wraps and actions stay visible on mobile')
} finally { await browser.close() }
