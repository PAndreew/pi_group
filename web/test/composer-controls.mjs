import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(5000)
  const user = { id: 'u', username: 'Tester', role: 'user' }
  const users = [user, { id: 'a', username: 'Alice' }, { id: 's', username: 'Sam' }]
  const models = [{ provider: 'test', id: 'one', name: 'First model' }, { provider: 'test', id: 'two', name: 'Second model' }]
  const base = process.env.TEST_URL || 'http://127.0.0.1:15173'
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = {
      '/api/auth/me': { user },
      '/api/tenants': { active: 'work', tenants: [{ id: 'work', name: 'Work' }] },
      '/api/projects': { projects: [] },
      '/api/projects/moves': { moves: [] },
      '/api/folders/search': { folders: [], chatFolder: 'pi-chat' },
      '/api/harnesses': { harnesses: [{ id: 'pi', ok: true }] },
      '/api/harnesses/pi/models': { models },
      '/api/chats': { chats: [] },
      '/api/users/directory': { users },
    }[path] ?? { sessions: [], jobs: [], applets: [], watches: [], tools: [], commands: [], resources: [] }
    await route.fulfill({ json: body })
  })
  await page.goto(base)
  const editor = page.locator('[data-chat-composer] [data-mention-editor]')
  const mention = page.getByRole('button', { name: 'Mention participants' })
  const model = page.getByRole('button', { name: 'Current session model' })
  const send = page.getByRole('button', { name: 'Send', exact: true })
  const submit = async () => {
    const request = page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/chats')
    await send.click()
    const sent = await request
    await (await sent.response()).finished()
    await page.waitForFunction(() => document.querySelector('[data-chat-composer] [data-mention-editor]')?.textContent === '')
    return sent.postDataJSON()
  }
  const pick = async (name) => {
    await mention.tap()
    assert.equal(await editor.evaluate(el => el === document.activeElement), true)
    assert.equal(await editor.evaluate(() => {
      const { anchorNode, anchorOffset } = getSelection()
      return anchorNode.textContent[anchorOffset - 1]
    }), '@')
    await page.getByRole('option', { name }).tap()
  }

  const more = page.getByRole('button', { name: 'More composer actions' })
  const menu = page.getByRole('menu')
  const composer = page.locator('[data-composer-box]')
  await editor.fill('Check layout')
  const [plusBox, editorBox, mentionBox, sendBox] = await Promise.all([more, editor, mention, send].map(el => el.boundingBox()))
  assert.ok(plusBox.x < editorBox.x && editorBox.x < mentionBox.x && mentionBox.x < sendBox.x, 'plus and right actions flank the editor')
  assert.equal(plusBox.y, sendBox.y, 'actions share a row')
  assert.ok(await composer.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius) >= 26), 'composer has pill-shaped ends')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    window.menuFades = []
    document.addEventListener('animationstart', event => {
      if (event.target.matches('[data-slot="dropdown-menu-content"]')) window.menuFades.push(event.animationName)
    })
  })
  const rotation = () => more.locator('svg').evaluate(el => getComputedStyle(el.parentElement).rotate)
  assert.equal(await rotation(), 'none')
  await more.press('Enter')
  await menu.waitFor()
  await page.waitForFunction(() => window.menuFades.includes('menu-fade-in'))
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[aria-label="More composer actions"] svg').parentElement).rotate === '45deg')
  assert.deepEqual(await menu.getByRole('menuitem').first().evaluate(el => [getComputedStyle(el).fontSize, getComputedStyle(el.querySelector('svg')).width]), ['16px', '20px'])
  assert.equal(await menu.getAttribute('data-side'), 'top', 'actions open upward')
  assert.deepEqual((await menu.getByRole('menuitem').allTextContents()).map(s => s.trim()), ['Attach files', 'Shared browser', 'Take photo'], 'action order')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await more.evaluate(el => el === document.activeElement), 'Escape returns focus to the plus')
  assert.ok(await page.evaluate(() => window.menuFades.includes('menu-fade-out')))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await more.tap()
  await menu.waitFor()
  assert.equal(await menu.evaluate(el => getComputedStyle(el).animationName), 'none')
  assert.equal(await rotation(), '45deg')
  await more.tap()
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await rotation(), 'none')
  for (const [name, capture] of [['Attach files', null], ['Take photo', 'environment']]) {
    await more.tap()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), menu.getByRole('menuitem', { name }).tap()])
    assert.equal(await chooser.element().getAttribute('capture'), capture)
    await menu.waitFor({ state: 'hidden' })
  }
  await editor.fill('')
  await model.filter({ hasText: 'First model' }).click()
  await page.getByRole('menuitem', { name: 'Second model' }).click()
  assert.equal(await model.textContent(), 'Second model')
  const center = await model.evaluate(el => {
    const r = el.getBoundingClientRect(), p = el.closest('[data-chat-composer]').getBoundingClientRect()
    return Math.abs(r.left + r.width / 2 - (p.left + p.width / 2))
  })
  assert.ok(center < 2, `model must be centered, offset ${center}`)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)

  const markdownDraft = '## Ask the agent\n\nKeep **this** and `that`.'
  await editor.fill('## Ask the agent')
  await editor.press('End')
  await editor.press('Shift+Enter')
  await editor.press('Shift+Enter')
  await editor.pressSequentially('Keep **this** and `that`.')
  assert.equal(await editor.textContent(), markdownDraft)
  assert.equal(await composer.locator('.prose-pi').count(), 0, 'Markdown stays plain text in the composer')
  assert.deepEqual(await submit(), { text: markdownDraft, pi: true, userIds: [], harness: 'pi', model: { provider: 'test', id: 'two' }, thinkingLevel: 'off' })

  await editor.fill('Ask both people')
  for (let i = 0; i <= 'Ask both people'.length; i++) await editor.press('ArrowLeft')
  await pick(/Alice/)
  await pick(/Sam/)
  assert.equal(await editor.textContent(), '@Alice @Sam Ask both people')
  assert.deepEqual(await submit(), { text: 'Ask both people', pi: false, userIds: ['a', 's'] })

  await mention.tap()
  await editor.press('A')
  await page.getByRole('option', { name: /Alice/ }).waitFor()
  await editor.press('Tab')
  await pick(/Beezy/)
  await editor.pressSequentially('Work together')
  assert.deepEqual(await submit(), { text: 'Work together', pi: true, userIds: ['a'], harness: 'pi', model: { provider: 'test', id: 'two' }, thinkingLevel: 'off' })
  for (const name of ['More composer actions', /^Switch project:/]) {
    const trigger = page.getByRole('button', { name })
    const backgrounds = []
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await trigger.click()
      await menu.waitFor()
      const image = await menu.evaluate(el => getComputedStyle(el).backgroundImage)
      assert.match(image, /^radial-gradient\(/, `${name}: radial highlight in ${colorScheme}`)
      backgrounds.push(image)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
    }
    assert.notEqual(...backgrounds)
  }
  console.log('PASS: home defaults to Beezy; @ inserts at the caret; touch and keyboard can pick multiple people and Beezy; camera and model controls work')
} finally { await browser.close() }
