// Beezy extension service worker: puts the chat bar and picker into pages, takes screenshots, and
// talks to the Beezy server for the bar with the browser's Beezy login (the extension has host
// access to the server, so its requests are first-party and carry the session cookie).
import { folderFor, loadConfig } from "./config.js"

// One conversation for the whole browser: it follows you from tab to tab and site to site, until
// you start a new one or pick another project. Bars in every tab watch it (storage.onChanged).
const getThread = async () => (await chrome.storage.session.get("thread")).thread
const setThread = (thread) => chrome.storage.session.set({ thread })
const clearThread = () => chrome.storage.session.remove("thread")

async function api(path, init = {}) {
  const { base } = await loadConfig()
  if (!base) throw new Error("Set your Beezy address in the extension's options first.")
  const res = await fetch(base + path, {
    ...init,
    credentials: "include",
    headers: { "X-Pi-Group": "1", ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
  })
  if (res.status === 401) throw Object.assign(new Error("Sign in to Beezy in this browser first (open it from the extension's options)."), { status: 401 })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw Object.assign(new Error(body.error || `Beezy answered ${res.status}`), { status: res.status })
  }
  return res
}

/** Put the picker into a tab (both into the page, for source locations, and our own world, for the overlay). */
async function inject(tabId) {
  const target = { tabId, frameIds: [0] }
  await chrome.scripting.executeScript({ target, files: ["pick-main.js"], world: "MAIN" })
  await chrome.scripting.executeScript({ target, files: ["pick-local.js", "content.js"] })
}

async function start(tab, message) {
  if (!tab?.id) return
  const { base } = await loadConfig()
  if (!base) return void chrome.runtime.openOptionsPage()
  try {
    await inject(tab.id)
  } catch (error) {
    // chrome:// pages, the Web Store and PDF viewers cannot take scripts.
    console.warn("Beezy cannot run on this page:", error)
    return
  }
  await chrome.tabs.sendMessage(tab.id, message).catch(() => {})
}

chrome.action.onClicked.addListener((tab) => void start(tab, { type: "toggle-pick" }))
// For the end-to-end test (extension/test/e2e.mjs), which cannot click the toolbar button.
globalThis.beezyStart = start

chrome.runtime.onInstalled.addListener(async (details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ask-selection", title: "Ask Beezy about “%s”", contexts: ["selection"] })
    chrome.contextMenus.create({ id: "ask-page", title: "Ask Beezy about this page", contexts: ["page"] })
    chrome.contextMenus.create({ id: "open-panel", title: "Open Beezy in the side panel", contexts: ["action", "page"] })
  })
  if (details.reason === "install" && !(await loadConfig()).base) chrome.runtime.openOptionsPage()
  await syncScripts()
  // After an update or reload the bars already in open tabs are cut off from the extension (they
  // remove themselves); put fresh ones into the tab in front of each window.
  const { everywhere } = await loadConfig()
  if (!everywhere || !(await chrome.permissions.contains({ origins: ["<all_urls>"] }))) return
  for (const tab of await chrome.tabs.query({ active: true })) if (tab.id) await inject(tab.id).catch(() => {})
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "open-panel") return void openPanel(tab)
  if (info.menuItemId === "ask-selection") return void start(tab, { type: "compose", selection: info.selectionText })
  if (info.menuItemId === "ask-page") return void start(tab, { type: "compose" })
})

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-panel") void openPanel(tab)
})

/**
 * Open the side panel and point it at a session. Opening needs a user gesture, so it is tried first
 * thing; a click inside the page does not count in every browser (Edge). Then an open panel just
 * switches, and a closed one shows the session when it is next opened. Never a new tab: the
 * point is to keep browsing next to Beezy.
 */
function openPanel(tab, hash) {
  const opening = tab?.windowId !== undefined ? chrome.sidePanel.open({ windowId: tab.windowId }) : Promise.reject(new Error("no window"))
  const show = async () => {
    if (hash === undefined) return
    await chrome.storage.session.set({ panelHash: hash })
    chrome.runtime.sendMessage({ type: "panel-navigate", hash }).catch(() => {})
  }
  return opening.then(
    async () => {
      await show()
      return { ok: true }
    },
    async () => {
      await show()
      const panels = await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }).catch(() => [])
      return { ok: panels.length > 0, needsGesture: panels.length === 0 }
    },
  )
}

