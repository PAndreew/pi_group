// Beezy on a page: the chat bar at the bottom (the web app's own components, in a frame from
// overlay/), picking elements, and the notes the agent pins on them. The page sees none of it:
// everything is in a closed shadow root, and the bar talks to this script over a private
// MessageChannel. The agent never controls the page; it answers and works in its own environment.
(() => {
  // When the extension is reloaded or updated, bars already in a page lose their connection to it
  // ("Extension context invalidated"). Such a bar removes itself; a fresh one replaces it.
  const alive = () => {
    try {
      return Boolean(chrome.runtime?.id)
    } catch {
      return false
    }
  }
  const previous = window.__beezyOverlay
  if (previous?.alive?.() && previous.host?.isConnected) return
  previous?.teardown?.()
  // A bar left by an earlier load of the extension lives in another script world, cut off from it.
  // Bars from before version 0.1.1 put themselves back into the page when removed, on top of this
  // one with a dead frame (so nothing could be clicked): hide them for good instead, and keep doing
  // so (see relayout). Hiding is permanent because they only ever check that they are in the page.
  const hideStale = () => {
    for (const other of document.querySelectorAll("beezy-overlay")) {
      if (other !== host && other.style.display !== "none") other.style.setProperty("display", "none", "important")
    }
  }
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
  .dock { position: fixed; left: 0; top: 0; width: 0; height: 0; border: 0; background: transparent; color-scheme: light; pointer-events: auto; }
  .shield { position: fixed; inset: 0; pointer-events: auto; cursor: grabbing; }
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
  <div class="shield" hidden></div>
</div>`
  const $ = (sel) => root.querySelector(sel)
  const ui = { shield: $(".shield"), hl: $(".hl"), hlLabel: $(".hl span"), rect: $(".rect"), marks: $(".mark-layer"), pins: $(".pin-layer"), hint: $(".hint"), dock: $(".dock") }
  document.documentElement.append(host)
  hideStale()

  let dead = false
  const timers = []
  function teardown() {
    if (dead) return
    dead = true
    for (const timer of timers) clearInterval(timer)
    document.documentElement.style.removeProperty("cursor")
    host.remove()
    if (window.__beezyOverlay?.host === host) window.__beezyOverlay = undefined
  }
  window.__beezyOverlay = { host, alive, teardown }
  // Not on Beezy's own pages: the app is right there (and the side panel shows it too).
  chrome.storage.sync.get("base").then(({ base }) => {
    try {
      if (base && new URL(base).origin === location.origin) teardown()
    } catch {}
  }, () => {})
  /** False (and gone from the page) once the extension was reloaded under this bar. */
  const live = () => {
    if (!dead && !alive()) teardown()
    return !dead
  }

  const state = { picking: false, depth: 0, point: null, drag: null, marks: [], notes: [], openNote: -1, size: null }

  const call = (message) => {
    if (!live()) return Promise.reject(new Error("Beezy was updated: reload the page."))
    return chrome.runtime.sendMessage(message).then((res) => {
      if (res?.error) throw new Error(res.error)
      return res?.value ?? res
    })
  }

  // ---- The chat bar -----------------------------------------------------------------------------

  let bar = null
  const queue = []
  const toBar = (message) => (bar ? bar.postMessage(message) : queue.push(message))
  const pageInfo = () => ({ url: location.href, title: document.title, height: innerHeight, dark: pageIsDark() })

  /** Any CSS colour (oklch, color(), named…) as [r, g, b, a], through a 1×1 canvas. */
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
  function rgba(color) {
    paint.clearRect(0, 0, 1, 1)
    paint.fillStyle = "#0000"
    paint.fillStyle = color
    paint.fillRect(0, 0, 1, 1)
    return [...paint.getImageData(0, 0, 1, 1).data]
  }
  /** Whether the page right under the bar is dark: the first solid background there, else the canvas. */
  function pageIsDark() {
    const r = ui.dock.getBoundingClientRect()
    const x = r.width ? r.left + r.width / 2 : innerWidth / 2
    const y = r.height ? r.bottom - 8 : innerHeight - 24
    const under = document.elementsFromPoint(Math.max(0, x), Math.max(0, y)).find((el) => el !== host)
    for (let el = under; el; el = el.parentElement) {
      const [red, green, blue, alpha] = rgba(getComputedStyle(el).backgroundColor)
      if (alpha > 128) return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 128
    }
    // Nothing painted: the canvas, dark when the page asks for a dark colour scheme.
    const css = getComputedStyle(document.documentElement).colorScheme
    const scheme = css && css !== "normal" ? css : document.querySelector('meta[name="color-scheme"]')?.content ?? ""
    return /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia("(prefers-color-scheme: dark)").matches)
  }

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
    } else if (data.type.startsWith("drag")) onDrag(data)
    else if (data.type === "size") {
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

  // Where the bar sits: by default open at the bottom centre, folded at the bottom right. Dragged
  // (by its grip, or the folded button), it keeps its spot per site: an offset from that default,
  // x to the right and y up, kept inside the window.
  const posKey = `barPos:${location.host}`
  const offsets = { open: { x: 0, y: 0 }, folded: { x: 0, y: 0 } }
  chrome.storage.local.get(posKey).then((v) => {
    if (v?.[posKey]) Object.assign(offsets, v[posKey])
    sizeDock()
  }, () => {})
  const saveOffsets = () => {
    if (live()) void chrome.storage.local.set({ [posKey]: offsets }).catch(() => {})
  }

  function sizeDock() {
    if (!state.size) return
    const width = Math.min(state.size.width, innerWidth - 8)
    const height = Math.min(state.size.height, innerHeight)
    const offset = offsets[state.size.open ? "open" : "folded"]
    const left = (state.size.open ? (innerWidth - width) / 2 : innerWidth - width - 8) + offset.x
    const top = innerHeight - height - offset.y
    ui.dock.style.width = `${width}px`
    ui.dock.style.height = `${height}px`
    ui.dock.style.left = `${Math.round(Math.min(Math.max(0, left), innerWidth - width))}px`
    ui.dock.style.top = `${Math.round(Math.min(Math.max(0, top), innerHeight - height))}px`
  }

  // A press on the bar's grip (or the folded button) arms a drag. The pointer soon leaves the small
  // frame, and then its moves come to this page, not the frame: so the drag runs here, from moves
  // on either side (both in screen coordinates). Past a few pixels it is a drag: a shield over the
  // page keeps the moves coming here and away from the page and the frame.
  let drag = null
  const onPagePointerMove = (e) => dragMove(e.screenX, e.screenY)
  const onPagePointerUp = () => dragEnd()
  function dragMove(x, y) {
    if (!drag) return
    const dx = x - drag.x
    const dy = y - drag.y
    if (!drag.active) {
      if (Math.abs(dx) + Math.abs(dy) < 5) return
      drag.active = true
      ui.shield.hidden = false
      toBar({ type: "dragging" })
    }
    offsets[drag.part] = { x: drag.from.x + dx, y: drag.from.y - dy }
    sizeDock()
  }
  function dragEnd() {
    if (!drag) return
    const { active, part } = drag
    drag = null
    ui.shield.hidden = true
    removeEventListener("pointermove", onPagePointerMove, true)
    removeEventListener("pointerup", onPagePointerUp, true)
    if (!active) return
    // Store what is actually shown: an offset pushed past the window edge is pulled back.
    const r = ui.dock.getBoundingClientRect()
    const defLeft = state.size.open ? (innerWidth - r.width) / 2 : innerWidth - r.width - 8
    offsets[part] = { x: Math.round(r.left - defLeft), y: Math.round(innerHeight - r.bottom) }
    saveOffsets()
  }
  function onDrag(data) {
    const part = state.size?.open ? "open" : "folded"
    if (data.type === "drag-arm") {
      drag = { x: data.x, y: data.y, part, from: { ...offsets[part] }, active: false }
      addEventListener("pointermove", onPagePointerMove, true)
      addEventListener("pointerup", onPagePointerUp, true)
    } else if (data.type === "drag-move") dragMove(data.x, data.y)
    else if (data.type === "drag-up") dragEnd()
    else if (data.type === "drag-reset") {
      offsets[part] = { x: 0, y: 0 }
      sizeDock()
      saveOffsets()
    }
  }


  // The page can change without a load (single-page apps).
  let lastPage = ""
  timers.push(setInterval(() => {
    if (!live()) return
    const info = pageInfo()
    const key = `${info.url}|${info.title}|${info.height}|${info.dark}`
    if (key !== lastPage && bar) {
      lastPage = key
      bar.postMessage({ type: "page", page: info })
    }
  }, 1000))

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
    if (dead || !state.picking || ours(event)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const type of ["click", "dblclick", "auxclick", "pointerdown", "pointerup", "contextmenu", "mousedown", "mouseup"]) {
    window.addEventListener(type, (event) => {
      swallow(event)
      if (dead || !state.picking || ours(event) || event.button !== 0) return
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
    if (dead || !state.picking) return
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
    if (!dead && state.picking && onKey(event.key)) {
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
      if (!live()) return
      if (!host.isConnected) document.documentElement.append(host)
      hideStale()
      sizeDock()
      if (state.marks.length) renderMarks()
      if (state.notes.length) renderPins()
    })
  }
  addEventListener("scroll", relayout, { capture: true, passive: true })
  addEventListener("resize", relayout, { passive: true })
  // Pages re-render under us (hot reload after an edit, for one).
  timers.push(setInterval(relayout, 500))

  // ---- The toolbar button and the context menu ----------------------------------------------------

  chrome.runtime.onMessage.addListener((message) => {
    if (!live()) return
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
