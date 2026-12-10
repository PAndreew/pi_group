import { MapPin } from "lucide-react"

export interface PageNote {
  selector: string
  note: string
}

/**
 * The notes in a ```page-notes block (an answer to a question from the browser extension):
 * `[{"selector", "note"}]`. Undefined when it is not that (still streaming, or not JSON), so the
 * block shows as code instead.
 */
export function parsePageNotes(source: string): PageNote[] | undefined {
  try {
    const parsed: unknown = JSON.parse(source)
    if (!Array.isArray(parsed)) return undefined
    const notes = parsed.filter((n): n is PageNote => typeof n?.selector === "string" && typeof n?.note === "string")
    return notes.length ? notes.slice(0, 20) : undefined
  } catch {
    return undefined
  }
}

/**
 * In Beezy, what the extension pinned on the user's page: the numbered markers the bar shows
 * there, each with its note and the element it points at.
 */
export function PageNotesCard({ notes }: { notes: PageNote[] }) {
  return (
    <section aria-label="Notes pinned on the page" className="not-prose my-2 max-w-xl overflow-hidden rounded-lg border bg-card text-card-foreground">
      <header className="flex items-center gap-1.5 border-b px-3 py-1.5 text-xs text-muted-foreground">
        <MapPin className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
        <span>
          {notes.length === 1 ? "Pinned on the page" : `${notes.length} notes pinned on the page`} · shown in the browser extension
        </span>
      </header>
      <div role="list" className="divide-y">
        {notes.map((n, i) => (
          <div role="listitem" key={i} className="flex gap-2.5 px-3 py-2">
            <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-sky-500 text-[11px] font-semibold text-white tabular-nums" aria-hidden>
              {i + 1}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm wrap-anywhere">{n.note}</span>
              <span className="truncate font-mono text-[11px] text-muted-foreground" title={n.selector}>
                {n.selector}
              </span>
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