/** The picked area (plus a margin) of a screenshot of the visible tab, as base64 PNG. */
async function crop(dataUrl, box, viewport) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob())
  const scale = bitmap.width / viewport.width
  const pad = 8
  const x = Math.max(0, box.x - pad)
  const y = Math.max(0, box.y - pad)
  const width = Math.min(viewport.width, box.x + box.width + pad) - x
  const height = Math.min(viewport.height, box.y + box.height + pad) - y
  if (width < 2 || height < 2) return undefined
  const fit = Math.min(1, 1600 / (Math.max(width, height) * scale))
  const canvas = new OffscreenCanvas(Math.round(width * scale * fit), Math.round(height * scale * fit))
  canvas.getContext("2d").drawImage(bitmap, x * scale, y * scale, width * scale, height * scale, 0, 0, canvas.width, canvas.height)
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer())
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

async function pick(tab, arg, viewport) {
  const target = { tabId: tab.id, frameIds: [0] }
  const run = async () => {
    const [{ result }] = await chrome.scripting.executeScript({
      target,
      world: "MAIN",
      func: (arg) => (typeof window.__beezyPick === "function" ? window.__beezyPick(arg) : "missing"),
      args: [arg],
    })
    return result
  }
  let result = await run()
  // The page lost its picker or never got it (it was open before the extension, or a page script
  // replaced window properties): put it there now and try again.
  if (result === "missing") {
    await chrome.scripting.executeScript({ target, world: "MAIN", files: ["pick-main.js"] })
    result = await run()
  }
  if (!result || result === "missing" || !result.elements?.length) throw new Error("Nothing there to pick.")
  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch((error) => console.warn("No screenshot:", error))
  const image = shot && viewport ? await crop(shot, result.box, viewport).catch((error) => console.warn("No screenshot:", error)) : undefined
  return { ...result, url: tab.url, title: tab.title, image }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const tab = sender.tab
  const run = async () => {
    switch (message.type) {
      case "pick":
        return pick(tab, message.arg, message.viewport)
      case "api": {
        // The chat bar's requests. Only the extension's own pages may send them, and only to Beezy's API.
        if (!sender.url?.startsWith(chrome.runtime.getURL(""))) throw new Error("Not allowed")
        if (!/^\/api\//.test(message.url)) throw new Error("Not an API path")
        const { base } = await loadConfig()
        if (!base) return { status: 503, data: { error: "Set your Beezy address in the extension's options first." } }
        const res = await fetch(base + message.url, { method: message.method, headers: message.headers, body: message.body, credentials: "include" })
        return { status: res.status, statusText: res.statusText, data: await res.json().catch(() => ({})) }
      }
      case "overlay-hello": {
        const config = await loadConfig()
        const everywhere = config.everywhere && (await chrome.permissions.contains({ origins: ["<all_urls>"] }))
        return { tabId: tab.id, windowId: tab.windowId, base: config.base, siteFolder: folderFor(config, tab.url ?? ""), thread: await getThread(), everywhere }
      }
      case "options":
        await chrome.runtime.openOptionsPage()
        return { ok: true }
      default:
        throw new Error(`Unknown message ${message.type}`)
    }
  }
  run().then((value) => reply({ value }), (error) => reply({ error: error.message }))
  return true
})

// ---- Asking and following the session ---------------------------------------------------------

/** Follow a session's live events and pass them to the chat bar on `port`; returns a stop function. */
function follow(port, thread) {
  let stopped = false
  let controller
  const stop = () => {
    stopped = true
    controller?.abort()
  }
  port.onDisconnect.addListener(stop)
  void (async () => {
    while (!stopped) {
      controller = new AbortController()
      try {
        // passive=1: following from the bar does not keep the session from being deleted in Beezy.
        const res = await api(`/api/sessions/${encodeURIComponent(thread.key)}/events?passive=1`, { signal: controller.signal })
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ""
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += value
          let cut
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const chunk = buffer.slice(0, cut)
            buffer = buffer.slice(cut + 2)
            if (/^event: /m.test(chunk)) continue
            const data = chunk.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n")
            if (!data || stopped) continue
            const event = JSON.parse(data)
            if (event.type === "deleted") {
              // The next question starts a new session.
              await clearThread()
              port.postMessage({ type: "deleted", by: event.by })
              return
            }
            if (["state", "message", "partial", "status", "notify"].includes(event.type)) port.postMessage({ type: "event", key: thread.key, event })
          }
        }
      } catch (error) {
        if (stopped) return
        if (error.status === 401 || error.status === 404) return void port.postMessage({ type: "error", error: error.message })
      }
      if (!stopped) await new Promise((r) => setTimeout(r, 2000))
    }
  })()
  return stop
}

