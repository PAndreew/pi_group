import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  for (const session of [false, true]) {
    const page = await browser.newPage(session ? {} : { viewport: { width: 390, height: 500 }, isMobile: true, hasTouch: true })
    page.setDefaultTimeout(6000)
    const machines = ['gpu', 'build'].map(name => ({ id: name, name, host: `${name}.example.test`, status: { state: 'online' } }))
    await page.route('**/api/**', route => route.fulfill({ json: { users: [], folders: ['work/docs'], machines } }))
    await page.goto(`${process.env.TEST_URL || 'http://127.0.0.1:5173'}/test/fixtures/folder-composer.html${session ? '?session' : ''}`)
    const input = page.locator('textarea')
    const checkReference = async (label, icon, name) => {
      const button = page.getByRole('button', { name: label, exact: true })
      await button.waitFor()
      assert.equal(await button.locator('span').textContent(), name)
      assert.equal(await button.locator(`svg.lucide-${icon}`).count(), 1)
      assert.equal(await button.locator('svg.lucide-trash-2').count(), 1)
      const style = await button.evaluate(el => {
        const { backgroundColor, borderTopWidth, fontSize, fontWeight, color } = getComputedStyle(el)
        return { backgroundColor, borderTopWidth, fontSize, fontWeight, color }
      })
      assert.equal(style.backgroundColor, 'rgba(0, 0, 0, 0)')
      assert.equal(style.borderTopWidth, '0px')
      assert.equal(style.fontSize, await input.evaluate(el => getComputedStyle(el).fontSize))
      assert.equal(style.fontWeight, '400')
      assert.equal(style.color, await page.locator('[data-composer-box]').evaluate(el => {
        const sample = document.createElement('span')
        sample.className = 'text-sky-600'
        el.append(sample)
        const color = getComputedStyle(sample).color
        sample.remove()
        return color
      }))
      return button
    }
    const inline = (reference) => reference.evaluate((button) => {
      const textarea = button.closest('[data-composer-box]').querySelector('textarea')
      const style = getComputedStyle(textarea)
      const textTop = textarea.getBoundingClientRect().top + parseFloat(style.paddingTop)
      return Math.abs(button.getBoundingClientRect().top - textTop) < 2 && parseFloat(style.textIndent) > 0
    })
    let folder
    if (!session) {
      await input.fill('$work')
      await page.getByRole('option').getByText('/work/docs', { exact: true }).click()
      folder = await checkReference('Remove folder work/docs', 'folder', 'work/docs')
      assert.ok(await inline(folder), 'folder stays beside the first line')
    }
    await input.fill('#gp')
    await page.getByRole('option').getByText('#gpu', { exact: true }).waitFor()
    await input.press('Enter')
    const gpu = await checkReference('Remove machine gpu', 'monitor', 'gpu')
    assert.equal(await input.inputValue(), '')
    assert.ok(await inline(gpu), 'machine shares the first line when there is room')
    if (folder) {
      assert.ok(await inline(folder), 'folder and machine fit together')
      await page.setViewportSize({ width: 260, height: 500 })
      await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('textarea')).textIndent) === 0)
      const folderBox = await folder.boundingBox(), inputBox = await input.boundingBox()
      assert.ok(folderBox.y + folderBox.height <= inputBox.y, 'references wrap above the input when there is not enough room')
      await page.setViewportSize({ width: 390, height: 500 })
      await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('textarea')).textIndent) > 0)
      assert.ok(await inline(gpu), 'references rejoin the draft line when resized back')
      await folder.click()
      await folder.waitFor({ state: 'detached' })
    }
    await input.fill('Check status #bu')
    await page.getByRole('option').getByText('#build', { exact: true }).click()
    const build = await checkReference('Remove machine build', 'monitor', 'build')
    await gpu.click()
    assert.equal(await input.inputValue(), 'Check status ')
    assert.equal(await input.evaluate(el => document.activeElement === el), true)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await build.waitFor({ state: 'detached' })
    assert.match(await page.locator('[data-sent]').textContent(), /#build\s+Check status/)
    assert.doesNotMatch(await page.locator('[data-sent]').textContent(), /#gpu/)
    await page.close()
  }
  console.log('PASS: folder and machine references use blue text and icons; machine removal preserves the draft and remaining reference')
} finally { await browser.close() }
