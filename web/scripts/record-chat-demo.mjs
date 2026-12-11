// Records the README's group chat demo: two people talk, one mentions @pi, Beezy runs the tests
// and answers. It drives the web app's demo build (fictional data, nothing runs) through
// window.beezyDemo (src/demo/backend.ts) and writes PNG frames and frames.json.
// Run from web/: node scripts/record-chat-demo.mjs <out-dir>, then
// python ../extension/test/make-gif.py <out-dir> ../docs/screenshots/group-chat-demo.gif
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { chromium } from "playwright"

const out = path.resolve(process.argv[2] ?? "chat-demo-frames")
mkdirSync(out, { recursive: true })
const PORT = 5398
const vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], { cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, VITE_DEMO: "true" }, shell: true, stdio: "ignore" })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CHAT = "demo-launch"

const browser = await chromium.launch({ channel: "chromium" })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 680 } })
  for (let i = 0; ; i++) {
    try { await page.goto(`http://localhost:${PORT}/`); break } catch (e) { if (i > 60) throw e; await sleep(500) }
  }
  await page.waitForFunction(() => "beezyDemo" in window)
  const run = await page.evaluate((id) => window.beezyDemo.chat("Friday release", id, ["Alice", "Sam"], "Check the payment tests"), CHAT)
  await page.evaluate((id) => window.beezyDemo.say(id, "Alice", "The checkout redesign is merged 🎉"), CHAT)
  await page.evaluate((id) => { location.hash = `#c=${id}` }, CHAT)
  await page.addStyleTag({ content: ".bg-amber-100.border-b { display: none !important }" })
  await page.waitForSelector("text=The checkout redesign is merged")
  await sleep(800)

  const frames = []
  let recording = true
  const t0 = Date.now()
  const recorder = (async () => {
    while (recording) {
      const file = `${String(frames.length).padStart(4, "0")}.png`
      await page.screenshot({ path: path.join(out, file) })
      frames.push({ file, at: Date.now() - t0 })
    }
  })()
  const say = (who, text) => page.evaluate(([id, who, text]) => window.beezyDemo.say(id, who, text), [CHAT, who, text])
  const event = (e) => page.evaluate(([key, e]) => window.beezyDemo.event(key, e), [run, e])

  await sleep(1200)
  await say("Sam", "Nice! Can we ship it on Friday? The payment tests were flaky last week.")
  await sleep(2200)

  // Alice mentions the agent: @ opens the suggestions, Enter picks Beezy (pi).
  const editor = page.locator("[data-chat-composer] [data-mention-editor]")
  await editor.click()
  await page.keyboard.type("@p", { delay: 120 })
  await sleep(900)
  await page.keyboard.press("Enter")
  await sleep(300)
  await page.keyboard.type("can you run the payment tests a few times and tell us if they are stable?", { delay: 35 })
  await sleep(600)
  await page.keyboard.press("Enter")
  await sleep(700)

  // Beezy works: its steps show while it runs, then the answer.
  await page.evaluate((id) => window.beezyDemo.reply(id), CHAT)
  await event({ type: "status", status: { running: true } })
  const step = async (id, name, args, output) => {
    await event({ type: "message", message: { role: "assistant", timestamp: Date.now(), content: [{ type: "toolCall", id, name, arguments: args }] } })
    await sleep(900)
    await event({ type: "message", message: { role: "toolResult", timestamp: Date.now(), toolCallId: id, toolName: name, isError: false, content: [{ type: "text", text: output }] } })
    await sleep(500)
  }
  await sleep(1200)
  await step("t1", "read", { path: "package.json" }, '{ "scripts": { "test": "vitest run" } }')
  for (let n = 1; n <= 3; n++) await step(`t${n + 1}`, "bash", { command: "npx vitest run payment --reporter=dot" }, "Test Files  4 passed (4)\nTests  24 passed (24)")
  const answer = "All **24 payment tests passed in 3 runs in a row**. The flaky one was `refund.test.ts`, fixed on Tuesday by mocking the clock.\n\nFrom the tests' side, Friday looks safe. 🚀"
  const answeredAt = Date.now()
  await event({ type: "message", message: { role: "assistant", timestamp: answeredAt, content: [{ type: "text", text: answer }] } })
  await event({ type: "status", status: { running: false } })
  await page.evaluate(([id, text, at]) => window.beezyDemo.reply(id, text, at), [CHAT, answer, answeredAt])
  await sleep(2600)
  await say("Sam", "Friday it is 🙌")
  await sleep(2500)

  recording = false
  await recorder
  writeFileSync(path.join(out, "frames.json"), JSON.stringify(frames))
  console.log(`${frames.length} frames in ${out}`)
} finally {
  await browser.close()
  if (process.platform === "win32") spawn("taskkill", ["/PID", String(vite.pid), "/T", "/F"], { stdio: "ignore" })
  else vite.kill()
}