// ---- Following what Beezy shows ----------------------------------------------------------------
// When Beezy is open (the side panel, or a tab), the bar talks to the session it shows: its
// questions and answers go there. On Beezy's home page (or any view without a session) the next
// question starts a new, untitled session and Beezy opens it. Beezy closed: the bar keeps its own
// conversation, as before.

/** Open side panels (port name "panel", see panel.js) and the app route each shows. */
const panels = new Map()
/** The session the extension just opened in Beezy, and where: until that view shows it, what it showed before does not count. */
let opening

const sessionOf = (hash) => {
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""))
  return params.get("s") ? { key: params.get("s"), path: params.get("f") ?? "" } : undefined
}

/** What Beezy shows: the side panel or Beezy tab used last (a panel counts from its last navigation). */
async function beezyView() {
  const { base } = await loadConfig()
  if (!base) return undefined
  const panel = [...panels.values()].filter((p) => p.hash !== undefined).sort((a, b) => b.at - a.at)[0]
  // Tabs of other sites have no url here (no access); Beezy's do.
  const tabs = (await chrome.tabs.query({}).catch(() => [])).filter((t) => t.url?.startsWith(`${base}/`))
  const tab = tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0]
  if (panel && (!tab || panel.at >= (tab.lastAccessed ?? 0))) return { kind: "panel", windowId: panel.windowId, hash: panel.hash }
  return tab && { kind: "tab", tabId: tab.id, windowId: tab.windowId, hash: new URL(tab.url).hash }
}

/** Make the bar's conversation the session Beezy shows (none on its home page). Queued, like syncScripts. */
let following = Promise.resolve()
function followBeezy() {
  following = following.then(followBeezyNow, followBeezyNow).catch((error) => console.warn("Beezy: following the open session failed:", error))
  return following
}
async function followBeezyNow() {
  const view = await beezyView()
  await chrome.storage.session.set({ beezyOpen: Boolean(view) })
  if (!view) return
  const shown = sessionOf(view.hash)
  const navigated = opening && Date.now() - opening.at < 10_000 && opening.kind === view.kind && (view.kind === "panel" || opening.tabId === view.tabId)
  if (navigated && shown?.key !== opening.key) return
  opening = undefined
  // Only when Beezy shows something else: choosing another project in the bar starts a new
  // conversation, and that must not snap back to what Beezy still shows.
  const seen = `${view.kind}:${view.tabId ?? view.windowId}:${shown?.key ?? ""}`
  if ((await chrome.storage.session.get("beezySeen")).beezySeen === seen) return
  const thread = await getThread()
  if (!shown) {
    if (thread) await clearThread()
  } else if (thread?.key !== shown.key) {
    const { session } = await (await api(`/api/sessions/${encodeURIComponent(shown.key)}`)).json()
    await setThread({ key: shown.key, path: session.path ?? shown.path, projectId: session.projectId, linked: true })
  }
  await chrome.storage.session.set({ beezySeen: seen })
}

/** Show a session in Beezy: in the tab or panel it is open in, else in the side panel (opened by the bar's click). */
async function showInBeezy(view, key, path) {
  const hash = `#${new URLSearchParams({ ...(path ? { f: path } : {}), s: key })}`
  opening = { key, at: Date.now(), kind: view?.kind ?? "panel", tabId: view?.tabId }
  if (view?.kind === "tab") {
    const { base } = await loadConfig()
    await chrome.tabs.update(view.tabId, { url: `${base}/${hash}` })
    return
  }
  await chrome.storage.session.set({ panelHash: hash })
  chrome.runtime.sendMessage({ type: "panel-navigate", hash }).catch(() => {})
}

