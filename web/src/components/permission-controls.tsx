import { Check, CheckCheck, Hand, Loader2, OctagonX, X, Zap } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { api, type PermissionDecision, type PermissionMode, type PermissionState } from "@/lib/api"
import { useLocale } from "@/lib/i18n"

/** A round pill in the agent bubble's style, like the buzzing bee. */
function Pill({ onClick, busy, children }: { onClick: () => void; busy: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} className="agent-message inline-flex w-fit items-center gap-2 rounded-3xl px-4 py-2.5 text-sm font-medium transition-opacity hover:opacity-85 disabled:opacity-60 [&_svg]:size-4">
      {busy ? <Loader2 className="animate-spin" /> : null}
      {children}
    </button>
  )
}

/**
 * Under the last run of a session with permission modes (Claude Code): a pending approval with its buttons,
 * "Manual mode" after auto mode blocked a step (switching retries it), and "Auto mode" while in manual mode.
 */
export function PermissionControls({ sessionKey, permission, running, canWrite }: { sessionKey: string; permission: PermissionState; running: boolean; canWrite: boolean }) {
  const { t } = useLocale()
  const [busy, setBusy] = useState<string>()
  const { mode, blocked, pending } = permission

  async function act(name: string, fn: () => Promise<unknown>) {
    setBusy(name)
    try { await fn() } catch (e) { toast.error((e as Error).message) } finally { setBusy(undefined) }
  }
  const switchTo = (next: PermissionMode) => act(next, () => api.setPermissionMode(sessionKey, next))
  const decide = (decision: PermissionDecision) => pending && act(decision, () => api.answerPermission(sessionKey, pending.id, decision))

  if (pending) {
    return (
      <div className="grid gap-2 pl-10" role="group" aria-label={t("permission.approvalTitle", { tool: pending.tool })}>
        <p className="text-xs text-muted-foreground">{t("permission.approvalTitle", { tool: pending.tool })}{pending.description ? ` · ${pending.description}` : ""}</p>
        <pre className="max-h-48 overflow-auto rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all">{pending.tool === "Bash" ? `$ ${pending.detail}` : pending.detail}</pre>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={Boolean(busy)} onClick={() => void decide("allow")}><Check />{t("permission.approve")}</Button>
            <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void decide("allow-session")}><CheckCheck />{t("permission.approveSession")}</Button>
            <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void decide("deny")}><X />{t("permission.deny")}</Button>
          </div>
        )}
      </div>
    )
  }
  if (running || !canWrite) return null
  if (mode === "auto" && blocked) {
    return (
      <div className="grid gap-2 pl-10">
        <p className="flex min-w-0 items-start gap-1.5 text-xs text-red-700 dark:text-red-400">
          <OctagonX className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0 break-all">{t("permission.blocked", { tool: blocked.tool })} <code className="font-mono">{blocked.detail}</code></span>
        </p>
        <Pill busy={busy === "manual"} onClick={() => void switchTo("manual")}><Hand />{t("permission.manualMode")}</Pill>
      </div>
    )
  }
  if (mode === "manual") {
    return (
      <div className="pl-10">
        <Pill busy={busy === "auto"} onClick={() => void switchTo("auto")}><Zap />{t("permission.autoMode")}</Pill>
      </div>
    )
  }
  return null
}
