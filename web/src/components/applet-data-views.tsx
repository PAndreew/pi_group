import { useLocale } from "@/lib/i18n"
import { ArrowDown, ArrowUp, ArrowUpDown, Loader2, Pencil, Search, Trash2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Chart } from "@/components/rich-blocks"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, type AppletDataPage, type AppletDataValue, type AppletDataView, type AppletSpec, type AppletTableQuery } from "@/lib/api"

type Row = Record<string, AppletDataValue>
type Of<T extends AppletDataView["type"]> = Extract<AppletDataView, { type: T }>
/** A row button of a datatable: what it is called and whether it deletes. */
type RowAction = { id: string; label: string; kind: "update" | "delete" }

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d/
/** A cell's text: createdAt and other UTC timestamps in local time, booleans as marks. */
const show = (v: AppletDataValue | undefined) => v == null ? "—" : typeof v === "boolean" ? (v ? "✓" : "✗") : typeof v === "string" && ISO_TIME.test(v) ? new Date(v).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : String(v)
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const showStat = (v: AppletDataValue | undefined, unit?: string) => v == null ? "—" : typeof v === "number" ? `${number.format(v)}${unit ? ` ${unit}` : ""}` : String(v)

function Pager({ page, offset, size, total, busy, onMove }: { page: AppletDataPage; offset: number; size: number; total?: number; busy: boolean; onMove: (offset: number) => void }) {
  const { t: tr } = useLocale()
  if (offset === 0 && page.nextOffset == null) return total !== undefined && total > 0 ? <p className="text-xs text-muted-foreground">{tr("applets.records", { count: total })}</p> : null
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={busy || offset === 0} onClick={() => onMove(Math.max(0, offset - size))}>{tr("ui.previous-50f942")}</Button>
      <span className="text-xs text-muted-foreground">
        {total !== undefined ? tr("applets.range", { from: offset + 1, to: offset + page.rows.length, total }) : `${tr("ui.page-fb0627")} ${Math.floor(offset / size) + 1}`}
      </span>
      <Button type="button" variant="outline" size="sm" disabled={busy || page.nextOffset == null} onClick={() => page.nextOffset != null && onMove(page.nextOffset)}>{tr("ui.next-bc9819")}</Button>
    </div>
  )
}

function Empty({ filtered }: { filtered?: boolean }) {
  const { t: tr } = useLocale()
  return <p className="text-xs text-muted-foreground">{filtered ? tr("applets.noMatches") : tr("ui.no-data-to-display-yet-0f6e97")}</p>
}

