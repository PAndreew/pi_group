// Records the README demo of the extension: pick an element, ask, the answer streams in with a
// pinned note, the page updates, and the bar is minimised. A stand-in Beezy answers; nothing runs.
// Next to the page, Beezy's side panel (the web app's demo build) shows the same session live.
// Run: node extension/test/demo.mjs <out-dir> (build the bar first with npm run build:extension).
// It writes numbered PNG frames and frames.json ({ file, ms }); docs/screenshots/make-gif.py turns them into a GIF.
import { spawn } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"

const require = createRequire(path.resolve(import.meta.dirname, "../../web/package.json"))
const { chromium } = require("playwright")
const out = path.resolve(process.argv[2] ?? "demo-frames")
mkdirSync(out, { recursive: true })

const ANSWER = [
  "The button is red because `Checkout.tsx` gives it the `danger` variant, which is meant for destructive actions.",
  "",
  "I switched it to the `primary` variant in `src/pages/Checkout.tsx`, so it now uses the brand green. Hot reload has already applied it.",
  "",
  "```page-notes",
  '[{"selector": "#pay", "note": "Now variant=\\"primary\\" (brand green)."}]',
  "```",
].join("\n")

// ---- A stand-in Beezy with the routes the bar uses
const streams = new Set()
let asked
const beezy = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x")
  if (url.pathname === "/login") {
    res.setHeader("Set-Cookie", "pg_session=secret; Path=/; HttpOnly; SameSite=Lax")
    return res.end("ok")
  }
  if (url.pathname === "/api/auth/me") return res.end(JSON.stringify({ user: { username: "ada" }, tenantId: "work" }))
  if (url.pathname === "/api/projects") return res.end(JSON.stringify({ projects: [{ id: "shop", name: "Shop", folder: "shop", links: [], general: false }] }))
  if (url.pathname === "/api/harnesses/pi/models") return res.end(JSON.stringify({ models: [{ provider: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", contextWindow: 200000 }] }))
  if (url.pathname === "/api/sessions/pi%3A1") return res.end(JSON.stringify({ session: { key: "pi:1", harness: "pi", name: "Checkout button colour", path: "shop", projectId: "shop" } }))
  if (url.pathname === "/api/extension/ask" && req.method === "POST") {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      asked = JSON.parse(body)
      res.end(JSON.stringify({ key: "pi:1", path: "shop" }))
      for (const send of streams) play(send)
      play(toPanel, true)
    })
    return
  }
  if (url.pathname === "/api/sessions/pi%3A1/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    streams.add(send)
    req.on("close", () => streams.delete(send))
    play(send)
    return
  }
  res.writeHead(404).end("{}")
})
/** The prompt as server/src/extension.ts writes it, so the side panel shows the picks as cards. */
function prompt() {
  const lines = ["Referenced page elements (picked in the user's own browser):"]
  asked.refs.forEach((ref, i) => {
    lines.push(`${i + 1}. On ${asked.page.url} (${asked.page.title.replace(/[()]/g, "")}):`)
    for (const el of ref.elements) {
      const { x, y, width, height } = el.box
      lines.push(`   - \`${el.selector}\`${el.text ? ` "${el.text.trim()}"` : ""} at ${Math.round(x)},${Math.round(y)} ${Math.round(width)}×${Math.round(height)}`)
      lines.push(`     \`${el.html.replace(/\s+/g, " ").replace(/`/g, "'")}\``)
    }
  })
  return `${asked.text}\n\n${lines.join("\n")}\n\n<browser-extension>\nnote\n</browser-extension>`
}
const user = () => ({ role: "user", timestamp: Date.now() - 4000, content: [{ type: "text", text: prompt() }] })
const model = { provider: "anthropic", id: "claude-sonnet-4-5" }
/** The answer, as session events. The side panel (`mirror`) gets the question as a message instead of a whole state. */
function play(send, mirror = false) {
  if (!asked) return send({ type: "state", state: { messages: [], partial: null, running: false } })
  const reading = { role: "assistant", content: [{ type: "toolCall", name: "read" }] }
  if (mirror) {
    send({ type: "message", message: user() })
    send({ type: "status", status: { running: true, partial: reading } })
  } else send({ type: "state", state: { messages: [user()], partial: reading, running: true, model } })
  // Stream the answer word by word, then finish the run.
  const words = ANSWER.split(/(?<= )/)
  let shown = ""
  let i = 0
  const tick = setInterval(() => {
    if (i < words.length) {
      shown += words.slice(i, i + 3).join("")
      i += 3
      return send({ type: "partial", partial: { role: "assistant", content: [{ type: "text", text: shown.split("```page-notes")[0] }] } })
    }
    clearInterval(tick)
    send({ type: "message", message: { role: "assistant", timestamp: Date.now(), ...model, usage: { totalTokens: 24000 }, content: [{ type: "text", text: ANSWER }] } })
    send({ type: "partial", partial: null })
    send({ type: "status", status: { running: false, runningTools: [] } })
  }, 110)
}

