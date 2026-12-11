import {
  Eye,
  List,
  Loader2,
  MoreVertical,
  Pencil,
  WandSparkles,
  Pin,
  PinOff,
  Power,
  FolderInput,
  Share2,
  Trash2,
  File as FileIcon,
  TriangleAlert,
  X,
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { GitStatusIndicator } from "@/components/git-status"
import { PermissionControls } from "@/components/permission-controls"
import { toast } from "sonner"
import { MentionComposer, PiAvatar, type ParsedMessage, type Person } from "@/components/mention-composer"
import { AuthorAvatar } from "@/components/author-avatar"
import { ComposerControls } from "@/components/composer-controls"
import { AttachmentPreview } from "@/components/attachment-preview"
import { MessageHeader } from "@/components/message-header"
import { ComposerTools } from "@/components/composer-tools"
import { PathDropup } from "@/components/path-dropup"
import { InteractionCards, useInteractions } from "@/components/interaction-cards"
import { WatchPills } from "@/components/watch-pills"
import { isWatchResult, WatchResultPill } from "@/components/watch-result-pill"
import { SkillDropup } from "@/components/skill-dropup"
import { canDelete } from "@/components/delete-session-dialog"
import { Markdown } from "@/components/markdown"
import { ForwardDialog } from "@/components/forward-dialog"
import { ImageGallery } from "@/components/image-gallery"
import { EditPreview, MessageActions } from "@/components/message-actions"
import { imageRefs, uploadDir } from "@/lib/attachments"
import { BrowserPanel, type BrowserAskProps } from "@/components/browser-panel"
import { type ElementRef, refImageFile, refLabel, refsPrompt, splitBrowserRefs } from "@/lib/element-refs"
import { MessageBody } from "@/components/message-body"
import { ProjectMemoryPill } from "@/components/project-memory-pill"
import { JumpToBottom, useJumpToBottom } from "@/components/jump-to-bottom"
import { focusComposer, ReplyPreview, ReplyStack, replySource, selectReply } from "@/components/message-reply"
import { parseReply, replaceReplyBody, replyPrompt, type ReplyTarget } from "@/lib/reply"
import { MoveDialog, type MoveTarget } from "@/components/project-move"
import { ShareDialog } from "@/components/share-dialog"
import { StepsDialog } from "@/components/step-dialog"
import { STEP_ICON, STEP_LABEL } from "@/components/step-strip"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useAuth } from "@/hooks/use-auth"
import { BusyBee } from "@/components/busy-bee"
import { useSessionStream } from "@/hooks/use-session-stream"
import { type AgentMessage, api, type ExtensionDialog, type ModelInfo, type SessionSummary } from "@/lib/api"
import { buildRuns, messageText, type Run } from "@/lib/steps"
import { ConversationHeader } from "@/lib/nav-slot"
import { useProjects } from "@/lib/projects"
import { useLocale } from "@/lib/i18n"
import { splitProjectMemory } from "@/lib/project-memory"
import { cn, relativePath } from "@/lib/utils"

const MAX_INLINE_IMAGE = 5 * 1024 * 1024

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "")
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function UserBubble({ message, text, memory, onRemoveMemory, folder, own }: { message: AgentMessage; text: string; memory?: string; onRemoveMemory?: () => void; folder?: string; own?: boolean }) {
  const { t: tr } = useLocale()
  // Uploads show from their files (MessageBody); inline copies only when the prompt names no stored image.
  const images = Array.isArray(message.content) && imageRefs(text, folder).length === 0 ? message.content.filter((c: any) => c?.type === "image").map((img: any) => ({ src: `data:${img.mimeType};base64,${img.data}` })) : []
  return (
    <div className="flex items-start gap-2">
      <AuthorAvatar id={message.author?.id ?? "unknown"} name={message.author?.username ?? "?"} />
      <ReplyStack text={text} className="max-w-[88%]" header={<MessageHeader name={message.author?.username ?? tr("message.unknownAuthor")} at={message.timestamp} />}>
        {(body) => (
          <div className="min-w-0">
            <div className={cn("human-bubble rounded-3xl bg-blue-50 px-4 py-2.5 text-sm text-black", own && "own-bubble")}>
              {memory !== undefined && <ProjectMemoryPill memory={memory} onRemove={onRemoveMemory} folder={folder} />}
              {isWatchResult(body) ? <WatchResultPill text={body} /> : <MessageBody text={body} folder={folder} />}
              <ImageGallery images={images} />
            </div>
          </div>
        )}
      </ReplyStack>
    </div>
  )
}

type DialogAnswer = { value?: string; confirmed?: boolean; cancelled?: boolean }
/** A message to edit and its current text: a whole prompt, or the answer's text. */
type EditTarget = { message: AgentMessage; text: string; prompt: boolean }
/** A question the agent asked in a run and how it was answered (kept for this page view). */
type Answered = { runKey: string; dialog: ExtensionDialog; answer: DialogAnswer }

