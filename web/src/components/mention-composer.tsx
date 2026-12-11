import { useLocale } from "@/lib/i18n"
import { Bot, File, Folder, Monitor } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { AuthorAvatar } from "@/components/author-avatar"
import { BeezyLogo } from "@/components/beezy-logo"
import { StatusDot } from "@/components/remote-machines-dialog"
import { ComposerBox } from "@/components/composer-box"
import { SuggestionDropup } from "@/components/suggestion-dropup"
import { SuggestionHeader } from "@/components/suggestion-header"
import { MentionEditor, setMentionSelection, type InlineMention } from "@/components/mention-editor"
import type { EditorView } from "prosemirror-view"
import { DraftVaultDialog } from "@/components/vault-dialog"
import { useDraftSecretGuard } from "@/hooks/use-draft-secret-guard"
import { useSilentDictation } from "@/hooks/use-silent-dictation"
import { api, type PublicAgent, type RemoteMachine } from "@/lib/api"
import { matchMachines, remoteMachines } from "@/lib/remote-machines"
import { cn, relativePath } from "@/lib/utils"

export interface Person {
  id: string
  username: string
}

export interface AgentMentionRef { agentId: string; nickname: string; ownerName?: string; mine: boolean }

export interface ParsedMessage {
  /** Structured agent mentions picked in the composer (@Agent1 / model), sent to the server as data. */
  mentions?: { kind: "agent"; agentId: string; model?: { provider: string; id: string } }[]
  agents?: AgentMentionRef[]
  /** What was typed, mentions included. */
  raw: string
  /** Without the recognized @mentions. */
  text: string
  pi: boolean
  people: Person[]
}

/** Keep spaces inside editable @agent and working-folder tokens. */
const NBSP = "\u00a0"
const MENTION = /(^|\s)@([\w.-]+)/g
const PLACEHOLDER_HINTS = ["composer.placeholder", "composer.placeholderMentions", "composer.placeholderFiles"] as const
const HINT_INTERVAL_MS = 5000

let directory: Promise<Person[]> | undefined
const people = () => (directory ??= api.directory().then((d) => d.users, () => { directory = undefined; return [] }))

let agentList: Promise<AgentMentionRef[]> | undefined
const listAgents = () => (agentList ??= api.agents().then(({ mine, others }) => [
  ...mine.filter((a) => !a.archived).map((a): AgentMentionRef => ({ agentId: a.id, nickname: a.nickname, mine: true })),
  ...(others as PublicAgent[]).map((a) => ({ agentId: a.id, nickname: a.nickname, ownerName: a.ownerName, mine: false })),
], () => { agentList = undefined; return [] }))

export function parseMessage(raw: string, everyone: Person[]): ParsedMessage {
  const names = [...raw.matchAll(MENTION)].map((m) => m[2].toLowerCase())
  const mentioned = everyone.filter((p) => names.includes(p.username.toLowerCase()))
  const known = new Set(["pi", ...mentioned.map((p) => p.username.toLowerCase())])
  // Do not flatten Markdown indentation or intentional spacing while removing mentions.
  const text = raw.replace(/(?<!\S)@([\w.-]+)[ \t]*/g, (all, name) => known.has(String(name).toLowerCase()) ? "" : all).replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd()
  return { raw: raw.trim(), text, pi: names.includes("pi"), people: mentioned }
}

export const folderToken = (path: string) => `$${path.replaceAll(" ", NBSP)}`

function findFolderToken(value: string, path: string) {
  const token = folderToken(path)
  const at = value.indexOf(token)
  if (at >= 0 && (!at || /\s/.test(value[at - 1])) && (at + token.length === value.length || /[ \t\r\n]/.test(value[at + token.length]))) return at
  return -1
}

export function withoutFolderToken(value: string, path: string | undefined) {
  if (!path) return value
  const at = findFolderToken(value, path)
  if (at < 0) return value
  return value.slice(0, at) + value.slice(at + folderToken(path).length).replace(/^ /, "")
}

