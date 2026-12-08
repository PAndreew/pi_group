// Beezy's overlay on a page: pick elements, ask, and read the answer in a bubble next to them.
// Everything lives in a closed shadow root so the page's styles and ours never mix. The agent never
// controls this page; it answers and makes changes in its own environment.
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
  .ui { font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1c1917; --accent: #f59e0b; --ink: #1c1917; --muted: #78716c; --paper: #fffdf8; --line: #e7e5e4; }
  @media (prefers-color-scheme: dark) { .ui { color: #f5f5f4; --ink: #f5f5f4; --muted: #a8a29e; --paper: #1c1917; --line: #44403c; } }
  .hl, .rect, .mark { position: fixed; left: 0; top: 0; pointer-events: none; border-radius: 3px; }
  .hl { outline: 2px solid var(--accent); background: rgb(245 158 11 / .12); transition: transform .04s, width .04s, height .04s; }
  .hl span { position: absolute; left: -2px; top: -22px; background: var(--accent); color: #1c1917; font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 4px 6px; border-radius: 4px 4px 4px 0; white-space: nowrap; }
  .hl.below span { top: auto; bottom: -22px; border-radius: 0 4px 4px 4px; }
  .rect { border: 2px dashed var(--accent); background: rgb(245 158 11 / .08); }
  .mark { outline: 2px dashed var(--accent); outline-offset: 2px; }
  .hint { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); background: #1c1917; color: #fafaf9; padding: 8px 14px; border-radius: 999px; box-shadow: 0 6px 24px rgb(0 0 0 / .25); white-space: nowrap; pointer-events: auto; font-size: 12px; }
  .hint b { color: var(--accent); font-weight: 600; }
  .hint.error { background: #b91c1c; }
  .bubble { position: fixed; left: 0; top: 0; width: min(380px, calc(100vw - 16px)); max-height: min(70vh, 560px); display: flex; flex-direction: column; background: var(--paper); color: var(--ink); border: 1px solid var(--line); border-radius: 14px; box-shadow: 0 12px 40px rgb(0 0 0 / .22); pointer-events: auto; overflow: hidden; }
  .bubble[hidden], [hidden] { display: none !important; }
  .head { display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 12px; border-bottom: 1px solid var(--line); }
  .head .title { font-weight: 650; }
  .head .where { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
  button { font: inherit; color: inherit; background: transparent; border: 1px solid transparent; border-radius: 8px; padding: 3px 8px; cursor: pointer; }
  button:hover { background: rgb(120 113 108 / .14); }
  button:disabled { opacity: .5; cursor: default; }
  .icon { padding: 2px 7px; font-size: 15px; line-height: 1; }
  .body { overflow: auto; padding: 10px 12px; display: grid; gap: 8px; }
  .body:empty { display: none; }
  .question { color: var(--muted); font-size: 12px; white-space: pre-wrap; border-left: 3px solid var(--accent); padding-left: 8px; }
  .answer { overflow-wrap: anywhere; }
  .answer p { margin: 0 0 8px; } .answer p:last-child { margin-bottom: 0; }
  .answer ul, .answer ol { margin: 0 0 8px; padding-left: 18px; }
  .answer code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; background: rgb(120 113 108 / .16); padding: 1px 4px; border-radius: 4px; }
  .answer pre { margin: 0 0 8px; padding: 8px; border-radius: 8px; background: rgb(120 113 108 / .16); overflow: auto; }
  .answer pre code { background: none; padding: 0; }
  .answer a { color: #b45309; }
  .activity { color: var(--muted); font-size: 12px; display: flex; align-items: center; gap: 6px; }
  .activity::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); animation: pulse 1s infinite ease-in-out; }
  .error { color: #dc2626; font-size: 12px; }
  .pins-info { color: var(--muted); font-size: 12px; }
  @keyframes pulse { 50% { opacity: .3; } }
  .foot { border-top: 1px solid var(--line); padding: 8px; display: grid; gap: 6px; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chips:empty { display: none; }
  .chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; background: rgb(245 158 11 / .16); border-radius: 999px; padding: 2px 4px 2px 9px; font-size: 12px; }
  .chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 260px; }
  .chip button { padding: 0 5px; border-radius: 999px; }
  .quote { font-size: 12px; color: var(--muted); border-left: 3px solid var(--line); padding-left: 8px; max-height: 60px; overflow: hidden; white-space: pre-wrap; }
  textarea { width: 100%; min-height: 54px; max-height: 160px; resize: vertical; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line); border-radius: 10px; padding: 7px 9px; outline: none; }
  textarea:focus { border-color: var(--accent); }
  .row { display: flex; align-items: center; gap: 4px; }
  .row .spacer { flex: 1; }
  .send { background: var(--accent); color: #1c1917; font-weight: 600; }
  .send:hover { background: #d97706; }
  .pin { position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; background: var(--accent); color: #1c1917; font: 700 11px/22px ui-sans-serif, system-ui, sans-serif; text-align: center; box-shadow: 0 2px 8px rgb(0 0 0 / .3); pointer-events: auto; cursor: pointer; border: 2px solid #fff; padding: 0; }
  .pin:hover { background: #d97706; }
  .note p, .note ul, .note ol { margin: 0 0 4px; } .note > :last-child { margin-bottom: 0; }
  .note { position: fixed; left: 0; top: 0; width: min(260px, calc(100vw - 16px)); background: var(--paper); color: var(--ink); border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; box-shadow: 0 8px 24px rgb(0 0 0 / .2); pointer-events: auto; font-size: 12px; }
</style>
<div class="ui">
  <div class="mark-layer"></div>
  <div class="hl" hidden><span></span></div>
  <div class="rect" hidden></div>
  <div class="pin-layer"></div>
  <div class="hint" hidden></div>
  <div class="bubble" hidden>
    <div class="head">
      <span class="title">Beezy</span><span class="where"></span>
      <button class="open" title="Open this conversation in Beezy">Open</button>
      <button class="new" title="Start a new conversation">New</button>
      <button class="close icon" title="Close (Esc)">×</button>
    </div>
    <div class="body"></div>
    <div class="foot">
      <div class="chips"></div>
      <div class="quote" hidden></div>
      <textarea placeholder="Ask about this, or ask for a change…"></textarea>
      <div class="row">
        <button class="more" title="Pick (more) elements on the page">＋ Pick</button>
        <span class="spacer"></span>
        <button class="send">Send</button>
      </div>
    </div>
  </div>
</div>`
  const $ = (sel) => root.querySelector(sel)
  const ui = { hl: $(".hl"), hlLabel: $(".hl span"), rect: $(".rect"), marks: $(".mark-layer"), pins: $(".pin-layer"), hint: $(".hint"), bubble: $(".bubble"), where: $(".where"), body: $(".body"), chips: $(".chips"), quote: $(".quote"), input: $("textarea"), send: $(".send"), more: $(".more"), open: $(".open"), newer: $(".new"), close: $(".close") }
  document.documentElement.append(host)

  const state = {
    picking: false,
    depth: 0,
    point: null,
    drag: null,
    picks: [],
    selection: "",
    thread: null,
    answer: null,
    notes: [],
    openNote: -1,
    asking: false,
    composeAnchor: null,
  }

  // ---- Talking to the extension -----------------------------------------------------------------

  const call = (message) =>
    chrome.runtime.sendMessage(message).then((res) => {
      if (res?.error) throw new Error(res.error)
      return res?.value ?? res
    })

  let port = null
  let pinger = 0
  function connect() {
    if (port) return port
    port = chrome.runtime.connect({ name: "beezy" })
    port.onMessage.addListener(onPortMessage)
    port.onDisconnect.addListener(() => {
      port = null
      clearInterval(pinger)
      // The service worker was stopped: pick the conversation up again.
      if (state.thread?.key && !ui.bubble.hidden) setTimeout(() => connect().postMessage({ type: "watch" }), 500)
    })
    pinger = setInterval(() => port?.postMessage({ type: "ping" }), 20_000)
    return port
  }
  function disconnect() {
    clearInterval(pinger)
    const p = port
    port = null
    p?.disconnect()
  }

  function onPortMessage(message) {
    if (message.type === "asked") {
      state.thread = { ...(state.thread ?? {}), key: message.key, path: message.path }
      renderHead()
    } else if (message.type === "answer") {
      state.asking = false
      state.answer = message
      if (state.thread) state.thread.path = message.path
      renderBody()
    } else if (message.type === "error") {
      state.asking = false
      state.answer = { ...(state.answer ?? {}), running: false, activity: undefined, error: message.error }
      renderBody()
    }
  }

  // ---- Picking ----------------------------------------------------------------------------------

  const ours = (event) => event.composedPath().includes(host)
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

  function setHint(text, error = false) {
    ui.hint.hidden = !text
    ui.hint.classList.toggle("error", error)
    ui.hint.innerHTML = text
  }
  const PICK_HINT = "<b>Click</b> to pick · <b>Shift</b>+click for several · <b>drag</b> an area · <b>↑ ↓</b> outer / inner · <b>Esc</b> to stop"

  function startPicking() {
    state.picking = true
    state.depth = 0
    setHint(PICK_HINT)
    document.documentElement.style.setProperty("cursor", "crosshair", "important")
  }
  function stopPicking() {
    state.picking = false
    state.drag = null
    ui.hl.hidden = true
    ui.rect.hidden = true
    setHint("")
    document.documentElement.style.removeProperty("cursor")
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
    ui.hl.classList.toggle("below", found.box.y < 24)
    ui.hlLabel.textContent = found.label + (found.count > 1 ? `  ${found.depth + 1}/${found.count} ↑↓` : "")
  }

  async function pickAt(arg, keepPicking) {
    host.style.visibility = "hidden"
    await frame()
    try {
      const picked = await call({ type: "pick", arg, viewport: { width: innerWidth, height: innerHeight } })
      // Visible again before the composer opens: hidden elements cannot take focus.
      host.style.visibility = "visible"
      const first = picked.elements[0]
      const label = picked.elements.length > 1 ? `${picked.elements.length} elements` : `${first.tag}${first.text ? ` “${first.text.slice(0, 40)}”` : ""}`
      state.picks.push({ id: Math.random().toString(36).slice(2), elements: picked.elements, image: picked.image, label })
      if (!state.composeAnchor) state.composeAnchor = { selector: first.selector, box: picked.box }
      if (!keepPicking) stopPicking()
      openComposer()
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
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (state.picking || !ui.bubble.hidden)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (state.picking) {
        stopPicking()
        if (!state.picks.length && !state.thread && !state.selection) closeAll()
      } else closeAll()
      return
    }
    if (!state.picking || !state.point || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return
    event.preventDefault()
    event.stopImmediatePropagation()
    state.depth = Math.max(0, state.depth + (event.key === "ArrowUp" ? 1 : -1))
    hover(state.point.x, state.point.y)
  }, true)
  // Typing in the bubble must not reach the page's shortcuts.
  for (const type of ["keydown", "keyup", "keypress"]) ui.bubble.addEventListener(type, (event) => event.stopPropagation())

  // ---- The bubble -------------------------------------------------------------------------------

  const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  const inline = (s) =>
    escape(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')

  /** Enough Markdown for short answers; everything is escaped first. */
  function markdown(text) {
    const out = []
    let list = null
    let para = []
    const flush = () => {
      if (para.length) out.push(`<p>${para.map(inline).join("<br>")}</p>`)
      para = []
      if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.tag}>`)
      list = null
    }
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const fence = /^\s*```/.exec(line)
      if (fence) {
        flush()
        const code = []
        while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i])
        out.push(`<pre><code>${escape(code.join("\n"))}</code></pre>`)
        continue
      }
      const item = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(line)
      if (item) {
        if (para.length) { const keep = list; list = null; flush(); list = keep }
        const tag = item[1] ? "ul" : "ol"
        if (list && list.tag !== tag) flush()
        list ??= { tag, items: [] }
        list.items.push(item[3])
        continue
      }
      if (!line.trim()) { flush(); continue }
      if (list) flush()
      const heading = /^#{1,6}\s+(.*)$/.exec(line)
      para.push(heading ? `**${heading[1]}**` : line)
    }
    flush()
    return out.join("")
  }

  /** The answer without its ```page-notes block, and the notes in it. */
  function splitNotes(text) {
    const notes = []
    const rest = text.replace(/```page-notes[^\n]*\n([\s\S]*?)(?:```|$)/g, (_, json) => {
      try {
        const parsed = JSON.parse(json)
        for (const n of Array.isArray(parsed) ? parsed : []) if (typeof n?.selector === "string" && typeof n?.note === "string") notes.push({ selector: n.selector, note: n.note })
      } catch {}
      return ""
    })
    return { text: rest.trim(), notes: notes.slice(0, 20) }
  }

  function renderHead() {
    const path = state.thread?.path
    ui.where.textContent = state.thread?.key ? (path ? `in ${path}` : "in the shared folder") : "new conversation"
    ui.open.hidden = !state.thread?.key
    ui.newer.hidden = !state.thread?.key
  }

  function renderBody() {
    renderHead()
    const parts = []
    const question = state.thread?.question
    if (question) parts.push(`<div class="question">${escape(question)}</div>`)
    const a = state.answer
    if (state.asking || (a && !a.found)) parts.push(`<div class="activity">Sending…</div>`)
    else if (a) {
      const { text, notes } = splitNotes(a.text ?? "")
      state.notes = notes
      if (text) parts.push(`<div class="answer">${markdown(text)}</div>`)
      if (notes.length) parts.push(`<div class="pins-info">📌 ${notes.length} note${notes.length > 1 ? "s" : ""} pinned on the page: click a number to read it</div>`)
      if (a.running) parts.push(`<div class="activity">${escape(a.activity ?? "Working…")}</div>`)
      if (a.error) parts.push(`<div class="error">${escape(a.error)}</div>`)
      if (state.panelHint) parts.push(`<div class="pins-info">This browser opens the side panel only from its own controls: press <b>Alt+Shift+K</b>, or right-click the page and choose <b>Open Beezy in the side panel</b>. It shows this conversation.</div>`)
      renderPins()
    }
    const stick = ui.body.scrollHeight - ui.body.scrollTop - ui.body.clientHeight < 30
    ui.body.innerHTML = parts.join("")
    if (stick) ui.body.scrollTop = ui.body.scrollHeight
    ui.send.disabled = state.asking
    place()
  }

  function renderChips() {
    ui.chips.replaceChildren(
      ...state.picks.map((pick) => {
        const chip = document.createElement("span")
        chip.className = "chip"
        const label = document.createElement("span")
        label.textContent = pick.label
        const remove = document.createElement("button")
        remove.textContent = "×"
        remove.title = "Remove"
        remove.onclick = () => {
          state.picks = state.picks.filter((p) => p !== pick)
          if (!state.picks.length) state.composeAnchor = null
          renderChips()
          renderMarks()
        }
        chip.append(label, remove)
        return chip
      }),
    )
    ui.quote.hidden = !state.selection
    ui.quote.textContent = state.selection ? `“${state.selection.slice(0, 300)}”` : ""
    renderMarks()
    place()
  }

  function openComposer() {
    ui.bubble.hidden = false
    renderChips()
    renderBody()
    if (!state.picking) ui.input.focus({ preventScroll: true })
  }

  function closeAll() {
    stopPicking()
    ui.bubble.hidden = true
    state.picks = []
    state.selection = ""
    state.composeAnchor = null
    state.notes = []
    renderPins()
    renderMarks()
    disconnect()
  }

  async function send() {
    const text = ui.input.value.trim()
    if (!text || state.asking) return
    const anchor = state.composeAnchor ?? state.thread?.anchor ?? null
    const payload = {
      text,
      page: { url: location.href, title: document.title },
      selection: state.selection || undefined,
      refs: state.picks.map((p) => ({ elements: p.elements, image: p.image })),
    }
    state.asking = true
    state.thread = { ...(state.thread ?? {}), question: text, anchor }
    state.answer = null
    state.notes = []
    connect().postMessage({ type: "ask", payload, anchor })
    ui.input.value = ""
    state.picks = []
    state.selection = ""
    state.composeAnchor = null
    renderChips()
    renderBody()
  }

  ui.send.onclick = () => void send()
  ui.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void send()
    }
  })
  ui.more.onclick = () => (state.picking ? stopPicking() : startPicking())
  ui.close.onclick = () => closeAll()
  ui.newer.onclick = async () => {
    await call({ type: "new-thread" }).catch(() => {})
    disconnect()
    state.thread = null
    state.answer = null
    state.notes = []
    renderPins()
    renderBody()
    ui.input.focus()
  }
  ui.open.onclick = () => {
    if (!state.thread?.key) return
    const hash = `#${new URLSearchParams({ f: state.thread.path ?? "", s: state.thread.key })}`
    void call({ type: "open-panel", hash }).then((result) => {
      if (result?.needsGesture) {
        state.panelHint = true
        renderBody()
      }
    }).catch(() => {})
  }

  // ---- Following elements as the page scrolls ---------------------------------------------------

  const resolve = (selector) => {
    try { return selector ? document.querySelector(selector) : null } catch { return null }
  }
  const visible = (r) => r && r.width + r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth

  function anchorRect() {
    const anchor = state.composeAnchor ?? state.thread?.anchor
    if (!anchor) {
      if (!state.selection) return null
      const range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null
      return range?.getBoundingClientRect() ?? null
    }
    const el = resolve(anchor.selector)
    return el ? el.getBoundingClientRect() : null
  }

  function place() {
    if (ui.bubble.hidden) return
    const w = ui.bubble.offsetWidth
    const h = ui.bubble.offsetHeight
    const r = anchorRect()
    let x
    let y
    if (!visible(r)) {
      x = innerWidth - w - 16
      y = innerHeight - h - 16
    } else {
      x = Math.min(Math.max(8, r.left), innerWidth - w - 8)
      y = r.bottom + 10
      if (y + h > innerHeight - 8) y = r.top - h - 10
      if (y < 8) y = Math.max(8, innerHeight - h - 8)
    }
    ui.bubble.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
  }

  function renderMarks() {
    const boxes = state.picks.flatMap((p) => p.elements.map((e) => resolve(e.selector)?.getBoundingClientRect()).filter(visible))
    ui.marks.replaceChildren(
      ...boxes.map((b) => {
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
      if (state.openNote === i) {
        const card = document.createElement("div")
        card.className = "note"
        card.innerHTML = markdown(note.note)
        card.style.visibility = "hidden"
        const outline = document.createElement("div")
        outline.className = "mark"
        showBox(outline, r)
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
      }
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
      place()
      renderMarks()
      if (state.notes.length) renderPins()
    })
  }
  addEventListener("scroll", relayout, { capture: true, passive: true })
  addEventListener("resize", relayout, { passive: true })
  // Pages re-render under us (hot reload after an edit, for one).
  setInterval(relayout, 500)

  // ---- Commands from the toolbar button and context menu ----------------------------------------

  /** Bring back this tab's conversation (after a reload, or when the bubble was closed). */
  const restoring = { done: null }
  function restore() {
    if (port && state.thread?.key) return Promise.resolve()
    restoring.done ??= call({ type: "thread" }).then(({ thread }) => {
      if (!thread?.key || thread.origin !== location.origin) return
      state.thread = thread
      ui.bubble.hidden = false
      renderChips()
      renderBody()
      connect().postMessage({ type: "watch" })
    }).catch(() => {}).finally(() => (restoring.done = null))
    return restoring.done
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "toggle-pick") {
      if (state.picking) return void stopPicking()
      startPicking()
      void restore()
    } else if (message.type === "compose") {
      stopPicking()
      state.selection = message.selection ?? ""
      openComposer()
      void restore()
    }
  })
})()
