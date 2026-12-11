// The browser extension's chat bar: the shared browser's ask box (BrowserAsk) and the app's own
// Markdown. It talks to the page side (extension/content.js) over a MessagePort (picks, pinned
// notes, its size) and to the extension's service worker over a runtime port (asking, the
// session's live events). Started by overlay.tsx.
import { Crosshair, GripVertical, Minimize2, PanelRight, Plus, X } from "lucide-react"
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react"
import { BrowserAsk } from "@/components/browser-ask"
import { ContextWindowIndicator } from "@/components/context-window-indicator"
import { Button } from "@/components/ui/button"
import { api, type ModelInfo, type Project, type SessionState, type SessionSummary } from "@/lib/api"
import type { ElementRef } from "@/lib/element-refs"
import { cn } from "@/lib/utils"
import { repliesOf } from "./replies"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any

/** linked: the session open in Beezy (followed by the service worker), whatever its project. */
type Thread = { key: string; path?: string; projectId?: string; origin?: string; linked?: boolean }
export type Hello = { tabId: number; windowId: number; base: string; siteFolder: string; thread?: Thread; everywhere: boolean }
/** dark: the page under the bar is dark (content.js), for the bar's edge. */
type Page = { url: string; title: string; height: number; dark?: boolean }
type SessionEvent = { type: string; [key: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

const EMPTY: SessionState = { messages: [], partial: null, toolOutputs: {}, runningTools: [], running: false, queue: { steering: [], followUp: [] }, dialogs: [], live: false }

function reduce(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case "state":
      return event.state
    case "message":
      return { ...state, messages: [...state.messages, event.message] }
    case "partial":
      return { ...state, partial: event.partial }
    case "status":
      return { ...state, ...event.status }
    case "notify":
      return event.level === "error" && !event.silent ? { ...state, notice: { level: "error", text: event.text } } : state
    default:
      return state
  }
}

/** False once the extension was reloaded or updated under this frame ("Extension context invalidated"). */
const extensionAlive = () => {
  try {
    return Boolean(chrome.runtime?.id)
  } catch {
    return false
  }
}

/** The app's message box (ComposerBox) at desktop size: 32px round buttons with 18px icons. */
const ICON = "size-[18px]"
const ICON_BUTTON = "grid size-8 shrink-0 place-items-center rounded-full hover:bg-accent focus-visible:ring-2 disabled:opacity-50"

const inside = (folder: string, root: string) => !root || folder === root || folder.startsWith(`${root}/`)

/** The project a site's questions go to by default: the one whose folder holds the site's folder. */
function projectFor(projects: Project[], folder: string) {
  const owns = (p: Project) => [p.folder, ...p.links].filter((f) => inside(folder, f)).reduce((best, f) => Math.max(best, f.length + 1), 0)
  return [...projects].sort((a, b) => owns(b) - owns(a))[0]?.id
}

export function Overlay({ page: pagePort, hello }: { page: MessagePort; hello: Hello }) {
  const [page, setPage] = useState<Page>({ url: "", title: "", height: 800 })
  const [open, setOpen] = useState(true)
  /** Set by the page side once a press on the bar became a drag (see onPointerDown). */
  const dragged = useRef(false)
  const [picks, setPicks] = useState<ElementRef[]>([])
  const [quote, setQuote] = useState("")
  const [picking, setPicking] = useState(false)
  const [thread, setThread] = useState<Thread | undefined>(hello.thread)
  const [state, setState] = useState<SessionState>(EMPTY)
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const [projects, setProjects] = useState<Project[]>([])
  const [summary, setSummary] = useState<SessionSummary>()
  const [catalog, setCatalog] = useState<{ harness: string; models: ModelInfo[] }>()
  const [signedOut, setSignedOut] = useState(false)
  const [visible, setVisible] = useState(document.visibilityState === "visible")
  const [everywhere, setEverywhere] = useState(hello.everywhere)
  const [tipDismissed, setTipDismissed] = useState(true)
  /** Beezy is open in the side panel or a tab (the service worker keeps this in session storage). */
  const beezyOpen = useRef(false)
  const worker = useRef<{ postMessage: (m: unknown) => void } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  /** Opened on purpose (toolbar button, a pick): wins over the saved folded state. */
  const opened = useRef(false)
  // Open or folded is one state for every tab, so switching tabs keeps the bar as it was.
  const changeOpen = (next: boolean) => {
    setOpen(next)
    void chrome.storage.local.set({ barOpen: next })
  }
  const reopen = () => {
    opened.current = true
    changeOpen(true)
    document.querySelector("textarea")?.focus()
  }
  useEffect(() => {
    void chrome.storage.local.get(["barOpen", "everyTabTip"]).then((v: { barOpen?: boolean; everyTabTip?: boolean }) => {
      if (v.barOpen === false && !opened.current) setOpen(false)
      setTipDismissed(v.everyTabTip === false)
    })
    void chrome.storage.session.get("beezyOpen").then((v: { beezyOpen?: boolean }) => (beezyOpen.current = Boolean(v.beezyOpen)))
    // Other tabs: folding, and the conversation (asked, or a new one started, anywhere).
    const onChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "local" && changes.barOpen) setOpen(changes.barOpen.newValue !== false)
      if (area === "session" && changes.thread) setThread(changes.thread.newValue as Thread | undefined)
      if (area === "session" && changes.beezyOpen) beezyOpen.current = Boolean(changes.beezyOpen.newValue)
      if (area === "sync" && changes.everywhere) setEverywhere(Boolean(changes.everywhere.newValue))
    }
    chrome.storage.onChanged.addListener(onChange)
    const onVisibility = () => setVisible(document.visibilityState === "visible")
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      chrome.storage.onChanged.removeListener(onChange)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])

  const key = thread?.key
  /** The conversation shown; events of another one (a stream still closing) are dropped. */
  const shownKey = useRef(key)
  /** This bar sent the question that started the conversation now shown, so it keeps showing it. */
  const asking = useRef(false)

  // The service worker: asks, and the session's events; it is restarted by the browser now and then.
  // Only the tab in front follows the session; the others catch up when they come to the front.
  useEffect(() => {
    if (!visible) return
    let closed = false
    let port: { postMessage: (m: unknown) => void; disconnect: () => void; onMessage: any; onDisconnect: any } // eslint-disable-line @typescript-eslint/no-explicit-any
    let ping = 0
    const connect = () => {
      port = chrome.runtime.connect({ name: "beezy" })
      worker.current = port
      port.onMessage.addListener((message: SessionEvent) => {
        // Only the conversation shown: a stream of the one before may still be closing.
        if (message.type === "event") {
          if (message.key === shownKey.current) setState((s) => reduce(s, message.event))
        }
        else if (message.type === "asked") {
          // Asked in the conversation already shown: no switch is coming that would take the flag down.
          if (message.key === shownKey.current) asking.current = false
          setThread((t) => ({ ...t, key: message.key, path: message.path, projectId: message.projectId }))
        }
        else if (message.type === "error") {
          setPending(undefined)
          setError(message.error)
        } else if ((message as { type: string }).type === "deleted") {
          // Deleted in Beezy: the bar starts over, and the next question starts a new session.
          setThread(undefined)
          setPending(undefined)
          setError(undefined)
          setState(EMPTY)
        }
      })
      port.onDisconnect.addListener(() => {
        clearInterval(ping)
        // The worker restarts now and then: reconnect. After the extension itself was reloaded or
        // updated there is nothing to reconnect to (the page's script removes this bar).
        if (!closed) setTimeout(() => {
          if (closed || !extensionAlive()) return
          connect()
          port.postMessage({ type: "watch" })
        }, 500)
      })
      // Keeps the worker alive while an answer streams in.
      ping = window.setInterval(() => port.postMessage({ type: "ping" }), 20_000)
    }
    connect()
    port!.postMessage({ type: "watch" })
    return () => {
      closed = true
      clearInterval(ping)
      worker.current = null
      port.disconnect()
    }
  }, [visible])

  // Another conversation: start from its own history.
  useEffect(() => {
    if (shownKey.current === key) return
    shownKey.current = key
    setState(EMPTY)
    setError(undefined)
    if (asking.current) asking.current = false
    else setPending(undefined)
    worker.current?.postMessage({ type: "watch" })
  }, [key])

  // The page side: what was picked, the page's address, and the bar's open state for this site.
  useEffect(() => {
    const onMessage = ({ data }: MessageEvent) => {
      if (data.type === "page") setPage(data.page)
      else if (data.type === "picked") {
        setPicks((list) => [...list, data.ref])
        reopen()
      } else if (data.type === "picking") setPicking(data.on)
      else if (data.type === "selection") {
        setQuote(data.text)
        reopen()
      } else if (data.type === "open") reopen()
      else if (data.type === "dragging") dragged.current = true
    }
    pagePort.addEventListener("message", onMessage)
    pagePort.start()
    pagePort.postMessage({ type: "ready" })
    return () => pagePort.removeEventListener("message", onMessage)
  }, [pagePort]) // eslint-disable-line react-hooks/exhaustive-deps


  // A white edge on dark pages, a black one on light pages (overlay.css), so the bar stands out.
  useEffect(() => {
    document.documentElement.dataset.site = page.dark ? "dark" : "light"
  }, [page.dark])

  useEffect(() => {
    api.projects().then(({ projects }) => setProjects(projects), (e: { status?: number }) => e.status === 401 && setSignedOut(true))
  }, [])
  useEffect(() => {
    if (!key || !visible) return
    let active = true
    void api.session(key).then(({ session }) => { if (active) setSummary(session) }, () => {})
    return () => { active = false }
  }, [key, visible])
  const session = key && summary?.key === key ? summary : undefined
  const harness = session?.harness
  useEffect(() => {
    if (!harness) return
    let active = true
    void api.models(harness).then(({ models }) => { if (active) setCatalog({ harness, models }) }, () => {})
    return () => { active = false }
  }, [harness])
  const current = shownKey.current === key ? state : EMPTY
  const model = catalog && catalog.harness === harness ? catalog.models.find((m) => m.id === current.model?.id && m.provider === current.model?.provider) : undefined
  const capacity = model?.contextWindow ?? 0
  const projectId = thread ? thread.projectId : projectFor(projects, hello.siteFolder)
  const project = projects.find((p) => p.id === projectId)

  const replies = useMemo(() => {
    const list = repliesOf(state)
    // Until the session shows the question (it is a moment behind), it shows as asked.
    if (pending && !list.some((r) => r.question === pending)) list.push({ id: "pending", question: pending, running: true, notes: [] })
    if (error) list.push({ id: "error", question: pending ?? "", running: false, error, notes: [] })
    return list
  }, [state, pending, error])

  // Notes of the latest answer go onto the page it was asked on; marks show what is picked.
  const latest = replies.at(-1)
  const samePage = (a?: string, b?: string) => !a || !b || a.split("#")[0] === b.split("#")[0]
  const notes = latest && samePage(latest.url, page.url) ? latest.notes : undefined
  useEffect(() => pagePort.postMessage({ type: "notes", notes: notes ?? [] }), [pagePort, notes])
  useEffect(() => pagePort.postMessage({ type: "picks", picks: picks.map((p) => p.elements.map((e) => e.selector)).flat() }), [pagePort, picks])

  // The frame takes only the room the bar needs, so the rest of the page stays clickable.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const report = () => {
      // Open: as wide as the page allows (the page side caps it); closed: just the button and history.
      const parts = [...(el.firstElementChild?.children ?? [])] as HTMLElement[]
      const width = open ? 640 : Math.max(64, ...parts.map((c) => c.scrollWidth + 24))
      pagePort.postMessage({ type: "size", width, height: Math.ceil(el.getBoundingClientRect().height), open })
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    for (const child of el.querySelectorAll("*")) observer.observe(child)
    return () => observer.disconnect()
  }, [pagePort, open, replies, picks, quote])

  // Dragging the bar so it does not cover the page: by its grip when open, anywhere on the button
  // when folded (a short click still opens it). The page side runs the drag: once the pointer leaves
  // this small frame its moves go to the page, not here. Moves that do arrive here are passed on
  // (screen coordinates mean the same on both sides), and the page says when it became a drag.
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    const grip = (e.target as HTMLElement).closest("[data-drag]")
    if (open && !grip) return
    dragged.current = false
    pagePort.postMessage({ type: "drag-arm", x: e.screenX, y: e.screenY })
    const move = (m: PointerEvent) => pagePort.postMessage({ type: "drag-move", x: m.screenX, y: m.screenY })
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
      pagePort.postMessage({ type: "drag-up" })
      if (!dragged.current) return
      // The click that ends a drag must not also open or fold the bar. It comes right after the
      // pointerup or not at all (released elsewhere), so the guard does not outlive this moment.
      const swallow = (c: MouseEvent) => {
        c.preventDefault()
        c.stopPropagation()
      }
      window.addEventListener("click", swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 50)
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
    if (grip) e.preventDefault()
  }

  // While picking, keys arrive here when the bar has focus; the page side steps and stops.
  useEffect(() => {
    if (!picking) return
    const onKey = (e: KeyboardEvent) => {
      if (!["ArrowUp", "ArrowDown", "Escape"].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      pagePort.postMessage({ type: "key", key: e.key })
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [picking, pagePort])

  const folder = (() => {
    if (!project) return hello.siteFolder
    return [project.folder, ...project.links].some((f) => inside(hello.siteFolder, f)) && hello.siteFolder ? hello.siteFolder : project.folder
  })()

  const send = async (text: string) => {
    const question = text || (picks.length ? "What is this?" : "What is on this page?")
    setError(undefined)
    setPending(question)
    asking.current = true
    worker.current?.postMessage({
      type: "ask",
      projectId,
      path: folder,
      payload: { text: question, page: { url: page.url, title: page.title }, selection: quote || undefined, refs: picks.map((p) => ({ elements: p.elements, image: p.image })) },
    })
    setPicks([])
    setQuote("")
  }

  const openInPanel = () => {
    if (!thread?.key) return
    const hash = `#${new URLSearchParams({ f: thread.path ?? "", s: thread.key })}`
    // Straight from the click, which counts as the user's gesture in this extension page.
    void chrome.storage.session.set({ panelHash: hash })
    chrome.sidePanel.open({ windowId: hello.windowId }).then(
      () => chrome.runtime.sendMessage({ type: "panel-navigate", hash }).catch(() => {}),
      () => setError("Press Alt+Shift+K to open Beezy in the side panel."),
    )
  }

  const reset = () => {
    setPending(undefined)
    setError(undefined)
    setState(EMPTY)
  }
  /**
   * +: a new empty session, opened in Beezy. With Beezy closed it opens in the side panel, which
   * has to be opened right from the click (the user's gesture); the worker then points it there.
   */
  const newSession = () => {
    if (!beezyOpen.current) chrome.sidePanel.open({ windowId: hello.windowId }).catch(() => setError("Press Alt+Shift+K to open Beezy in the side panel."))
    reset()
    worker.current?.postMessage({ type: "new-session", projectId, path: folder })
  }

  // Stop the agent's current run (the session stays; ask again to continue it).
  const running = state.running || replies.some((r) => r.running)
  const stop = () => {
    if (!thread?.key) return
    setPending(undefined)
    api.abort(thread.key).catch((e: Error) => setError(`Could not stop the agent: ${e.message}`))
  }

  // Without access to all sites the bar lives only in tabs where it was opened.
  const allowEveryTab = () => {
    chrome.permissions.request({ origins: ["<all_urls>"] }).then(
      (granted: boolean) => (granted ? chrome.storage.sync.set({ everywhere: true }) : setError("Beezy did not get access to all sites, so the bar stays only in tabs where you open it.")),
      (e: Error) => {
        setError(`The browser refused access to all sites (${e.message}). Try again in the extension's settings.`)
        void chrome.runtime.sendMessage({ type: "options" })
      },
    )
  }
  const dismissTip = () => {
    setTipDismissed(true)
    void chrome.storage.local.set({ everyTabTip: false })
  }

  const answerActions = (
    <>
      {thread?.key && <>
        <button type="button" onClick={openInPanel} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" title="Open this conversation in the side panel" aria-label="Open in the side panel">
          <PanelRight className="size-4" />
        </button>
        <button type="button" onClick={newSession} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" title="Start a new session and open it in Beezy" aria-label="New conversation">
          <Plus className="size-4" />
        </button>
      </>}
      <button type="button" onClick={() => changeOpen(false)} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" title="Minimise to a chat button (Esc)" aria-label="Minimise">
        <Minimize2 className="size-4" />
      </button>
    </>
  )

  const leading = (
    <>
      <span
        data-drag
        onDoubleClick={() => pagePort.postMessage({ type: "drag-reset" })}
        className="-mr-1 flex h-8 w-4 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground/60 hover:text-foreground active:cursor-grabbing"
        title="Drag to move the bar · double-click to put it back"
        aria-label="Move the bar"
      >
        <GripVertical className="size-4" />
      </span>
      <button
        type="button"
        className={cn(ICON_BUTTON, picking ? "bg-sky-500 text-white hover:bg-sky-600" : "composer-icon")}
        onClick={() => pagePort.postMessage({ type: "pick", on: !picking })}
        title={picking ? "Stop picking (Esc)" : "Pick elements on the page (Alt+Shift+B)"}
        aria-label="Pick elements"
        aria-pressed={picking}
      >
        <Crosshair className={ICON} />
      </button>
      {!running && (
        <button type="button" className={cn(ICON_BUTTON, "composer-icon")} onClick={newSession} title="New session, opened in Beezy" aria-label="New session">
          <Plus className={ICON} />
        </button>
      )}
    </>
  )

  const title = current.name || session?.name || session?.firstMessage || "New session"
  const runtime = harness === "claude-code" ? "Claude Code" : harness === "pi-durable" ? "Pi Durable" : harness === "pi" ? "Pi" : harness
  const modelLabel = model?.name ?? current.model?.id
  const footer = key && !signedOut && (
    <div key={key} data-edge className="pointer-events-auto -mt-1 flex min-w-0 max-w-full items-start gap-1.5 rounded-2xl bg-background px-2.5 text-xs text-muted-foreground shadow-sm">
      <span className="truncate py-1.5 font-medium text-foreground" title={title}>{title}</span>
      {(runtime || modelLabel) && <span className="max-w-[55%] min-w-0 shrink-0 truncate py-1.5" title={[runtime, modelLabel].filter(Boolean).join(" · ")}>
        {[runtime, modelLabel].filter(Boolean).join(" · ")}
      </span>}
      {model && Number.isFinite(capacity) && capacity > 0 && <div className="min-w-0"><ContextWindowIndicator messages={current.messages} model={model} capacity={capacity} inline /></div>}
    </div>
  )

  return (
    <div ref={root} className={cn("flex w-full flex-col items-center", !open && "touch-none")} data-session={key ?? ""} onPointerDown={onPointerDown}>
      {open && !everywhere && !tipDismissed && (
        <div data-edge className="mx-2 mt-2 flex w-full max-w-xl items-center gap-2 rounded-full border bg-background py-1 pr-1 pl-3.5 text-xs text-muted-foreground shadow">
          <span className="min-w-0 flex-1 truncate">Keep this chat when you switch tabs or open other sites?</span>
          <Button type="button" size="sm" className="h-7 rounded-full" onClick={allowEveryTab}>Allow on all sites</Button>
          <button type="button" onClick={dismissTip} className="rounded-full p-1 hover:bg-accent hover:text-foreground" aria-label="Not now" title="Not now">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <BrowserAsk
        className="static inset-auto bottom-auto w-full px-2 pt-2 pb-3"
        answerClassName="max-h-[var(--answer-max)]"
        open={open}
        onOpenChange={changeOpen}
        picks={picks}
        quote={quote || undefined}
        onRemoveQuote={() => setQuote("")}
        onRemovePick={(id) => setPicks((list) => list.filter((p) => p.id !== id))}
        onSend={send}
        onStop={current.running && key ? stop : undefined}
        disabled={signedOut ? `Sign in to Beezy (${hello.base}) in this browser` : running ? "Waiting for the agent" : undefined}
        // Folded, the bar is only its button: answers wait until it is opened again.
        replies={open ? replies : []}
        folder={thread?.path ?? folder}
        leading={leading}
        footer={footer}
        composer
        answerActions={answerActions}
        placeholder={picks.length ? "Ask about the picked elements, or ask for a change" : `Ask ${project?.name ?? "Beezy"} about this page…`}
      />
      <style>{`:root { --answer-max: ${Math.round(page.height * 0.45)}px }`}</style>
    </div>
  )
}
