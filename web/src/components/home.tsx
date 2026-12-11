import { Folder } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { UploadedPreviews } from "@/components/attachment-preview"
import { BeezyLogo } from "@/components/beezy-logo"
import { ChatList } from "@/components/chat-list"
import { ComposerControls, type ComposerConfig } from "@/components/composer-controls"
import { ComposerTools } from "@/components/composer-tools"
import { folderToken, MentionComposer, withoutFolderToken } from "@/components/mention-composer"
import { useAuth } from "@/hooks/use-auth"
import { useOverlayOpen } from "@/hooks/use-overlay-open"
import { appendFileReferences, uploadDir } from "@/lib/attachments"
import { api } from "@/lib/api"
import { useLocale } from "@/lib/i18n"
import { useNav } from "@/lib/nav"
import { useProjects } from "@/lib/projects"

/**
 * Home: the active project's chats, and a message box that starts a new one in it. Mention @pi, one
 * or more people, or both; use $ to pick where pi works (the project's folder otherwise; for
 * General, the shared chat folder).
 */
export function Home({ selectSessions, creatingSession, listInSidebar }: { selectSessions?: boolean; creatingSession?: boolean; listInSidebar?: boolean }) {
  const { t } = useLocale()
  const { user } = useAuth()
  const nav = useNav()
  const { active: project } = useProjects()
  const [text, setText] = useState("")
  const [attachments, setAttachments] = useState<string[]>([])
  const [selectedFolder, setSelectedFolder] = useState<string>()
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const attach = async (files: File[]) => {
    if (!files.length) return
    setBusy(true)
    try {
      const { files: uploaded } = await api.upload(uploadDir(project && !project.general ? project.folder : folder), files)
      setAttachments((current) => [...new Set([...current, ...uploaded.map((file) => file.path)])])
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const [composerConfig, setComposerConfig] = useState<ComposerConfig>({})
  const [chatFolder, setChatFolder] = useState("pi-chat")

  const [recent, setRecent] = useState<string[]>([])
  const overlay = useOverlayOpen()

  useEffect(() => {
    api.searchFolders("").then((r) => setChatFolder(r.chatFolder), () => {})
  }, [])

  const base = project && !project.general ? project.folder : chatFolder

  // The project's linked folders, then the last folders its chats or sessions worked in (not its own), to start there.
  useEffect(() => {
    if (!project) return
    api.chats(project.id).then(({ chats }) => {
      const used = chats.filter((c) => c.folder && c.folder !== base && (c.kind === "session" || c.pi)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      setRecent([...new Set([...project.links, ...used.map((c) => c.folder)])].slice(0, 4))
    }, () => {})
  }, [base, project])

  const folder = selectedFolder ?? base

  return (
    <div className="mx-auto flex h-full min-w-0 w-full max-w-2xl flex-col lg:max-w-none">
      {listInSidebar ? (
        // Desktop: the list is in the sidebar; here only the start of a new conversation.
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <BeezyLogo className="size-20" />
          <p className="text-lg font-medium">{t("home.newConversation")}</p>
          <p className="max-w-sm text-sm text-muted-foreground">{t("home.newConversationHint")}</p>
        </div>
      ) : (
        <ChatList key={project?.id} className="min-h-0 flex-1" requests selectSessions={selectSessions} />
      )}
      <div data-chat-composer className="relative p-2 sm:p-3">
        {/* Same width as the composer inside a session (max-w-3xl). */}
        <div className="relative mx-auto grid w-full max-w-3xl gap-1">
        {/* The composer box is max-w-2xl and centred; the folder row lines up with its edge. */}
        {recent.length > 0 && !overlay && (
          <div className="mx-auto flex w-full max-w-2xl min-w-0 gap-1.5 overflow-x-auto px-3 pb-1" aria-label={t("home.recentFolders")}>
            {recent.map((f) => (
              <button
                key={f}
                type="button"
                title={t("home.startIn", { folder: f })}
                data-active={folder === f}
                onClick={() => {
                  setSelectedFolder(f)
                  setText((draft) => `${folderToken(f)} ${withoutFolderToken(draft, selectedFolder)}`)
                  requestAnimationFrame(() => {
                    const input = document.querySelector<HTMLTextAreaElement>("[data-composer-box] textarea")
                    input?.focus()
                    input?.setSelectionRange(input.value.length, input.value.length)
                  })
                }}
                className="flex min-w-0 max-w-[40%] shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground data-[active=true]:border-primary data-[active=true]:text-foreground"
              >
                <Folder className="size-3.5 shrink-0" />
                <span className="truncate">{f.split("/").pop()}</span>
              </button>
            ))}
          </div>
        )}
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; void attach(files) }} />
        <MentionComposer
          folder={folder}
          folderSelection={{ value: selectedFolder, onChange: setSelectedFolder }}
          value={text}
          onChange={setText}
          busy={busy}
          selfId={user?.id}
          attachmentsReady={attachments.length > 0}
          controls={
            <ComposerControls runtimes draft={composerConfig} onDraftChange={setComposerConfig} disabled={busy || creatingSession} onCamera={(files) => void attach(files)} onAttach={() => fileInput.current?.click()}
              browser={{ live: false, shown: false, toggle: () => nav.newSession(folder, { ...composerConfig, browser: true }) }} />
          }
          onFiles={(files) => void attach(files)}
          onSubmit={async (message) => {
            const pi = message.pi || message.people.length === 0
            const body = appendFileReferences(message.text, attachments).trimEnd()
            if (!body) return void toast.info(t("composer.empty"))
            setBusy(true)
            try {
              const started = await api.startChat({ text: body, pi, userIds: message.people.map((p) => p.id), folder: selectedFolder ?? (base !== chatFolder ? base : undefined), projectId: project?.id, ...(pi ? composerConfig : {}) })
              setText("")
              setAttachments([])
              setSelectedFolder(undefined)
              if (started.chat) nav.openChat(started.chat)
              else if (started.session) nav.openSession(started.session, folder)
            } catch (error) {
              toast.error((error as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {attachments.length > 0 && <div className="px-3 pt-2">
            <UploadedPreviews paths={attachments} onRemove={(path) => setAttachments((current) => current.filter((item) => item !== path))} />
          </div>}
        </MentionComposer>
        <ComposerTools folder={folder} onInsert={(command) => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}${command}`)} />
        </div>
      </div>
    </div>
  )
}
