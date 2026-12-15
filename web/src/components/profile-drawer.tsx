import { ArrowLeft, Bell, BellOff, Check, ChevronRight, ImageUp, KeyRound, Languages, LogOut, Moon, Monitor, Sun, UserRound } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { AuthorAvatar } from "@/components/author-avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { useAuth } from "@/hooks/use-auth"
import { api } from "@/lib/api"
import { languages, useLocale } from "@/lib/i18n"
import { cn } from "@/lib/utils"

export type ProfileSection = "profile-picture" | "password" | "harness-login" | "model-settings"

const THEMES = ["light", "dark", "system"] as const
type Theme = (typeof THEMES)[number]

const THEME_ICONS: Record<Theme, React.ComponentType<{ className?: string }>> = { light: Sun, dark: Moon, system: Monitor }

/** A full-width row in the drawer's list, styled like the menu drawer's cards. */
const row = "flex w-full min-w-0 items-center gap-3 rounded-2xl border bg-card px-3 py-3 text-left text-sm text-card-foreground shadow-sm transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60"
const group = "rounded-2xl border bg-card shadow-sm"
const groupRow = "flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left text-sm text-card-foreground transition first:rounded-t-2xl last:rounded-b-2xl hover:bg-accent focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"

/** Edit the signed-in person's avatar: upload, crop to a square, or remove it. */
export function ProfilePictureSection() {
  const { t: tr } = useLocale()
  const { user } = useAuth()
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const save = async (file: File | null) => {
    setBusy(true)
    try {
      let avatar: string | null = null
      if (file) {
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error("Choose a PNG, JPEG or WebP image under 10 MB")
        const bitmap = await createImageBitmap(file)
        try {
          const canvas = document.createElement("canvas")
          canvas.width = canvas.height = 256
          const context = canvas.getContext("2d")!
          const side = Math.min(bitmap.width, bitmap.height)
          context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256)
          avatar = canvas.toDataURL("image/png")
        } finally {
          bitmap.close()
        }
      }
      await api.saveAvatar(avatar)
      window.dispatchEvent(new Event("beezy:avatar"))
      toast.success(file ? "Profile picture updated" : "Profile picture removed")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{tr("ui.choose-a-photo-for-your-avatar-imag-fae738")}</p>
      {user && <AuthorAvatar id={user.id} name={user.username} />}
      <input ref={picker} aria-label={tr("ui.upload-profile-picture-b41bbd")} type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void save(file) }} />
      <Button size="lg" disabled={busy} onClick={() => picker.current?.click()}><ImageUp />{tr("ui.upload-profile-picture-b41bbd")}</Button>
      <Button variant="outline" disabled={busy} onClick={() => void save(null)}>{tr("ui.remove-picture-2ebb22")}</Button>
    </div>
  )
}

/** Change the signed-in person's password. */
export function PasswordSection({ onChanged }: { onChanged?: () => void } = {}) {
  const { t: tr } = useLocale()
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="grid gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        try {
          await api.changePassword(current, next)
          toast.success("Password changed")
          setCurrent("")
          setNext("")
          onChanged?.()
        } catch (error) {
          toast.error((error as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <Input type="password" placeholder={tr("ui.current-password-959abc")} aria-label={tr("ui.current-password-959abc")} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      <Input type="password" placeholder={tr("ui.new-password-min-8-de2cd1")} aria-label={tr("ui.new-password-min-8-de2cd1")} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} />
      <Button type="submit" disabled={busy}>{tr("ui.change-64fbd9")}</Button>
    </form>
  )
}

/**
 * The signed-in person's settings as a full-height drawer: profile picture, theme, language,
 * notifications, harness login, password and sign out. App-wide parts of the app (users, models,
 * the terminal…) live in the main menu drawer, not here.
 */
