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
    const input = page.locator('textarea')
    const insert = async (before, token, after, label, expected, key) => {
      await input.fill(`${before}${after}`)
      await input.press('End')
      for (let i = 0; i < after.length; i++) await input.press('ArrowLeft')
      await input.pressSequentially(token)
      const option = page.getByRole('option').filter({ hasText: label })
      await option.waitFor()
      if (key) await input.press(key)
      else await option.click()
      assert.equal(await input.inputValue(), expected)
      assert.equal(await input.evaluate(el => el.selectionStart), expected.length - after.length + 1)
    }
    await insert('Check ', '#gp', ' now', '#gpu', 'Check #gpu now', 'Enter')
    await input.press('Home')
    await input.press('Shift+End')
    await input.press('Backspace')
    assert.equal(await input.inputValue(), '', 'machine reference is part of the editable text')
    await insert('Ask ', '@Ali', ' now', 'Alice', 'Ask @Alice now')
    await insert('Ask ', '@Agent', ' now', 'Agent One', 'Ask @Agent\u00a0One now')
    await insert('Open ', '$notes', ' now', '/work docs/notes.md', 'Open `work docs/notes.md` now')
    const folder = session ? '`work docs/src/`' : '$work\u00a0docs/src'
    await insert('Check ', '$src', ' now', '/work docs/src', `Check ${folder} now`)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('textarea').value === '')
    assert.equal((await page.locator('[data-sent]').textContent()).trim(), session ? 'Check work docs/src/ now' : 'Check now')
    await page.close()
  }
  console.log('PASS: machines, files, folders, people and agents are inserted inline at the caret')
} finally { await browser.close() }
