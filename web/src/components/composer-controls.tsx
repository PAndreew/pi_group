import { useLocale } from "@/lib/i18n"
import { Camera, Check, ChevronDown, Globe, Paperclip, Plus } from "lucide-react"
import { Fragment, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { toast } from "sonner"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useAuth } from "@/hooks/use-auth"
import { useSessionStream } from "@/hooks/use-session-stream"
import { api, type ModelInfo } from "@/lib/api"
import { ProviderLogo } from "@/components/provider-logo"
import { ContextWindowIndicator } from "@/components/context-window-indicator"
import { cn } from "@/lib/utils"

export interface ComposerConfig { harness?: string; model?: { provider: string; id: string }; thinkingLevel?: string }

/** The session's shared browser: whether it runs, whether its panel shows, and showing or hiding it. */
export interface BrowserToggle { live: boolean; shown: boolean; toggle: () => void }

/** The runtime behind the answers, as a logo next to the model name. */
const HARNESS_LOGO: Record<string, { src: string; label: string }> = {
  pi: { src: "pi-logo.svg", label: "pi" },
  "pi-durable": { src: "pi-logo.svg", label: "pi durable" },
  "claude-code": { src: "claude-logo.svg", label: "Claude Code" },
}

/** The runtime last picked under the home message box, until the saved defaults change. */
const RUNTIME_KEY = "pi-group:runtime"

/**
 * The message box's plus menu (attach, shared browser, camera) and the model picker below the box. A model switch affects only the linked session, never creation defaults; the
 * reasoning level is set in Settings. With `runtimes` (home), the model list covers every available
 * runtime, grouped under its logo, and picking one sets the runtime of the next session.
 */
