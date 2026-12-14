import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const admin = { id: 'admin', username: 'admin', role: 'admin' }
  const username = 'long-username-' + 'x'.repeat(240)
  const member = { id: 'member', username, role: 'member' }
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const data = {
      '/api/auth/me': { user: admin },
      '/api/tenants': { tenants: [] },
      '/api/users': { users: [admin, member] },
      '/api/users/directory': { users: [admin, member] },
      '/api/harnesses': { harnesses: [] },
      '/api/projects': { projects: [] },
      '/api/projects/moves': { moves: [] },
      '/api/chats': { chats: [] },
      '/api/jobs': { jobs: [] },
      '/api/sessions/active': { sessions: [] },
      '/api/applets': { applets: [] },
      '/api/agents': { mine: [], others: [] },
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173')
  await page.getByRole('button', { name: 'Open navigation' }).tap()
  await page.getByRole('button', { name: 'Profile and settings' }).tap()
  await page.getByRole('menuitem', { name: 'Manage users' }).tap()
  const dialog = page.getByRole('dialog', { name: 'Users', exact: true })
  const name = dialog.getByText(username, { exact: true })
  await name.waitFor()
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), 'users dialog must not scroll horizontally')
  assert.ok(await name.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), 'long username must display an ellipsis')
  assert.equal(await name.getAttribute('title'), username, 'the full username remains available')
  const row = name.locator('..')
  for (const control of [row.getByRole('combobox'), row.getByRole('button', { name: `Reset password of ${username}` }), row.getByRole('button', { name: `Delete ${username}` })]) {
    const box = await control.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 320, 'row controls stay on screen')
  }
  console.log('PASS: long username truncates and row controls stay visible on mobile')
} finally { await browser.close() }
