import { useLocale } from "@/lib/i18n"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, type Agent, type Harness } from "@/lib/api"

/** Settings → Agents: your named agents (harness + models), their defaults and delegation switches. */
export function AgentsSettings() {
  const { t: tr } = useLocale()
  const [mine, setMine] = useState<Agent[]>([])
  const [harnesses, setHarnesses] = useState<Harness[]>([])
  const [nickname, setNickname] = useState("")
  const [harness, setHarness] = useState("pi")
  const [busy, setBusy] = useState(false)

  const load = () => void api.agents().then((r) => setMine(r.mine)).catch((e) => toast.error(e.message))
  useEffect(() => {
    load()
    void api.harnesses().then(({ harnesses }) => { setHarnesses(harnesses); setHarness(harnesses.find((h) => h.ok)?.id ?? "pi") }).catch(() => {})
  }, [])

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); load() } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted-foreground">{tr("ui.agents-intro")}</p>
      {mine.map((agent) => (
        <div key={agent.id} className="grid gap-2 rounded border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{agent.nickname}</span>
            <span className="text-xs text-muted-foreground">{agent.harness} · {agent.defaultModel ? `${agent.defaultModel.provider} / ${agent.defaultModel.id}` : tr("ui.agents-no-default-model")}{agent.archived ? ` · ${tr("ui.agents-archived")}` : ""}</span>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={agent.delegation.acceptsTasks} disabled={busy} onChange={(e) => void act(() => api.updateAgent(agent.id, { delegation: { ...agent.delegation, acceptsTasks: e.target.checked } }))} />
            {tr("ui.agents-accept-tasks")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span>{tr("ui.agents-visibility")}</span>
            <select className="rounded border bg-background p-1" value={agent.visibility} disabled={busy} onChange={(e) => void act(() => api.updateAgent(agent.id, { visibility: e.target.value }))}>
              <option value="private">{tr("ui.agents-vis-private")}</option>
              <option value="tenant">{tr("ui.agents-vis-tenant")}</option>
              <option value="federated">{tr("ui.agents-vis-federated")}</option>
            </select>
          </label>
          <p className="text-xs text-muted-foreground">{tr("ui.agents-requestable-note")}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(() => api.updateAgent(agent.id, { archived: !agent.archived }))}>{agent.archived ? tr("ui.agents-unarchive") : tr("ui.agents-archive")}</Button>
          </div>
        </div>
      ))}
      <form className="grid gap-2 border-t pt-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api.createAgent({ nickname: nickname.trim(), harness, models: "all" }); setNickname("") }) }}>
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-32 flex-1" placeholder={tr("ui.agents-new-nickname")} value={nickname} maxLength={32} onChange={(e) => setNickname(e.target.value)} />
          <select className="rounded border bg-background p-2" value={harness} onChange={(e) => setHarness(e.target.value)} aria-label={tr("ui.runtime-c4740e")}>
            {harnesses.map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}
            {!harnesses.length && <option value="pi">pi</option>}
          </select>
          <Button type="submit" disabled={busy || !nickname.trim()}>{tr("ui.agents-create")}</Button>
        </div>
      </form>
    </div>
  )
}
