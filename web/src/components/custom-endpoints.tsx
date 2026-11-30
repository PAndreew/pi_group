import { CheckCircle2, Pencil, Plus, Trash2, XCircle } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { api, type CustomEndpoint, type CustomEndpointInput } from "@/lib/api"
import { useLocale } from "@/lib/i18n"

type Row<T> = T & { key: number }
let rowKey = 0
const row = <T,>(value: T): Row<T> => ({ ...value, key: rowKey++ })

const host = (url?: string) => {
  try { return url ? new URL(url).host : "" } catch { return url ?? "" }
}

/**
 * The user's own model endpoints (Databricks AI Gateway, LiteLLM, a company proxy): pi gets their models,
 * Claude Code can run on one instead of a subscription. Tokens are write-only.
 */
export function CustomEndpoints({ endpoints, claude, onChange }: { endpoints: CustomEndpoint[]; claude: string | null; onChange: () => void }) {
  const { t } = useLocale()
  const [editing, setEditing] = useState<CustomEndpoint | "new">()
  const [results, setResults] = useState<Record<string, { api: string; ok: boolean; detail: string }[]>>({})
  const [busy, setBusy] = useState<string>()

  async function test(id: string) {
    setBusy(id)
    try { setResults({ ...results, [id]: (await api.testEndpoint(id)).results }) }
    catch (e) { toast.error((e as Error).message) }
    finally { setBusy(undefined) }
  }
  async function remove(endpoint: CustomEndpoint) {
    if (!confirm(t("endpoints.confirmDelete", { name: endpoint.name }))) return
    try { await api.deleteEndpoint(endpoint.id); onChange() } catch (e) { toast.error((e as Error).message) }
  }

  if (editing) return <EndpointForm endpoint={editing === "new" ? undefined : editing} onDone={(saved) => { setEditing(undefined); if (saved) onChange() }} />

  return <section className="grid gap-2 border-t pt-3">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium">{t("endpoints.title")}</h3>
      <Button size="sm" variant="outline" onClick={() => setEditing("new")}><Plus />{t("endpoints.add")}</Button>
    </div>
    <p className="text-sm text-muted-foreground">{t("endpoints.description")}</p>
    {endpoints.map(endpoint => {
      const used = [endpoint.pi && "pi", claude === endpoint.id && "Claude Code"].filter(Boolean).join(", ")
      return <div key={endpoint.id} className="grid gap-1 rounded-lg border p-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{endpoint.name}</span>
          {used && <span className="shrink-0 text-xs text-muted-foreground">{t("endpoints.usedBy", { list: used })}</span>}
          <Button size="icon-sm" variant="ghost" aria-label={t("endpoints.edit")} title={t("endpoints.edit")} onClick={() => setEditing(endpoint)}><Pencil /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={t("endpoints.delete")} title={t("endpoints.delete")} onClick={() => void remove(endpoint)}><Trash2 /></Button>
        </div>
        <span className="truncate text-xs text-muted-foreground">{host(endpoint.anthropicUrl || endpoint.openaiUrl)}</span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {endpoint.anthropicUrl && <span>Anthropic</span>}
          {endpoint.openaiUrl && <span>OpenAI</span>}
          <span>{t("endpoints.modelCount", { count: endpoint.models.length })}</span>
          <Button size="sm" variant="link" className="h-auto p-0 text-xs" disabled={busy === endpoint.id} onClick={() => void test(endpoint.id)}>{busy === endpoint.id ? t("endpoints.testing") : t("endpoints.test")}</Button>
        </div>
        {results[endpoint.id]?.map(result => <span key={result.api} className={`flex items-start gap-1 text-xs break-all ${result.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
          {result.ok ? <CheckCircle2 className="mt-px size-3.5 shrink-0" /> : <XCircle className="mt-px size-3.5 shrink-0" />}{result.api === "anthropic" ? "Anthropic" : "OpenAI"}: {result.detail}
        </span>)}
      </div>
    })}
  </section>
}

function EndpointForm({ endpoint, onDone }: { endpoint?: CustomEndpoint; onDone: (saved: boolean) => void }) {
  const { t } = useLocale()
  const [name, setName] = useState(endpoint?.name ?? "")
  const [anthropicUrl, setAnthropicUrl] = useState(endpoint?.anthropicUrl ?? "")
  const [openaiUrl, setOpenaiUrl] = useState(endpoint?.openaiUrl ?? "")
  const [token, setToken] = useState("")
  const [headers, setHeaders] = useState(() => Object.entries(endpoint?.headers ?? {}).map(([name, value]) => row({ name, value })))
  const [models, setModels] = useState(() => (endpoint?.models ?? []).map(model => row(model)))
  const [pi, setPi] = useState(endpoint?.pi ?? true)
  const [claudeModel, setClaudeModel] = useState(endpoint?.claudeModel ?? "")
  const [claudeFastModel, setClaudeFastModel] = useState(endpoint?.claudeFastModel ?? "")
  const [busy, setBusy] = useState(false)

  async function save() {
    const input: CustomEndpointInput = {
      name: name.trim(), anthropicUrl: anthropicUrl.trim(), openaiUrl: openaiUrl.trim(), ...(token.trim() ? { token: token.trim() } : {}),
      headers: Object.fromEntries(headers.filter(h => h.name.trim()).map(h => [h.name.trim(), h.value])),
      models: models.filter(m => m.id.trim()).map(m => ({ id: m.id.trim(), api: m.api })),
      pi, claudeModel: claudeModel.trim(), claudeFastModel: claudeFastModel.trim(),
    }
    setBusy(true)
    try {
      if (endpoint) await api.updateEndpoint(endpoint.id, input)
      else await api.createEndpoint(input)
      toast.success(t("endpoints.saved"))
      onDone(true)
    } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }

  const label = "grid gap-1 text-sm"
  return <form className="grid gap-3 border-t pt-3" onSubmit={e => { e.preventDefault(); void save() }}>
    <h3 className="font-medium">{endpoint ? t("endpoints.editTitle", { name: endpoint.name }) : t("endpoints.newTitle")}</h3>
    <label className={label}>{t("endpoints.name")}<Input value={name} onChange={e => setName(e.target.value)} placeholder="Databricks" maxLength={60} required /></label>
    <label className={label}>{t("endpoints.anthropicUrl")}<Input value={anthropicUrl} onChange={e => setAnthropicUrl(e.target.value)} placeholder="https://…/ai-gateway/anthropic" inputMode="url" /></label>
    <label className={label}>{t("endpoints.openaiUrl")}<Input value={openaiUrl} onChange={e => setOpenaiUrl(e.target.value)} placeholder="https://…/ai-gateway/openai/v1" inputMode="url" /></label>
    <label className={label}>{t("endpoints.token")}<Input type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} placeholder={endpoint?.hasToken ? t("endpoints.tokenKept") : ""} required={!endpoint} /></label>

    <fieldset className="grid gap-1.5 text-sm">
      <legend className="mb-1">{t("endpoints.headers")}</legend>
      {headers.map(h => <div key={h.key} className="flex gap-1.5">
        <Input aria-label={t("endpoints.headerName")} placeholder={t("endpoints.headerName")} value={h.name} onChange={e => setHeaders(headers.map(x => x.key === h.key ? { ...x, name: e.target.value } : x))} className="w-2/5" />
        <Input aria-label={t("endpoints.headerValue")} placeholder={t("endpoints.headerValue")} value={h.value} onChange={e => setHeaders(headers.map(x => x.key === h.key ? { ...x, value: e.target.value } : x))} className="min-w-0 flex-1" />
        <Button type="button" size="icon" variant="ghost" aria-label={t("endpoints.remove")} onClick={() => setHeaders(headers.filter(x => x.key !== h.key))}><Trash2 /></Button>
      </div>)}
      <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setHeaders([...headers, row({ name: "", value: "" })])}><Plus />{t("endpoints.addHeader")}</Button>
    </fieldset>

    <fieldset className="grid gap-1.5 text-sm">
      <legend className="mb-1">{t("endpoints.models")}</legend>
      <p className="text-xs text-muted-foreground">{t("endpoints.modelsHint")}</p>
      {models.map(m => <div key={m.key} className="flex gap-1.5">
        <Input aria-label={t("endpoints.modelId")} placeholder="databricks-claude-opus-5-5" value={m.id} onChange={e => setModels(models.map(x => x.key === m.key ? { ...x, id: e.target.value } : x))} className="min-w-0 flex-1" />
        <select aria-label={t("endpoints.modelApi")} className="rounded border bg-background px-2 text-sm" value={m.api} onChange={e => setModels(models.map(x => x.key === m.key ? { ...x, api: e.target.value as "anthropic" | "openai" } : x))}>
          <option value="anthropic">Anthropic</option>
          <option value="openai">OpenAI</option>
        </select>
        <Button type="button" size="icon" variant="ghost" aria-label={t("endpoints.remove")} onClick={() => setModels(models.filter(x => x.key !== m.key))}><Trash2 /></Button>
      </div>)}
      <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setModels([...models, row({ id: "", api: openaiUrl && !anthropicUrl ? "openai" as const : "anthropic" as const })])}><Plus />{t("endpoints.addModel")}</Button>
    </fieldset>

    <label className="flex items-center justify-between gap-3 text-sm">{t("endpoints.offerPi")}<Switch checked={pi} onCheckedChange={setPi} /></label>

    <fieldset className="grid gap-1.5 text-sm">
      <legend className="mb-1">Claude Code</legend>
      <p className="text-xs text-muted-foreground">{t("endpoints.claudeHint")}</p>
      <label className={label}>{t("endpoints.claudeModel")}<Input value={claudeModel} onChange={e => setClaudeModel(e.target.value)} placeholder="databricks-claude-opus-5-5" /></label>
      <label className={label}>{t("endpoints.claudeFastModel")}<Input value={claudeFastModel} onChange={e => setClaudeFastModel(e.target.value)} placeholder={t("endpoints.claudeFastModelPlaceholder")} /></label>
    </fieldset>

    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={() => onDone(false)}>{t("endpoints.cancel")}</Button>
      <Button disabled={busy || !name.trim() || (!anthropicUrl.trim() && !openaiUrl.trim())}>{t("endpoints.save")}</Button>
    </div>
  </form>
}