chrome.tabs.onUpdated.addListener(async (_tabId, change) => {
  if (!change.url) return
  const { base } = await loadConfig()
  if (base && change.url.startsWith(`${base}/`)) void followBeezy()
})
chrome.tabs.onActivated.addListener(() => void followBeezy())
chrome.tabs.onRemoved.addListener(() => void followBeezy())

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "panel") return
  panels.set(port, { windowId: undefined, hash: undefined, at: Date.now() })
  port.onMessage.addListener((message) => {
    if (message.type !== "route") return
    panels.set(port, { windowId: message.windowId, hash: message.hash, at: Date.now() })
    void followBeezy()
  })
  port.onDisconnect.addListener(() => {
    panels.delete(port)
    void followBeezy()
  })
})

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "beezy") return
  let stopFollowing
  const followThread = (thread) => {
    stopFollowing?.()
    stopFollowing = follow(port, thread)
  }
  port.onMessage.addListener(async (message) => {
    // The chat bar pings while it is open, which keeps this worker alive during long runs.
    if (message.type === "ping") return
    try {
      if (message.type === "watch") {
        // A bar coming to the front: catch up with what Beezy shows first.
        stopFollowing?.()
        await followBeezy()
        const thread = await getThread()
        if (thread?.key) followThread(thread)
        else stopFollowing?.()
      } else if (message.type === "new-thread") {
        stopFollowing?.()
        await clearThread()
      } else if (message.type === "new-session") {
        // +: a new empty session, opened in Beezy (the bar opened the side panel if Beezy was closed).
        stopFollowing?.()
        const view = await beezyView()
        const res = await api("/api/extension/session", { method: "POST", body: JSON.stringify({ path: message.path ?? "", projectId: message.projectId }) })
        const { key, path } = await res.json()
        const thread = { key, path, projectId: message.projectId, linked: true }
        await setThread(thread)
        await showInBeezy(view, key, path)
        port.postMessage({ type: "asked", key, path, projectId: message.projectId })
        followThread(thread)
      } else if (message.type === "ask") {
        await followBeezy()
        const view = await beezyView()
        const previous = await getThread()
        // A conversation spans sites, but stays in its project; another project starts another.
        // The session open in Beezy is always the one asked, whatever its project.
        const same = previous && (previous.linked || (previous.projectId ?? null) === (message.projectId ?? null))
        const res = await api("/api/extension/ask", {
          method: "POST",
          body: JSON.stringify({ ...message.payload, key: same ? previous.key : undefined, path: message.path ?? "", projectId: message.projectId, untitled: Boolean(view) }),
        })
        const { key, path } = await res.json()
        const started = !same || previous.key !== key
        const thread = { key, path, projectId: started ? message.projectId : previous.projectId, linked: Boolean(view) || (!started && previous.linked) }
        await setThread(thread)
        // Beezy is open on its home page (or another session's project was picked): it shows the new session.
        if (view && started) await showInBeezy(view, key, path)
        port.postMessage({ type: "asked", key, path, projectId: thread.projectId })
        followThread(thread)
      }
    } catch (error) {
      port.postMessage({ type: "error", error: error.message })
    }
  })
})

// ---- The chat bar on every page (optional) ------------------------------------------------------

const SCRIPTS = [
  { id: "beezy-page", js: ["pick-main.js"], world: "MAIN", matches: ["<all_urls>"], runAt: "document_idle" },
  // Not pick-main.js again: a file registered for both worlds is injected only once (see build.mjs).
  { id: "beezy-bar", js: ["pick-local.js", "content.js"], matches: ["<all_urls>"], runAt: "document_idle" },
]

/**
 * With "on every page" set and access to all sites granted, the bar comes with every page.
 * Saving the settings fires several triggers at once (permission added, setting changed), so runs
 * are queued one after another: two at once would both register and fail with "Duplicate script ID".
 */
let syncing = Promise.resolve()
function syncScripts() {
  syncing = syncing.then(syncScriptsNow, syncScriptsNow).catch((error) => console.warn("Beezy: updating the page scripts failed:", error))
  return syncing
}
async function syncScriptsNow() {
  const { everywhere } = await loadConfig()
  const allowed = await chrome.permissions.contains({ origins: ["<all_urls>"] })
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPTS.map((s) => s.id) })
  if (everywhere && allowed) {
    // Compare what is registered, not just how many: registrations survive updates, and an older
    // one (0.1.1 put pick-main.js into both worlds) must be replaced.
    const same = (a, b) => a.id === b.id && JSON.stringify(a.js) === JSON.stringify(b.js) && (a.world ?? "ISOLATED") === (b.world ?? "ISOLATED")
    if (registered.length !== SCRIPTS.length || !SCRIPTS.every((s) => registered.some((r) => same(r, s)))) {
      if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: registered.map((s) => s.id) })
      await chrome.scripting.registerContentScripts(SCRIPTS)
    }
  } else if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: registered.map((s) => s.id) })
}
chrome.runtime.onStartup.addListener(() => void syncScripts())
// Tabs that were open before: the bar joins them when they come to the front.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const { everywhere } = await loadConfig()
  if (!everywhere || !(await chrome.permissions.contains({ origins: ["<all_urls>"] }))) return
  await inject(tabId).catch(() => {})
})
chrome.permissions.onAdded.addListener(() => void syncScripts())
chrome.permissions.onRemoved.addListener(() => void syncScripts())
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.everywhere) void syncScripts()
})
