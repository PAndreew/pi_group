// End-to-end check of the extension in Chromium against a stand-in Beezy server:
// the login cookie reaches Beezy from the extension and from the side panel's frame, picking sends
// the element and a screenshot, and the answer (with pinned notes) streams back into the bubble.
// Run: node extension/test/e2e.mjs   (uses Playwright from web/node_modules; BROWSER_CHANNEL=msedge for Edge)
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"

const require = createRequire(path.resolve(import.meta.dirname, "../../web/package.json"))
const { chromium } = require("playwright")
const EXTENSION_ID = "kjfklifldbgokchceodboicinnfelnmk"

// ---- A stand-in Beezy: cookie login, /api/auth/me, /api/extension/ask and the session's events
const asks = []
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
  if (url.pathname === "/api/auth/me") return res.end(JSON.stringify({ user: { username: "ada" } }))
  if (url.pathname === "/api/extension/ask" && req.method === "POST") {
    if (req.headers["x-pi-group"] !== "1") return void res.writeHead(403).end("{}")
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      asks.push(JSON.parse(body))
      res.end(JSON.stringify({ key: "pi:1", path: "shop" }))
    })
    return
  }
  if (url.pathname === "/api/sessions/pi%3A1/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    const question = asks.at(-1)?.text ?? ""
    const user = { role: "user", content: [{ type: "text", text: `${question}\n\n<browser-extension>\nnote\n</browser-extension>` }] }
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    send({ type: "state", state: { messages: [user], partial: { role: "assistant", content: [{ type: "toolCall", name: "read" }] }, running: true } })
    setTimeout(() => {
      send({ type: "message", message: { role: "assistant", content: [{ type: "text", text: 'It is red because of **`.danger`** in `src/app.css`.\n\n```page-notes\n[{"selector": "#title", "note": "This heading uses the same colour."}]\n```' }] } })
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

// ---- The extension, with host access granted up front (the options page asks for it at runtime)
const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-extension-"))
const ext = path.join(dir, "extension")
const shots = path.join(dir, "screenshots")
mkdirSync(shots)
cpSync(path.resolve(import.meta.dirname, ".."), ext, { recursive: true, filter: (p) => !p.includes(`${path.sep}test`) })
const manifest = JSON.parse(readFileSync(path.join(ext, "manifest.json"), "utf8"))
manifest.host_permissions = ["<all_urls>"]
writeFileSync(path.join(ext, "manifest.json"), JSON.stringify(manifest))

const context = await chromium.launchPersistentContext(path.join(dir, "profile"), {
  channel: process.env.BROWSER_CHANNEL ?? "chromium",
  headless: true,
  viewport: { width: 1100, height: 760 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
})
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))
  assert.equal(new URL(worker.url()).host, EXTENSION_ID, "the manifest key fixes the extension's ID")
  await worker.evaluate((base) => chrome.storage.sync.set({ base, folder: "", sites: "localhost = shop" }), base)

  const page = await context.newPage()
  worker.on("console", (m) => m.type() === "error" && console.log("[worker]", m.text()))
  await page.goto(`${base}/login`)
  assert.equal(await worker.evaluate((base) => fetch(`${base}/api/auth/me`, { credentials: "include" }).then((r) => r.status), base), 200, "the extension's requests carry the Beezy login")

  // The side panel frames Beezy, signed in.
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${EXTENSION_ID}/panel.html`)
  const frame = await (await panel.waitForSelector("iframe:not([hidden])")).contentFrame()
  await frame.waitForSelector("#who")
  assert.equal(await frame.textContent("#who"), "signed in", "the framed app gets the login cookie")
  await panel.close()

  await page.goto(`http://localhost:${sitePort}/`)
  await page.bringToFront()
  await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` })
    await globalThis.beezyStart(tab, { type: "toggle-pick" })
  }, `http://localhost:${sitePort}/`)
  await page.waitForTimeout(300)
  const save = await page.locator("#save").boundingBox()
  await page.mouse.move(save.x + 10, save.y + 10)
  await page.mouse.move(save.x + 20, save.y + 12)
  await page.screenshot({ path: path.join(shots, "e2e-hover.png") })
  await page.mouse.click(save.x + 20, save.y + 12)
  await page.waitForTimeout(600)
  await page.screenshot({ path: path.join(shots, "e2e-composer.png") })
  assert.equal(await page.title(), "Shop", "a pick does not click the page")
  await page.keyboard.type("Why is this red?")
  await page.keyboard.press("Enter")
  for (let i = 0; i < 50 && !asks.length; i++) await page.waitForTimeout(100)
  assert.equal(asks.length, 1)
  const [ask] = asks
  assert.equal(ask.text, "Why is this red?")
  assert.equal(ask.path, "shop", "the site's folder")
  assert.equal(ask.page.url, `http://localhost:${sitePort}/`)
  assert.equal(ask.refs[0].elements[0].selector, "#save")
  assert.ok(ask.refs[0].image?.length > 100, "a screenshot of the picked area")
  writeFileSync(path.join(shots, "e2e-pick.png"), Buffer.from(ask.refs[0].image, "base64"))
  await page.waitForTimeout(1200)
  await page.screenshot({ path: path.join(shots, "e2e-answer.png") })
  // "Open" never replaces browsing with a Beezy tab; without a gesture the bubble says how to open the panel.
  const pages = context.pages().length
  await page.mouse.click(304, 199)
  await page.waitForTimeout(500)
  assert.equal(context.pages().length, pages, "no new tab")
  assert.equal(await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }).then((c) => c.length)), 1, "the click opened the side panel")
  // Where the browser refuses (Edge without its own gesture), the bubble explains instead.
  await worker.evaluate(async () => {
    // Close the panel, then make opening fail.
    await chrome.sidePanel.setOptions({ enabled: false })
    await chrome.sidePanel.setOptions({ enabled: true })
    chrome.sidePanel.open = () => Promise.reject(new Error("needs a user gesture"))
  })
  await page.mouse.click(304, 199)
  await page.waitForTimeout(500)
  assert.equal(context.pages().length, pages, "still no new tab")
  assert.equal(await worker.evaluate(() => chrome.storage.session.get("panelHash").then((v) => v.panelHash)), "#f=shop&s=pi%3A1", "the panel shows this conversation when opened")
  await page.screenshot({ path: path.join(shots, "e2e-open.png") })
  // The note the answer pinned to the heading opens from its number.
  const title = await page.locator("#title").boundingBox()
  await page.mouse.click(Math.max(12, title.x), Math.max(12, title.y))
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(shots, "e2e-note.png") })

  // After a reload, the toolbar button brings the conversation back.
  await page.reload()
  await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` })
    await globalThis.beezyStart(tab, { type: "toggle-pick" })
  }, `http://localhost:${sitePort}/`)
  await page.keyboard.press("Escape")
  await page.waitForTimeout(1200)
  await page.screenshot({ path: path.join(shots, "e2e-restored.png") })
  console.log(`extension e2e: ok (screenshots in ${shots})`)
} finally {
  await context.close()
  beezy.close()
  site.close()
}
