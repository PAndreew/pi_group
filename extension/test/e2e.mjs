// End-to-end check of the extension in Chromium against a stand-in Beezy server: the login cookie
// reaches Beezy from the extension, the chat bar and the side panel; picking sends the element and
// a screenshot; the answer streams into the bar (the web app's components) and pins a note on the
// page; the project picker routes questions; the bar comes back after a reload and can come with
// every page. Run: node extension/test/e2e.mjs (Playwright from web/node_modules; build the bar
// first with npm run build:extension; BROWSER_CHANNEL=msedge for an installed Edge).
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"

const require = createRequire(path.resolve(import.meta.dirname, "../../web/package.json"))
const { chromium } = require("playwright")
const EXTENSION_ID = "kjfklifldbgokchceodboicinnfelnmk"

// ---- A stand-in Beezy: cookie login, the few API routes the extension uses, and session events
const asks = []
/** Questions per session key. */
const sessions = new Map()
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
const beezy = http.createServer((req, res) => {
  res.setHeader("X-Frame-Options", "SAMEORIGIN")
  res.setHeader("Content-Security-Policy", `frame-ancestors 'self' chrome-extension://${EXTENSION_ID}`)
  const signedIn = /(?:^|; )pg_session=secret(?:;|$)/.test(req.headers.cookie ?? "")
  const url = new URL(req.url, "http://x")
  if (url.pathname === "/login") {
    res.setHeader("Set-Cookie", "pg_session=secret; Path=/; HttpOnly; SameSite=Lax")
    return res.end("ok")
  }
  if (url.pathname === "/") return res.end(`<!doctype html><title>Beezy</title><p id="who">${signedIn ? "signed in" : "signed out"}</p>`)
  if (!signedIn) return void res.writeHead(401).end(JSON.stringify({ error: "Not logged in" }))
  if (url.pathname === "/api/auth/me") return res.end(JSON.stringify({ user: { username: "ada" }, tenantId: "work" }))
  if (url.pathname === "/api/projects") {
    return res.end(JSON.stringify({ projects: [
      { id: "general", name: "General", folder: "pi-chat", links: [], general: true },
      { id: "shop", name: "Shop", folder: "shop", links: [], general: false },
    ] }))
  }
  if (url.pathname === "/api/extension/ask" && req.method === "POST") {
    if (req.headers["x-pi-group"] !== "1") return void res.writeHead(403).end("{}")
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      const ask = JSON.parse(body)
      asks.push(ask)
      const key = ask.key ?? `pi:${sessions.size + 1}`
      sessions.set(key, [...(sessions.get(key) ?? []), ask])
      res.end(JSON.stringify({ key, path: ask.path }))
    })
    return
  }
  const events = /^\/api\/sessions\/pi%3A(\d+)\/events$/.exec(url.pathname)
  if (events) {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    const mine = sessions.get(`pi:${events[1]}`) ?? []
    const user = (a, i) => ({ role: "user", timestamp: 10 * i + 1, content: [{ type: "text", text: `${a.text}\n\n<browser-extension>\nnote\n</browser-extension>` }] })
    const answer = (i) => ({ role: "assistant", timestamp: 10 * i + 2, content: [{ type: "text", text: 'It is red because of **`.danger`** in `src/app.css`.\n\n```page-notes\n[{"selector": "#title", "note": "This heading uses the same colour."}]\n```' }] })
    const done = mine.slice(0, -1).flatMap((a, i) => [user(a, i), answer(i)])
    send({ type: "state", state: { messages: [...done, user(mine.at(-1), mine.length - 1)], partial: { role: "assistant", content: [{ type: "toolCall", name: "read" }] }, running: true } })
    setTimeout(() => {
      send({ type: "message", message: answer(mine.length - 1) })
      send({ type: "partial", partial: null })
      send({ type: "status", status: { running: false, runningTools: [] } })
    }, 400)
    return
  }
  res.writeHead(404).end("{}")
})
const site = http.createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html")
  res.end(`<!doctype html><title>Shop</title><style>body{font:16px sans-serif;margin:40px} #save{background:#dc2626;color:#fff;padding:10px 20px;border:0}</style>
    <h1 id="title" style="color:#dc2626">Checkout</h1><p>Some text to select on the page.</p><button id="save" onclick="document.title='clicked'">Save</button>`)
})
const beezyPort = await listen(beezy)
const sitePort = await listen(site)
const base = `http://127.0.0.1:${beezyPort}`
const siteUrl = `http://localhost:${sitePort}/`

