import { HarnessLoginDialog } from "@/components/harness-login-dialog"
import { ArrowLeft, Check, ChevronDown, X, Bell, BellOff, Languages, KeyRound, LogOut, Monitor, Moon, PanelLeft, Search, SquarePen, Sun, Users } from "lucide-react"
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { Toaster, toast } from "sonner"
import { AppletView } from "@/components/applet-view"
import { ChatList } from "@/components/chat-list"
import { ChatView } from "@/components/chat-view"
import { ExplorerDialog, type ExplorerState } from "@/components/explorer-dialog"
import { FileViewer } from "@/components/file-viewer"
import { Home } from "@/components/home"
import { Login } from "@/components/login"
import { NewSessionDialog } from "@/components/new-session-dialog"
import { ChatSearchOverlay } from "@/components/chat-search-box"
import { CommandPalette, type PaletteCommand } from "@/components/command-palette"
import { SurfaceDialogs, type OpenSurface } from "@/components/surface-dialogs"
import { FilePreviewDialog, FilePreviewPanel, useLastEdit } from "@/components/file-preview-panel"
import { ProjectSwitcher } from "@/components/project-bar"
import { MenuDrawer } from "@/components/menu-drawer"
import { BeezyLogo } from "@/components/beezy-logo"
import { Splash } from "@/components/splash"
import { useMediaQuery } from "@/hooks/use-media-query"
import { languages, LocaleProvider, useLocale } from "@/lib/i18n"
import { ChatSearchProvider } from "@/lib/chat-search"
import { NavSlotContext } from "@/lib/nav-slot"
import { SessionView } from "@/components/session-view"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ProfilePictureDialog } from "@/components/profile-picture-dialog"
import { PasswordDialog, UsersDialog } from "@/components/users-dialog"
import { AuthProvider, useAuth } from "@/hooks/use-auth"
import { useAppViewport } from "@/hooks/use-app-viewport"
import { notificationsUnavailable, useRunNotifications } from "@/hooks/use-run-notifications"
import { api, type SessionSummary } from "@/lib/api"
import { type Nav, NavContext } from "@/lib/nav"
import { ProjectsProvider, useProjects } from "@/lib/projects"
import { SurfaceContext, type Surfaces } from "@/lib/surface-context"
import { surface as surfaceInfo } from "@/lib/surfaces"
import { subscribeUserEvents } from "@/lib/user-stream"

type Theme = "light" | "dark" | "system"

const lastOpenKey = (projectId: string) => `beezy:last-open:${projectId}`

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("pi-group:theme") as Theme) || "system")
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const apply = () => document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && media.matches))
    apply()
    localStorage.setItem("pi-group:theme", theme)
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [theme])
  return [theme, setTheme] as const
}

interface Route {
  folder: string
  chat?: string
  session?: string
  file?: string
  /** Open the file on its uncommitted changes. */
  diff?: boolean
  /** An applet's slug; /apps/<slug> links land here too. */
  app?: string
}

function readRoute(): Route {
  const slug = /^\/apps\/([a-z0-9-]+)\/?$/.exec(window.location.pathname)?.[1]
  if (slug) window.history.replaceState(null, "", `/#app=${slug}`)
  const params = new URLSearchParams(window.location.hash.slice(1))
  return { folder: params.get("f") ?? "", chat: params.get("c") ?? undefined, session: params.get("s") ?? undefined, file: params.get("file") ?? undefined, diff: params.get("diff") === "1" || undefined, app: params.get("app") ?? undefined }
}

function writeRoute(route: Route, replace = false) {
  const params = new URLSearchParams()
  if (route.folder) params.set("f", route.folder)
  if (route.chat) params.set("c", route.chat)
  if (route.session) params.set("s", route.session)
  if (route.file) params.set("file", route.file)
  if (route.file && route.diff) params.set("diff", "1")
  if (route.app) params.set("app", route.app)
  const hash = `#${params.toString()}`
  if (hash !== window.location.hash) window.history[replace ? "replaceState" : "pushState"](null, "", hash)
}

function useRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const onPop = () => setRoute(readRoute())
    window.addEventListener("popstate", onPop)
    window.addEventListener("hashchange", onPop)
    return () => {
      window.removeEventListener("popstate", onPop)
      window.removeEventListener("hashchange", onPop)
    }
  }, [])
  // In the browser extension's side panel: tell the extension what is open, so its chat bar on
  // other pages talks to the session shown here (extension/panel.js). Only Beezy itself and the
  // extension may frame the app (frame-ancestors), so the hash goes nowhere else.
  useEffect(() => {
    if (window.parent !== window) window.parent.postMessage({ type: "beezy-route", hash: window.location.hash }, "*")
  }, [route])
  const update = useCallback((change: Partial<Route>, replace = false) => {
    setRoute((current) => {
      const next = { ...current, ...change }
      writeRoute(next, replace)
      return next
    })
  }, [])
  return [route, update] as const
}

/**
 * The bee in the header: busy while any session the user can see is running, idle otherwise.
 * Clicking it lists the running sessions; work keeps going in the background.
 */
function BeezyStatus({ onOpen }: { onOpen: (s: SessionSummary) => void }) {
  const { t } = useLocale()
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  useEffect(() => {
    const load = () => api.activeSessions().then(({ sessions }) => setSessions(sessions), () => {})
    void load()
    const timer = setInterval(load, 5_000)
    const unsubscribe = subscribeUserEvents((event) => { if (event.type === "run" || event.type === "stream_open") void load() })
    return () => { clearInterval(timer); unsubscribe() }
  }, [])
  const running = sessions.filter((s) => s.running)
  const label = running.length ? t("nav.runningCount", { count: running.length }) : t("nav.noRunningSessions")
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative size-10 rounded-full p-1" aria-label={`${t("nav.runningSessions")}: ${label}`} title={label}>
          <BeezyLogo state={running.length ? "running" : "idle"} className="size-8" title={label} />
          {running.length > 0 && <span aria-hidden="true" className="absolute bottom-0.5 left-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-green-500 px-1 text-[10px] font-semibold text-white tabular-nums">{running.length}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 rounded-xl">
        <DropdownMenuLabel className="text-xs text-muted-foreground">{t("nav.runningSessions")}</DropdownMenuLabel>
        {running.length === 0 && <div className="px-2 py-3 text-sm text-muted-foreground">{t("nav.noRunningSessions")}</div>}
        {running.map((s) => (
          <DropdownMenuItem key={s.key} onSelect={() => onOpen(s)} className="gap-2 rounded-md">
            <BeezyLogo state="running" className="size-6" title={t("nav.running")} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{s.name || s.firstMessage || t("common.untitled")}</span>
              <span className="truncate text-[11px] text-muted-foreground">/{s.path} · {s.harness}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ProfileLanguageMenu() {
  const { language, setLanguage, t } = useLocale()
  const [expanded, setExpanded] = useState(false)
  const optionsId = useId()
  const label = t("profile.language")

  return (
    <>
      <DropdownMenuItem
        aria-expanded={expanded}
        aria-controls={expanded ? optionsId : undefined}
        onSelect={(event) => {
          event.preventDefault()
          setExpanded((open) => !open)
        }}
      >
        <Languages /> {label}
        <ChevronDown aria-hidden="true" className={expanded ? "ml-auto rotate-180" : "ml-auto"} />
      </DropdownMenuItem>
      {expanded && (
        <DropdownMenuRadioGroup id={optionsId} aria-label={label} value={language} onValueChange={setLanguage}>
          {languages.map(({ code, name }) => (
            <DropdownMenuRadioItem key={code} lang={code} value={code} className="gap-3 rounded-md pl-7">
              <Check aria-hidden="true" className={code === language ? "" : "invisible"} /> {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      )}
    </>
  )
}

function Workspace() {
  const { user, logout } = useAuth()
  const { t } = useLocale()
  const [theme, setTheme] = useTheme()
  const [route, setRoute] = useRoute()
  const { active: project } = useProjects()
  const notifications = useRunNotifications(route.session, route.chat)
  const [newSession, setNewSession] = useState<{ folder: string; options?: Parameters<Nav["newSession"]>[1] }>()
  const [openBrowserFor, setOpenBrowserFor] = useState<string>()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [selectSessions, setSelectSessions] = useState(false)
  // Desktop: the list-only home page is skipped; the last open conversation shows, with the others
  // in the sidebar. `composing` is the home page asked for on purpose, to start a new conversation.
  const desktop = useMediaQuery("(min-width: 1024px)")
  const [composing, setComposing] = useState(false)
  useEffect(() => setDrawerOpen(false), [route.chat, route.session, route.file, route.app])
  const [creating, setCreating] = useState(false)
  const [usersOpen, setUsersOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [harnessLoginOpen, setHarnessLoginOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [surface, setSurface] = useState<OpenSurface>()
  const [paletteOpen, setPaletteOpen] = useState(false)

  const [explorer, setExplorer] = useState<ExplorerState>({ open: false, folder: "", query: "" })
  /** Where closing the file preview goes back to, and whether the explorer it was opened from reopens. */
  const previewReturn = useRef<{ route: Route; explorer: boolean } | null>(null)
  const closePreview = () => {
    const back = previewReturn.current
    previewReturn.current = null
    setRoute(back?.route ?? { chat: undefined, session: undefined, file: undefined, diff: undefined, app: undefined })
    if (back?.explorer) setExplorer((e) => ({ ...e, open: true }))
  }
  const go = (next: Partial<Route>, browser = false, replace = false) => {
    setOpenBrowserFor(browser ? next.session : undefined)
    previewReturn.current = null
    setSelectSessions(false)
    setComposing(false)
    setRoute({ chat: undefined, session: undefined, file: undefined, diff: undefined, app: undefined, ...next }, replace)
  }
  const openFile = (path: string, fromExplorer = false, diff = false) => {
    // From one file to another the way back stays the same; only reopening the explorer may change.
    const back = route.file && previewReturn.current ? previewReturn.current.route : { ...route, file: undefined }
    previewReturn.current = { route: back, explorer: fromExplorer || Boolean(route.file && previewReturn.current?.explorer) }
    setRoute({ file: path, diff: diff || undefined, chat: undefined, session: undefined, app: undefined })
  }

  const nav: Nav = useMemo(
    () => ({
      home: () => go({}),
      openChat: (id) => go({ chat: id }),
      openSession: (key, folder) => go({ session: key, ...(folder !== undefined ? { folder } : {}) }),
      openFile: (path, options) => openFile(path, false, options?.diff),
      openExplorer: (folder) => setExplorer({ open: true, folder, query: "" }),
      openApplet: (slug) => go({ app: slug }),
      newSession: (folder, options) => setNewSession({ folder, options }),
    }),
    [setRoute, route],
  )

  const folder = route.folder || project?.folder || ""
  const isAdmin = user?.role === "admin"
  /** Opens a part of the app (lib/surfaces.ts) for the sidebar, agent buttons and the command palette. */
  const surfaces: Surfaces = useMemo(() => {
    const path = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().replace(/^\/+|\/+$/g, "") : folder)
    return {
      open: (id, params = {}) => {
        setDrawerOpen(false)
        setPaletteOpen(false)
        if (surfaceInfo(id)?.admin && !isAdmin) return
        if (id === "files") return nav.openExplorer(path(params.folder))
        if (id === "new-session") return nav.newSession(path(params.folder), { browser: params.browser === true || params.browser === "true" })
        if (id === "users") return setUsersOpen(true)
        setSurface({ id, params })
      },
      openPalette: () => setPaletteOpen(true),
    }
  }, [nav, folder, isAdmin])
  // Ctrl/⌘+K anywhere but a terminal (where it is the shell's kill-line).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      if (e.target instanceof Element && e.target.closest(".xterm")) return
      e.preventDefault()
      setPaletteOpen((open) => !open)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const paletteCommands: PaletteCommand[] = [
    { id: "search-chats", label: t("palette.searchChats"), keywords: "find messages", icon: <Search />, run: () => setSearchOpen(true) },
    { id: "theme", label: t("palette.theme"), keywords: "dark light mode", icon: theme === "dark" ? <Moon /> : theme === "light" ? <Sun /> : <Monitor />, run: () => setTheme(theme === "light" ? "dark" : theme === "dark" ? "system" : "light") },
    { id: "password", label: t("profile.password"), icon: <KeyRound />, run: () => setPasswordOpen(true) },
  ]

  /** Create with the saved defaults, or ask for the runtime and model first. */
  useEffect(() => {
    if (!newSession || !user?.sessionDefaults || creating) return
    const { folder, options } = newSession
    setNewSession(undefined)
    setCreating(true)
    api
      .createSession({ harness: options?.harness ?? user.sessionDefaults.harness, path: folder, projectId: project?.id, model: options?.model, thinkingLevel: options?.thinkingLevel })
      .then(({ session }) => go({ session: session.key, folder }, options?.browser), (error) => toast.error(error.message))
      .finally(() => setCreating(false))
  }, [newSession, user, creating, project])

  const back = (
    <Button variant="ghost" size="icon-sm" onClick={nav.home} aria-label={t("nav.backToChats")}>
      <ArrowLeft />
    </Button>
  )
  const inside = Boolean(route.chat || route.session || route.file || route.app)
  // Remember the last conversation per project, and on desktop go back to it instead of the list.
  useEffect(() => {
    if (project && (route.chat || route.session)) localStorage.setItem(lastOpenKey(project.id), JSON.stringify({ chat: route.chat, session: route.session, folder: route.folder }))
  }, [project, route.chat, route.session, route.folder])
  useEffect(() => {
    if (!desktop || inside || composing || selectSessions || !project) return
    let alive = true
    api.chats(project.id).then(({ chats }) => {
      if (!alive) return
      let last: { chat?: string; session?: string; folder?: string } = {}
      try { last = JSON.parse(localStorage.getItem(lastOpenKey(project.id)) ?? "{}") } catch { /* ignore */ }
      const target = chats.find((c) => c.id === (last.chat ?? last.session)) ?? [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      if (!target) return setComposing(true)
      if (target.kind === "chat") go({ chat: target.id }, false, true)
      else go({ session: target.id, folder: target.folder }, false, true)
    }, () => alive && setComposing(true))
    return () => { alive = false }
  }, [desktop, inside, composing, selectSessions, project?.id])
  const startNew = () => { go({}); setComposing(true) }
  const sidebarList = inside || (desktop && (composing || selectSessions))
  // From 1536px, inside a conversation: the last edited file on the right (otherwise it opens in a
  // modal from the menu drawer).
  const huge = useMediaQuery("(min-width: 1536px)")
  const lastEdit = useLastEdit(route.session, project?.id)
  const [previewOpen, setPreviewOpen] = useState(false)
  const previewPanel = huge && inside


  return (
    <NavContext.Provider value={nav}>
      <SurfaceContext.Provider value={surfaces}>
      <NavSlotContext.Provider value={null}>
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <header className="relative flex h-12 shrink-0 items-center justify-between gap-1 px-2 text-base lg:border-b sm:px-3">
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={t("nav.open")} title={t("nav.menu")} onClick={() => setDrawerOpen(true)}><PanelLeft /></Button>
          </div>
          <div className="absolute left-1/2 flex max-w-[50%] -translate-x-1/2 justify-center"><ProjectSwitcher className="min-w-0" onSelect={nav.home} onSearch={() => setSearchOpen(true)} /></div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <BeezyStatus onOpen={(s) => nav.openSession(s.key, s.path)} />
          </div>
        </header>
        <MenuDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          lastEdit={lastEdit.file}
          onLastEdit={() => {
            setDrawerOpen(false)
            if (!lastEdit.file) return
            if (previewPanel) openFile(lastEdit.file)
            else setPreviewOpen(true)
          }}
          profile={(card) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>{card}</DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-60 rounded-xl [&>[role=menuitem]]:gap-3 [&>[role=menuitem]]:rounded-md">
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  {user?.username} · {t(user?.role === "admin" ? "profile.admin" : "profile.user")}
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setTheme(theme === "light" ? "dark" : theme === "dark" ? "system" : "light")}>
                  {theme === "light" ? <Sun /> : theme === "dark" ? <Moon /> : <Monitor />} {t("profile.theme", { theme: t(`profile.theme.${theme}`) })}
                </DropdownMenuItem>
                <ProfileLanguageMenu />
                <DropdownMenuItem
                  disabled={!notifications.supported}
                  onSelect={(e) => {
                    e.preventDefault()
                    void notifications.toggle()
                  }}
                >
                  {notifications.enabled ? <Bell /> : <BellOff />}
                  {t(notifications.supported ? (notifications.enabled ? "profile.notificationsOn" : "profile.notificationsOff") : notificationsUnavailable())}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { setDrawerOpen(false); setHarnessLoginOpen(true) }}><KeyRound /> Harness login</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { setDrawerOpen(false); setProfileOpen(true) }}>
                  <Users /> {t("profile.picture")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { setDrawerOpen(false); setPasswordOpen(true) }}>
                  <KeyRound /> {t("profile.password")}
                </DropdownMenuItem>
                {user?.role === "admin" && (
                  <>
                    <DropdownMenuItem onSelect={() => { setDrawerOpen(false); setUsersOpen(true) }}>
                      <Users /> {t("profile.users")}
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void logout()}>
                  <LogOut /> {t("profile.signOut")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        />

        <div className="flex min-h-0 flex-1">
          {sidebarList && (
            <div className="hidden w-80 shrink-0 flex-col border-r md:flex 2xl:w-72">
              {desktop && (
                <div className="px-2 pt-2">
                  <Button variant={composing ? "secondary" : "ghost"} className="w-full justify-start gap-2 rounded-lg" onClick={startNew}>
                    <SquarePen /> {t("nav.newConversation")}
                  </Button>
                </div>
              )}
              <ChatList key={project?.id} selected={route.chat ?? route.session} requests={desktop} selectSessions={desktop && selectSessions} className="min-h-0 flex-1" />
            </div>
          )}
          <main className={`min-h-0 min-w-0 flex-1 ${inside ? "overflow-hidden" : "overflow-visible"}`}>
            {route.chat ? (
              <ChatView key={route.chat} chatId={route.chat} />
            ) : route.session ? (
              <SessionView key={route.session} sessionKey={route.session} initialBrowserShown={route.session === openBrowserFor} header={desktop ? undefined : back} onDeleted={nav.home} onSelectSessions={() => { if (!desktop) nav.home(); setSelectSessions(true) }} />
            ) : route.file ? (
              <FileViewer key={`${route.file}:${route.diff ? "diff" : ""}`} path={route.file} initialDiff={route.diff} onClose={closePreview} />
            ) : route.app ? (
              <AppletView key={route.app} slug={route.app} header={back} />
            ) : (
              !desktop || composing || selectSessions ? <Home selectSessions={selectSessions} creatingSession={creating} listInSidebar={desktop} /> : null
            )}
          </main>
          {previewPanel && <FilePreviewPanel lastEdit={lastEdit} className="w-96 shrink-0" />}
        </div>

        <NewSessionDialog
          folder={newSession?.folder ?? route.folder}
          projectId={project?.id}
          open={newSession !== undefined && !user?.sessionDefaults}
          onOpenChange={(open) => !open && setNewSession(undefined)}
          onCreated={(s) => {
            setNewSession(undefined)
            go({ session: s.key, folder: s.path }, newSession?.options?.browser)
          }}
        />
        <FilePreviewDialog lastEdit={lastEdit} open={previewOpen && !previewPanel} onOpenChange={setPreviewOpen} />
        <UsersDialog open={usersOpen} onOpenChange={setUsersOpen} />
        <SurfaceDialogs current={surface} onClose={() => setSurface(undefined)} sessionKey={route.session} folder={folder} />
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} commands={paletteCommands} />
        <HarnessLoginDialog open={harnessLoginOpen} onOpenChange={setHarnessLoginOpen} />
        <ProfilePictureDialog open={profileOpen} onOpenChange={setProfileOpen} />
        <PasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
        <ChatSearchOverlay open={searchOpen} onOpenChange={setSearchOpen} onSearch={() => inside && innerWidth < 768 && nav.home()} />
        <ExplorerDialog
          state={explorer}
          onChange={setExplorer}
          onFile={(path) => {
            setExplorer((e) => ({ ...e, open: false }))
            openFile(path, true)
          }}
        />
      </div>
      </NavSlotContext.Provider>
      </SurfaceContext.Provider>
    </NavContext.Provider>
  )
}

function Gate() {
  const { user, loading, connection, retry } = useAuth()
  if (loading) return <Splash connection={connection} onRetry={retry} />
  return user ? (
    <ProjectsProvider>
      <ChatSearchProvider>
        <Workspace />
      </ChatSearchProvider>
    </ProjectsProvider>
  ) : (
    <Login />
  )
}

export default function App() {
  useAppViewport()
  return <LocaleProvider><LocalizedApp /></LocaleProvider>
}

function LocalizedApp() {
  const { t } = useLocale()
  return (
    <AuthProvider>
      <TooltipProvider>
        <Gate />
        <Toaster position="top-center" closeButton toastOptions={{ closeButtonAriaLabel: t("common.cancelNotification") }} icons={{ close: <span>{t("common.cancel")}</span>, success: <Check className="size-4 text-green-600" />, info: <Check className="size-4 text-green-600" />, warning: <X className="size-4 text-red-600" />, error: <X className="size-4 text-red-600" /> }} />
      </TooltipProvider>
    </AuthProvider>
  )
}