// ---- The page being worked on: a small checkout
const site = http.createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8")
  res.end(`<!doctype html><meta charset="utf-8"><title>Shop · Checkout</title><style>
    body{font:16px system-ui,sans-serif;margin:0;background:#f5f5f4;color:#1c1917}
    header{background:#fff;border-bottom:1px solid #e7e5e4;padding:14px 40px;font-weight:700;font-size:20px}
    main{max-width:760px;margin:36px auto;display:grid;grid-template-columns:1fr 280px;gap:24px}
    .card{background:#fff;border-radius:14px;padding:22px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
    h1{margin:0 0 14px;font-size:24px} .row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #f0efee}
    #pay{width:100%;margin-top:18px;padding:12px;border:0;border-radius:10px;font-size:16px;font-weight:600;color:#fff;background:#dc2626;transition:background .4s}
    #pay.primary{background:#16a34a}
  </style><header>🛍️ Shop</header><main>
    <section class="card"><h1 id="title">Checkout</h1>
      <div class="row"><span>Linen shirt</span><span>€49.00</span></div>
      <div class="row"><span>Canvas tote</span><span>€19.00</span></div>
      <div class="row"><span>Shipping</span><span>€4.90</span></div></section>
    <aside class="card"><div class="row"><b>Total</b><b>€72.90</b></div><button id="pay">Pay now</button></aside>
  </main>`)
})
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
const base = `http://127.0.0.1:${await listen(beezy)}`
const siteUrl = `http://localhost:${await listen(site)}/`

// The side panel: the web app's demo build, with a session the stand-in's events are copied into.
const PANEL_PORT = 5399
const vite = spawn("npx", ["vite", "--port", String(PANEL_PORT), "--strictPort"], { cwd: path.resolve(import.meta.dirname, "../../web"), env: { ...process.env, VITE_DEMO: "true" }, shell: true, stdio: "ignore" })
const PANEL_KEY = "pi:demo-checkout"
let panel
let panelQueue = Promise.resolve()
function toPanel(event) {
  panelQueue = panelQueue.then(() => panel?.evaluate(([key, event]) => window.beezyDemo.event(key, event), [PANEL_KEY, event])).catch(() => {})
}

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-demo-"))
const ext = path.join(dir, "extension")
cpSync(path.resolve(import.meta.dirname, ".."), ext, { recursive: true, filter: (p) => !p.includes(`${path.sep}test`) })
const manifest = JSON.parse(readFileSync(path.join(ext, "manifest.json"), "utf8"))
manifest.host_permissions = ["<all_urls>"]
writeFileSync(path.join(ext, "manifest.json"), JSON.stringify(manifest))