export function ProfileDrawer({ open, onOpenChange, theme, onTheme, notifications, onOpenSection }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  theme: Theme
  onTheme: (theme: Theme) => void
  notifications: { supported: boolean; enabled: boolean; toggle: () => Promise<void> }
  /** Opens a dialog that is too big for the drawer; the drawer closes first. */
  onOpenSection: (section: ProfileSection) => void
}) {
  const { user, logout } = useAuth()
  const { language, setLanguage, t } = useLocale()
  const [view, setView] = useState<"main" | "language">("main")
  const changeOpen = (next: boolean) => {
    if (!next) setView("main")
    onOpenChange(next)
  }
  const notificationsText = t(notifications.supported ? (notifications.enabled ? "profile.notificationsOn" : "profile.notificationsOff") : "profile.notificationsUnsupported")
  const ThemeIcon = theme ? THEME_ICONS[theme] : Monitor
  const back = (label: string, onClick: () => void) => (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="icon" className="-ml-2 size-9 rounded-full" onClick={onClick} aria-label={label}>
        <ArrowLeft />
      </Button>
      <h2 className="min-w-0 truncate text-lg font-semibold text-foreground">{label}</h2>
    </div>
  )
  // Headless sheet title: the visible heading changes with the sub-view.
  const focusTitle = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) focusTitle.current?.focus()
  }, [open])

  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetContent side="right" aria-label={t("profile.settings")} aria-labelledby={undefined} className="w-full max-w-none gap-0 border-0 bg-muted/60 backdrop-blur-xl sm:max-w-none dark:bg-background/90" aria-describedby={undefined}>
        <div className="flex items-center gap-3 px-4 pt-3 pb-2 pr-12 sm:px-6">
          <SheetTitle className="text-lg font-semibold">{view === "language" ? t("profile.language") : t("profile.settings")}</SheetTitle>
        </div>
        <div ref={focusTitle} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6">
            <div className="mx-auto w-full max-w-3xl pb-4">
              {view === "language" ? (
                <div className="grid gap-2">
                  {back(t("profile.language"), () => setView("main"))}
                  <div role="radiogroup" aria-label={t("profile.language")} className={group + " flex flex-col overflow-hidden"}>
                    {languages.map(({ code, name }) => (
                      <button
                        key={code}
                        type="button"
                        role="radio"
                        aria-checked={code === language}
                        lang={code}
                        className={cn(groupRow, "border-b last:border-b-0", code === language && "font-medium")}
                        onClick={() => { setLanguage(code); setView("main") }}
                      >
                        <Check aria-hidden="true" className={cn("size-4 shrink-0", code === language ? "text-emerald-600 dark:text-emerald-400" : "invisible")} />
                        <span className="min-w-0 truncate">{name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="grid gap-4">
                  {user && (
                    <div className="flex min-w-0 items-center gap-3 rounded-2xl border bg-card p-3 shadow-sm sm:p-4">
                      <AuthorAvatar id={user.id} name={user.username} />
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-base font-semibold text-card-foreground">{user.username}</span>
                        <span className="text-xs text-muted-foreground">{t(user.role === "admin" ? "profile.admin" : "profile.user")}</span>
                      </div>
                    </div>
                  )}

                  <section aria-label={t("profile.account")} className="grid gap-1.5">
                    <h3 className="px-1 text-xs font-medium text-muted-foreground">{t("profile.account")}</h3>
                    <div className={group}>
                      <button type="button" className={cn(groupRow, "border-b")} onClick={() => onOpenSection("profile-picture")}>
                        <UserRound className="size-5 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{t("profile.picture")}</span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                      <button type="button" className={cn(groupRow, "border-b")} onClick={() => onOpenSection("harness-login")}>
                        <KeyRound className="size-5 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{t("profile.harnessLogin")}</span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                      <button type="button" className={groupRow} onClick={() => onOpenSection("password")}>
                        <KeyRound className="size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{t("profile.password")}</span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                    </div>
                  </section>

                  <section aria-label={t("profile.preferences")} className="grid gap-1.5">
                    <h3 className="px-1 text-xs font-medium text-muted-foreground">{t("profile.preferences")}</h3>
                    <div className={group}>
                      <div className={cn(groupRow, "cursor-default border-b hover:bg-transparent")}>
                        <ThemeIcon className="size-5 shrink-0 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{t("profile.themeLabel")}</span>
                        <div role="radiogroup" aria-label={t("profile.themeLabel")} className="flex shrink-0 rounded-full border bg-muted p-0.5">
                          {THEMES.map((value) => {
                            const Icon = THEME_ICONS[value]
                            const active = theme === value
                            return (
                              <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                aria-label={t(`profile.theme.${value}`)}
                                title={t(`profile.theme.${value}`)}
                                className={cn("grid size-7 place-items-center rounded-full transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", active ? "bg-card text-card-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
                                onClick={() => onTheme(value)}
                              >
                                <Icon className="size-4" />
                              </button>
                            )
                          })}
                        </div>
                      </div>
                      <button type="button" className={cn(groupRow, "border-b")} onClick={() => setView("language")}>
                        <Languages className="size-5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{t("profile.language")}</span>
                        <span className="max-w-[45%] truncate text-xs text-muted-foreground">{languages.find((l) => l.code === language)?.name ?? language}</span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                      <label className={cn(groupRow, notifications.supported ? "cursor-pointer" : "cursor-not-allowed")}>
                        {notifications.enabled ? <Bell className="size-5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" /> : <BellOff className="size-5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />}
                        <span className="min-w-0 flex-1">
                          <span className="block">{t("profile.notificationsLabel")}</span>
                          <span className="block text-xs text-muted-foreground">{notificationsText}</span>
                        </span>
                        <Switch checked={notifications.enabled} disabled={!notifications.supported} aria-label={t("profile.notificationsLabel")} onCheckedChange={() => void notifications.toggle()} />
                      </label>
                    </div>
                  </section>
                </div>
              )}
            </div>
          </div>
          {view === "main" && <div className="border-t px-4 py-3 sm:px-6">
            <div className="mx-auto w-full max-w-3xl">
              <button type="button" className={row} onClick={() => void logout()}>
                <LogOut className="size-5 shrink-0 text-destructive" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{t("profile.signOut")}</span>
              </button>
            </div>
          </div>}
        </div>
      </SheetContent>
    </Sheet>
  )
}
