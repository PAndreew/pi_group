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
