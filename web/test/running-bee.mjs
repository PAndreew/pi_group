// Run against the demo app (VITE_DEMO=true).
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    let seed = 42
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  })
  await page.clock.install()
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
    return [0, 570, 1350, 3300].map(time => {
      for (const animation of animations) { animation.pause(); animation.currentTime = time }
      assertNoRotation()
      return [style('.bee-l0').fill, style('.bee-l3').fill, style('.bee-eyes').fill, style('.bee-bits').opacity]
    })
    function assertNoRotation() {
      if ([svg, ...svg.querySelectorAll('g')].some(element => getComputedStyle(element).transform !== 'none' && getComputedStyle(element).transform !== 'matrix(1, 0, 0, 1, 0, 0)')) {
        throw new Error('Running bee should not rotate')
      }
    }
  })
  const black = 'rgb(0, 0, 0)', yellow = 'rgb(255, 255, 68)'
  assert.deepEqual(frames, [
    [black, yellow, black, '0'], [yellow, yellow, black, '0'],
    [yellow, black, yellow, '0'], [black, yellow, black, '1'],
  ])

  const bitPaths = bee.locator('.bee-bits > path')
  const pairs = new Set()
  for (let frame = 0; frame < 32; frame++) {
    await page.clock.runFor(90)
    pairs.add(await bitPaths.evaluateAll(([left, right]) => [left, right].map(path => Number(!path.getAttribute('d').startsWith('M0'))).join('')))
  }
  assert.deepEqual([...pairs].sort(), ['00', '01', '10', '11'])
  assert.ok(await bee.evaluate(svg => [...svg.querySelectorAll('.bee-bits path')].slice(0, 2)
    .every(path => path.getBBox().height === svg.querySelector('.bee-eyes').getBBox().height)))

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() => document.querySelector('header .bee-running').getAnimations({ subtree: true }).length === 0)
  assert.equal(await bee.locator('.bee-bits').evaluate(element => getComputedStyle(element).opacity), '0')
  assert.ok(await badge.isVisible())
  console.log('Running bee animation, reduced motion, and navbar badge checks passed.')
} finally { await browser.close() }
