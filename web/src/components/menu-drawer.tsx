import { Clock, Cpu, FileText, FolderOpen, Gauge, Hammer, LayoutGrid, Library, Plus, Server, SquareTerminal, Users, Vault } from "lucide-react"
import { AuthorAvatar } from "@/components/author-avatar"
import { TenantPicker } from "@/components/tenant-picker"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { useAuth } from "@/hooks/use-auth"
import { usePendingApplets } from "@/hooks/use-pending-applets"
import { usePendingJobs } from "@/hooks/use-pending-jobs"
import { useLocale } from "@/lib/i18n"
import { useSurfaces } from "@/lib/surface-context"
import { canOpen, surface, type SurfaceId } from "@/lib/surfaces"
import { cn } from "@/lib/utils"

const ICONS: Record<SurfaceId, React.ComponentType<{ className?: string }>> = {
  "new-session": Plus,
  links: Library,
  "scheduled-jobs": Clock,
  applets: LayoutGrid,
  files: FolderOpen,
  tools: Hammer,
  "resource-monitor": Gauge,
  "remote-machines": Server,
  vault: Vault,
  "model-settings": Cpu,
  terminal: SquareTerminal,
  users: Users,
}
/** The order of the cards: everyday things first, admin ones last. */
const ORDER: SurfaceId[] = ["new-session", "links", "scheduled-jobs", "applets", "files", "tools", "resource-monitor", "remote-machines", "vault", "model-settings", "terminal", "users"]

export const menuCard = "flex min-w-0 items-center gap-3 rounded-2xl border bg-card p-3 sm:p-4 text-left text-sm text-card-foreground shadow-md transition hover:-translate-y-0.5 hover:bg-accent hover:shadow-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60"

/**
 * The app's menu as a full-page drawer: a card per part of the app (lib/surfaces.ts), then the last
 * edited file and the signed-in person, whose card opens the profile menu (`profile` wraps it).
 */
export function MenuDrawer({ open, onOpenChange, lastEdit, onLastEdit, profile }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  lastEdit?: string | null
  onLastEdit: () => void
  /** Wraps the person's card in the profile dropdown. */
  profile: (card: React.ReactElement) => React.ReactNode
}) {
  const { t } = useLocale()
  const { user } = useAuth()
  const surfaces = useSurfaces()
  const pendingJobs = usePendingJobs()
  const pendingApplets = usePendingApplets()
  const items = ORDER.map((id) => surface(id)).filter((s) => canOpen(s, user?.role))
  const label = (id: SurfaceId, fallback: string) =>
    id === "scheduled-jobs" && pendingJobs ? t("tools.jobsPending", { count: pendingJobs }) : id === "applets" && pendingApplets ? t("tools.appletsPending", { count: pendingApplets }) : fallback
  const pending = (id: SurfaceId) => (id === "scheduled-jobs" && pendingJobs > 0) || (id === "applets" && pendingApplets > 0)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full max-w-none gap-0 border-0 bg-muted/60 backdrop-blur-xl sm:max-w-none dark:bg-background/90" aria-describedby={undefined}>
        <div className="flex items-center gap-3 px-4 pt-3 pb-2 pr-12 sm:px-6">
          <SheetTitle className="text-lg font-semibold">{t("nav.menu")}</SheetTitle>
          <TenantPicker />
        </div>
        <nav aria-label={t("nav.menu")} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 sm:px-6">
          <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-3 pt-2">
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3 md:grid-cols-4">
              {items.map((s) => {
                const Icon = ICONS[s.id]
                const text = label(s.id, t(s.label))
                return (
                  <button key={s.id} type="button" className={cn(menuCard, "min-h-24 flex-col items-start justify-between gap-2 sm:min-h-28")} onClick={() => surfaces.open(s.id)} title={text}>
                    <span className="relative flex size-9 items-center justify-center rounded-xl bg-yellow-300/40 text-yellow-950 dark:bg-yellow-300/15 dark:text-yellow-200">
                      <Icon className="size-5" />
                      {pending(s.id) && <span className="absolute -top-1 -right-1 size-3 rounded-full border-2 border-card bg-amber-500" />}
                    </span>
                    <span className="line-clamp-2 text-xs leading-snug font-medium sm:text-sm">{text}</span>
                  </button>
                )
              })}
            </div>
            <div className="mt-auto grid grid-cols-1 gap-2.5 pt-3 sm:grid-cols-2 sm:gap-3">
              <button type="button" className={menuCard} disabled={!lastEdit} onClick={onLastEdit} title={lastEdit ?? undefined}>
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-yellow-300/40 text-yellow-950 dark:bg-yellow-300/15 dark:text-yellow-200"><FileText className="size-5" /></span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-xs text-muted-foreground">{t("nav.lastEdited")}</span>
                  <span className="truncate font-medium">{lastEdit ? lastEdit.split("/").pop() : t("nav.noLastEdit")}</span>
                  {lastEdit?.includes("/") && <span className="truncate text-xs text-muted-foreground">/{lastEdit.split("/").slice(0, -1).join("/")}</span>}
                </span>
              </button>
              {user && profile(
                <button type="button" className={menuCard} aria-label={t("profile.settings")}>
                  <AuthorAvatar id={user.id} name={user.username} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{user.username}</span>
                    <span className="text-xs text-muted-foreground">{t(user.role === "admin" ? "profile.admin" : "profile.user")} · {t("profile.settings")}</span>
                  </span>
                </button>,
              )}
            </div>
          </div>
        </nav>
      </SheetContent>
    </Sheet>
  )
}
