// Beezy on a page: the chat bar at the bottom (the web app's own components, in a frame from
// overlay/), picking elements, and the notes the agent pins on them. The page sees none of it:
// everything is in a closed shadow root, and the bar talks to this script over a private
// MessageChannel. The agent never controls the page; it answers and works in its own environment.
(() => {
  if (window.__beezyOverlay) return
  window.__beezyOverlay = true
  const pickLocal = window.__beezyPick

  const host = document.createElement("beezy-overlay")
  host.setAttribute("style", "all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; display: block;")
  const root = host.attachShadow({ mode: "closed" })
  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; }
  .ui { font: 14px/1.5 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; --sky: #0ea5e9; --fg: #0a0a0a; --muted: #737373; --bg: #fff; --line: #e5e5e5; }
  @media (prefers-color-scheme: dark) { .ui { --fg: #fafafa; --muted: #a3a3a3; --bg: #171717; --line: rgb(255 255 255 / .1); } }
  .hl, .rect, .mark { position: fixed; left: 0; top: 0; pointer-events: none; }
  .hl { border: 2px solid var(--sky); background: rgb(14 165 233 / .15); }
  .hl span { position: absolute; left: -2px; top: -20px; background: var(--sky); color: #fff; font: 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 4px; border-radius: 4px; white-space: nowrap; }
  .hl.below span { top: auto; bottom: -20px; }
  .rect { border: 2px dashed var(--sky); background: rgb(14 165 233 / .08); }
  .mark { border: 2px dashed var(--sky); border-radius: 4px; }
  .hint { position: fixed; left: 50%; top: 12px; transform: translateX(-50%); background: var(--bg); color: var(--fg); border: 1px solid var(--line); padding: 6px 14px; border-radius: 999px; box-shadow: 0 10px 15px -3px rgb(0 0 0 / .1), 0 4px 6px -4px rgb(0 0 0 / .1); white-space: nowrap; font-size: 12px; }
  .hint b { font-weight: 600; }
  .hint.error { color: #dc2626; }
  [hidden] { display: none !important; }
  .dock { position: fixed; left: 50%; bottom: 0; transform: translateX(-50%); width: 0; height: 0; border: 0; background: transparent; color-scheme: normal; pointer-events: auto; }
  .pin { position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 999px; background: var(--sky); color: #fff; font: 600 11px/18px Inter, ui-sans-serif, system-ui, sans-serif; text-align: center; box-shadow: 0 4px 6px -1px rgb(0 0 0 / .2); border: 2px solid #fff; padding: 0; pointer-events: auto; cursor: pointer; }
  .pin:hover { background: #0284c7; }
  .note { position: fixed; left: 0; top: 0; width: min(280px, calc(100vw - 16px)); background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 16px; padding: 8px 12px; box-shadow: 0 10px 15px -3px rgb(0 0 0 / .1), 0 4px 6px -4px rgb(0 0 0 / .1); pointer-events: auto; font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .note code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; background: rgb(115 115 115 / .15); padding: 1px 4px; border-radius: 4px; }
</style>
<div class="ui">
  <div class="mark-layer"></div>
  <div class="hl" hidden><span></span></div>
  <div class="rect" hidden></div>
  <div class="pin-layer"></div>
  <div class="hint" hidden></div>
  <iframe class="dock" title="Beezy" allow="clipboard-write"></iframe>
</div>`
  const $ = (sel) => root.querySelector(sel)
  const ui = { hl: $(".hl"), hlLabel: $(".hl span"), rect: $(".rect"), marks: $(".mark-layer"), pins: $(".pin-layer"), hint: $(".hint"), dock: $(".dock") }
  document.documentElement.append(host)

  const state = { picking: false, depth: 0, point: null, drag: null, marks: [], notes: [], openNote: -1, size: null }

  const call = (message) =>
    chrome.runtime.sendMessage(message).then((res) => {
      if (res?.error) throw new Error(res.error)
      return res?.value ?? res
    })

  // ---- The chat bar -----------------------------------------------------------------------------

  let bar = null
  const queue = []
  const toBar = (message) => (bar ? bar.postMessage(message) : queue.push(message))
  const pageInfo = () => ({ url: location.href, title: document.title, height: innerHeight })

  ui.dock.addEventListener("load", () => {
    const channel = new MessageChannel()
    bar = channel.port1
    bar.onmessage = ({ data }) => onBar(data)
    // Only the frame (an extension page) can receive this: the target origin is the extension's.
    ui.dock.contentWindow.postMessage({ type: "beezy-overlay" }, new URL(chrome.runtime.getURL("")).origin, [channel.port2])
  })
  ui.dock.src = chrome.runtime.getURL("overlay/extension-overlay.html")

  function onBar(data) {
    if (data.type === "ready") {
      bar.postMessage({ type: "page", page: pageInfo() })
      for (const message of queue.splice(0)) bar.postMessage(message)
    } else if (data.type === "size") {
      state.size = data
      sizeDock()
    } else if (data.type === "pick") {
      if (data.on) startPicking()
      else stopPicking()
    } else if (data.type === "key") onKey(data.key)
    else if (data.type === "picks") {
      state.marks = data.picks
      renderMarks()
    } else if (data.type === "notes") {
      state.notes = data.notes
      state.openNote = -1
      renderPins()
    }
  }

  function sizeDock() {
    if (!state.size) return
    const width = Math.min(state.size.width, innerWidth - 8)
    ui.dock.style.width = `${width}px`
    ui.dock.style.height = `${state.size.height}px`
    // Closed, the button sits at the bottom right, out of the way of the page.
    ui.dock.style.left = state.size.open ? "50%" : `${innerWidth - width / 2 - 8}px`
  }

  // The page can change without a load (single-page apps).
  let lastPage = ""
  setInterval(() => {
    const info = pageInfo()
    const key = `${info.url}|${info.title}|${info.height}`
    if (key !== lastPage && bar) {
      lastPage = key
      bar.postMessage({ type: "page", page: info })
    }
  }, 1000)

  // ---- Picking ----------------------------------------------------------------------------------

  const ours = (event) => event.composedPath().includes(host)
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

  function setHint(html, error = false) {
    ui.hint.hidden = !html
    ui.hint.classList.toggle("error", error)
    ui.hint.innerHTML = html
  }
  const PICK_HINT = "<b>Click</b> to pick · <b>Shift</b>+click for several · <b>drag</b> an area · <b>↑ ↓</b> outer / inner · <b>Esc</b> to stop"

  function startPicking() {
    state.picking = true
    state.depth = 0
    setHint(PICK_HINT)
    document.documentElement.style.setProperty("cursor", "crosshair", "important")
    toBar({ type: "picking", on: true })
  }
  function stopPicking() {
    if (!state.picking) return
    state.picking = false
    state.drag = null
    ui.hl.hidden = true
    ui.rect.hidden = true
    setHint("")
    document.documentElement.style.removeProperty("cursor")
    toBar({ type: "picking", on: false })
  }

  function showBox(el, box) {
    el.hidden = false
    el.style.transform = `translate(${box.x}px, ${box.y}px)`
    el.style.width = `${box.width}px`
    el.style.height = `${box.height}px`
  }

  function hover(x, y) {
    const found = pickLocal?.({ x, y, hover: true, depth: state.depth })
    if (!found) return void (ui.hl.hidden = true)
    state.depth = found.depth
    showBox(ui.hl, found.box)
    ui.hl.classList.toggle("below", found.box.y < 22)
    ui.hlLabel.textContent = found.label + (found.count > 1 ? `  ${found.depth + 1}/${found.count} ↑↓` : "")
  }

  async function pickAt(arg, keepPicking) {
    host.style.visibility = "hidden"
    await frame()
    try {
      const picked = await call({ type: "pick", arg, viewport: { width: innerWidth, height: innerHeight } })
      host.style.visibility = "visible"
      if (!keepPicking) stopPicking()
      ui.dock.focus()
      toBar({ type: "picked", ref: { id: Math.random().toString(36).slice(2), url: location.href, title: document.title, elements: picked.elements, image: picked.image } })
    } catch (error) {
      setHint(error.message, true)
      setTimeout(() => state.picking && setHint(PICK_HINT), 1800)
    } finally {
      host.style.visibility = "visible"
    }
  }

  const swallow = (event) => {
    if (!state.picking || ours(event)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const type of ["click", "dblclick", "auxclick", "pointerdown", "pointerup", "contextmenu", "mousedown", "mouseup"]) {
    window.addEventListener(type, (event) => {
      swallow(event)
      if (!state.picking || ours(event) || event.button !== 0) return
      // Cancelling pointerdown suppresses the mouse events after it, so the pointer events drive picking.
      if (type === "pointerdown") state.drag = { x: event.clientX, y: event.clientY, moved: false }
      if (type === "pointerup" && state.drag) {
        const { x, y, moved } = state.drag
        state.drag = null
        ui.rect.hidden = true
        if (moved) {
          const rect = { x: Math.min(x, event.clientX), y: Math.min(y, event.clientY), width: Math.abs(event.clientX - x), height: Math.abs(event.clientY - y) }
          void pickAt({ rect }, event.shiftKey)
        } else void pickAt({ x: event.clientX, y: event.clientY, depth: state.depth }, event.shiftKey)
      }
    }, true)
  }
  window.addEventListener("mousemove", (event) => {
    if (!state.picking) return
    if (ours(event)) return void (ui.hl.hidden = true)
    const { clientX: x, clientY: y } = event
    if (state.drag) {
      const d = state.drag
      if (Math.abs(x - d.x) + Math.abs(y - d.y) > 6) d.moved = true
      if (d.moved) {
        ui.hl.hidden = true
        return showBox(ui.rect, { x: Math.min(x, d.x), y: Math.min(y, d.y), width: Math.abs(x - d.x), height: Math.abs(y - d.y) })
      }
    }
    if (!state.point || state.point.x !== x || state.point.y !== y) state.depth = 0
    state.point = { x, y }
    hover(x, y)
  }, true)

  function onKey(key) {
    if (!state.picking) return false
    if (key === "Escape") stopPicking()
    else if ((key === "ArrowUp" || key === "ArrowDown") && state.point) {
      state.depth = Math.max(0, state.depth + (key === "ArrowUp" ? 1 : -1))
      hover(state.point.x, state.point.y)
    } else return false
    return true
  }
  window.addEventListener("keydown", (event) => {
    if (state.picking && onKey(event.key)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, true)

  // ---- Marks and pinned notes, following the page as it scrolls -----------------------------------

  const resolve = (selector) => {
    try { return selector ? document.querySelector(selector) : null } catch { return null }
  }
  const visible = (r) => r && r.width + r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
  const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])

  function renderMarks() {
    ui.marks.replaceChildren(
      ...state.marks.map((s) => resolve(s)?.getBoundingClientRect()).filter(visible).map((b) => {
        const mark = document.createElement("div")
        mark.className = "mark"
        showBox(mark, b)
        return mark
      }),
    )
  }

  function renderPins() {
    const nodes = []
    state.notes.forEach((note, i) => {
      const r = resolve(note.selector)?.getBoundingClientRect()
      if (!visible(r)) return
      const pin = document.createElement("button")
      pin.className = "pin"
      pin.textContent = String(i + 1)
      pin.title = note.note
      pin.style.transform = `translate(${Math.round(Math.max(12, r.left))}px, ${Math.round(Math.max(12, r.top))}px)`
      pin.onclick = () => {
        state.openNote = state.openNote === i ? -1 : i
        renderPins()
      }
      nodes.push(pin)
      if (state.openNote !== i) return
      const outline = document.createElement("div")
      outline.className = "mark"
      showBox(outline, r)
      const card = document.createElement("div")
      card.className = "note"
      card.innerHTML = escape(note.note).replace(/`([^`]+)`/g, "<code>$1</code>")
      card.style.visibility = "hidden"
      nodes.push(outline, card)
      // Below the element, or above it when there is no room; measured once it is in the page.
      requestAnimationFrame(() => {
        const h = card.offsetHeight
        const left = Math.min(Math.max(8, r.left), innerWidth - card.offsetWidth - 8)
        let top = r.bottom + 8
        if (top + h > innerHeight - 8) top = r.top - h - 8
        card.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(8, top))}px)`
        card.style.visibility = "visible"
      })
    })
    ui.pins.replaceChildren(...nodes)
  }

  let queued = false
  const relayout = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      if (!host.isConnected) document.documentElement.append(host)
      sizeDock()
      if (state.marks.length) renderMarks()
      if (state.notes.length) renderPins()
    })
  }
  addEventListener("scroll", relayout, { capture: true, passive: true })
  addEventListener("resize", relayout, { passive: true })
  // Pages re-render under us (hot reload after an edit, for one).
  setInterval(relayout, 500)

  // ---- The toolbar button and the context menu ----------------------------------------------------

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "toggle-pick") {
      toBar({ type: "open" })
      if (state.picking) stopPicking()
      else startPicking()
    } else if (message.type === "compose") {
      stopPicking()
      if (message.selection) toBar({ type: "selection", text: message.selection })
      else toBar({ type: "open" })
    }
  })
})()
