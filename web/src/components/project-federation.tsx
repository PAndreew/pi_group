import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { api, type FederationInvite } from "@/lib/api"
import { useLocale } from "@/lib/i18n"

export function InviteRemoteMember({ projectId }: { projectId: string }) {
  const { t } = useLocale()
  const [member, setMember] = useState("")
  const [access, setAccess] = useState<"read" | "write">("read")
  const [history, setHistory] = useState<"none" | "week" | "all">("none")
  const [busy, setBusy] = useState(false)
  const choices = "min-w-0 w-full rounded-md border bg-background px-2 py-1.5 text-sm"
  return <form className="space-y-3 border-t pt-3" onSubmit={async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      await api.inviteFederatedMember(projectId, { member: member.trim(), access, history: history === "week" ? { days: 7 } : history })
      setMember("")
      toast.success(t("project.remoteSent"))
    } catch (error) { toast.error((error as Error).message) }
    finally { setBusy(false) }
  }}>
    <div className="space-y-2">
      <Label htmlFor="remote-project-member">{t("project.remoteAccount")}</Label>
      <Input id="remote-project-member" required pattern="[^@\s]+@[^@\s]+" placeholder="name@server.example:8443" value={member} onChange={(e) => setMember(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <p className="text-xs text-muted-foreground">{t("project.remoteDescription")}</p>
    </div>
    <div className="grid grid-cols-2 gap-2">
      <Label className="flex min-w-0 flex-col items-start gap-1">{t("project.remoteAccess")}<select className={choices} value={access} onChange={(e) => setAccess(e.target.value === "write" ? "write" : "read")}>
        <option value="read">{t("project.remoteRead")}</option><option value="write">{t("project.remoteWrite")}</option>
      </select></Label>
      <Label className="flex min-w-0 flex-col items-start gap-1">{t("project.remoteHistory")}<select className={choices} value={history} onChange={(e) => setHistory(e.target.value === "week" ? "week" : e.target.value === "all" ? "all" : "none")}>
        <option value="none">{t("project.remoteNoHistory")}</option><option value="week">{t("project.remoteWeek")}</option><option value="all">{t("project.remoteAll")}</option>
      </select></Label>
    </div>
    <Button type="submit" variant="outline" disabled={busy || !member.trim()}>{t("project.remoteSend")}</Button>
  </form>
}

export function ProjectInvitesDialog({ invites, onClose, onResolved }: { invites: FederationInvite[]; onClose: () => void; onResolved: (id: string, projectId?: string) => void }) {
  const { t } = useLocale()
  const [busy, setBusy] = useState<string>()
  const respond = async (invite: FederationInvite, accept: boolean) => {
    setBusy(invite.id)
    try {
      if (accept) {
        const { projectId } = await api.acceptFederationInvite(invite.id)
        onResolved(invite.id, projectId)
      } else {
        await api.declineFederationInvite(invite.id)
        onResolved(invite.id)
      }
    } catch (error) { toast.error((error as Error).message) }
    finally { setBusy(undefined) }
  }
  return <Dialog open onOpenChange={open => !open && onClose()}>
    <DialogContent className="max-h-[85dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t("project.remoteInvites")}</DialogTitle>
        <DialogDescription>{t("project.remoteInboxDescription")}</DialogDescription>
      </DialogHeader>
      {!invites.length && <p className="text-sm text-muted-foreground">{t("project.remoteNoInvites")}</p>}
      {invites.map(invite => <div key={invite.id} className="space-y-2 rounded-md border p-3">
        <p className="font-medium wrap-anywhere">{invite.projectName}</p>
        <p className="text-sm wrap-anywhere text-muted-foreground">{invite.inviter} · {invite.host}</p>
        <p className="text-sm text-muted-foreground">{t(invite.access === "write" ? "project.remoteWrite" : "project.remoteRead")} · {invite.history === "all" ? t("project.remoteAll") : invite.history === "none" ? t("project.remoteNoHistory") : t("project.remoteDays", { count: invite.history.days })}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={Boolean(busy)} onClick={() => void respond(invite, true)}>{t("project.remoteAccept")}</Button>
          <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void respond(invite, false)}>{t("project.remoteDecline")}</Button>
        </div>
      </div>)}
    </DialogContent>
  </Dialog>
}
