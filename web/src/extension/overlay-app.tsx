// The browser extension's chat bar: the shared browser's ask box (BrowserAsk) and the app's own
// Markdown. It talks to the page side (extension/content.js) over a MessagePort (picks, pinned
// notes, its size) and to the extension's service worker over a runtime port (asking, the
// session's live events). Started by overlay.tsx.
import { Crosshair, PanelRight, Plus, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { BrowserAsk } from "@/components/browser-ask"
import { Button } from "@/components/ui/button"
import { api, type Project, type SessionState } from "@/lib/api"
import type { ElementRef } from "@/lib/element-refs"
import { cn } from "@/lib/utils"
import { repliesOf } from "./replies"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any

type Thread = { key: string; path?: string; projectId?: string; origin?: string }
export type Hello = { tabId: number; windowId: number; base: string; siteFolder: string; thread?: Thread; everywhere: boolean }
type Page = { url: string; title: string; height: number }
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

const inside = (folder: string, root: string) => !root || folder === root || folder.startsWith(`${root}/`)

/** The project a site's questions go to by default: the one whose folder holds the site's folder. */
function projectFor(projects: Project[], folder: string) {
  const owns = (p: Project) => [p.folder, ...p.links].filter((f) => inside(folder, f)).reduce((best, f) => Math.max(best, f.length + 1), 0)
  return [...projects].sort((a, b) => owns(b) - owns(a))[0]?.id
}

export function Overlay({ page: pagePort, hello }: { page: MessagePort; hello: Hello }) {
  const [page, setPage] = useState<Page>({ url: "", title: "", height: 800 })
  const [open, setOpen] = useState(true)
  const [picks, setPicks] = useState<ElementRef[]>([])
  const [quote, setQuote] = useState("")
  const [picking, setPicking] = useState(false)
  const [thread, setThread] = useState<Thread | undefined>(hello.thread)
  const [state, setState] = useState<SessionState>(EMPTY)
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState<string>()
  const [signedOut, setSignedOut] = useState(false)
  const [visible, setVisible] = useState(document.visibilityState === "visible")
  const [everywhere, setEverywhere] = useState(hello.everywhere)
  const [tipDismissed, setTipDismissed] = useState(true)
  const worker = useRef<{ postMessage: (m: unknown) => void } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const origin = page.url ? new URL(page.url).origin : ""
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
    // Other tabs: folding, and the conversation (asked, or a new one started, anywhere).
    const onChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "local" && changes.barOpen) setOpen(changes.barOpen.newValue !== false)
      if (area === "session" && changes.thread) setThread(changes.thread.newValue as Thread | undefined)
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
        if (message.type === "event") setState((s) => reduce(s, message.event))
        else if (message.type === "asked") setThread((t) => ({ ...t, key: message.key, path: message.path, projectId: message.projectId }))
        else if (message.type === "error") {
          setPending(undefined)
          setError(message.error)
        }
      })
      port.onDisconnect.addListener(() => {
        clearInterval(ping)
        if (!closed) setTimeout(() => { connect(); port.postMessage({ type: "watch" }) }, 500)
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
  const key = thread?.key
  const shownKey = useRef(key)
  /** This bar sent the question that started the conversation now shown, so it keeps showing it. */
  const asking = useRef(false)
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
    }
    pagePort.addEventListener("message", onMessage)
    pagePort.start()
    pagePort.postMessage({ type: "ready" })
    return () => pagePort.removeEventListener("message", onMessage)
  }, [pagePort]) // eslint-disable-line react-hooks/exhaustive-deps


  useEffect(() => {
    api.projects().then(({ projects }) => setProjects(projects), (e: { status?: number }) => e.status === 401 && setSignedOut(true))
  }, [])
  useEffect(() => {
    if (!origin || !projects.length) return
    void chrome.storage.local.get(`project:${origin}`).then((v: Record<string, string>) => {
      const saved = v[`project:${origin}`]
      // The conversation's project, else the one in use (also after starting a new conversation).
      setProjectId((current) => thread?.projectId ?? current ?? (projects.some((p) => p.id === saved) ? saved : projectFor(projects, hello.siteFolder)))
    })
  }, [origin, projects, hello.siteFolder, thread?.projectId])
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

  const newThread = () => {
    worker.current?.postMessage({ type: "new-thread" })
    setThread(undefined)
    setPending(undefined)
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

  const answerActions = thread?.key && (
    <>
      <button type="button" onClick={openInPanel} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" title="Open this conversation in the side panel" aria-label="Open in the side panel">
        <PanelRight className="size-4" />
      </button>
      <button type="button" onClick={newThread} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" title="Start a new conversation" aria-label="New conversation">
        <Plus className="size-4" />
      </button>
    </>
  )

  const leading = (
    <>
      <select
        value={projectId ?? ""}
        onChange={(e) => {
          setProjectId(e.target.value)
          if (origin) void chrome.storage.local.set({ [`project:${origin}`]: e.target.value })
          // Another project is another conversation.
          if (thread?.projectId && thread.projectId !== e.target.value) newThread()
        }}
        title={project ? `Questions go to ${project.name} (${folder || "the shared folder"})` : "Project"}
        aria-label="Project"
        className="h-9 max-w-32 shrink-0 cursor-pointer truncate rounded-full border bg-background px-2.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {!projects.length && <option value="">{signedOut ? "Signed out" : "…"}</option>}
        {projects.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
      <Button
        type="button"
        size="icon"
        variant={picking ? "default" : "ghost"}
        className={cn("size-9 shrink-0 rounded-full", picking && "bg-sky-500 text-white hover:bg-sky-600")}
        onClick={() => pagePort.postMessage({ type: "pick", on: !picking })}
        title={picking ? "Stop picking (Esc)" : "Pick elements on the page (Alt+Shift+B)"}
        aria-label="Pick elements"
        aria-pressed={picking}
      >
        <Crosshair className="size-4" />
      </Button>
    </>
  )

  return (
    <div ref={root} className="flex w-full flex-col items-center" data-session={key ?? ""}>
      {open && !everywhere && !tipDismissed && (
        <div className="mx-2 mt-2 flex w-full max-w-xl items-center gap-2 rounded-full border bg-background py-1 pr-1 pl-3.5 text-xs text-muted-foreground shadow">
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
        disabled={signedOut ? `Sign in to Beezy (${hello.base}) in this browser` : undefined}
        // Folded, the bar is only its button: answers wait until it is opened again.
        replies={open ? replies : []}
        folder={thread?.path ?? folder}
        leading={leading}
        answerActions={answerActions}
        placeholder={picks.length ? "Ask about the picked elements, or ask for a change" : `Ask ${project?.name ?? "Beezy"} about this page…`}
      />
      <style>{`:root { --answer-max: ${Math.round(page.height * 0.45)}px }`}</style>
    </div>
  )
}
