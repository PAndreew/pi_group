// Run against the demo app (VITE_DEMO=true).
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const DEMO_URL = process.env.DEMO_URL || 'http://127.0.0.1:4173/pi_group/'
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(5000)
  await page.goto(DEMO_URL)

  // Context window ring: what remains is green, what is full is red.
  const indicator = page.locator('[aria-label^="Context window"]')
  await indicator.waitFor()
  const stroke = (locator) => locator.evaluate(el => getComputedStyle(el).stroke)
  const circles = indicator.locator('circle')
  assert.match(await indicator.getAttribute('aria-label'), /remaining/)
  assert.equal(await circles.count(), 2)
  const fullColor = await stroke(circles.nth(0))
  const remainingColor = await stroke(circles.nth(1))
  assert.equal(remainingColor, 'oklch(0.596 0.145 163.225)', 'remaining arc is emerald-600 in light')
  assert.equal(fullColor, 'oklch(0.577 0.245 27.325)', 'full track is the red destructive colour in light')
  assert.equal(await circles.nth(1).getAttribute('stroke-dasharray'), '75 100')
  assert.match(await indicator.getAttribute('class'), /text-emerald-600/)

  // Fill the context: nothing remains, so the ring is only the red track and the button is red.
  await page.evaluate(() => window.beezyDemo.event('pi:planner', { type: 'message', message: { role: 'assistant', timestamp: Date.now(), content: 'x', usage: { totalTokens: 200000 } } }))
  await page.waitForFunction(() => document.querySelector('[aria-label^="Context window"]')?.getAttribute('aria-label')?.includes('0%'))
  assert.equal(await circles.count(), 1, 'no green arc when nothing remains')
  assert.equal(await stroke(circles.nth(0)), fullColor)
  assert.match(await indicator.getAttribute('class'), /text-destructive/)

  // Dark theme keeps both colours readable.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(DEMO_URL)
  await indicator.waitFor()
  assert.equal(await stroke(circles.nth(0)), 'oklch(0.704 0.191 22.216)', 'full track is the red destructive colour in dark')
  assert.equal(await stroke(circles.nth(1)), 'oklch(0.765 0.177 163.223)', 'remaining arc is emerald-400 in dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // Profile and settings is a full-height drawer opened from the menu drawer.
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('button', { name: 'Profile and settings' }).click()
  const drawer = page.getByRole('dialog')
  await drawer.waitFor()
  await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).catch(() => {}))
  assert.deepEqual(await drawer.boundingBox(), { x: 0, y: 0, width: 1280, height: 800 }, 'drawer fills the page')
  const text = await drawer.innerText()
  for (const label of ['Alice', 'Profile picture', 'Harness login', 'Change password', 'Theme', 'Language', 'Notifications', 'Sign out']) {
    assert.ok(text.includes(label), `drawer shows ${label}`)
  }
  assert.ok(!text.includes('Manage users'), 'manage users stays in the main menu drawer only')
  assert.equal(await page.getByRole('menu').count(), 0, 'no drop-up menu remains')

  // Theme radio group switches the theme.
  await drawer.getByRole('radio', { name: 'dark' }).click()
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains('dark')))
  await drawer.getByRole('radio', { name: 'light' }).click()
  assert.ok(!(await page.evaluate(() => document.documentElement.classList.contains('dark'))))

  // Language opens as a sub-page and returns.
  await drawer.getByRole('button', { name: 'Language' }).click()
  await drawer.getByRole('radio', { name: 'Magyar' }).click()
  await drawer.getByRole('button', { name: 'Jelszó módosítása' }).waitFor()
  await drawer.getByRole('button', { name: 'Nyelv' }).click()
  await drawer.getByRole('radio', { name: 'English' }).click()
  await drawer.getByRole('button', { name: 'Change password' }).waitFor()

  // A section closes the drawer and opens its dialog.
  await drawer.getByRole('button', { name: 'Change password' }).click()
  await page.getByRole('dialog', { name: 'Change password' }).waitFor()
  await page.keyboard.press('Escape')

  // The notifications switch lives in the drawer.
  await page.goto(DEMO_URL)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('button', { name: 'Profile and settings' }).click()
  const toggle = drawer.getByRole('switch', { name: 'Notifications' })
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.ok((await drawer.innerText()).includes('Notifications: off'))

  // Still fits a phone.
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(DEMO_URL)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('button', { name: 'Profile and settings' }).click()
  assert.ok(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth), 'drawer must not scroll horizontally on mobile')
  console.log('PASS: context ring colours and profile settings drawer')
} finally { await browser.close() }
