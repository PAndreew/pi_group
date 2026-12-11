// End-to-end check of the extension in Chromium against a stand-in Beezy server: the login cookie
// reaches Beezy from the extension, the chat bar and the side panel; picking sends the element and
// a screenshot; the answer streams into the bar (the web app's components) and pins a note on the
// page; the footer follows the session; the bar comes back after a reload and can come with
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
/** Open event streams per session key, the query each came with, and stop requests. */
const streams = new Map()
const streamQueries = []
const aborts = []
/** Empty sessions made by the bar's + (POST /api/extension/session). */
const made = []
/** Questions per session key. */
const sessions = new Map()
/** A session's conversation as the event stream tells it: everything so far, then the answer to the last question. */
function play(key, send) {
  const mine = sessions.get(key) ?? []
  if (!mine.length) return send({ type: "state", state: { messages: [], partial: null, running: false } })
  const user = (a, i) => ({ role: "user", timestamp: 10 * i + 1, content: [{ type: "text", text: `${a.text}\n\n<browser-extension>\nnote\n</browser-extension>` }] })
  const answer = (i) => ({ role: "assistant", timestamp: 10 * i + 2, provider: "demo", model: "model-a", usage: { totalTokens: 2000 }, content: [{ type: "text", text: 'It is red because of **`.danger`** in `src/app.css`.\n\n```page-notes\n[{"selector": "#title", "note": "This heading uses the same colour."}]\n```' }] })
  const done = mine.slice(0, -1).flatMap((a, i) => [user(a, i), answer(i)])
  send({ type: "state", state: { messages: [...done, user(mine.at(-1), mine.length - 1)], partial: { role: "assistant", content: [{ type: "toolCall", name: "read" }] }, running: true, model: { provider: "demo", id: "model-a" } } })
  // A long run: it only ends when stopped.
  if (/slow/.test(mine.at(-1)?.text ?? "")) return
  setTimeout(() => {
    send({ type: "message", message: answer(mine.length - 1) })
    send({ type: "partial", partial: null })
    send({ type: "status", status: { running: false, runningTools: [] } })
  }, 400)
}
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
  if (url.pathname === "/") return res.end(`<!doctype html><title>Beezy</title><p id="who">${signedIn ? "signed in" : "signed out"}</p><script>
    // Like the app (useRoute): in the side panel, say what is open.
    const tell = () => parent !== window && parent.postMessage({ type: "beezy-route", hash: location.hash }, "*")
    tell(); addEventListener("hashchange", tell)</script>`)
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
      // Like Beezy, the new question reaches whoever already follows the session.
      for (const send of streams.get(key) ?? []) play(key, send)
    })
    return
  }
  if (url.pathname === "/api/extension/session" && req.method === "POST") {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      const { path, projectId } = JSON.parse(body)
      const key = `pi:${sessions.size + 1}`
      sessions.set(key, [])
      made.push({ key, path, projectId })
      res.end(JSON.stringify({ key, path }))
    })
    return
  }
  if (url.pathname === "/api/harnesses/pi/models") return res.end(JSON.stringify({ models: [
    { provider: "demo", id: "model-a", name: "Demo Model A", contextWindow: 10000 },
    { provider: "demo", id: "model-b", name: "Demo Model B", contextWindow: 8000 },
  ] }))
  const summary = /^\/api\/sessions\/pi%3A(\d+)$/.exec(url.pathname)
  if (summary) return res.end(JSON.stringify({ session: { key: `pi:${summary[1]}`, harness: "pi", name: summary[1] === "1" ? "Checkout review" : undefined, path: "shop", projectId: "shop" } }))
  const abort = /^\/api\/sessions\/pi%3A(\d+)\/abort$/.exec(url.pathname)
  if (abort && req.method === "POST") {
    aborts.push(`pi:${abort[1]}`)
    for (const send of streams.get(`pi:${abort[1]}`) ?? []) send({ type: "status", status: { running: false, runningTools: [] } })
    return res.end("{}")
  }
  const events = /^\/api\/sessions\/pi%3A(\d+)\/events$/.exec(url.pathname)
  if (events) {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    const key = `pi:${events[1]}`
    streamQueries.push(url.search)
    streams.set(key, [...(streams.get(key) ?? []), send])
    req.on("close", () => streams.set(key, (streams.get(key) ?? []).filter((s) => s !== send)))
    play(key, send)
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
  const problems = []
  const watchWorker = (w) => w.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return
    console.log("[worker]", m.text())
    if (/Duplicate script ID|Only permissions specified/.test(m.text())) problems.push(m.text())
  })
  watchWorker(worker)
  assert.equal(new URL(worker.url()).host, EXTENSION_ID, "the manifest key fixes the extension's ID")
  await worker.evaluate((base) => chrome.storage.sync.set({ base, folder: "", sites: "localhost = shop" }), base)

  const page = await context.newPage()
  page.on("pageerror", (e) => {
    console.log("[page]", e.stack)
    problems.push(e.message)
  })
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
  await bar.waitForSelector('textarea[placeholder*="Shop"]')
  assert.equal(await bar.$('select[aria-label="Project"]'), null, "no project picker")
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
  await bar.waitForSelector('text=Checkout review')
  await bar.waitForSelector('text=Pi · Demo Model A')
  await bar.click('summary[aria-label*="80% remaining"]')
  await bar.waitForSelector('text=8,000 of 10,000 tokens left')
  await bar.click('summary[aria-label*="80% remaining"]')
  for (const send of streams.get("pi:1") ?? []) send({ type: "status", status: { running: false, name: "Renamed checkout", model: { provider: "demo", id: "model-b" } } })
  await bar.waitForSelector('text=Renamed checkout')
  await bar.waitForSelector('text=Pi · Demo Model B')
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
  await barB.waitForSelector('form button[type="submit"]:enabled')
  await barB.press("textarea", "Enter")
  await waitFor(() => asks.length === 2, "the question from the other site")
  assert.equal(asks[1].key, "pi:1", "same conversation")
  assert.equal(asks[1].projectId, "shop", "in the conversation's project")
  assert.equal(asks[1].page.url, elsewhere)
  await barB.waitForSelector("text=And on this site?")
  await tabB.waitForTimeout(600)
  await shot(tabB, "5-other-site")

  // + starts a new, empty session (opened in Beezy's side panel, Beezy being closed), for every tab.
  await barB.click('[aria-label="New conversation"]')
  await waitFor(() => made.length === 1, "the new empty session")
  assert.equal(made[0].projectId, "shop")
  await barB.fill("textarea", "Fresh start")
  await barB.press("textarea", "Enter")
  await waitFor(() => asks.length === 3, "the new conversation's question")
  assert.equal(asks[2].key, made[0].key, "asked in the new session")
  await page.bringToFront()
  await waitFor(async () => (await bar.$("text=Fresh start")) && !(await bar.$("text=Why is this red?")), "the first tab to follow the new conversation")
  await tabB.bringToFront()

  await barB.getByText('New session', { exact: true }).waitFor()
  assert.equal(await barB.$('text=Checkout review'), null, "the previous session title is gone")

  // Folded, the bar is a small button at the bottom right, in every tab.
  const bar1 = bar
  await barB.press("textarea", "Escape")
  await page.bringToFront()
  await waitFor(async () => !(await bar1.$("textarea")), "the first tab's bar to fold too")
  await shot(page, "6-folded")

  // After a reload, the toolbar button brings the conversation back.
  await page.reload()
  await start()
  await waitFor(() => barFrame()?.$("text=Fresh start"), "the restored conversation")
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
  assert.deepEqual(problems, [], "saving the settings logs no errors (no duplicate script registration)")

  // Picking from the bar's own ⌖ in a bar that came with the page (no toolbar click, which injects
  // the picker afresh): the page's picker must be there (pick-main.js and pick-local.js are separate
  // files; one file registered for both worlds was injected only once). And when a page lost it,
  // the pick puts it back.
  {
    const otherBar = other.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
    assert.equal(await other.evaluate(() => typeof window.__beezyPick), "function", "the page has its picker")
    assert.deepEqual(
      (await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).map((r) => [r.id, r.js.join(","), r.world]),
      [["beezy-page", "pick-main.js", "MAIN"], ["beezy-bar", "pick-local.js,content.js", "ISOLATED"]],
      "page scripts registered per world",
    )
    for (const lose of [false, true]) {
      if (lose) await other.evaluate(() => delete window.__beezyPick)
      await otherBar.click('[aria-label="Pick elements"]')
      const h1 = await other.$("h1")
      const b = await h1.boundingBox()
      await other.mouse.move(b.x + 10, b.y + b.height / 2)
      await other.mouse.click(b.x + 12, b.y + b.height / 2)
      await waitFor(() => otherBar.$("text=Checkout"), `a pick chip${lose ? " after the page lost its picker" : ""}`)
      await otherBar.click('[aria-label="Remove pick"]').catch(() => {})
    }
  }

  // Stopping a run, a session deleted in Beezy, and a new session, all from the bar.
  {
    const otherBar = other.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
    assert.ok(streamQueries.length && streamQueries.every((q) => q === "?passive=1"), "the bar follows passively, so it never blocks deleting the session")
    await otherBar.fill("textarea", "Do something slow")
    await otherBar.waitForSelector('form button[type="submit"]:enabled')
    await otherBar.press("textarea", "Enter")
    const stop = otherBar.locator('form button[aria-label="Pause the agent"]')
    await stop.waitFor()
    assert.equal(await otherBar.$('form button[type="submit"]'), null, "Pause replaces Send")
    assert.equal(await otherBar.$('[aria-label="New session"]'), null, "no new session button while it runs")
    const running = await worker.evaluate(() => chrome.storage.session.get("thread").then((v) => v.thread.key))
    const asksWhileRunning = asks.length
    await otherBar.fill("textarea", "Keep this draft")
    await otherBar.press("textarea", "Enter")
    await stop.click()
    await waitFor(() => aborts.includes(running), "the stop request")
    await otherBar.waitForSelector('form button[type="submit"][aria-label="Send"]:enabled')
    assert.equal(asks.length, asksWhileRunning, "Enter does not send while Pause is shown")
    assert.equal(await otherBar.locator("textarea").inputValue(), "Keep this draft")
    await waitFor(() => otherBar.$('[aria-label="New session"]'), "the new session button")
    await shot(other, "9a-stopped")

    // Deleted in Beezy: the bar starts over, and the next question starts a new session.
    for (const send of streams.get(running) ?? []) send({ type: "deleted", by: "ada" })
    await waitFor(async () => (await worker.evaluate(() => chrome.storage.session.get("thread").then((v) => v.thread ?? null))) === null, "no conversation after the deletion")
    await waitFor(async () => !(await otherBar.$("text=Do something slow")), "the bar to start over after the deletion")
    await otherBar.fill("textarea", "After the deletion")
    await otherBar.press("textarea", "Enter")
    await waitFor(() => asks.at(-1)?.text === "After the deletion", "the next question")
    assert.equal(asks.at(-1).key, undefined, "a new session after the deletion")
    await waitFor(() => otherBar.$('[aria-label="New session"]'), "the new session button again")

    // New session straight from the bar, without opening an answer.
    const madeBefore = made.length
    await otherBar.click('[aria-label="New session"]')
    await waitFor(() => made.length === madeBefore + 1, "New session to make one")
    await otherBar.waitForSelector(`[data-session="${made.at(-1).key}"]`)
    await otherBar.fill("textarea", "Fresh start")
    await otherBar.press("textarea", "Enter")
    await waitFor(() => asks.at(-1)?.text === "Fresh start", "the question after New session")
    assert.equal(asks.at(-1).key, made.at(-1).key, "New session starts a new one")
  }

  // Beezy open in a tab: the bar talks to the session it shows; on its home page the next question
  // starts a new, untitled session that Beezy then opens; + opens its new session there too.
  {
    const otherBar = other.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
    const thread = () => worker.evaluate(() => chrome.storage.session.get("thread").then((v) => v.thread ?? null))
    const app = await context.newPage()
    await app.goto(`${base}/#f=shop&s=pi%3A1`)
    await other.bringToFront()
    await waitFor(async () => (await thread())?.key === "pi:1", "the bar to follow the session open in Beezy")
    await waitFor(() => otherBar.$("text=And on this site?"), "the open session's conversation in the bar")
    await otherBar.fill("textarea", "Into the open session")
    await otherBar.waitForSelector('form button[type="submit"]:enabled')
    await otherBar.press("textarea", "Enter")
    await waitFor(() => asks.at(-1)?.text === "Into the open session", "the question to the open session")
    assert.equal(asks.at(-1).key, "pi:1", "asked in the session Beezy shows")

    await app.goto(`${base}/`)
    await other.bringToFront()
    await waitFor(async () => (await thread()) === null, "Beezy's home page to leave the bar without a session")
    await otherBar.fill("textarea", "From Beezy's home")
    await otherBar.press("textarea", "Enter")
    await waitFor(() => asks.at(-1)?.text === "From Beezy's home", "the question from Beezy's home")
    assert.equal(asks.at(-1).key, undefined, "a new session")
    assert.equal(asks.at(-1).untitled, true, "untitled, like one started in Beezy")
    const started = (await waitFor(async () => (await thread())?.key, "the new session"), await thread()).key
    await waitFor(() => new URLSearchParams(new URL(app.url()).hash.slice(1)).get("s") === started, "Beezy to open the new session")

    const madeBefore = made.length
    await otherBar.click('[aria-label="New session"]')
    await waitFor(() => made.length === madeBefore + 1, "+ to make a session")
    await waitFor(() => new URLSearchParams(new URL(app.url()).hash.slice(1)).get("s") === made.at(-1).key, "Beezy to open the session made by +")
    assert.equal(context.pages().includes(app), true, "in the same tab, no new one")
    await app.close()

    // Beezy in the side panel (here a panel page in a tab): it counts too, and comes first.
    await worker.evaluate(() => chrome.storage.session.set({ panelHash: "#f=shop&s=pi%3A1" }))
    const side = await context.newPage()
    await side.goto(`chrome-extension://${EXTENSION_ID}/panel.html`)
    await other.bringToFront()
    await waitFor(async () => (await thread())?.key === "pi:1", "the bar to follow the session in the side panel")
    await side.close()
  }

  // A bar from an older version, cut off by an extension reload, that keeps putting itself back on
  // top of the page (what 0.1.0 did): the new bar must hide it and stay clickable.
  const zombiePage = await context.newPage()
  await zombiePage.goto(`${siteUrl}?zombie`)
  await zombiePage.evaluate(() => {
    const z = document.createElement("beezy-overlay")
    z.setAttribute("style", "all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;")
    const root = z.attachShadow({ mode: "closed" })
    root.innerHTML = '<div style="position:fixed;inset:0;background:rgb(255 0 0 / .05)"></div>'
    document.documentElement.append(z)
    setInterval(() => { if (!z.isConnected) document.documentElement.append(z) }, 500)
  })
  await waitFor(() => zombiePage.frames().some((f) => f.url().includes("/overlay/extension-overlay.html")), "the bar next to the old one")
  await zombiePage.waitForTimeout(1500)
  const zombieBar = zombiePage.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
  const box = await (await zombiePage.$("beezy-overlay:not([style*='display: none'])")) && (await zombiePage.evaluate(() => {
    const visible = [...document.querySelectorAll("beezy-overlay")].filter((el) => getComputedStyle(el).display !== "none")
    return visible.length
  }))
  assert.equal(box, 1, "only the new bar is visible")
  await zombieBar.click("textarea")
  await zombieBar.fill("textarea", "typed past the old bar")
  assert.equal(await zombieBar.inputValue("textarea"), "typed past the old bar", "the bar takes clicks and typing")
  await zombiePage.close()

  // Dragging: the open bar by its grip, remembered for the site; double-click puts it back.
  {
    const dragPage = await context.newPage()
    await dragPage.goto(`${siteUrl}?drag`)
    await waitFor(() => dragPage.frames().some((f) => f.url().includes("/overlay/extension-overlay.html")), "the bar to drag")
    const dragBar = () => dragPage.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
    await waitFor(() => dragBar().$("textarea"), "the open bar")
    const frameBox = async () => (await (await dragBar().frameElement()).boundingBox())
    // Wait until the bar has settled (the conversation loads into it): right after a frame changes
    // size, the browser can send a press to the page under it instead.
    let before = await frameBox()
    for (let i = 0; i < 20; i++) {
      await dragPage.waitForTimeout(250)
      const now = await frameBox()
      if (JSON.stringify(now) === JSON.stringify(before)) break
      before = now
    }
    const grip = await (await dragBar().$('[aria-label="Move the bar"]')).boundingBox()
    // Playwright gives boxes of elements in frames in the page's coordinates already.
    const gx = grip.x + grip.width / 2
    const gy = grip.y + grip.height / 2
    await dragPage.mouse.move(gx, gy)
    await dragPage.mouse.down()
    await dragPage.mouse.move(gx - 150, gy - 200, { steps: 8 })
    await dragPage.mouse.up()
    await dragPage.waitForTimeout(300)
    const after = await frameBox()
    // The bar is anchored by its bottom edge (answers grow it upwards): compare bottoms.
    const bottom = (b) => b.y + b.height
    assert.ok(Math.abs(after.x - (before.x - 150)) < 4 && Math.abs(bottom(after) - (bottom(before) - 200)) < 4, `the bar follows the grip (${JSON.stringify(before)} -> ${JSON.stringify(after)})`)
    await shot(dragPage, "9-dragged")
    await dragPage.reload()
    await waitFor(() => dragBar()?.$("textarea"), "the bar after a reload")
    await dragPage.waitForTimeout(500)
    const kept = await frameBox()
    assert.ok(Math.abs(kept.x - after.x) < 4 && Math.abs(bottom(kept) - bottom(after)) < 4, "the spot is kept for the site")
    await (await dragBar().$('[aria-label="Move the bar"]')).dblclick()
    await dragPage.waitForTimeout(300)
    const reset = await frameBox()
    assert.ok(Math.abs(reset.x - before.x) < 4 && Math.abs(bottom(reset) - bottom(before)) < 4, "double-click puts it back")

    // Folded, the button itself drags; a plain click on it still opens the bar.
    await dragBar().press("textarea", "Escape")
    await waitFor(async () => !(await dragBar().$("textarea")), "the bar to fold")
    await dragPage.waitForTimeout(300)
    const foldedBefore = await frameBox()
    const button = await (await dragBar().$("button")).boundingBox()
    await dragPage.mouse.move(button.x + button.width / 2, button.y + button.height / 2)
    await dragPage.mouse.down()
    await dragPage.mouse.move(button.x - 300, button.y - 100, { steps: 8 })
    await dragPage.mouse.up()
    await dragPage.waitForTimeout(300)
    const foldedAfter = await frameBox()
    assert.ok(foldedAfter.x < foldedBefore.x - 250 && bottom(foldedAfter) < bottom(foldedBefore) - 80, `the folded button moves (${JSON.stringify(foldedBefore)} -> ${JSON.stringify(foldedAfter)})`)
    assert.equal(await dragBar().$("textarea"), null, "dragging the button does not open the bar")
    await shot(dragPage, "10-folded-dragged")
    await (await dragBar().$("button")).click()
    await waitFor(() => dragBar().$("textarea"), "a click on the moved button opens the bar")
    await dragBar().press("textarea", "Escape")
    await dragPage.close()
  }

  // Opening the bar again in a tab that has one keeps a single bar.
  await worker.evaluate((url) => chrome.tabs.query({ url }).then(([t]) => globalThis.beezyStart(t, { type: "compose" })), `${siteUrl}?other`)
  await other.waitForTimeout(500)
  assert.equal(await other.evaluate(() => document.querySelectorAll("beezy-overlay").length), 1, "one bar after opening it again")

  // Reloading the extension (what an update or "reload" in edge://extensions does) cuts the bars in
  // open tabs off from it: they remove themselves instead of throwing "Extension context
  // invalidated". (Playwright does not load an unpacked extension back after a reload, so the fresh
  // bar that onInstalled puts into the front tab is not checked here.)
  const otherErrors = []
  other.on("pageerror", (e) => otherErrors.push(e.message))
  other.on("console", (m) => m.type() === "error" && otherErrors.push(m.text()))
  await other.bringToFront()
  await other.evaluate(() => document.querySelector("beezy-overlay").setAttribute("data-old", ""))
  await worker.evaluate(() => chrome.runtime.reload()).catch(() => {})
  await other.mouse.move(200, 200)
  await other.keyboard.press("Shift")
  await other.waitForTimeout(2000)
  const left = await other.evaluate(() => [...document.querySelectorAll("beezy-overlay")].map((el) => el.hasAttribute("data-old")))
  console.log("bars after the extension reload (true = the old one):", left)
  assert.ok(!left.includes(true), "the cut-off bar removed itself")
  // Chromium under Playwright leaves the extension unloaded; Edge loads it back, and then the front
  // tab gets exactly one fresh bar.
  assert.ok(left.length <= 1, "at most one (fresh) bar")
  assert.deepEqual(otherErrors.filter((e) => /context invalidated|Beezy|content\.js/i.test(e)), [], "no errors in the page after the extension reload")
  assert.deepEqual(problems, [], "no errors from the extension")
  console.log(`extension e2e: ok (screenshots in ${shots})`)
} finally {
  await context.close()
  beezy.close()
  site.close()
}
