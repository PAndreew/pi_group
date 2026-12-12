// Run against the demo app (VITE_DEMO=true).
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ reducedMotion: 'no-preference' })
  await page.goto(process.env.DEMO_URL || 'http://127.0.0.1:4173/pi_group/')
  const status = page.locator('header').getByRole('button', { name: /^Running sessions:/ })
  await status.locator('.bee-idle').waitFor()
  await page.evaluate(() => {
    const key = window.beezyDemo.session('Running bee test', 'running-bee-test')
    window.beezyDemo.event(key, { type: 'status', status: { running: true } })
  })
  const bee = status.locator('.bee-running')
  await bee.waitFor()
  assert.match(await status.getAttribute('aria-label'), /1 running/)
  const badge = status.getByText('1', { exact: true })
  const [badgeBox, beeBox] = await Promise.all([badge.boundingBox(), bee.boundingBox()])
  assert.ok(badgeBox.x + badgeBox.width / 2 < beeBox.x + beeBox.width / 2, 'badge is left of center')
  assert.ok(badgeBox.y + badgeBox.height / 2 > beeBox.y + beeBox.height / 2, 'badge is below center')

  const frames = await bee.evaluate(svg => {
    svg.style.setProperty('--bee-delay', '0s')
    const animations = svg.getAnimations({ subtree: true })
    const style = selector => getComputedStyle(svg.querySelector(selector))
    return [350, 1050, 1750, 2450, 3150, 3850, 6000].map(time => {
      for (const animation of animations) { animation.pause(); animation.currentTime = time }
      assertNoRotation()
      const digits = style('.bee-bits').opacity === '0' ? null : style('.bee-bit-pair').opacity === '1' ? '10' : '01'
      return [style('circle').fill, style('.bee-l1').fill, style('.bee-expression').opacity, digits]
    })
    function assertNoRotation() {
      if ([svg, ...svg.querySelectorAll('g')].some(element => getComputedStyle(element).transform !== 'none' && getComputedStyle(element).transform !== 'matrix(1, 0, 0, 1, 0, 0)')) {
        throw new Error('Running bee should not rotate')
      }
    }
  })
  const black = 'rgb(0, 0, 0)', yellow = 'rgb(255, 255, 68)'
  assert.deepEqual(frames, [
    [black, yellow, '1', null], [yellow, black, '1', null],
    [black, yellow, '1', null], [yellow, black, '1', null],
    [black, yellow, '0', '10'], [black, yellow, '0', '01'], [black, yellow, '1', null],
  ])

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() => document.querySelector('header .bee-running').getAnimations({ subtree: true }).length === 0)
  assert.equal(await bee.locator('.bee-bits').evaluate(element => getComputedStyle(element).opacity), '0')
  assert.ok(await badge.isVisible())
  console.log('Running bee animation, reduced motion, and navbar badge checks passed.')
} finally { await browser.close() }
