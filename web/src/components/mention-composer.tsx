import { useLocale } from "@/lib/i18n"
import { Bot, File, Folder, Monitor } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { AuthorAvatar } from "@/components/author-avatar"
import { BeezyLogo } from "@/components/beezy-logo"
import { ComposerReference } from "@/components/composer-reference"
import { StatusDot } from "@/components/remote-machines-dialog"
import { ComposerBox } from "@/components/composer-box"
import { SuggestionDropup } from "@/components/suggestion-dropup"
import { SuggestionHeader } from "@/components/suggestion-header"
import { Textarea } from "@/components/ui/textarea"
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

/** When unwrapping a folder reference, keep its spaces inside the editable token. */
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
  value: prompt,
  onChange: onPromptChange,
  onSubmit,
  busy,
  selfId,
  hash = "folder",
  folder = "",
  folderSelection,
  folderReferences,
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
   * What $ offers: "folder" picks the folder for a new chat, "paths" mentions files and
   * folders, inserted as `paths` relative to `folder` so pi can open them. "session" handles
   * @ and #, keeping the session's dedicated path and skill pickers and multiline Enter on touch screens.
   */
  hash?: "folder" | "paths" | "off" | "session"
  folder?: string
  folderSelection?: { value: string | undefined; onChange: (folder: string | undefined) => void }
  folderReferences?: { paths: string[]; onRemove: (path: string) => void }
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
  // Keep picked machines in the controlled draft as a leading reference line so clearing the
  // draft also clears its references. The textarea edits only the message after that line.
  const [pickedMachines, setPickedMachines] = useState<Set<string>>(() => new Set())
  const prefix = /^(#[\w.-]+(?: #[\w.-]+)*)\n/.exec(prompt)
  const names = prefix?.[1].split(" ").map((name) => name.slice(1)) ?? []
  const machines = names.every((name) => pickedMachines.has(name)) ? names : []
  const value = machines.length && prefix ? prompt.slice(prefix[0].length) : prompt
  const withReferences = (body: string, refs: string[]) => refs.length ? `${refs.map((name) => `#${name}`).join(" ")}\n${body}` : body
  const onChange = (next: string) => onPromptChange(withReferences(next, machines))
  const hasReferences = Boolean(selectedFolder || folderReferences?.paths.length || machines.length)
  const showHints = !prompt && !hasReferences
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
  const input = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const guard = useDraftSecretGuard(value, onChange)
  const referenceRow = useRef<HTMLDivElement>(null)
  const [referenceIndent, setReferenceIndent] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  // Share the first line when the references leave room to type. Otherwise the references
  // wrap in their own row, without narrowing the textarea or covering scrolled draft text.
  useLayoutEffect(() => {
    const row = referenceRow.current
    const editor = row?.parentElement
    if (!row || !editor) return
    const measure = () => {
      const indent = Math.ceil(row.getBoundingClientRect().width) + 8
      setReferenceIndent(editor.clientWidth - indent >= 64 ? indent : 0)
      setScrolled((input.current?.scrollTop ?? 0) > 0)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(editor)
    return () => observer.disconnect()
  }, [hasReferences])
  const indent = hasReferences && !scrolled ? referenceIndent : 0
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
    if (hash === "session" && found?.trigger !== "@" && found?.trigger !== "#") return undefined
    if (found?.trigger === "/" && !found.query.startsWith("skill:")) return undefined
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
    if (token.trigger === "/" && token.query.startsWith("skill:")) {
      let alive = true
      const request = sessionKey ? api.tools(sessionKey) : api.toolsAt(folder)
      void request.then((r) => {
        if (!alive) return
        setOptions(r.resources.filter((r) => r.kind === "skill" && r.name.toLowerCase().includes(q.replace(/^skill:/, ""))).map((r) => ({ kind: "skill" as const, name: r.name, description: r.description })))
        setIndex(0)
      }, () => { if (alive) setOptions([]) })
      return () => { alive = false }
    }
    if (hash === "off" || hash === "session") return setOptions([])
    let alive = true
    const timer = setTimeout(() => {
      const query = token.query.replaceAll(NBSP, " ")
      const search: Promise<Suggestion[]> =
        hash === "paths"
          ? api.searchPaths(query).then((r) => r.entries.map((e) => ({ kind: "path" as const, path: e.path, type: e.type })))
          : api.searchFolders(query).then((r) => r.folders.map((path) => ({ kind: "folder" as const, path })))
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

  const addMention = () => {
    const el = input.current
    if (!el) return
    const left = value.slice(0, el.selectionStart)
    const right = value.slice(el.selectionEnd)
    const before = left + (left && !/\s$/.test(left) ? " " : "") + "@"
    const next = before + (right && !/^\s/.test(right) ? " " : "") + right
    el.focus({ preventScroll: true })
    flushSync(() => sync(next, before.length))
    el.setSelectionRange(before.length, before.length)
  }

  const pick = (s: Suggestion) => {
    if (!token) return
    const caret = input.current?.selectionStart ?? value.length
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
              : ""
    const suffix = value.slice(caret)
    const next = value.slice(0, token.start) + insert + (token.trigger === "@" || s.kind === "folder" || s.kind === "machine" ? suffix.replace(/^ /, "") : suffix)
    const at = token.start + insert.length
    // Commit the new value before restoring the caret, within the original gesture.
    if (document.activeElement !== input.current) input.current?.focus({ preventScroll: true })
    flushSync(() => {
      if (s.kind === "agent") setPickedAgents((current) => current.some((a) => a.agentId === s.agent.agentId) ? current : [...current, s.agent])
      if (s.kind === "folder") folderSelection?.onChange(s.path)
      if (s.kind === "machine") {
        const name = s.machine.name
        setPickedMachines((picked) => picked.has(name) ? picked : new Set(picked).add(name))
        onPromptChange(withReferences(next, machines.includes(name) ? machines : [...machines, name]))
      } else {
        onChange(next)
      }
      setToken(undefined)
    })
    input.current?.setSelectionRange(at, at)
  }

  const canSend = Boolean(prompt.trim()) || Boolean(attachmentsReady)
  const submit = async () => {
    if (busy || !canSend || submitting.current) return
    setToken(undefined)
    if (guard.blockSubmit()) {
      dictation.cancel()
      return
    }
    submitting.current = true
    try {
      const directory = prompt.includes("@") ? await people() : []
      const parsed = parseMessage(prompt, directory.filter((person) => person.id !== selfId))
      const plain = prompt.replaceAll(NBSP, " ")
      const stillPicked = pickedAgents.filter((a) => plain.includes(`@${a.nickname}`))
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
  const removeReference = (remove: () => void) => {
    remove()
    setToken(undefined)
    input.current?.focus()
  }
  const editor = (
    <div className="min-w-0 flex-1 px-1 text-base md:text-sm">
      <div>
      {hasReferences && (
        <div ref={referenceRow} className="relative z-10 flex w-fit max-w-full flex-wrap gap-x-3 pt-2 lg:pt-1">
          {selectedFolder && <ComposerReference kind="folder" name={selectedFolder} onRemove={() => removeReference(() => folderSelection?.onChange(undefined))} />}
          {folderReferences?.paths.map((path) => <ComposerReference key={path} kind="folder" name={path} onRemove={() => removeReference(() => folderReferences.onRemove(path))} />)}
          {machines.map((name) => <ComposerReference key={name} kind="machine" name={name} onRemove={() => removeReference(() => {
            onPromptChange(withReferences(value, machines.filter((machine) => machine !== name)))
          })} />)}
        </div>
      )}
      <Textarea
        ref={input}
        value={value}
        aria-label={tr("composer.placeholder")}
        placeholder={hasReferences ? "" : tr(PLACEHOLDER_HINTS[showHints ? hint % hintCount : 0])}
        rows={1}
        spellCheck={false}
        autoComplete="off"
        style={indent ? { textIndent: indent } : undefined}
        className={cn("max-h-48 min-h-10 w-full min-w-0 resize-none border-0 px-0 py-2 leading-6 shadow-none focus-visible:ring-0 lg:min-h-8 lg:py-1", indent > 0 && "-mt-8 lg:-mt-7")}
        onScroll={(e) => { if (hasReferences) setScrolled(e.currentTarget.scrollTop > 0) }}
        onChange={(e) => sync(e.target.value, e.target.selectionStart)}
        onSelect={(e) => setToken(tokenAt(e.currentTarget.value, e.currentTarget.selectionStart))}
        onBlur={() => setToken(undefined)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === "Backspace" && selectedFolder && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
            e.preventDefault()
            const editable = `$${selectedFolder.replaceAll(" ", NBSP)}`.slice(0, -1)
            folderSelection?.onChange(undefined)
            onChange(`${editable} ${value}`)
            setToken(activeToken(editable, editable.length))
            requestAnimationFrame(() => {
              input.current?.setSelectionRange(editable.length, editable.length)
              setToken(activeToken(editable, editable.length))
            })
            return
          }
          if (open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              const next = (index + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length
              setIndex(next)
              e.currentTarget.closest("[data-composer-box]")?.querySelectorAll('[data-suggestions][data-state="open"] [role="option"]')[next]?.scrollIntoView({ block: "nearest" })
              return
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault()
              pick(suggestions[index] ?? suggestions[0])
              return
            }
            if (e.key === "Escape") {
              e.preventDefault()
              setToken(undefined)
              return
            }
          }
          if (e.key === "Enter" && !e.shiftKey && (hash !== "session" || !window.matchMedia("(pointer: coarse)").matches)) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      </div>
    </div>
  )

  return (
    <>
    <ComposerBox
      onMention={addMention}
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