export function ComposerControls({ sessionKey, onCamera, onAttach, browser, disabled, agentEnabled = true, draft, onDraftChange, runtimes }: { agentEnabled?: boolean; sessionKey?: string; draft?: ComposerConfig; onDraftChange?: (config: ComposerConfig) => void; onCamera: (files: File[]) => void; onAttach?: () => void; browser?: BrowserToggle; disabled?: boolean; runtimes?: boolean }) {
  const { t: tr } = useLocale()
  const { user } = useAuth()
  const { state: liveState } = useSessionStream(sessionKey)
  const state = sessionKey ? liveState : draft
  const [harness, setHarness] = useState<string>()
  const [sessionHarness, setSessionHarness] = useState<string>()
  const [available, setAvailable] = useState<string[]>([])
  // New settings start the draft over, so it picks up the saved runtime, model and reasoning.
  const savedDefaults = JSON.stringify(user?.sessionDefaults ?? null)
  const lastDefaults = useRef(savedDefaults)
  useEffect(() => {
    if (lastDefaults.current === savedDefaults) return
    lastDefaults.current = savedDefaults
    localStorage.removeItem(RUNTIME_KEY)
    if (!sessionKey) onDraftChange?.({})
  }, [savedDefaults, sessionKey, onDraftChange])
  useEffect(() => {
    if (sessionKey) return
    void api.harnesses().then(({ harnesses }) => {
      const ok = harnesses.filter((h) => h.ok).map((h) => h.id)
      setAvailable(ok)
      const remembered = runtimes ? localStorage.getItem(RUNTIME_KEY) : null
      setHarness([remembered, user?.sessionDefaults?.harness].find((id) => id && ok.includes(id)) ?? ok[0])
    }, (error) => toast.error(`Cannot load providers: ${error.message}`))
  }, [sessionKey, savedDefaults, runtimes, user?.sessionDefaults?.harness])
  const [sessionModels, setSessionModels] = useState<ModelInfo[]>([])
  const [modelsBy, setModelsBy] = useState<Record<string, ModelInfo[]>>({})
  const [busy, setBusy] = useState(false)
  // Home: the runtime whose models are unfolded in the model menu; opening the menu unfolds the chosen one.
  const [expanded, setExpanded] = useState<string>()
  const camera = useRef<HTMLInputElement>(null)
  const anchor = useRef<HTMLSpanElement>(null)
  const [modelTarget, setModelTarget] = useState<Element | null>(null)
  useEffect(() => {
    setModelTarget(anchor.current?.closest('[data-composer-box]')?.parentElement?.querySelector('[data-model-picker]') ?? null)
  }, [])
  useEffect(() => {
    setSessionModels([])
    setSessionHarness(undefined)
    if (!sessionKey) return
    let alive = true
    void api.session(sessionKey).then(({ session }) => { if (alive) setSessionHarness(session.harness); return api.models(session.harness) })
      .then(({ models }) => { if (alive) setSessionModels(models) }, (error) => { if (alive) toast.error(`Cannot load models: ${error.message}`) })
    return () => { alive = false }
  }, [sessionKey])
  // Without a session: the models of every runtime offered (home) or of the one in use.
  const loading = sessionKey ? "" : (runtimes ? available : harness ? [harness] : []).join(",")
  useEffect(() => {
    if (!loading) return
    let alive = true
    void Promise.all(loading.split(",").map((id) => api.models(id).then(({ models }) => [id, models] as const, (error) => {
      toast.error(`Cannot load models: ${error.message}`)
      return [id, [] as ModelInfo[]] as const
    }))).then((entries) => { if (alive) setModelsBy(Object.fromEntries(entries)) })
    return () => { alive = false }
  }, [loading])
  const models = sessionKey ? sessionModels : modelsBy[harness ?? ""] ?? []
  useEffect(() => {
    if (sessionKey || !onDraftChange || !harness || !(harness in modelsBy)) return
    if (draft?.harness === harness && (draft.model || !models.length)) return
    if (!models.length) return void onDraftChange({ harness })
    const saved = user?.sessionDefaults?.harness === harness ? user?.sessionDefaults : undefined
    const selected = models.find((m) => m.id === saved?.model.id && m.provider === saved?.model.provider) ?? models[0]
    const levels = selected.thinkingLevels ?? ["off"]
    onDraftChange({ harness, model: { provider: selected.provider, id: selected.id }, thinkingLevel: levels.includes(saved?.thinkingLevel ?? "") ? saved!.thinkingLevel : levels[0] })
  }, [models, modelsBy, sessionKey, draft, onDraftChange, harness, user])
  const model = models.find((m) => m.id === state?.model?.id && m.provider === state?.model?.provider)
  const contextWindow = model?.contextWindow ?? 0
  const level = state?.thinkingLevel ?? "off"
  const logo = HARNESS_LOGO[(sessionKey ? sessionHarness : harness) ?? ""]
  // Sessions from before a runtime had models (Claude Code) run its default: the runtime names it.
  const modelLabel = model?.name ?? state?.model?.id ?? logo?.label
  // An existing agent session can always be reconfigured.
  const locked = !agentEnabled && !sessionKey
  /** Home: the runtime (and model) of the next session; a runtime without models is picked as a whole. */
  const pick = (id: string, m?: ModelInfo) => {
    setHarness(id)
    if (runtimes) localStorage.setItem(RUNTIME_KEY, id)
    if (!m) return onDraftChange?.({ harness: id })
    const supported = m.thinkingLevels ?? ["off"]
    onDraftChange?.({ harness: id, model: { provider: m.provider, id: m.id }, thinkingLevel: supported.includes(level) ? level : supported[0] })
  }
  const runtimeIcon = (id: string) => HARNESS_LOGO[id] && <img src={`${import.meta.env.BASE_URL}${HARNESS_LOGO[id].src}`} alt="" className="size-3.5 shrink-0 object-contain" />
  const change = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try { await action() } catch (error) { toast.error((error as Error).message) } finally { setBusy(false) }
  }
  return <>
    <span ref={anchor} className="hidden" />
    {modelTarget && createPortal(<><DropdownMenu onOpenChange={(open) => { if (open) setExpanded(harness) }}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={tr("ui.current-session-model-f555c9")} title={logo ? tr("composer.runtime", { name: logo.label }) : undefined} className="inline-flex min-w-0 max-w-full items-center gap-1.5 px-2 py-1 text-xs text-foreground hover:text-foreground disabled:opacity-75" disabled={disabled || locked || busy || (runtimes ? !available.length : !models.length)}>
          {logo && <img src={`${import.meta.env.BASE_URL}${logo.src}`} alt={logo.label} className="size-3.5 shrink-0 object-contain" />}
          <span className="truncate">{modelLabel ?? "Model"}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="center" collisionPadding={8} className={cn(runtimes ? "max-h-[min(70dvh,32rem)]" : "max-h-72", "w-[min(18rem,calc(100vw-1rem))] overflow-y-auto rounded-xl [&_[role=menuitem]]:rounded-md")}>
        {runtimes && !sessionKey ? available.map((id, index) => {
          const list = modelsBy[id] ?? []
          const label = HARNESS_LOGO[id]?.label ?? id
          return <Fragment key={id}>
            {index > 0 && <DropdownMenuSeparator />}
            {list.length > 0 ? <>
              <DropdownMenuItem aria-expanded={expanded === id} className="text-xs text-muted-foreground" onSelect={(e) => { e.preventDefault(); setExpanded((open) => open === id ? undefined : id) }}>
                {runtimeIcon(id)}<span className="flex-1">{label}</span>
                {harness === id && expanded !== id && <Check className="size-3.5" />}
                <ChevronDown className={cn("size-3.5 transition-transform", expanded === id && "rotate-180")} />
              </DropdownMenuItem>
              {expanded === id && list.map((m) => <DropdownMenuItem key={`${m.provider}/${m.id}`} className="whitespace-normal pl-7 [overflow-wrap:anywhere]" onSelect={() => pick(id, m)}>
                <ProviderLogo model={m} />
                <span className="flex-1">{m.name}</span>
                {harness === id && state?.model?.provider === m.provider && state?.model?.id === m.id && <Check className="size-3.5" />}
              </DropdownMenuItem>)}
            </> : <DropdownMenuItem onSelect={() => pick(id)}>
              {runtimeIcon(id)}<span className="flex-1">{label}</span>
              {harness === id && <Check className="size-3.5" />}
            </DropdownMenuItem>}
          </Fragment>
        }) : models.map((m) => <DropdownMenuItem key={`${m.provider}/${m.id}`} className="whitespace-normal [overflow-wrap:anywhere]" onSelect={() => {
          if (sessionKey) void change(() => api.setModel(sessionKey, m.provider, m.id))
          else {
            const supported = m.thinkingLevels ?? ["off"]
            onDraftChange?.({ harness, model: { provider: m.provider, id: m.id }, thinkingLevel: supported.includes(level) ? level : supported[0] })
          }
        }}><ProviderLogo model={m} /><span className="flex-1">{m.name}</span>{state?.model?.provider === m.provider && state?.model?.id === m.id && <Check className="size-3.5" />}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
      {sessionKey && liveState && model && Number.isFinite(contextWindow) && contextWindow > 0 && (
        <ContextWindowIndicator messages={liveState.messages} model={model} capacity={contextWindow} />
      )}
    </>, modelTarget)}
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { onCamera(Array.from(e.target.files ?? [])); e.target.value = "" }} />
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" disabled={disabled} data-active={browser?.shown} className="composer-icon group relative grid size-10 shrink-0 place-items-center rounded-full hover:bg-accent focus-visible:ring-2 disabled:opacity-50 data-[state=open]:bg-accent lg:size-8" aria-label={tr("composer.moreActions")} title={tr("composer.moreActions")}>
          <span className="grid place-items-center group-data-[state=open]:rotate-45 motion-safe:transition-transform motion-safe:duration-150">
            <Plus className="size-[22px] lg:size-[18px]" />
          </span>
          {browser?.live && <span className="absolute top-1 right-1 size-2.5 rounded-full border-2 border-background bg-green-500" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={10} collisionPadding={8} className="z-[100] min-w-52 rounded-2xl p-1.5 [&_[role=menuitem]]:min-h-12 [&_[role=menuitem]]:gap-3 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:px-3 [&_[role=menuitem]]:text-base">
        <DropdownMenuItem disabled={!onAttach} title={tr("ui.attach-files-or-paste-them-db43b2")} onSelect={onAttach}>
          <Paperclip className="size-5" /> {tr("ui.attach-files-137135")}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!browser} onSelect={browser?.toggle}>
          <Globe className={cn("size-5", browser?.shown && "text-[var(--composer-active)]")} /> {tr("ui.shared-browser-faa48b")}
          {browser?.live && <span className="ml-auto size-2 rounded-full bg-green-500" />}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => camera.current?.click()}>
          <Camera className="size-5" /> {tr("ui.take-photo-7ebd5d")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>
}
