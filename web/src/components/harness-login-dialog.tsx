import { useEffect, useState } from "react"
import { toast } from "sonner"
import { CustomEndpoints } from "@/components/custom-endpoints"
import { PiCodexLogin } from "@/components/pi-codex-login"
import { PiProfileSettings } from "@/components/pi-profile-settings"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { api, type CustomEndpoint } from "@/lib/api"
import { useLocale } from "@/lib/i18n"

export function HarnessLoginDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.claudeLogin>>>()
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [endpoints, setEndpoints] = useState<{ endpoints: CustomEndpoint[]; claude: string | null }>({ endpoints: [], claude: null })
  const { t } = useLocale()
  const pending = status?.pending
  const loadEndpoints = () => void api.endpoints().then(setEndpoints).catch(e => toast.error((e as Error).message))
  useEffect(() => { if (open) loadEndpoints() }, [open])
  const claudeEndpoints = endpoints.endpoints.filter(e => e.anthropicUrl && e.claudeModel)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    const refresh = () => void api.claudeLogin().then(next => { if (!cancelled) setStatus(next) }).catch(() => {})
    refresh()
    const timer = pending ? window.setInterval(refresh, 1600) : undefined
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [open, pending])
  async function perform(fn: () => Promise<unknown>) {
    setBusy(true)
    try { await fn(); setStatus(await api.claudeLogin()) }
    catch (error) { toast.error((error as Error).message) }
    finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={next => { if (!next) setCode(""); onOpenChange(next) }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Harness login</DialogTitle>
        <DialogDescription>Connect your own provider accounts for each harness.</DialogDescription>
      </DialogHeader>
      {status?.piEnabled && <section className="grid gap-3">
        <h3 className="flex items-center gap-2 font-medium"><img src={`${import.meta.env.BASE_URL}pi-logo.svg`} alt="" className="size-6 object-contain" />Pi Coding Agent</h3>
        {open && <><PiCodexLogin /><PiProfileSettings loginOnly /></>}
      </section>}
      {!status && <p className="text-sm text-muted-foreground">Checking available harnesses…</p>}
      {status?.supported && <section className={`grid gap-2${status.piEnabled ? " border-t pt-3" : ""}`}>
        <h3 className="flex items-center gap-2 font-medium"><img src={`${import.meta.env.BASE_URL}claude-logo.svg`} alt="" className="size-6 object-contain" />Claude Code</h3>
        {claudeEndpoints.length > 0 && <label className="grid gap-1 text-sm">{t("endpoints.claudeRunsOn")}
          <select className="w-full min-w-0 rounded border bg-background p-2" value={endpoints.claude ?? ""} disabled={busy}
            onChange={e => void perform(async () => { await api.setClaudeEndpoint(e.target.value || null); loadEndpoints() })}>
            <option value="">{t("endpoints.claudeSubscription")}</option>
            {claudeEndpoints.map(e => <option key={e.id} value={e.id}>{e.name} · {e.claudeModel}</option>)}
          </select>
        </label>}
        {status.endpoint ? <p className="text-sm text-muted-foreground">{t("endpoints.claudeOnEndpoint")}</p> : pending ? <>
          {status.url ? <>
            <a href={status.url} target="_blank" rel="noopener noreferrer" className="text-sm underline">Open Claude sign-in ↗</a>
            <form className="grid gap-2" onSubmit={e => { e.preventDefault(); void perform(async () => { await api.finishClaudeLogin(code.trim()); setSubmitted(true); setCode("") }) }}>
              <label htmlFor="claude-login-code" className="text-sm">Paste the one-time code shown by Claude</label>
              <Input id="claude-login-code" value={code} onChange={e => setCode(e.target.value)} type="password" autoComplete="off" maxLength={2048} disabled={submitted} />
              <Button disabled={busy || submitted || !code.trim()}>{submitted ? "Checking code…" : "Finish sign-in"}</Button>
            </form>
          </> : <p className="text-sm text-muted-foreground">Waiting for the sign-in link…</p>}
          <Button variant="outline" disabled={busy} onClick={() => void perform(api.cancelClaudeLogin)}>Cancel sign-in</Button>
        </> : <>
          <p className="text-sm text-muted-foreground">{status.connected ? "Your Claude subscription is connected." : submitted ? "Sign-in did not complete. Try again with a Pro or Max subscription." : "Sign in with your own Claude Pro or Max subscription."}</p>
          <Button disabled={busy} onClick={() => { setSubmitted(false); void perform(api.startClaudeLogin) }}>{status.connected ? "Reconnect Claude Code" : "Sign in to Claude Code"}</Button>
        </>}
      </section>}
      {(status?.piEnabled || status?.supported) && <CustomEndpoints endpoints={endpoints.endpoints} claude={endpoints.claude} onChange={() => { loadEndpoints(); void api.claudeLogin().then(setStatus).catch(() => {}) }} />}
    </DialogContent>
  </Dialog>
}