function SimpleTable({ view, rows }: { view: Of<"table">; rows: Row[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm" aria-label={view.title}>
        <thead><tr>{view.columns.map((c) => <th key={c.key} scope="col" className="min-w-12 border-b px-2 py-1.5 font-medium">{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i} className="border-b last:border-0">{view.columns.map((c) => <td key={c.key} className="max-w-72 px-2 py-1.5 align-top whitespace-pre-wrap wrap-anywhere">{show(row[c.key])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

function ListView({ view, rows }: { view: Of<"list">; rows: Row[] }) {
  return (
    <ul className="grid gap-1.5" aria-label={view.title}>
      {rows.map((row, i) => (
        <li key={i} className="grid gap-0.5 rounded-md border px-3 py-2">
          <div className="flex min-w-0 items-start gap-2">
            <span className="min-w-0 flex-1 text-sm whitespace-pre-wrap wrap-anywhere">{show(row[view.primary])}</span>
            {view.badge && row[view.badge] != null && <span className="shrink-0 rounded-full border bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">{show(row[view.badge])}</span>}
          </div>
          {view.secondary && row[view.secondary] != null && <span className="text-xs text-muted-foreground wrap-anywhere">{show(row[view.secondary])}</span>}
          {view.details && view.details.length > 0 && (
            <dl className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              {view.details.map((d) => <div key={d.key} className="flex gap-1"><dt>{d.label}:</dt><dd className="text-foreground">{show(row[d.key])}</dd></div>)}
            </dl>
          )}
        </li>
      ))}
    </ul>
  )
}

function StatView({ view, row }: { view: Of<"stat">; row?: Row }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {view.items.map((item) => (
        <div key={item.key} className="grid gap-0.5 rounded-md border bg-muted/30 px-3 py-2">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="text-xl font-semibold tabular-nums">{showStat(row?.[item.key], item.unit)}</dd>
        </div>
      ))}
    </dl>
  )
}

function ChartView({ view, rows }: { view: Of<"chart">; rows: Row[] }) {
  const series = view.series ?? (view.y ? [{ key: view.y, label: view.label ?? view.y }] : [])
  const points = rows.filter((r) => r[view.x] != null && series.some((s) => typeof r[s.key] === "number"))
  if (!points.length) return <Empty />
  return <Chart spec={{ type: view.chart, x: points.map((r) => show(r[view.x]).slice(0, 80)), series: series.map((s) => ({ name: s.label, data: points.map((r) => typeof r[s.key] === "number" ? Number(r[s.key]) : null) })), unit: view.unit, stacked: view.chart === "bar" && view.stacked }} />
}

/** Rows with search, sortable headers, paging with a total, and per-row buttons; all server-side. */
function DataTable({ applet, view, first, actions, onRowAction }: { applet: string; view: Of<"datatable">; first: AppletDataPage; actions: RowAction[]; onRowAction: (action: string, row: Row) => void }) {
  const { t: tr } = useLocale()
  const [query, setQuery] = useState<AppletTableQuery>({})
  const [text, setText] = useState("")
  const [page, setPage] = useState(first)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const initial = useRef(true)
  const size = view.pageSize ?? 20
  const sortable = view.sortable !== false

  useEffect(() => {
    const timer = setTimeout(() => setQuery((q) => (q.q ?? "") === text.trim() ? q : { ...q, q: text.trim() || undefined, offset: 0 }), 300)
    return () => clearTimeout(timer)
  }, [text])
  useEffect(() => {
    if (initial.current) { initial.current = false; return }
    let current = true
    setBusy(true)
    api.appletDataViews(applet, view.id, query).then(
      ({ views }) => { if (current) { setPage(views[view.id]); setError(undefined) } },
      (e: Error) => current && setError(e.message),
    ).finally(() => current && setBusy(false))
    return () => { current = false }
    // `first` changes when saved data does: reload this page with the same search and sort.
  }, [applet, view.id, query, first])

  const sortBy = (key: string) => setQuery((q) => ({ ...q, offset: 0, sort: key, dir: q.sort === key && q.dir !== "desc" ? "desc" : "asc" }))
  const ariaSort = (key: string) => query.sort === key ? (query.dir === "desc" ? "descending" : "ascending") : "none"
  return (
    <div className="grid min-w-0 gap-2">
      {view.search && view.search.length > 0 && (
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("applets.search")} aria-label={tr("applets.searchIn", { title: view.title })} className="h-8 pl-8 text-sm" />
          {busy && <Loader2 className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
        </div>
      )}
      {page.rows.length === 0 ? <Empty filtered={Boolean(query.q)} /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" aria-label={view.title}>
            <thead>
              <tr>
                {view.columns.map((c) => (
                  <th key={c.key} scope="col" aria-sort={sortable ? ariaSort(c.key) : undefined} className="min-w-12 border-b px-2 py-1.5 font-medium">
                    {sortable ? (
                      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy(c.key)}>
                        {c.label}
                        {query.sort === c.key ? (query.dir === "desc" ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />) : <ArrowUpDown className="size-3 opacity-40" />}
                      </button>
                    ) : c.label}
                  </th>
                ))}
                {actions.length > 0 && <th scope="col" className="border-b px-2 py-1.5"><span className="sr-only">{tr("applets.rowActions")}</span></th>}
              </tr>
            </thead>
            <tbody className={busy ? "opacity-60" : undefined}>
              {page.rows.map((row, i) => (
                <tr key={String(row.id ?? i)} className="border-b last:border-0">
                  {view.columns.map((c) => <td key={c.key} className="max-w-72 px-2 py-1.5 align-top whitespace-pre-wrap wrap-anywhere">{show(row[c.key])}</td>)}
                  {actions.length > 0 && (
                    <td className="px-1 py-1 text-right whitespace-nowrap">
                      {actions.map((a) => (
                        <Button key={a.id} type="button" variant="ghost" size="icon-sm" title={a.label} aria-label={`${a.label} #${show(row.id)}`} onClick={() => onRowAction(a.id, row)}>
                          {a.kind === "delete" ? <Trash2 className="text-destructive" /> : <Pencil />}
                        </Button>
                      ))}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} offset={query.offset ?? 0} size={size} total={page.total} busy={busy} onMove={(offset) => setQuery((q) => ({ ...q, offset }))} />
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

function DataView({ applet, view, first, actions, onRowAction }: { applet: string; view: AppletDataView; first: AppletDataPage; actions: RowAction[]; onRowAction: (action: string, row: Row) => void }) {
  const [paged, setPaged] = useState<{ offset: number; data: AppletDataPage }>({ offset: 0, data: first })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => setPaged({ offset: 0, data: first }), [first])
  const move = async (offset: number) => {
    setBusy(true)
    setError(undefined)
    try {
      const { views } = await api.appletDataViews(applet, view.id, { offset })
      setPaged({ offset, data: views[view.id] })
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const rows = paged.data.rows
  const pages = view.type === "table" || view.type === "list" || view.type === "chart"
  return (
    <section className="grid min-w-0 gap-2 rounded-lg border bg-card p-4">
      <h3 className="text-sm font-medium">{view.title}</h3>
      {view.type === "datatable" ? <DataTable applet={applet} view={view} first={first} actions={actions} onRowAction={onRowAction} />
        : view.type === "stat" ? <StatView view={view} row={rows[0]} />
        : view.type === "chart" ? <ChartView view={view} rows={rows} />
        : !rows.length ? <Empty />
        : view.type === "list" ? <ListView view={view} rows={rows} />
        : <SimpleTable view={view} rows={rows} />}
      {pages && <Pager page={paged.data} offset={paged.offset} size={view.type === "chart" ? 60 : 20} busy={busy} onMove={(offset) => void move(offset)} />}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  )
}

/** The row buttons a datatable offers: data_write buttons on an update or delete. */
function rowActionsOf(spec: AppletSpec, view: AppletDataView): RowAction[] {
  if (view.type !== "datatable") return []
  return (view.rowActions ?? []).flatMap((id) => {
    const action = spec.actions.find((a) => a.id === id)
    if (!action || !("type" in action) || action.type !== "data_write") return []
    const op = spec.data?.writes.find((w) => w.id === action.write)
    return op && op.type !== "insert" ? [{ id, label: action.label, kind: op.type }] : []
  })
}

export function AppletDataViews({ applet, spec, revision, onRowAction }: { applet: string; spec: AppletSpec; revision: number; onRowAction: (action: string, row: Row) => void }) {
  const { t: tr } = useLocale()
  const [state, setState] = useState<{ views: Record<string, AppletDataPage>; revision: number }>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let current = true
    api.appletDataViews(applet).then((result) => {
      if (!current) return
      setState({ ...result, revision })
      setError(undefined)
    }, (error: Error) => { if (current) setError(error.message) })
    return () => { current = false }
  }, [applet, revision])
  const views = spec.data?.views ?? []
  return (
    <div className="grid min-w-0 gap-3">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!state && !error && <p role="status" className="text-sm text-muted-foreground">{tr("ui.loading-saved-data-3a2942")}</p>}
      {state && views.map((view) => state.views[view.id] && <DataView key={view.id} applet={applet} view={view} first={state.views[view.id]} actions={rowActionsOf(spec, view)} onRowAction={onRowAction} />)}
    </div>
  )
}
