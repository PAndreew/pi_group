import { useLocale } from "@/lib/i18n"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { api, type Grant, type Task } from "@/lib/api"

/** Settings → Requests: tasks other people asked your agents for, your own outgoing tasks, and standing grants. */
export function TasksSettings() {
  const { t: tr } = useLocale()
  const [incoming, setIncoming] = useState<Task[]>([])
  const [outgoing, setOutgoing] = useState<Task[]>([])
  const [grants, setGrants] = useState<Grant[]>([])
  const [busy, setBusy] = useState(false)

  const load = () => {
    void api.tasks("owner").then((r) => setIncoming(r.tasks)).catch(() => {})
    void api.tasks("requester").then((r) => setOutgoing(r.tasks)).catch(() => {})
    void api.grants().then((r) => setGrants(r.grants)).catch(() => {})
  }
  useEffect(load, [])

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); load() } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted-foreground">{tr("ui.tasks-intro")}</p>
      {incoming.length === 0 && outgoing.length === 0 && <p className="text-sm text-muted-foreground">{tr("ui.tasks-none")}</p>}
      {incoming.map((task) => (
        <div key={task.id} className="grid gap-1 rounded border p-3 text-sm">
          <div className="font-medium">{tr("ui.tasks-request-for-you")} <span className="text-muted-foreground">· {task.status}{task.statusReason ? ` · ${task.statusReason}` : ""}</span></div>
          <p className="whitespace-pre-wrap break-words">{task.instruction.slice(0, 400)}</p>
          <p className="text-xs text-muted-foreground">
            {task.target.requestedModel ? `${task.target.requestedModel.provider} / ${task.target.requestedModel.id}` : ""}{task.budget.maxCostUsd !== undefined ? ` · ${tr("ui.tasks-budget")} $${task.budget.maxCostUsd}` : ""} · {task.capabilities.join(", ")}
          </p>
          {task.status === "submitted" && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" disabled={busy} onClick={() => void act(() => api.taskDecision(task.id, { decision: "run" }))}>{tr("ui.tasks-run-it")}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.taskDecision(task.id, { decision: "run", createGrant: true }))}>{tr("ui.tasks-run-and-allow")}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.taskDecision(task.id, { decision: "decline" }))}>{tr("ui.tasks-decline")}</Button>
            </div>
          )}
          {task.status === "review" && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" disabled={busy} onClick={() => void act(() => api.taskRelease(task.id))}>{tr("ui.tasks-send-back")}</Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{tr("ui.tasks-initiator-note")}</p>
        </div>
      ))}
      {outgoing.map((task) => (
        <div key={task.id} className="grid gap-1 rounded border p-3 text-sm">
          <div className="font-medium">{tr("ui.tasks-your-request")} <span className="text-muted-foreground">· {task.status}{task.statusReason ? ` · ${task.statusReason}` : ""}</span></div>
          <p className="whitespace-pre-wrap break-words">{task.instruction.slice(0, 300)}</p>
          {task.result && <p className="whitespace-pre-wrap break-words text-muted-foreground">{task.result.text.slice(0, 300)}</p>}
          {["submitted", "working", "review"].includes(task.status) && (
            <div className="pt-1"><Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.taskCancel(task.id))}>{tr("ui.tasks-cancel")}</Button></div>
          )}
        </div>
      ))}
      {grants.map((grant) => (
        <div key={grant.id} className="flex flex-wrap items-center gap-2 rounded border p-3 text-sm">
          <span className="min-w-0 flex-1 truncate">{tr("ui.tasks-grant")}: {grant.grantee} · ${grant.maxCostPerTaskUsd} / ${grant.maxCostPerDayUsd}{grant.revokedAt ? ` · ${tr("ui.tasks-grant-revoked")}` : ""}</span>
          {!grant.revokedAt && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.revokeGrant(grant.id))}>{tr("ui.tasks-grant-revoke")}</Button>}
        </div>
      ))}
    </div>
  )
}
