import { useLocale } from "@/lib/i18n"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/hooks/use-auth"
import { api, type FederationIdentity, type Peer } from "@/lib/api"

/** Settings → Federation (admins): this server's identity, paired servers and pending requests. */
export function FederationSettings() {
  const { t: tr } = useLocale()
  const { user } = useAuth()
  const [identity, setIdentity] = useState<FederationIdentity>()
  const [peers, setPeers] = useState<Peer[]>([])
  const [domain, setDomain] = useState("")
  const [note, setNote] = useState("")
  const [fingerprint, setFingerprint] = useState("")
  const [busy, setBusy] = useState(false)

  const load = () => {
    void api.federationIdentity().then(setIdentity).catch(() => setIdentity(undefined))
    void api.federationPeers().then((r) => setPeers(r.peers)).catch(() => {})
  }
  useEffect(() => { if (user?.role === "admin") load() }, [user?.role])

  if (user?.role !== "admin") return null

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); load() } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="grid min-w-0 gap-3">
      {identity?.enabled ? (
        <div className="grid gap-1 text-sm">
          <div>{tr("ui.federation-domain")}: <span className="font-medium">{identity.domain}</span></div>
          <div className="text-xs text-muted-foreground break-all">{identity.wellKnown}</div>
          {identity.keys.map((k) => <div key={k.kid} className="text-xs text-muted-foreground">{k.kid} · <span className="font-mono">{k.fingerprint}</span></div>)}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{tr("ui.federation-off")}</p>
      )}
      <form className="grid gap-2 border-t pt-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api.connectPeer({ domain: domain.trim(), note: note.trim() || undefined, tenants: ["work"] }); setFingerprint(r.fingerprint); setDomain(""); setNote("") }) }}>
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-40 flex-1" placeholder={tr("ui.federation-peer-domain")} value={domain} onChange={(e) => setDomain(e.target.value)} />
          <Input className="min-w-40 flex-1" placeholder={tr("ui.federation-note")} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" disabled={busy || !domain.trim()}>{tr("ui.federation-connect")}</Button>
        </div>
        {fingerprint && <p className="text-xs text-muted-foreground">{tr("ui.federation-fingerprint")}: <span className="font-mono">{fingerprint}</span></p>}
      </form>
      {peers.map((peer) => (
        <div key={peer.domain} className="grid gap-1 rounded border p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{peer.name ?? peer.domain}</span>
            <span className="text-xs text-muted-foreground">{peer.domain} · {peer.status}{peer.lastSeenAt ? ` · ${peer.lastSeenAt}` : ""}</span>
          </div>
          {peer.note && <p className="text-xs text-muted-foreground">{peer.note}</p>}
          {peer.lastError && <p className="text-xs text-destructive">{peer.lastError}</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            {peer.status === "pending-in" && <Button size="sm" disabled={busy} onClick={() => void act(() => api.peerAction(peer.domain, "accept", { tenants: ["work"] }))}>{tr("ui.federation-accept")}</Button>}
            {peer.status === "pending-in" && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.peerAction(peer.domain, "decline"))}>{tr("ui.federation-decline")}</Button>}
            {peer.status === "active" && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.peerAction(peer.domain, "suspend"))}>{tr("ui.federation-suspend")}</Button>}
            {peer.status === "suspended" && <Button size="sm" disabled={busy} onClick={() => void act(() => api.peerAction(peer.domain, "resume"))}>{tr("ui.federation-resume")}</Button>}
            {peer.status !== "blocked" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.peerAction(peer.domain, "block"))}>{tr("ui.federation-block")}</Button>}
          </div>
        </div>
      ))}
    </div>
  )
}
