import { useLocale } from "@/lib/i18n"
import { Brain, Folder, FolderInput, Loader2, MoreVertical, Trash2, WandSparkles } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { AuthorAvatar } from "@/components/author-avatar"
import { DeleteSessionDialog, SessionDeleteCheckbox, SessionDeleteToolbar, useSessionDeletion } from "@/components/delete-session-dialog"
import { PiAvatar } from "@/components/mention-composer"
import { MoveDialog, MoveRequests, type MoveTarget } from "@/components/project-move"
import { SwipeActions, type SwipeAction } from "@/components/swipe-actions"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useAuth } from "@/hooks/use-auth"
import { useChatSearch } from "@/lib/chat-search"
import { api, type ChatListItem } from "@/lib/api"
import { useNav } from "@/lib/nav"
import { useProjects } from "@/lib/projects"
import { subscribeUserEvents } from "@/lib/user-stream"
import { cn, timeAgo } from "@/lib/utils"

function Avatars({ item, selfId }: { item: ChatListItem; selfId?: string }) {
  if (item.kind === "session") return <PiAvatar running={item.running} />
  const others = item.members.filter((m) => m.id !== selfId).slice(0, item.pi ? 1 : 2)
  return (
    <span className="flex shrink-0 -space-x-3">
      {others.map((m) => (
        <AuthorAvatar key={m.id} id={m.id} name={m.username} />
      ))}
      {item.pi && <PiAvatar running={item.running} />}
    </span>
  )
}

/**
 * The active project's chats and sessions, newest first; those with pi working are on top. Refreshes
 * on chat, run and project events. Swiping a row left uncovers Move (to another project) and Delete.
 */
