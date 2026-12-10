// The side panel shows the Beezy web app itself. Beezy allows this extension's pages to frame it
// (server config extensionOrigins); the login cookie works because the extension has host access.
import { loadConfig } from "./config.js"

const frame = document.querySelector("iframe")
const setup = document.querySelector(".setup")
document.getElementById("options").onclick = () => chrome.runtime.openOptionsPage()

async function show(hash) {
  const { base } = await loadConfig()
  setup.hidden = Boolean(base)
  frame.hidden = !base
  if (!base) return
  const url = `${base}/${hash ?? ""}`
  // Same app, other session: change only the hash, so the app does not reload.
  if (frame.src && new URL(frame.src).origin === base && hash) frame.contentWindow?.location.replace(url)
  else if (frame.src !== url) frame.src = url
}

// What the app shows (it posts its route when framed, see useRoute in web/src/App.tsx): the chat
// bar on other pages talks to the session open here. The port also tells the service worker when
// the panel closes; it is restarted now and then, so the panel reconnects and says it again.
const windowId = chrome.windows.getCurrent().then((w) => w.id)
let shown
let worker
const connect = () => {
  worker = chrome.runtime.connect({ name: "panel" })
  worker.onDisconnect.addListener(() => setTimeout(connect, 300))
  if (shown !== undefined) void tell()
}
const tell = async () => worker.postMessage({ type: "route", hash: shown, windowId: await windowId })
connect()
addEventListener("message", async (event) => {
  if (event.source !== frame.contentWindow || event.data?.type !== "beezy-route") return
  const { base } = await loadConfig()
  if (event.origin !== base) return
  shown = String(event.data.hash ?? "")
  void tell()
})

const { panelHash } = await chrome.storage.session.get("panelHash")
await chrome.storage.session.remove("panelHash")
await show(panelHash)

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "panel-navigate") {
    void chrome.storage.session.remove("panelHash")
    void show(message.hash)
  }
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.base) void show()
})
