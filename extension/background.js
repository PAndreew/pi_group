// Beezy extension service worker: injects the picker, takes screenshots, and talks to the Beezy
// server with the browser's Beezy login (the extension has host access to the server, so its
// requests are first-party and carry the session cookie).
import { folderFor, loadConfig } from "./config.js"

const threadKey = (tabId) => `thread:${tabId}`
const getThread = async (tabId) => (await chrome.storage.session.get(threadKey(tabId)))[threadKey(tabId)]
const setThread = (tabId, thread) => chrome.storage.session.set({ [threadKey(tabId)]: thread })
const clearThread = (tabId) => chrome.storage.session.remove(threadKey(tabId))

chrome.tabs.onRemoved.addListener((tabId) => void clearThread(tabId))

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
  await chrome.scripting.executeScript({ target, files: ["pick-main.js", "content.js"] })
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
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [0] },
    world: "MAIN",
    func: (arg) => (typeof window.__beezyPick === "function" ? window.__beezyPick(arg) : null),
    args: [arg],
  })
  if (!result?.elements?.length) throw new Error("Nothing there to pick.")
  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch((error) => console.warn("No screenshot:", error))
  const image = shot && viewport ? await crop(shot, result.box, viewport).catch((error) => console.warn("No screenshot:", error)) : undefined
  return { ...result, url: tab.url, title: tab.title, image }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const tab = sender.tab
  if (message.type === "open-panel") {
    // First, synchronously, so the click's user gesture still counts.
    openPanel(tab, message.hash).then(reply)
    return true
  }
  const run = async () => {
    switch (message.type) {
      case "pick":
        return pick(tab, message.arg, message.viewport)
      case "thread":
        return { thread: await getThread(tab.id), config: await loadConfig() }
      case "new-thread":
        await clearThread(tab.id)
        return { ok: true }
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

// ---- Asking and following the answer ----------------------------------------------------------

const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p?.type === "text").map((p) => p.text).join("") : ""

/** The latest question asked from the extension and what the agent has said since. */
function answerOf(state, question) {
  const messages = state.messages ?? []
  let index = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== "user") continue
    const text = textOf(m.content)
    if (!question || (text.includes("<browser-extension>") && text.includes(question.trim()))) {
      index = i
      break
    }
  }
  if (index < 0) return { found: false, running: state.running, text: "" }
  const after = messages.slice(index + 1)
  const partial = state.partial?.role === "assistant" ? state.partial : undefined
  const texts = [...after.filter((m) => m.role === "assistant"), ...(partial ? [partial] : [])].map((m) => textOf(m.content).trim()).filter(Boolean)
  // While working, say what it is doing; the last tool call is the most recent step.
  let activity
  if (state.running) {
    const calls = [...after, ...(partial ? [partial] : [])].flatMap((m) => (m.role === "assistant" && Array.isArray(m.content) ? m.content.filter((p) => p?.type === "toolCall") : []))
    const last = calls.at(-1)
    activity = last ? `Running ${last.name}…` : "Thinking…"
  }
  const failed = !state.running && state.notice?.level === "error" ? state.notice.text : undefined
  return { found: true, running: Boolean(state.running), text: texts.at(-1) ?? "", activity, error: failed }
}

/** Follow a session's events and report the answer to `question` on the port; returns a stop function. */
function follow(port, thread) {
  let stopped = false
  let controller
  const stop = () => {
    stopped = true
    controller?.abort()
  }
  port.onDisconnect.addListener(stop)
  void stream(port, thread, () => stopped, (c) => (controller = c))
  return stop
}

async function stream(port, thread, isStopped, setController) {
  let state = null
  let controller
  const report = () => {
    if (!state || isStopped()) return
    port.postMessage({ type: "answer", key: thread.key, path: thread.path, ...answerOf(state, thread.question) })
  }
  while (!isStopped()) {
    controller = new AbortController()
    setController(controller)
    try {
      const res = await api(`/api/sessions/${encodeURIComponent(thread.key)}/events`, { signal: controller.signal })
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
          if (!data) continue
          const event = JSON.parse(data)
          if (event.type === "state") state = event.state
          else if (!state) continue
          else if (event.type === "message") state = { ...state, messages: [...state.messages, event.message] }
          else if (event.type === "partial") state = { ...state, partial: event.partial }
          else if (event.type === "status") state = { ...state, ...event.status }
          else if (event.type === "notify" && event.level === "error" && !event.silent) state = { ...state, notice: { level: "error", text: event.text } }
          else if (event.type === "deleted") {
            port.postMessage({ type: "error", error: `The session was deleted by ${event.by}.` })
            return
          } else continue
          report()
        }
      }
    } catch (error) {
      if (isStopped()) return
      if (error.status === 401 || error.status === 404) return void port.postMessage({ type: "error", error: error.message })
    }
    if (!isStopped()) await new Promise((r) => setTimeout(r, 2000))
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "beezy") return
  const tabId = port.sender?.tab?.id
  let stopFollowing
  const followThread = (thread) => {
    stopFollowing?.()
    stopFollowing = follow(port, thread)
  }
  port.onMessage.addListener(async (message) => {
    // Content scripts ping while they wait, which keeps this worker alive during long runs.
    if (message.type === "ping") return
    try {
      if (message.type === "watch") {
        const thread = await getThread(tabId)
        if (thread?.key) followThread(thread)
        return
      }
      if (message.type === "ask") {
        const previous = await getThread(tabId)
        const pageUrl = message.payload.page.url
        const sameSite = previous && previous.origin === new URL(pageUrl).origin
        const config = await loadConfig()
        const res = await api("/api/extension/ask", {
          method: "POST",
          body: JSON.stringify({ ...message.payload, key: sameSite ? previous.key : undefined, path: folderFor(config, pageUrl) }),
        })
        const { key, path } = await res.json()
        const thread = { key, path, origin: new URL(pageUrl).origin, question: message.payload.text, anchor: message.anchor ?? null, picks: message.picks ?? [] }
        await setThread(tabId, thread)
        port.postMessage({ type: "asked", key, path })
        followThread(thread)
      }
    } catch (error) {
      port.postMessage({ type: "error", error: error.message })
    }
  })
})
