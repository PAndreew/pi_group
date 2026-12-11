import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  for (const session of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 500 }, isMobile: !session, hasTouch: !session })
    page.setDefaultTimeout(6000)
    const machines = [{ id: 'gpu', name: 'gpu', host: 'gpu.example.test', status: { state: 'online' } }]
    const entries = [{ path: 'work docs/src', type: 'dir' }, { path: 'work docs/notes.md', type: 'file' }]
    await page.route('**/api/**', route => route.fulfill({ json: { users: [{ id: '1', username: 'Alice' }], mine: [{ id: '2', nickname: 'Agent One' }], others: [], entries, machines } }))
    await page.goto(`${process.env.TEST_URL || 'http://127.0.0.1:5173'}/test/fixtures/folder-composer.html${session ? '?session' : ''}`)
    const input = page.locator('[data-mention-editor]')
    const insert = async (before, token, after, label, expected, kind, key) => {
      await input.fill(`${before}${after}`)
      await input.press('End')
      for (let i = 0; i < after.length; i++) await input.press('ArrowLeft')
      await input.pressSequentially(token)
      const option = page.getByRole('option').filter({ hasText: label })
      await option.waitFor()
      if (key) await input.press(key)
      else await option.click()
      assert.equal(await input.textContent(), expected)
      assert.equal(await input.evaluate(el => {
        const selection = getSelection()
        const before = document.createRange()
        before.selectNodeContents(el)
        before.setEnd(selection.anchorNode, selection.anchorOffset)
        return before.toString().length
      }), expected.length - after.length + 1)
      const mention = input.locator(`[data-inline-mention="${kind}"]`)
      assert.deepEqual(await mention.evaluate(el => {
        const plain = document.createRange()
        plain.setStart(el.previousSibling, 0)
        plain.setEnd(el.previousSibling, 1)
        const icon = getComputedStyle(el, '::before')
        return {
          sameLine: Math.abs(plain.getBoundingClientRect().top - el.getBoundingClientRect().top) < 2,
          colored: getComputedStyle(el).color !== getComputedStyle(el.parentElement).color,
          hasIcon: icon.maskImage.startsWith('url(') && parseFloat(icon.width) > 0,
        }
      }), { sameLine: true, colored: true, hasIcon: true })
    }
    await insert('Check ', '#gp', ' now', '#gpu', 'Check #gpu now', 'machine', 'Enter')
    await input.press('ControlOrMeta+a')
    await input.press('Backspace')
    assert.equal(await input.textContent(), '', 'machine reference is part of the editable text')
    await insert('Ask ', '@Ali', ' now', 'Alice', 'Ask @Alice now', 'person')
    await insert('Ask ', '@Agent', ' now', 'Agent One', 'Ask @Agent\u00a0One now', 'agent')
    await insert('Open ', '$notes', ' now', '/work docs/notes.md', 'Open `work docs/notes.md` now', 'file')
    const folder = session ? '`work docs/src/`' : '$work\u00a0docs/src'
    await insert('Check ', '$src', ' now', '/work docs/src', `Check ${folder} now`, 'folder')
    await page.setViewportSize({ width: 230, height: 500 })
    assert.ok(await input.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'mentions wrap with text without widening the editor')
    await page.setViewportSize({ width: 1360, height: 500 })
    assert.ok((await page.locator('[data-composer-box]').boundingBox()).width <= 672, 'the composer stays narrow on wide screens')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[data-mention-editor]').textContent === '')
    assert.equal((await page.locator('[data-sent]').textContent()).trim(), session ? 'Check work docs/src/ now' : 'Check now')
    await page.close()
  }
  console.log('PASS: machine, file, folder, person and agent mentions keep their color and icon inline at the caret')
} finally { await browser.close() }
