import assert from 'node:assert/strict'
import { chromium, devices, webkit } from 'playwright'

// Run against Vite. Exercise the real terminal widget with a mock PTY socket.
const origin = process.env.TEST_URL || 'http://127.0.0.1:5173'
const iphone = process.env.BROWSER === 'webkit'
const browser = await (iphone ? webkit : chromium).launch({ executablePath: process.env.BROWSER_EXECUTABLE })
try {
  const context = await browser.newContext(iphone ? devices['iPhone 13'] : { viewport: { width: 390, height: 844 }, hasTouch: true })
  if (!iphone) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => console.error(error))
  await page.route('**/__terminal_clipboard_test', (route) => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <div id="root"></div>
    <script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import('/test/fixtures/terminal-clipboard.tsx');
    </script>` }))
  const inputs = []
  let pty
  await page.routeWebSocket('**/api/terminal?*', (socket) => {
    pty = socket
    socket.onMessage((raw) => {
      const message = JSON.parse(raw)
      if (message.type === 'input') inputs.push(message.data)
    })
  })
  await page.goto(`${origin}/__terminal_clipboard_test`)
  await page.getByText('Clipboard test shell').waitFor()
  const waitForInput = (index) => new Promise((resolve, reject) => {
    const check = () => inputs.length > index && (clearInterval(poll), clearTimeout(timer), resolve(inputs[index]))
    const poll = setInterval(check, 10)
    const timer = setTimeout(() => { clearInterval(poll); reject(new Error(`Missing PTY input at ${index}: ${JSON.stringify(inputs)}`)) }, 2000)
    check()
  })

  const keyboard = page.getByRole('group', { name: 'Terminal keyboard' })
  const button = keyboard.getByRole('button', { name: 'Paste from clipboard' })
  await button.waitFor()
  const bounds = await button.boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.width >= 44 && bounds.x + bounds.width <= 390, 'Paste fits in the phone toolbar')
  pty.send('\x1b[?2004h')

  if (!iphone) {
    // Supported shortcuts paste exactly once; Ctrl+C still interrupts the shell.
    await page.locator('.xterm-helper-textarea').focus()
    for (const [index, shortcut] of ['Control+v', 'Control+Shift+v', 'Meta+v'].entries()) {
      const text = `paste ${index}`
      await page.evaluate((text) => navigator.clipboard.writeText(text), text)
      await page.keyboard.press(shortcut)
      assert.equal(await waitForInput(index), `\x1b[200~${text}\x1b[201~`)
    }
    await page.keyboard.press('Control+c')
    assert.equal(await waitForInput(3), '\x03')
    await page.evaluate(() => navigator.clipboard.writeText('echo café\necho hello'))
    await button.tap()
    assert.equal(await waitForInput(4), '\x1b[200~echo café\recho hello\x1b[201~')
    assert.equal(await page.locator('.xterm-helper-textarea').evaluate((el) => document.activeElement === el), true)
  }

  // Fall back to an ordinary field when the browser denies clipboard access.
  await page.evaluate(() => { navigator.clipboard.readText = async () => { throw new DOMException('Denied', 'NotAllowedError') } })
  await button.tap()
  const field = page.getByRole('textbox', { name: 'Paste your text here' })
  await field.fill('manual paste')
  const manual = inputs.length
  await page.getByRole('button', { name: 'Insert into terminal' }).tap()
  assert.equal(await waitForInput(manual), '\x1b[200~manual paste\x1b[201~')
  await field.waitFor({ state: 'hidden' })
  assert.equal(inputs.length, iphone ? 1 : 6, 'each paste produces exactly one PTY input')
  pty.close({ code: 1000, reason: 'Test disconnected' })
  await page.getByText('Test disconnected', { exact: true }).waitFor()
  await button.waitFor()
  assert.equal(await button.isDisabled(), true, 'Paste stays visible while disconnected')
  console.log(`PASS (${iphone ? 'iPhone WebKit' : 'Chromium'}): terminal clipboard controls and permission fallback`)
} finally { await browser.close() }