// ---- The extension, with host access granted up front (the options page asks for it at runtime)
const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-extension-"))
const ext = path.join(dir, "extension")
const shots = path.join(dir, "screenshots")
mkdirSync(shots)
cpSync(path.resolve(import.meta.dirname, ".."), ext, { recursive: true, filter: (p) => !p.includes(`${path.sep}test`) })
const manifest = JSON.parse(readFileSync(path.join(ext, "manifest.json"), "utf8"))
// Everything the extension requests at runtime must be declared, or the browser refuses it outright.
assert.deepEqual(manifest.optional_host_permissions, ["<all_urls>"], "all sites (the every-page setting) and the Beezy address can be requested")
manifest.host_permissions = ["<all_urls>"]
writeFileSync(path.join(ext, "manifest.json"), JSON.stringify(manifest))

const context = await chromium.launchPersistentContext(path.join(dir, "profile"), {
  channel: process.env.BROWSER_CHANNEL ?? "chromium",
  headless: true,
  viewport: { width: 1100, height: 760 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
})
const shot = (page, name) => page.screenshot({ path: path.join(shots, `${name}.png`) })
const waitFor = async (check, what) => {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for ${what}`)
}
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))
  worker.on("console", (m) => m.type() === "error" && console.log("[worker]", m.text()))
  assert.equal(new URL(worker.url()).host, EXTENSION_ID, "the manifest key fixes the extension's ID")
  await worker.evaluate((base) => chrome.storage.sync.set({ base, folder: "", sites: "localhost = shop" }), base)

  const page = await context.newPage()
  page.on("pageerror", (e) => console.log("[page]", e.message))
  await page.goto(`${base}/login`)
  assert.equal(await worker.evaluate((base) => fetch(`${base}/api/auth/me`, { credentials: "include" }).then((r) => r.status), base), 200, "the extension's requests carry the Beezy login")

  // The side panel frames Beezy, signed in.
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${EXTENSION_ID}/panel.html`)
  const frame = await (await panel.waitForSelector("iframe:not([hidden])")).contentFrame()
  await frame.waitForSelector("#who")
  assert.equal(await frame.textContent("#who"), "signed in", "the framed app gets the login cookie")
  await panel.close()

  const start = (url = siteUrl) => worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` })
    await globalThis.beezyStart(tab, { type: "toggle-pick" })
  }, url)
  const barOf = (p) => p.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
  const barFrame = () => barOf(page)

  await page.goto(siteUrl)
  await page.bringToFront()
  await start()
  await waitFor(() => barFrame()?.$("textarea"), "the chat bar")
  const bar = barFrame()
  await bar.waitForSelector("textarea")
  await waitFor(async () => (await bar.$eval("select", (s) => s.value)) === "shop", "the site's project")
  const save = await page.locator("#save").boundingBox()
  await page.mouse.move(save.x + 10, save.y + 10)
  await page.mouse.move(save.x + 20, save.y + 12)
  await shot(page, "1-hover")
  await page.mouse.click(save.x + 20, save.y + 12)
  await bar.waitForSelector("text=button")
  assert.equal(await page.title(), "Shop", "a pick does not click the page")
  await waitFor(async () => (await bar.getAttribute('[aria-label="Pick elements"]', "aria-pressed")) === "false", "picking to stop after a pick")
  await shot(page, "2-picked")
  await bar.fill("textarea", "Why is this red?")
  await bar.press("textarea", "Enter")
  await waitFor(() => asks.length === 1, "the question")
  const [ask] = asks
  assert.equal(ask.text, "Why is this red?")
  assert.equal(ask.projectId, "shop")
  assert.equal(ask.path, "shop", "the site's folder, inside the project")
  assert.equal(ask.page.url, siteUrl)
  assert.equal(ask.refs[0].elements[0].selector, "#save")
  assert.ok(ask.refs[0].image?.length > 100, "a screenshot of the picked area")
  await bar.waitForSelector("text=It is red because of")
  assert.equal(await bar.textContent("strong code, b code, code"), ".danger", "the app's Markdown")
  assert.equal(await bar.$("text=page-notes"), null, "the notes block is not shown as text")
  await page.waitForTimeout(600)
  await shot(page, "3-answer")

  // The note pinned on the heading opens from its number.
  const title = await page.locator("#title").boundingBox()
  await page.mouse.click(Math.max(12, title.x), Math.max(12, title.y))
  await page.waitForTimeout(200)
  await shot(page, "4-note")

  // The side panel opens from the bar (a gesture in the extension's own page), never a tab.
  const tabs = context.pages().length
  await bar.click('[aria-label="Open in the side panel"]')
  await page.waitForTimeout(500)
  assert.equal(context.pages().length, tabs, "no new tab")
  assert.equal(await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }).then((c) => c.length)), 1, "the side panel is open")
  await worker.evaluate(async () => {
    await chrome.sidePanel.setOptions({ enabled: false })
    await chrome.sidePanel.setOptions({ enabled: true })
  })

  // The conversation goes along to another tab and site.
  const elsewhere = `http://127.0.0.1:${sitePort}/`
  const tabB = await context.newPage()
  await tabB.goto(elsewhere)
  await tabB.bringToFront()
  await start(elsewhere)
  await waitFor(() => barOf(tabB)?.$("text=Why is this red?"), "the conversation in another tab")
  const barB = barOf(tabB)
  await tabB.keyboard.press("Escape")
  await barB.fill("textarea", "And on this site?")
  await barB.press("textarea", "Enter")
  await waitFor(() => asks.length === 2, "the question from the other site")
  assert.equal(asks[1].key, "pi:1", "same conversation")
  assert.equal(asks[1].projectId, "shop", "in the conversation's project")
  assert.equal(asks[1].page.url, elsewhere)
  await barB.waitForSelector("text=And on this site?")
  await tabB.waitForTimeout(600)
  await shot(tabB, "5-other-site")

  // + starts a new conversation, for every tab.
  await barB.click('[aria-label="New conversation"]')
  await barB.fill("textarea", "Fresh start")
  await barB.press("textarea", "Enter")
  await waitFor(() => asks.length === 3, "the new conversation's question")
  assert.equal(asks[2].key, undefined, "a new session")
  await page.bringToFront()
  await waitFor(async () => (await bar.$("text=Fresh start")) && !(await bar.$("text=Why is this red?")), "the first tab to follow the new conversation")
  await tabB.bringToFront()

  // Another project is another conversation.
  const bar1 = bar
  const askBefore = asks.length
  await barB.selectOption("select", "general")
  await barB.fill("textarea", "And in general?")
  await barB.press("textarea", "Enter")
  await waitFor(() => asks.length === askBefore + 1, "the question in another project")
  assert.equal(asks.at(-1).key, undefined, "a new session")
  assert.equal(asks.at(-1).projectId, "general")
  assert.equal(asks.at(-1).path, "pi-chat", "the project's folder, since the site's is not in it")

  // Folded, the bar is a small button at the bottom right, in every tab.
  await barB.press("textarea", "Escape")
  await page.bringToFront()
  await waitFor(async () => !(await bar1.$("textarea")), "the first tab's bar to fold too")
  await shot(page, "6-folded")

  // After a reload, the toolbar button brings the conversation back.
  await page.reload()
  await start()
  await waitFor(() => barFrame()?.$("text=And in general?"), "the restored conversation")
  await page.keyboard.press("Escape")
  await waitFor(async () => (await barFrame().getAttribute('[aria-label="Pick elements"]', "aria-pressed")) === "false", "Esc to stop picking")
  assert.ok(await barFrame().$("textarea"), "Esc while picking does not fold the bar")
  await shot(page, "7-restored")

  // "On every page", switched on in the settings page: the bar comes with the page, no click needed.
  const options = await context.newPage()
  await options.goto(`chrome-extension://${EXTENSION_ID}/options.html`)
  await options.check('input[name="everywhere"]')
  await options.click("button")
  await options.waitForSelector(".status.ok")
  assert.equal(await worker.evaluate(() => chrome.storage.sync.get("everywhere").then((v) => v.everywhere)), true, "the setting is saved")
  await options.close()
  await page.waitForTimeout(500)
  const other = await context.newPage()
  await other.goto(`${siteUrl}?other`)
  await waitFor(() => other.frames().some((f) => f.url().includes("/overlay/extension-overlay.html")), "the bar on a new page")
  await other.waitForTimeout(800)
  await shot(other, "8-everywhere")
  console.log(`extension e2e: ok (screenshots in ${shots})`)
} finally {
  await context.close()
  beezy.close()
  site.close()
}