export function ChatList({ selected, className, requests, selectSessions }: { selected?: string; className?: string; requests?: boolean; selectSessions?: boolean }) {
  const { t: tr, language } = useLocale()
  const { user } = useAuth()
  const nav = useNav()
  const { active } = useProjects()
  const project = active?.id
  const [moving, setMoving] = useState<MoveTarget>()
  const [deletingChat, setDeletingChat] = useState<Extract<ChatListItem, { kind: "chat" }>>()
  const [items, setItems] = useState<ChatListItem[]>()
  const { query } = useChatSearch()
  const [swiped, setSwiped] = useState<string>()
  const deletion = useSessionDeletion(selectSessions)
  const { active: selecting, exclude } = deletion
  const [revision, setRevision] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    if (!project) return
    let alive = true
    const load = () => api.chats(project).then(({ chats }) => {
      if (!alive) return
      setItems(chats)
      exclude(chats.flatMap((item) => item.kind === "session" && (!item.canDelete || item.running || item.deleteBlockedReason) ? [item.id] : []))
    }, () => alive && setItems((current) => current ?? []))
    void load()
    const poll = setInterval(load, selecting ? 3_000 : 20_000)
    const unsubscribe = subscribeUserEvents((event) => {
      if (!["chat_message", "chat_update", "chat_title", "run", "projects", "stream_open"].includes(event.type)) return
      clearTimeout(timer.current)
      timer.current = setTimeout(load, 300)
    })
    const onVisible = () => document.visibilityState === "visible" && void load()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      alive = false
      clearInterval(poll)
      clearTimeout(timer.current)
      unsubscribe()
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [selected, project, selecting, exclude, revision])

  const q = query.trim().toLowerCase()
  const visible = items?.filter((i) => !q || i.title.toLowerCase().includes(q) || i.folder.toLowerCase().includes(q))

  return (
    <div className={cn("flex min-h-0 min-w-0 max-w-full flex-col", className)}>
      {selecting && <SessionDeleteToolbar selection={deletion} />}
      <div className="chat-scroll-fade min-h-0 min-w-0 flex-1 space-y-1 overflow-x-hidden overflow-y-auto px-2 py-2">
        {!visible && <Loader2 className="mx-auto mt-6 size-4 animate-spin text-muted-foreground" />}
        {requests && <MoveRequests />}
        {visible?.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">{q ? tr("chat.noMatches") : active && !active.general ? tr("chat.emptyProject", { project: active.name }) : tr("chat.empty")}</p>}
        {visible?.map((item) => {
          const actions: SwipeAction[] = []
          if (item.canMove) actions.push({ label: `Move ${item.title} to another project`, icon: <FolderInput />, className: "bg-sky-600 hover:bg-sky-700", onClick: () => setMoving({ kind: item.kind, id: item.id, title: item.title, projectId: item.projectId }) })
          if (item.kind === "session" && item.canDelete) actions.push({ label: `Delete ${item.title}`, icon: <Trash2 />, className: "bg-red-600 hover:bg-red-700", onClick: () => { setSwiped(undefined); deletion.start() } })
          if (item.kind === "chat" && item.canDelete) actions.push({ label: `Delete ${item.title}`, icon: <Trash2 />, className: "bg-red-600 hover:bg-red-700", onClick: () => setDeletingChat(item) })
          const row = (
          <div key={item.id} className={cn("flex w-full min-w-0 max-w-full items-center rounded-lg hover:bg-accent", selected === item.id && "bg-accent")}>
          {selecting && item.kind === "session" && (
            <SessionDeleteCheckbox selection={deletion} target={{ key: item.id, title: item.title }} blocked={item.deleteBlockedReason || (item.running ? "The agent is running" : !item.canDelete ? "Only the owner or an admin can delete this session" : undefined)} />
          )}
          <button
            type="button"
            disabled={selecting}
            onClick={() => (item.kind === "chat" ? nav.openChat(item.id) : nav.openSession(item.id, item.folder))}
            className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden rounded-lg px-2 py-2 text-left"
          >
            <Avatars item={item} selfId={user?.id} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                {item.kind === "session" && item.memory && <Brain className="size-3.5 shrink-0 text-muted-foreground" />}
                <span className={cn("min-w-0 flex-1 truncate text-sm", item.kind === "chat" && item.unread > 0 && "font-semibold")}>{item.title}</span>
                {item.running && <span className="size-2 shrink-0 animate-pulse rounded-full bg-green-500" title={tr("ui.beezy-is-working-73c42b")} />}
                <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(item.updatedAt, language)}</span>
              </span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">
                  {item.kind === "chat" ? (item.last ? `${item.last.author === user?.username ? tr("chat.you") : item.last.author === "pi" ? "Beezy" : item.last.author}: ${item.last.text || "…"}` : "") : item.running ? tr("chat.working") : `Beezy · ${item.harness}`}
                </span>
                {(item.kind === "session" || item.pi) && item.folder && (
                  <span title={`/${item.folder}`} className="flex min-w-0 max-w-[50%] items-center gap-0.5">
                    <Folder className="size-3 shrink-0" />
                    <span className="truncate">/{item.folder}</span>
                  </span>
                )}
                {item.moving && <span className="shrink-0 rounded-full border border-amber-500/50 px-1.5 text-[10px] text-amber-600 dark:text-amber-400" title={tr("ui.waiting-for-the-people-in-it-to-app-9a969a")}>→ {item.moving}</span>}
                {item.kind === "chat" && item.unread > 0 && <span className="shrink-0 rounded-full bg-primary px-1.5 text-[10px] font-medium text-primary-foreground tabular-nums">{item.unread}</span>}
              </span>
            </span>
          </button>
          {!selecting && actions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="mr-1 shrink-0" aria-label={tr("chat.actionsFor", { title: item.title })}><MoreVertical /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {item.kind === "session" && item.canMove && <DropdownMenuItem onSelect={() => {
                  void api.generateTitle(item.id).then(({ name }) => {
                    setItems(current => current?.map(row => row.id === item.id ? { ...row, title: name } : row))
                    toast.success("Title generated")
                  }).catch(error => toast.error(error.message))
                }}><WandSparkles /> {tr("ui.generate-title-547a38")}</DropdownMenuItem>}
                {actions.map((action) => (
                  <DropdownMenuItem key={action.label} onSelect={action.onClick} className={action.label.startsWith("Delete ") ? "text-destructive focus:text-destructive" : undefined}>
                    {action.icon}{action.label.startsWith("Delete ") ? "Delete" : "Move to project"}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          </div>
          )
          if (selecting || !actions.length) return row
          return (
            <SwipeActions key={item.id} actions={actions} open={swiped === item.id} onOpenChange={(open) => setSwiped(open ? item.id : undefined)}>
              {row}
            </SwipeActions>
          )
        })}
      </div>
      <MoveDialog
        item={moving}
        onOpenChange={(open) => {
          if (open) return
          setMoving(undefined)
          setSwiped(undefined)
        }}
        onMoved={() => project && void api.chats(project).then(({ chats }) => setItems(chats), () => {})}
      />
      <Dialog
        open={Boolean(deletingChat)}
        onOpenChange={(open) => {
          if (open) return
          setDeletingChat(undefined)
          setSwiped(undefined)
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{tr("chat.deleteTitle", { title: deletingChat?.title ?? "" })}</DialogTitle>
            <DialogDescription>{tr("ui.it-disappears-for-you-and-you-leave-1f5580")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="destructive"
              onClick={() => {
                const chat = deletingChat!
                setDeletingChat(undefined)
                setSwiped(undefined)
                api.deleteChat(chat.id).then(() => setItems((current) => current?.filter((i) => i.id !== chat.id)), (error) => toast.error(error.message))
                if (selected === chat.id) nav.home()
              }}
            >
              <Trash2 /> {tr("ui.delete-chat-db9121")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DeleteSessionDialog
        selection={deletion}
        onResult={(keys) => {
          const deleted = new Set(keys)
          setItems((current) => current?.filter((i) => i.kind !== "session" || !deleted.has(i.id)))
          setRevision((value) => value + 1)
        }}
      />
    </div>
  )
}