const context = await chromium.launchPersistentContext(path.join(dir, "profile"), {
  channel: "chromium",
  headless: true,
  viewport: { width: 1000, height: 640 },
  deviceScaleFactor: 1,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))
  await worker.evaluate((base) => chrome.storage.sync.set({ base, folder: "", sites: "localhost = shop" }), base)
  await worker.evaluate(() => chrome.storage.local.set({ everyTabTip: false }))
  const page = await context.newPage()
  await page.goto(`${base}/login`)
  // Beezy in the side panel, on the session the bar's questions go to.
  panel = await context.newPage()
  await panel.setViewportSize({ width: 420, height: 640 })
  for (let i = 0; ; i++) {
    try { await panel.goto(`http://localhost:${PANEL_PORT}/`); break } catch (e) { if (i > 60) throw e; await sleep(500) }
  }
  await panel.waitForFunction(() => "beezyDemo" in window)
  await panel.evaluate(() => window.beezyDemo.session("Checkout button colour", "demo-checkout", "shop"))
  await panel.evaluate(() => { location.hash = "#s=pi%3Ademo-checkout" })
  await panel.addStyleTag({ content: ".bg-amber-100.border-b { display: none !important }" })
  await sleep(1500)

  await page.goto(siteUrl)
  await page.bringToFront()

  // A drawn mouse pointer (headless screenshots have none), above the bar.
  const cursor = { x: 860, y: 120 }
  const drawCursor = () => page.evaluate(({ x, y }) => {
    let el = document.getElementById("demo-cursor")
    if (!el) {
      el = document.createElement("div")
      el.id = "demo-cursor"
      el.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 10-7 1.5L9.5 21z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`
      el.setAttribute("style", "position:fixed;z-index:2147483647;pointer-events:none;left:0;top:0")
    }
    document.documentElement.append(el)
    el.style.transform = `translate(${x - 3}px, ${y - 2}px)`
  }, cursor)
  const moveTo = async (x, y, steps = 14) => {
    const from = { ...cursor }
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
      cursor.x = from.x + (x - from.x) * e
      cursor.y = from.y + (y - from.y) * e
      await page.mouse.move(cursor.x, cursor.y)
      await drawCursor()
      await sleep(30)
    }
  }
  await drawCursor()

  // Frames: a screenshot as often as the browser allows, with its time.
  const frames = []
  let recording = true
  const t0 = Date.now()
  const recorder = (async () => {
    while (recording) {
      const n = String(frames.length).padStart(4, "0")
      const file = `${n}.png`, side = `${n}-panel.png`
      await Promise.all([page.screenshot({ path: path.join(out, file) }), panel.screenshot({ path: path.join(out, side) })])
      frames.push({ file, panel: side, at: Date.now() - t0 })
    }
  })()

  await sleep(900)
  // The toolbar button: the bar opens, picking on.
  await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` })
    await globalThis.beezyStart(tab, { type: "toggle-pick" })
  }, siteUrl)
  const barOf = () => page.frames().find((f) => f.url().includes("/overlay/extension-overlay.html"))
  for (let i = 0; i < 80 && !(await barOf()?.$("textarea")); i++) await sleep(100)
  const bar = barOf()
  await drawCursor()
  await sleep(700)

  // Hover the heading, then pick the Pay button.
  const title = await page.locator("#title").boundingBox()
  await moveTo(title.x + 60, title.y + 14, 18)
  await sleep(700)
  const pay = await page.locator("#pay").boundingBox()
  await moveTo(pay.x + pay.width / 2, pay.y + pay.height / 2, 18)
  await sleep(800)
  await page.mouse.click(cursor.x, cursor.y)
  await bar.waitForSelector("text=button")
  await sleep(900)

  // Ask.
  const box = await (await bar.frameElement()).boundingBox()
  await moveTo(box.x + box.width / 2, box.y + box.height - 40, 16)
  await bar.click("textarea")
  await bar.type("textarea", "Why is this button red? Use our brand green.", { delay: 45 })
  await sleep(500)
  await bar.press("textarea", "Enter")
  await bar.waitForSelector("text=Hot reload has already applied it", { timeout: 30000 })
  // The agent's edit reaches the page through hot reload.
  await page.evaluate(() => document.getElementById("pay").classList.add("primary"))
  await sleep(2200)

  // The pinned note on the button.
  const marker = await page.evaluate(() => {
    const pay = document.getElementById("pay").getBoundingClientRect()
    return { x: pay.left + 2, y: pay.top + 2 }
  })
  await moveTo(marker.x, marker.y, 16)
  await page.mouse.click(marker.x, marker.y)
  await sleep(2000)

  // Minimise the bar into its chat button.
  const min = await bar.locator('[aria-label="Minimise"]').boundingBox()
  const frameBox = await (await bar.frameElement()).boundingBox()
  await moveTo(frameBox.x + min.x + min.width / 2, frameBox.y + min.y + min.height / 2, 18)
  await sleep(400)
  await bar.click('[aria-label="Minimise"]')
  await sleep(1800)

  recording = false
  await recorder
  writeFileSync(path.join(out, "frames.json"), JSON.stringify(frames))
  console.log(`${frames.length} frames in ${out}; asked:`, asked?.text)
} finally {
  await context.close()
  if (process.platform === "win32") spawn("taskkill", ["/PID", String(vite.pid), "/T", "/F"], { stdio: "ignore" })
  else vite.kill()
  beezy.close()
  site.close()
}