type Suggestion =
  | { kind: "pi" }
  | { kind: "agent"; agent: AgentMentionRef }
  | { kind: "person"; person: Person }
  | { kind: "folder"; path: string }
  | { kind: "path"; path: string; type: "dir" | "file" }
  | { kind: "skill"; name: string; description?: string }
  | { kind: "machine"; machine: RemoteMachine }

/** The token being typed at the caret, if it is a mention. */
function activeToken(value: string, caret: number) {
  const match = /(^|\s)([@/#$])((?:[^\s@#$]|\u00a0)*)$/.exec(value.slice(0, caret))
  return match ? { trigger: match[2] as "@" | "/" | "#" | "$", query: match[3], start: caret - match[3].length - 1 } : undefined
}

/**
 * A message box with @ (pi and people), $ (fuzzy folders or files), /skill: (skills) and # (remote machines) suggestions.
 * Enter sends, Shift+Enter adds a line; while suggestions are open, arrows pick and Enter/Tab inserts.
 */
export function MentionComposer({
  value,
  onChange: onPromptChange,
  onSubmit,
  busy,
  selfId,
  hash = "folder",
  folder = "",
  folderSelection,
  sessionKey,
  controls,
  children,
  onFiles,
  onStop,
  attachmentsReady,
  editing,
  eligiblePeople,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: (message: ParsedMessage) => void | Promise<void>
  busy?: boolean
  onStop?: () => void
  selfId?: string
  /**
   * What $ offers: "folder" picks the working folder for a new chat or inserts a file;
   * "paths" and "session" insert paths relative to `folder`. In sessions Enter adds a line on touch screens.
   */
  hash?: "folder" | "paths" | "off" | "session"
  folder?: string
  folderSelection?: { value: string | undefined; onChange: (folder: string | undefined) => void }
  sessionKey?: string
  controls?: React.ReactNode
  children?: React.ReactNode
  attachmentsReady?: boolean
  editing?: boolean
  eligiblePeople?: (person: Person) => boolean
  /** Files or images pasted into the box. */
  onFiles?: (files: File[]) => void
}) {
  const { t: tr } = useLocale()
  const selectedFolder = folderSelection?.value
  const onChange = (next: string) => {
    if (selectedFolder && findFolderToken(next, selectedFolder) < 0) folderSelection?.onChange(undefined)
    onPromptChange(next)
  }
  const showHints = !value
  const hintCount = hash === "off" || (hash === "folder" && !folderSelection) ? 2 : PLACEHOLDER_HINTS.length
  const [hint, setHint] = useState(0)
  useEffect(() => {
    if (!showHints) {
      setHint(0)
      return
    }
    const timer = window.setInterval(() => setHint((current) => (current + 1) % hintCount), HINT_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [showHints, hintCount])
  const input = useRef<EditorView>(null)
  const [pickedMentions, setPickedMentions] = useState<InlineMention[]>([])
  const inlineMentions = useMemo(() => selectedFolder ? [...pickedMentions, { text: folderToken(selectedFolder), kind: "folder" as const }] : pickedMentions, [pickedMentions, selectedFolder])
  const submitting = useRef(false)
  const guard = useDraftSecretGuard(value, onChange)
  const dictation = useSilentDictation((text) => {
    onChange(text)
    requestAnimationFrame(() => input.current?.focus())
  })
  useEffect(() => { if (busy || onStop || editing) dictation.cancel() }, [busy, onStop, editing, dictation.cancel])
  const [everyone, setEveryone] = useState<Person[]>([])
  const [agentRefs, setAgentRefs] = useState<AgentMentionRef[]>([])
  const [pickedAgents, setPickedAgents] = useState<AgentMentionRef[]>([])
  const [token, setToken] = useState<ReturnType<typeof activeToken>>()
  const [options, setOptions] = useState<Suggestion[]>([])
  const [index, setIndex] = useState(0)
  const tokenAt = (next: string, caret: number) => {
    const found = activeToken(next, caret)
    if (found?.trigger === "/" && hash !== "session" && !found.query.startsWith("skill:")) return undefined
    if (found?.trigger === "$" && (hash === "off" || (hash === "folder" && !folderSelection))) return undefined
    return found
  }

  useEffect(() => {
    void people().then(setEveryone)
    void listAgents().then(setAgentRefs)
  }, [])

  useEffect(() => {
    setOptions([])
    setIndex(0)
    if (!token) return
    const q = token.query.toLowerCase()
    if (token.trigger === "@") {
      const matches = everyone.filter((p) => p.id !== selfId && p.username.toLowerCase().includes(q)).map((person) => ({ kind: "person" as const, person }))
      const agentMatches = agentRefs.filter((a) => !pickedAgents.some((p) => p.agentId === a.agentId) && a.nickname.toLowerCase().includes(q)).map((agent) => ({ kind: "agent" as const, agent }))
      const agent = "pi".startsWith(q) || "beezy".startsWith(q)
      setOptions([...(agent ? [{ kind: "pi" as const }] : []), ...agentMatches, ...matches])
      setIndex(0)
      return
    }
    if (token.trigger === "#") {
      let alive = true
      void remoteMachines().then((list) => {
        if (!alive) return
        setOptions(matchMachines(list, token.query).map((machine) => ({ kind: "machine" as const, machine })))
        setIndex(0)
      })
      return () => { alive = false }
    }
    if (token.trigger === "/") {
      let alive = true
      const request = sessionKey ? api.tools(sessionKey) : api.toolsAt(folder)
      void request.then((r) => {
        if (!alive) return
        setOptions(r.resources.filter((r) => r.kind === "skill" && r.name.toLowerCase().includes(q.replace(/^skill:/, ""))).map((r) => ({ kind: "skill" as const, name: r.name, description: r.description })))
        setIndex(0)
      }, () => { if (alive) setOptions([]) })
      return () => { alive = false }
    }
    if (hash === "off") return
    let alive = true
    const timer = setTimeout(() => {
      const query = token.query.replaceAll(NBSP, " ")
      const search = api.searchPaths(query).then(({ entries }) => entries.map((entry): Suggestion =>
        hash === "folder" && entry.type === "dir" ? { kind: "folder", path: entry.path } : { kind: "path", ...entry }))
      search.then(
        (found) => {
          if (!alive) return
          setOptions(found)
          setIndex(0)
        },
        () => {},
      )
    }, 120)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [token, everyone, hash, selfId, folder, sessionKey, agentRefs, pickedAgents])

  const sync = (next: string, caret: number) => {
    dictation.cancel()
    onChange(next)
    setToken(tokenAt(next, caret))
  }

  const pointerSelection = useRef<{ from: number; to: number }>(undefined)
  const selectionAtEditor = (el: EditorView) => {
    let { from, to } = el.state.selection
    // A pointer press can follow a caret move before the selectionchange event is delivered.
    const selection = el.dom.ownerDocument.getSelection()
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0)
      if (el.dom.contains(range.commonAncestorContainer)) {
        from = el.posAtDOM(range.startContainer, range.startOffset)
        to = el.posAtDOM(range.endContainer, range.endOffset)
      }
    }
    return { from, to }
  }
  const addMention = (event: React.MouseEvent<HTMLButtonElement>) => {
    const el = input.current
    if (!el) return
    const { from, to } = (event.detail ? pointerSelection.current : undefined) ?? selectionAtEditor(el)
    pointerSelection.current = undefined
    const left = value.slice(0, from)
    const right = value.slice(to)
    const before = left + (left && !/\s$/.test(left) ? " " : "") + "@"
    const next = before + (right && !/^\s/.test(right) ? " " : "") + right
    el.focus()
    flushSync(() => sync(next, before.length))
    setMentionSelection(el, before.length)
  }

  const pick = (s: Suggestion) => {
    if (!token) return
    const view = input.current
    const caret = view?.state.selection.from ?? value.length
    const insert =
      s.kind === "pi"
        ? "@pi "
        : s.kind === "agent"
          ? `@${s.agent.nickname.replaceAll(" ", NBSP)} `
          : s.kind === "person"
          ? `@${s.person.username} `
          : s.kind === "skill"
            ? `/skill:${s.name} `
            : s.kind === "path"
              ? `\`${relativePath(folder, s.path)}${s.type === "dir" ? "/" : ""}\` `
              : s.kind === "machine" ? `#${s.machine.name} ` : `${folderToken(s.path)} `
    const replaceFolder = s.kind === "folder" ? selectedFolder : undefined
    const before = withoutFolderToken(value.slice(0, token.start), replaceFolder)
    const after = withoutFolderToken(value.slice(caret), replaceFolder)
    const next = before + insert + after.replace(/^ /, "")
    const at = before.length + insert.length
    // Commit the new value before restoring the caret, within the original gesture.
    if (view && !view.hasFocus()) view.focus()
    flushSync(() => {
      if (s.kind !== "skill" && s.kind !== "folder") {
        const kind = s.kind === "pi" ? "agent" : s.kind === "path" ? s.type === "dir" ? "folder" : "file" : s.kind
        const text = insert.trimEnd()
        setPickedMentions((current) => current.some((item) => item.text === text) ? current : [...current, { kind, text }])
      }
      if (s.kind === "agent") setPickedAgents((current) => current.some((a) => a.agentId === s.agent.agentId) ? current : [...current, s.agent])
      if (s.kind === "folder") {
        folderSelection?.onChange(s.path)
        onPromptChange(next)
      } else onChange(next)
      setToken(undefined)
    })
    if (view) setMentionSelection(view, at)
  }

  const message = withoutFolderToken(value, selectedFolder)
  const canSend = Boolean(message.trim()) || Boolean(attachmentsReady)
  const submit = async () => {
    if (busy || !canSend || submitting.current) return
    setToken(undefined)
    if (guard.blockSubmit()) {
      dictation.cancel()
      return
    }
    submitting.current = true
    try {
      const directory = message.includes("@") ? await people() : []
      const parsed = parseMessage(message, directory.filter((person) => person.id !== selfId))
      const words = new Set(message.split(/[ \t\r\n]+/))
      const stillPicked = pickedAgents.filter((a) => words.has(`@${a.nickname.replaceAll(" ", NBSP)}`))
      if (stillPicked.length) {
        parsed.agents = stillPicked
        parsed.mentions = stillPicked.map((a) => ({ kind: "agent" as const, agentId: a.agentId }))
      }
      await onSubmit(parsed)
    } finally {
      submitting.current = false
    }
  }

  const suggestions = token?.trigger === "@" && eligiblePeople ? options.filter((s) => s.kind !== "person" || eligiblePeople(s.person)) : options
  const open = Boolean(token) && suggestions.length > 0

  const aboveEditor = (
    <>
      <SuggestionDropup className="z-[100]" style={{ maxHeight: token?.trigger === "@" ? "clamp(5rem, calc(var(--app-height, 100dvh) - 9rem), 16rem)" : undefined }} onPointerDown={(e) => e.preventDefault()}>
        {open && <>
        <SuggestionHeader title={token?.trigger === "@" ? tr("composer.mentionSomeone") : token?.trigger === "$" ? tr("composer.chooseFolder") : undefined} dismissLabel={tr("ui.dismiss-suggestions-ce900c")} onDismiss={() => setToken(undefined)} />
        {/* Rows scrolled past the edges fade out, like the chat list. */}
        <ul className="chat-scroll-fade min-h-0 flex-1 overflow-y-auto px-1 py-2" role="listbox">
          {suggestions.map((s, i) => (
            <li key={s.kind === "pi" ? "pi" : s.kind === "agent" ? `agent:${s.agent.agentId}` : s.kind === "person" ? s.person.id : s.kind === "skill" ? `skill:${s.name}` : s.kind === "machine" ? `machine:${s.machine.id}` : `${s.kind}:${s.path}`} role="option" aria-selected={i === index}>
              <button
                type="button"
                className={cn("flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm", i === index && "bg-accent")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                onMouseEnter={() => setIndex(i)}
              >
                {s.kind === "pi" && (
                  <>
                    <PiAvatar small /> <span className="font-medium">Beezy</span> <span className="text-xs text-muted-foreground">{tr("ui.coding-agent-23d4a5")}</span>
                  </>
                )}
                {s.kind === "agent" && (
                  <>
                    <Bot className="size-4 shrink-0 text-muted-foreground" />
                    <span className="font-medium">{s.agent.nickname}{s.agent.ownerName ? ` (${s.agent.ownerName})` : ""}</span>
                    <span className="text-xs text-muted-foreground">{s.agent.mine ? tr("ui.agents-yours") : tr("ui.agents-theirs")}</span>
                  </>
                )}
                {s.kind === "person" && (
                  <>
                    <span className="scale-75">
                      <AuthorAvatar small id={s.person.id} name={s.person.username} />
                    </span>
                    {s.person.username}
                  </>
                )}
                {s.kind === "machine" && <>
                  <Monitor className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate font-medium">#{s.machine.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{s.machine.user ? `${s.machine.user}@` : ""}{s.machine.host ?? s.machine.alias}</span>
                  <StatusDot machine={s.machine} />
                </>}
                {s.kind === "skill" && <span className="min-w-0 truncate" title={s.description}>/skill:{s.name}</span>}
                {s.kind === "folder" && (
                  <>
                    <Folder className="size-4 shrink-0 text-sky-600 dark:text-sky-400" /> <span className="truncate">/{s.path}</span>
                  </>
                )}
                {s.kind === "path" && (
                  <>
                    {s.type === "dir" ? <Folder className="size-4 shrink-0 text-sky-600 dark:text-sky-400" /> : <File className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="truncate">/{s.path}</span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
        </>}
      </SuggestionDropup>
      {children}
    </>
  )
  const editor = (
    <MentionEditor
      editor={input}
      value={value}
      mentions={inlineMentions}
      label={tr("composer.placeholder")}
      placeholder={tr(PLACEHOLDER_HINTS[showHints ? hint % hintCount : 0])}
      onChange={sync}
      onSelect={(text, caret) => setToken(tokenAt(text, caret))}
      onBlur={() => setToken(undefined)}
      onKeyDown={(e, view) => {
        if (open) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            const next = (index + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length
            setIndex(next)
            view.dom.closest("[data-composer-box]")?.querySelectorAll('[data-suggestions][data-state="open"] [role="option"]')[next]?.scrollIntoView({ block: "nearest" })
            return true
          }
          if (e.key === "Enter" || e.key === "Tab") {
            pick(suggestions[index] ?? suggestions[0])
            return true
          }
          if (e.key === "Escape") {
            setToken(undefined)
            return true
          }
        }
        if (e.key === "Enter" && !e.shiftKey && (hash !== "session" || !window.matchMedia("(pointer: coarse)").matches)) {
          void submit()
          return true
        }
        return false
      }}
    />
  )

  return (
    <>
    <ComposerBox
      onMention={addMention}
      onMentionPointerDown={() => { if (input.current) pointerSelection.current = selectionAtEditor(input.current) }}
      controls={controls}
      editor={editor}
      onDictate={editing ? undefined : dictation.click}
      dictationPhase={dictation.phase}
      dictationHint={value.trim() && dictation.phase === 'loading' ? undefined : dictation.hint}
      onFiles={onFiles}
      onStop={onStop}
      onSend={() => void submit()}
      canSend={canSend}
      sending={busy}
    >
      {aboveEditor}
    </ComposerBox>
    {guard.candidate && <DraftVaultDialog candidate={guard.candidate} onClose={guard.close} onSaved={guard.saved} />}
    </>
  )
}

/** Beezy's avatar, beside people's: the bee, looking around while idle and busy while running. */
export function PiAvatar({ small, running }: { small?: boolean; running?: boolean }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center rounded-full shadow-sm", small ? "size-avatar-sm" : "size-avatar")}>
      <BeezyLogo state={running ? "running" : "idle"} className="size-full" />
    </span>
  )
}