function answerLabel(dialog: ExtensionDialog, answer: DialogAnswer) {
  if (answer.cancelled) return "Cancelled"
  if (dialog.method === "confirm") return answer.confirmed ? "Yes" : "No"
  return answer.value?.trim() || "(empty)"
}

/**
 * A question from the agent (select / confirm / input / editor), shown inside its bubble so the
 * conversation scrolls past it once answered. Without write access it is shown but not answerable.
 */
function InlineQuestion({ dialog, onAnswer }: { dialog: ExtensionDialog; onAnswer?: (answer: DialogAnswer) => void }) {
  const { t: tr } = useLocale()
  const [value, setValue] = useState(dialog.prefill ?? "")
  useEffect(() => setValue(dialog.prefill ?? ""), [dialog])
  const text = dialog.method === "input" || dialog.method === "editor"
  return (
    <div className="mt-2 grid gap-2 rounded-xl bg-background p-3 text-foreground">
      <div className="grid gap-0.5">
        <span className="text-sm font-medium">{dialog.title ?? "The agent asks"}</span>
        {dialog.message && <span className="text-xs whitespace-pre-wrap text-muted-foreground">{dialog.message}</span>}
      </div>
      {!onAnswer ? (
        <span className="text-xs text-muted-foreground">{tr("ui.waiting-for-someone-with-write-acce-4966bd")}</span>
      ) : (
        <>
          {dialog.method === "select" && (
            <div className="grid gap-1.5">
              {dialog.options?.map((o) => (
                <Button key={o} variant="outline" size="sm" className="h-auto justify-start py-1.5 text-left whitespace-normal" onClick={() => onAnswer({ value: o })}>
                  {o}
                </Button>
              ))}
            </div>
          )}
          {text && <Textarea value={value} onChange={(e) => setValue(e.target.value)} placeholder={dialog.placeholder} rows={dialog.method === "editor" ? 6 : 2} className="min-h-0" />}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => onAnswer(dialog.method === "confirm" ? { confirmed: false } : { cancelled: true })}>
              {dialog.method === "confirm" ? "No" : "Cancel"}
            </Button>
            {dialog.method === "confirm" && (
              <Button size="sm" onClick={() => onAnswer({ confirmed: true })}>
                {tr("ui.yes-5397e0")}
              </Button>
            )}
            {text && (
              <Button size="sm" onClick={() => onAnswer({ value })}>
                {tr("ui.submit-2dacf6")}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** The agent's side of a run, mirrored from the user bubble: steps first, then the answer. */
function AgentBubble({
  run,
  onOpen,
  question,
  onAnswer,
  answered = [],
  interactions,
  folder,
}: {
  run: Run
  onOpen: (index: number | null, failed?: boolean) => void
  question?: ExtensionDialog
  onAnswer?: (answer: DialogAnswer) => void
  answered?: Answered[]
  interactions?: React.ReactNode
  /** The session folder, for links to files the agent wrote. */
  folder?: string
}) {
  const { t: tr } = useLocale()
  const current = run.steps.findLast((step) => step.status === "running") ?? run.steps.at(-1)
  const Icon = current ? STEP_ICON[current.kind] : Loader2
  const failed = run.steps.filter((step) => step.status === "error")
  const buzzing = run.running && !run.answer?.trim() && !question && !interactions
  return (
    <div className="flex items-start gap-2">
      <PiAvatar running={run.running} />
      <div className="max-w-[88%] min-w-0">
        <MessageHeader name="Beezy" at={run.running ? undefined : run.steps.findLast((step) => step.message?.timestamp)?.message?.timestamp}>
          <button type="button" onClick={() => onOpen(null)} className="rounded p-1 text-gray-500 hover:bg-accent dark:text-gray-300" aria-label={tr("message.openSteps")} title={tr("message.openSteps")}>
            <List className="size-4" />
          </button>
          {run.running && <span className="running-shimmer">{tr("message.running")}</span>}
          <button type="button" onClick={() => onOpen(null)} className="inline-flex items-center gap-1 rounded px-1 py-1 text-gray-500 hover:bg-accent dark:text-gray-300" title={tr("message.allSteps")}>
            {run.running ? <><Icon className="size-3.5" aria-label={current ? STEP_LABEL[current.kind] : tr("message.starting")} />{tr("message.stepCount", { count: run.steps.length })}</> : tr("message.stepTotal", { count: run.steps.length })}
          </button>
          <button type="button" onClick={() => onOpen(null, true)} className={cn("rounded px-1 py-1 hover:bg-accent", failed.length > 0 ? "text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-300")} title={tr("message.openFailedSteps")}>
            {tr(run.running ? "message.failingCount" : "message.failedCount", { count: failed.length })}
          </button>
        </MessageHeader>
        {buzzing && <div className="agent-message w-fit rounded-3xl px-4 py-2.5"><BusyBee /></div>}
        {(run.answer?.trim() || answered.length > 0 || interactions || question) && (
          <div className="agent-message agent-bubble rounded-3xl px-4 py-2.5 text-sm">
            {run.answer?.trim() && (
              <div>
                <Markdown text={run.answer} base={folder} />
                {run.answerStreaming && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-current align-middle" />}
              </div>
            )}
            {answered.map((a) => (
              <div key={a.dialog.id} className="mt-2 rounded-lg bg-current/10 px-2.5 py-1.5 text-xs">
                <span className="opacity-80">{a.dialog.title ?? a.dialog.message ?? "The agent asked"}</span>
                <span className="font-medium"> → {answerLabel(a.dialog, a.answer)}</span>
              </div>
            ))}
            {interactions}
            {question && <InlineQuestion dialog={question} onAnswer={onAnswer} />}
          </div>
        )}
      </div>
    </div>
  )
}

function RunView({
  run,
  onReply,
  onShare,
  onEdit,
  editBlocked,
  onRemoveMemory,
  onDelete,
  pendingDelete,
  selfId,
  onOpen,
  question,
  onAnswer,
  answered,
  interactions,
  permission,
  folder,
}: {
  run: Run
  folder?: string
  /** Approval buttons and mode switches (Claude Code), under the last run's bubble. */
  permission?: React.ReactNode
  onOpen: (index: number | null, failed?: boolean) => void
  question?: ExtensionDialog
  onAnswer?: (answer: DialogAnswer) => void
  answered?: Answered[]
  onReply?: (reply: ReplyTarget) => void
  onShare?: (text: string) => void
  /** Absent without write access. */
  onEdit?: (target: EditTarget) => void
  editBlocked?: string
  onRemoveMemory?: (message: AgentMessage, body: string) => void
  /** Delete one of your own prompts; absent without write access. */
  onDelete?: (message: AgentMessage, text: string) => void
  /** Whether this run's prompt waits to be deleted when the agent finishes. */
  pendingDelete?: boolean
  selfId?: string
  interactions?: React.ReactNode
}) {
  const sourceId = `run-${run.key}`
  const rawUserText = run.user ? messageText(run.user.content) : ""
  const { body: userText, memory } = splitProjectMemory(rawUserText)
  const answerText = run.answer
  const answerMessage = run.answerMessage
  const user = run.user
  return (
    <div className="space-y-2" id={sourceId}>
      {user && (
        <div {...replySource(userText)}>
          <div className={cn(pendingDelete && "opacity-50")}>
            <UserBubble message={user} text={userText} memory={memory} folder={folder} own={user.author?.id === selfId} onRemoveMemory={onRemoveMemory && userText.trim() && user.author?.id === selfId && !pendingDelete ? () => onRemoveMemory(user, userText) : undefined} />
          </div>
          {userText && (
            <MessageActions
              className="pl-10"
              copy={parseReply(userText)?.body ?? userText}
              onReply={onReply && (() => onReply({ author: user.author?.username ?? "Unknown author", text: userText, sourceId }))}
              onEdit={onEdit && (() => onEdit({ message: user, text: userText, prompt: true }))}
              editBlocked={onEdit && (user.author?.id !== selfId ? "Only the author can edit this message" : editBlocked)}
              onDelete={onDelete && user.author?.id === selfId && !pendingDelete ? () => onDelete(user, rawUserText) : undefined}
              deletePending={pendingDelete}
            />
          )}
        </div>
      )}
      {(run.steps.length > 0 || run.running || answerText || question || answered?.length) && (
        <div {...(answerText ? replySource(answerText) : {})}>
          <AgentBubble run={run} onOpen={onOpen} question={question} onAnswer={onAnswer} answered={answered} interactions={interactions} folder={folder} />
          {answerText && !run.running && (
            <MessageActions
              className="pl-10"
              copy={answerText}
              onReply={onReply && (() => onReply({ author: "Beezy", text: answerText, sourceId, assistant: true }))}
              onShare={onShare && (() => onShare(answerText))}
              onEdit={onEdit && answerMessage && (() => onEdit({ message: answerMessage, text: answerText, prompt: false }))}
              editBlocked={onEdit && editBlocked}
            />
          )}
          {permission}
        </div>
      )}
    </div>
  )
}

export function SessionView({ sessionKey, initialBrowserShown = false, header, onDeleted, onSelectSessions }: { sessionKey: string; initialBrowserShown?: boolean; header?: React.ReactNode; onDeleted: (key: string) => void; onSelectSessions: () => void }) {
  const { t: tr } = useLocale()
  const { user } = useAuth()
  const { uploadFolder } = useProjects()
  const interactions = useInteractions(sessionKey)
  const { state, connected, deletedBy, browser } = useSessionStream(sessionKey)
  // Short drops (back from the background, a server restart) heal silently; only say so if it lasts.
  const reconnecting = useLasting(!connected, 2500)
  const [summary, setSummary] = useState<SessionSummary>()
  const [models, setModels] = useState<ModelInfo[]>([])
  /** Steps modal of one run; `step` is the expanded step, null shows just the grid. */
  const [open, setOpen] = useState<{ run: number; step: number | null; failed?: boolean } | null>(null)
  const [authorFilter, setAuthorFilter] = useState("all")
  const [text, setText] = useState("")
  const [reply, setReply] = useState<ReplyTarget>()
  const [editing, setEditing] = useState<EditTarget>()
  /** An agent answer being sent on to other sessions. */
  const [forwarding, setForwarding] = useState<string>()
  const [files, setFiles] = useState<File[]>([])
  /** Elements picked in the shared browser, sent with the next message. */
  const [refs, setRefs] = useState<ElementRef[]>([])
  /** Files and folders picked with $, shown as pills and sent in backticks in front of the message. */
  const [paths, setPaths] = useState<string[]>([])
  const [browserShown, setBrowserShown] = useState(initialBrowserShown)
  const [browserLive, setBrowserLive] = useState(false)
  const [browserFull, setBrowserFull] = useState(false)
  /** Opened with the browser from the start page: deleted again on closing the browser if nothing was said. */
  const discardable = useRef(initialBrowserShown)
  const [mode, setMode] = useState<"steer" | "followUp">("steer")
  const [sending, setSending] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [moving, setMoving] = useState<MoveTarget>()
  const [renameOpen, setRenameOpen] = useState(false)
  const [newName, setNewName] = useState("")
  const [answered, setAnswered] = useState<Answered[]>([])
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const jumper = useJumpToBottom(scroller, stick)
  const fileInput = useRef<HTMLInputElement>(null)

  const refresh = useCallback(() => {
    api.session(sessionKey).then(({ session }) => setSummary(session), (error) => toast.error(error.message))
  }, [sessionKey])

  useEffect(() => {
    setSummary(undefined)
    setOpen(null)
    setAuthorFilter("all")
    setEditing(undefined)
    stick.current = true
    refresh()
  }, [refresh])

  useEffect(() => {
    api.browserStatus(sessionKey).then((status) => setBrowserLive(status.open), () => setBrowserLive(false))
  }, [sessionKey])

  // Someone (often the agent) opened the shared browser while we were watching.
  useEffect(() => {
    if (!browser) return
    setBrowserLive((was) => {
      if (browser.open && !was && !browserShown) toast.info(`Browser opened: ${browser.title || browser.url}`, { action: { label: "View", onClick: () => setBrowserShown(true) } })
      return browser.open
    })
  }, [browser])

  useEffect(() => {
    if (state?.messages.length || state?.running) discardable.current = false
  }, [state?.messages.length, state?.running])

  /** Hide (or shut down) the browser; an untouched session started for it goes away with it. */
  const closeBrowser = () => {
    setBrowserShown(false)
    setBrowserFull(false)
    const unused = discardable.current && state && !state.messages.length && !state.running && !sending && summary?.access === "owner"
    if (!unused) return
    discardable.current = false
    api.deleteSessions([sessionKey]).then(({ deleted }) => deleted.includes(sessionKey) && onDeleted(sessionKey), () => {})
  }

  // Someone else deleted the session while we were looking at it.
  useEffect(() => {
    if (!deletedBy || deletedBy === user?.username) return
    toast.info(`This session was deleted by ${deletedBy}`)
    onDeleted(sessionKey)
  }, [deletedBy])

  useEffect(() => {
    if (!summary?.harness) return
    api.models(summary.harness).then(({ models }) => setModels(models), () => setModels([]))
  }, [summary?.harness, state?.live])

  const runs = useMemo(
    () => (state ? buildRuns(state.messages, { partial: state.partial, toolOutputs: state.toolOutputs, runningTools: state.runningTools, running: state.running }) : []),
    [state]
  )

  // Filtering by prompt author is kept; its picker is to be redesigned.
  const visibleRuns = runs.map((run, index) => ({ run, index })).filter(({ run }) => authorFilter === "all" || (run.user && (run.user.author?.id ?? "unknown") === authorFilter))

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn()
      if (ok) toast.success(ok)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  // The agent's open question appears in the latest run's bubble.
  const question = state?.dialogs[0]
  const lastRun = runs.at(-1)
  const answer = (dialog: ExtensionDialog) => (value: DialogAnswer) =>
    act(async () => {
      await api.answerDialog(sessionKey, { id: dialog.id, ...value })
      if (lastRun) setAnswered((list) => [...list, { runKey: lastRun.key, dialog, answer: value }])
    })

  // Keep the newest output (and any new question) in view unless the user scrolled up to read.
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [runs, question?.id])

  const canWrite = summary?.access === "owner" || summary?.access === "admin" || summary?.access === "write"
  const running = Boolean(state?.running)
  const canInvite = summary?.access === "owner" || summary?.access === "admin"
  const isParticipant = (person: Person) => person.username === summary?.owner || (summary?.visibility === "shared" && summary.shares.some((share) => share.userId === person.id))
  const title = state?.name || summary?.name || summary?.firstMessage || "New session"

  const startEdit = (target: EditTarget) => {
    setReply(undefined)
    setEditing(target)
    setText(target.prompt ? (parseReply(target.text)?.body ?? target.text) : target.text)
    focusComposer()
  }
  const cancelEdit = () => {
    setEditing(undefined)
    setText("")
  }
  /** Delete one of your own prompts; while the agent runs the server queues it until the run ends. */
  const deletePrompt = async (message: AgentMessage, text: string) => {
    if (!state || !window.confirm("Delete this message from the session? The agent will no longer see it.")) return
    try {
      const { queued } = await api.deleteMessage(sessionKey, { index: state.messages.indexOf(message), timestamp: message.timestamp, expect: text })
      toast.success(queued ? "The message will be deleted when the agent finishes" : "Message deleted")
      if (editing?.message === message) cancelEdit()
      if (!queued) refresh()
    } catch (error) {
      toast.error((error as Error).message)
    }
  }
  const removeMemory = async (message: AgentMessage, body: string) => {
    if (!state) return
    setSending(true)
    try {
      await api.editMessage(sessionKey, {
        index: state.messages.indexOf(message),
        timestamp: message.timestamp,
        expect: messageText(message.content),
        text: body,
      })
      if (editing?.message === message) cancelEdit()
      refresh()
      toast.success("Project memory removed from this message")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSending(false)
    }
  }
  const saveEdit = async (target: EditTarget) => {
    const body = text.trim()
    if (!body || !state) return
    setSending(true)
    try {
      const raw = target.prompt ? messageText(target.message.content) : target.text
      await api.editMessage(sessionKey, {
        index: state.messages.indexOf(target.message),
        timestamp: target.message.timestamp,
        expect: raw,
        text: target.prompt ? splitProjectMemory(raw).prefix + replaceReplyBody(target.text, body) + splitProjectMemory(raw).suffix : body,
      })
      cancelEdit()
      refresh()
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSending(false)
    }
  }

  /** Send a prompt with its files and picks (as text, plus their screenshots as attachments). */
  const submit = async (summary: SessionSummary, body: string, files: File[], refs: ElementRef[], options: { reply?: ReplyTarget; fromBrowser?: boolean } = {}) => {
    const shots = refs.map(refImageFile)
    const attached = [...files, ...shots.filter((f): f is File => Boolean(f))]
    const picked = refs.length ? refsPrompt(refs, shots.map((f) => f?.name)) : ""
    const message = [replyPrompt(body, options.reply), picked].filter(Boolean).join("\n\n")
    let prompt = message
    let images: { data: string; mimeType: string }[] | undefined
    if (attached.length) {
      // In a project, uploads land in the project's folder even when the session works elsewhere.
      const dir = uploadDir(uploadFolder(summary.projectId) ?? summary.path)
      const uploaded = await api.upload(dir, attached)
      const rel = uploaded.files.map((f) => relativePath(summary.path, f.path))
      prompt = `${message || "See the attached files."}\n\nAttached files (relative to the working directory):\n${rel.map((p) => `- ${p}`).join("\n")}`
      const model = models.find((m) => m.provider === state?.model?.provider && m.id === state?.model?.id)
      if (!model || model.input?.includes("image")) {
        const imgs = attached.filter((f) => f.type.startsWith("image/") && f.size <= MAX_INLINE_IMAGE)
        if (imgs.length) images = await Promise.all(imgs.map(async (f) => ({ data: await readBase64(f), mimeType: f.type })))
      }
    }
    await api.prompt(sessionKey, { text: prompt, images, mode: running ? mode : undefined, fromBrowser: options.fromBrowser })
    stick.current = true
    if (!summary.live) refresh()
  }

  const send = async (message: ParsedMessage) => {
    if (editing) return saveEdit(editing)
    const body = [message.raw, paths.map((p) => `\`${p}\``).join(" ")].filter(Boolean).join("\n\n")
    if ((!body && files.length === 0 && refs.length === 0) || !summary) return
    const invited = canInvite ? message.people.filter((person) => !isParticipant(person)) : []
    if (invited.length && !window.confirm(`Share this session with ${invited.map((p) => `@${p.username}`).join(", ")}? They’ll be able to read the entire session and send prompts.`)) return
    setSending(true)
    try {
      if (invited.length) {
        const { session } = await api.addSessionParticipants(sessionKey, invited.map((p) => p.id))
        setSummary(session)
      }
      await submit(summary, body, files, refs, { reply })
      setText("")
      setPaths([])
      setFiles([])
      setRefs([])
      setReply(undefined)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSending(false)
    }
  }

  // Use the same runs as the main thread, including after an SSE reconnect or page reload.
  const browserReplies = useMemo(() => runs.flatMap((run) => {
    if (!run.user) return []
    const { body } = splitProjectMemory(messageText(run.user.content))
    // Older questions without picks ended with this page note before origin was stored separately.
    const pageNote = /(?:^|\n\n)\(Asked about the page open in the shared browser: https?:\/\/[^\n]+\)$/.exec(body)
    const id = run.user.browserQuestionId ?? (pageNote ? `legacy-${run.key}` : undefined)
    if (!id) return []
    const question = splitBrowserRefs(body.slice(0, pageNote?.index ?? body.length)).text.split(/(?:^|\n\n)Attached files \(relative to the working directory\):\n/, 1)[0].trim()
    const answer = run.steps.findLast((step) => step.kind === "text" && step.message?.role === "assistant" && step.text)
    const error = !run.running ? run.steps.findLast((step) => step.kind === "error") : undefined
    return [{ id, question: question || "Asked about picked elements", text: run.answer ?? answer?.text, error: error?.text, running: run.running, at: error?.timestamp ?? answer?.timestamp }]
  }), [runs])
  const browserAsk: BrowserAskProps | undefined = canWrite && summary ? {
    onSend: async (body, picks, page) => {
      setSending(true)
      try {
        // With nothing picked, the agent still learns which page the question is about.
        const context = picks.length || !page.url || page.url === "about:blank" ? "" : `(Asked about the page open in the shared browser: ${page.url}${page.title ? ` (${page.title})` : ""})`
        await submit(summary, [body, context].filter(Boolean).join("\n\n"), [], picks, { fromBrowser: true })
      } catch (error) {
        toast.error((error as Error).message)
        throw error
      } finally {
        setSending(false)
      }
    },
    disabled: running ? "Wait until the agent has finished" : sending ? "Sending…" : undefined,
    replies: browserReplies,
    folder: summary.path,
  } : undefined

  const addRef = (ref: ElementRef) => {
    if (!canWrite) return void toast.info("You have view-only access, so picks cannot be sent.")
    setRefs((list) => [...list, ref])
  }

  const openRun = open ? runs[open.run] : undefined
  const queue = [...(state?.queue.steering ?? []).map((t) => ({ t, k: "steer" })), ...(state?.queue.followUp ?? []).map((t) => ({ t, k: "follow-up" }))]

  return (
    <div className="flex h-full min-h-0 min-w-0 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ConversationHeader className="gap-1.5 px-2 py-1.5 sm:px-3">
          {header}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium" title={title}>
              {title}
            </div>
            <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className={cn("inline-block size-1.5 shrink-0 rounded-full", running ? "animate-pulse bg-green-500" : state?.live ? "bg-sky-500" : "bg-muted-foreground/40")} />
              <span className="shrink-0">{running ? "running" : state?.live ? "idle" : "stopped"}</span>
              <GitStatusIndicator sessionKey={sessionKey} running={Boolean(running)} activity={state?.messages.length ?? 0} />
              {summary && <span className="shrink-0">· {summary.harness}</span>}
              {state?.permission && <span className="shrink-0" title={tr("permission.modeTitle")}>· {tr(state.permission.mode === "manual" ? "permission.manual" : "permission.auto")}</span>}
              {summary?.pinned && <Pin className="size-3 shrink-0" />}
              {summary?.visibility === "shared" && <Share2 className="size-3 shrink-0" />}
              {reconnecting && <span className="shrink-0 text-amber-600">{tr("ui.reconnecting-ea67c8")}</span>}
            </div>
          </div>
          {summary && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={tr("ui.session-menu-956ece")}>
                  <MoreVertical />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={!canWrite}
                  onSelect={() => {
                    setNewName(state?.name || summary.name || "")
                    setRenameOpen(true)
                  }}
                >
                  <Pencil /> {tr("ui.edit-title-2cd93b")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!canWrite} onSelect={() => act(async () => { await api.generateTitle(sessionKey); setSummary((await api.session(sessionKey)).session) })}>
                  <WandSparkles /> {tr("ui.generate-title-547a38")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={summary.access !== "owner" && summary.access !== "admin"} onSelect={() => setShareOpen(true)}>
                  <Share2 /> {tr("ui.access-sharing-adcaab")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={summary.access !== "owner" && summary.access !== "admin"} onSelect={() => setMoving({ kind: "session", id: sessionKey, title, projectId: summary.projectId })}>
                  <FolderInput /> {tr("ui.move-to-project-34a4d0")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!canWrite} onSelect={() => act(async () => setSummary((await api.pin(sessionKey, !summary.pinned)).session))}>
                  {summary.pinned ? <PinOff /> : <Pin />} {tr(summary.pinned ? "session.allowShutdown" : "session.keepRunning")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={summary.access !== "owner" && summary.access !== "admin"} onSelect={() => act(async () => { await api.sessionRetention(sessionKey, { keepLive: !summary.keepLive }); setSummary((await api.session(sessionKey)).session) })}>
                  {tr(summary.keepLive ? "session.allowArchive" : "session.keepLive")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={summary.access !== "owner" && summary.access !== "admin"} onSelect={() => act(async () => { await api.sessionRetention(sessionKey, { memoryPrivate: !summary.memoryPrivate }); setSummary((await api.session(sessionKey)).session) })}>
                  {tr(summary.memoryPrivate ? "session.includeMemory" : "session.excludeMemory")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={!canWrite || !state?.live} onSelect={() => act(() => api.stop(sessionKey), tr("session.stopped"))}>
                  <Power /> {tr("ui.stop-process-48cb30")}
                </DropdownMenuItem>
                {canDelete(summary) && (
                  <DropdownMenuItem variant="destructive" onSelect={onSelectSessions}>
                    <Trash2 /> {tr("ui.select-sessions-to-delete-2b88f8")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </ConversationHeader>

        <div
          ref={scroller}
          onScroll={jumper.onScroll}
          className="chat-scroll-fade min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto max-w-3xl space-y-5 px-3 py-4 sm:px-4">
            {!state && <Loader2 className="mx-auto mt-10 animate-spin text-muted-foreground" />}
            {state && runs.length === 0 && <p className="mt-10 text-center text-sm text-muted-foreground">{tr("ui.no-messages-yet-ask-the-agent-somet-064cc9")}</p>}
            {authorFilter !== "all" && <p className="text-xs text-muted-foreground">{tr("ui.showing-this-author-s-prompts-with--a0cd52")} <button className="underline" onClick={() => setAuthorFilter("all")}>{tr("ui.show-everyone-284369")}</button></p>}
            {state && runs.length > 0 && visibleRuns.length === 0 && <p className="text-sm text-muted-foreground">{tr("ui.no-prompts-from-this-author-b192a7")}</p>}
            {visibleRuns.map(({ run, index }) => {
              const cards = interactions.cards.filter((card) => run.steps.some((step) => step.toolCall?.id === card.toolCallId))
              return <RunView
                key={run.key}
                run={run}
                folder={summary?.path}
                onReply={canWrite ? (target) => selectReply(setReply, target) : undefined}
                onShare={setForwarding}
                onEdit={canWrite ? startEdit : undefined}
                editBlocked={running ? tr("session.waitForAgent") : undefined}
                onRemoveMemory={canWrite && !running && !sending ? removeMemory : undefined}
                onDelete={canWrite ? (message, text) => void deletePrompt(message, text) : undefined}
                pendingDelete={Boolean(run.user && state?.pendingDeletes?.some((d) => d.text === messageText(run.user!.content) && (d.timestamp === undefined || d.timestamp === run.user!.timestamp)))}
                selfId={user?.id}
                onOpen={(step, failed) => setOpen({ run: index, step, failed })}
                question={run === lastRun ? question : undefined}
                onAnswer={run === lastRun && question && canWrite ? answer(question) : undefined}
                answered={answered.filter((a) => a.runKey === run.key)}
                interactions={cards.length > 0 ? <InteractionCards cards={cards} canWrite={canWrite} onResolved={interactions.onResolved} /> : undefined}
                permission={run === lastRun && state?.permission ? <PermissionControls sessionKey={sessionKey} permission={state.permission} running={Boolean(running)} canWrite={canWrite} /> : undefined}
              />
            })}
            {state?.notice?.level === "error" && !running && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-sm text-destructive">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                <span className="break-words">{state.notice.text}</span>
              </div>
            )}
          </div>
        </div>

        <div data-chat-composer className="relative shrink-0 bg-background p-2 sm:p-3">
          <JumpToBottom show={jumper.away} onClick={jumper.jump} />
          <div className="mx-auto max-w-3xl space-y-2">
            {editing && <EditPreview text={editing.text} onCancel={cancelEdit} />}
            {reply && <ReplyPreview reply={reply} onCancel={() => setReply(undefined)} />}
            <WatchPills key={sessionKey} sessionKey={sessionKey} canWrite={canWrite} background={state?.live && state.running ? state.backgroundTasks : undefined} />
            {queue.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {queue.map((q, i) => (
                  <Badge key={i} variant="secondary" className="max-w-full truncate">
                    {q.k}: {q.t}
                  </Badge>
                ))}
              </div>
            )}
            {files.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {files.map((f, i) => (
                  <AttachmentPreview key={i} file={f} onRemove={() => setFiles((fs) => fs.filter((_, j) => j !== i))} />
                ))}
              </div>
            )}
            {refs.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {refs.map((ref) => (
                  <Badge key={ref.id} variant="outline" className="max-w-full gap-1.5 py-0.5 pl-0.5" title={ref.elements.map((el) => el.selector).join("\n")}>
                    {ref.image ? <img src={`data:image/png;base64,${ref.image}`} alt="" className="h-6 max-w-12 rounded-sm border object-cover object-left-top" /> : null}
                    <span className="truncate">{refLabel(ref)}</span>
                    <button type="button" onClick={() => setRefs((list) => list.filter((r) => r !== ref))} aria-label={`Remove ${refLabel(ref)}`}>
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
            {canWrite ? (
              <>
                {running && (
                  <div className="hidden" aria-hidden="true">
                    <div className="inline-flex rounded-md border p-0.5">
                      {(["steer", "followUp"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setMode(m)}
                          className={cn("rounded px-2 py-1", mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
                        >
                          {m === "steer" ? "Steer now" : "Follow-up"}
                        </button>
                      ))}
                    </div>
                    <span className="hidden text-muted-foreground sm:inline">
                      {mode === "steer" ? "delivered after the current tool step" : "delivered when the agent finishes"}
                    </span>
                  </div>
                )}
                <div className="flex items-end gap-1.5">
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      const selected = Array.from(e.target.files ?? [])
                      setFiles((fs) => [...fs, ...selected])
                      e.target.value = ""
                    }}
                  />
                  <div className="min-w-0 flex-1">
                  <MentionComposer
                    hash="session"
                    value={text}
                    onChange={setText}
                    selfId={user?.id}
                    eligiblePeople={canInvite && !editing ? undefined : isParticipant}
                    controls={<ComposerControls sessionKey={sessionKey} disabled={sending} onCamera={(photos) => setFiles((fs) => [...fs, ...photos])} onAttach={() => fileInput.current?.click()} browser={{ live: browserLive, shown: browserShown, toggle: () => (browserShown ? closeBrowser() : setBrowserShown(true)) }} />}
                    onFiles={(pasted) => setFiles((fs) => [...fs, ...pasted])}
                    onSubmit={send}
                    editing={Boolean(editing)}
                    attachmentsReady={!editing && (files.length > 0 || refs.length > 0 || paths.length > 0)}
                    folderReferences={editing ? undefined : { paths: paths.filter((path) => path.endsWith("/")), onRemove: (path) => setPaths((list) => list.filter((p) => p !== path)) }}
                    busy={sending}
                    onStop={running ? () => act(() => api.abort(sessionKey)) : undefined}
                  >
                  <SkillDropup value={text} sessionKey={sessionKey} onChange={setText} />
                  <PathDropup value={text} folder={summary?.path ?? ""} onPick={(path, rest) => { setPaths((list) => list.includes(path) ? list : [...list, path]); setText(rest) }} />
                  {paths.some((path) => !path.endsWith("/")) && !editing && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-2 text-base md:text-sm">
                      {paths.filter((path) => !path.endsWith("/")).map((path) => (
                        <button key={path} type="button" aria-label={`Remove ${path}`} title={`Remove /${path}`} className="inline-flex max-w-full items-center gap-2 rounded-full border bg-background px-3 py-1 text-sm hover:bg-accent" onMouseDown={(e) => e.preventDefault()} onClick={() => setPaths((list) => list.filter((p) => p !== path))}>
                          <FileIcon className="size-3.5 shrink-0" />
                          <span className="truncate">{path}</span>
                          <Trash2 className="size-3.5 shrink-0 text-muted-foreground" />
                        </button>
                      ))}
                    </div>
                  )}
                  </MentionComposer>
                  </div>
                </div>
                <ComposerTools sessionKey={sessionKey} folder={summary?.path ?? ""} onInsert={setText} />
              </>
            ) : (
              <p className="flex items-center justify-center gap-1.5 py-2 text-sm text-muted-foreground">
                <Eye className="size-4" /> {tr("ui.you-have-view-only-access-78d84b")}
              </p>
            )}
          </div>
        </div>
      </div>
      {browserShown && (
        // Beside the chat on wide screens; over it on phones.
        // Full screen (desktop) covers everything below the header, the left sidebar included.
        <div className={cn("max-lg:browser-phone-overlay", browserFull ? "lg:fixed lg:inset-x-0 lg:top-12 lg:bottom-0 lg:z-40" : "lg:w-[55%] lg:max-w-[calc(100%-22rem)] lg:shrink-0 lg:border-l")}>
          <BrowserPanel sessionKey={sessionKey} picks={refs.length} onPick={addRef} onClose={closeBrowser} onShutDown={closeBrowser} fullscreen={browserFull} onFullscreen={setBrowserFull} ask={browserAsk} />
        </div>
      )}

      <StepsDialog steps={(openRun?.steps ?? []).filter((step) => !open?.failed || step.status === "error")} open={Boolean(openRun)} index={open?.step ?? null} onIndex={(step) => setOpen((current) => current && { ...current, step })} onClose={() => setOpen(null)} />
      {summary && <ShareDialog session={summary} open={shareOpen} onOpenChange={setShareOpen} onSaved={setSummary} />}
      <MoveDialog item={moving} onOpenChange={(open) => !open && setMoving(undefined)} onMoved={() => void api.session(sessionKey).then(({ session }) => setSummary(session), () => {})} />
      <ForwardDialog text={forwarding} from={{ kind: "session", id: sessionKey }} onOpenChange={(o) => !o && setForwarding(undefined)} />
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("ui.edit-session-title-9d907d")}</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void act(async () => {
                await api.rename(sessionKey, newName)
                setRenameOpen(false)
                refresh()
              })
            }}
            className="grid gap-4"
          >
            <Input aria-label={tr("ui.session-title-e883c5")} value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
            <DialogFooter>
              <Button type="submit">{tr("ui.save-efc007")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** `value`, but only once it has stayed true for `ms`. */
function useLasting(value: boolean, ms: number) {
  const [lasting, setLasting] = useState(false)
  useEffect(() => {
    if (!value) return void setLasting(false)
    const timer = setTimeout(() => setLasting(true), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return lasting
}
