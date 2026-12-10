import { useMemo } from "react"
import type { FileDiff } from "@/lib/api"
import { cn } from "@/lib/utils"

type Row =
  | { kind: "hunk"; text: string }
  | { kind: "add" | "del" | "same"; text: string; old?: number; new?: number }
  | { kind: "note"; text: string }

/** Rows of a unified diff: hunk headers, and lines numbered on the old and the new side. */
export function parseDiff(diff: string): Row[] {
  const rows: Row[] = []
  let old = 0
  let next = 0
  let inHunk = false
  for (const line of diff.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
    if (hunk) {
      old = Number(hunk[1])
      next = Number(hunk[2])
      inHunk = true
      rows.push({ kind: "hunk", text: hunk[3].trim() ? `@@ ${hunk[3].trim()}` : `Lines ${next}…` })
    } else if (!inHunk) {
      if (/^Binary files /.test(line)) rows.push({ kind: "note", text: "Binary file changed" })
    } else if (line.startsWith("+")) rows.push({ kind: "add", text: line.slice(1), new: next++ })
    else if (line.startsWith("-")) rows.push({ kind: "del", text: line.slice(1), old: old++ })
    else if (line.startsWith(" ")) rows.push({ kind: "same", text: line.slice(1), old: old++, new: next++ })
    else if (line.startsWith("\\")) rows.push({ kind: "note", text: line.slice(2) })
    else if (line.startsWith("diff --git")) inHunk = false
  }
  return rows
}

const STATUS: Record<string, string> = { M: "Modified", A: "Added", "?": "New, not yet in git", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict" }

/** A file's uncommitted changes, in the file preview. */
export function DiffView({ diff }: { diff: FileDiff }) {
  const rows = useMemo(() => parseDiff(diff.diff), [diff.diff])
  const added = rows.filter((r) => r.kind === "add").length
  const removed = rows.filter((r) => r.kind === "del").length
  return (
    <div className="min-h-full font-mono text-[13px] leading-relaxed">
      <div className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background/95 px-3 py-1.5 font-sans text-xs text-muted-foreground backdrop-blur">
        <span>{STATUS[diff.status] ?? "Changed"} · since the last commit</span>
        <span className="text-green-600 dark:text-green-500">+{added}</span>
        <span className="text-red-600 dark:text-red-400">−{removed}</span>
        {diff.truncated && <span>· cut short (too long)</span>}
      </div>
      {!rows.length && <p className="p-4 font-sans text-sm text-muted-foreground">No line changes to show (binary file, or only its mode changed).</p>}
      <table className="w-full border-collapse">
        <tbody>
          {rows.map((row, i) =>
            row.kind === "hunk" || row.kind === "note" ? (
              <tr key={i} className={row.kind === "hunk" ? "bg-sky-500/10 text-sky-700 dark:text-sky-300" : "text-muted-foreground"}>
                <td colSpan={3} className="px-3 py-0.5 text-xs">{row.text}</td>
              </tr>
            ) : (
              <tr key={i} className={cn(row.kind === "add" && "bg-green-500/15", row.kind === "del" && "bg-red-500/15")}>
                <td className="w-px select-none border-r px-2 text-right text-xs whitespace-nowrap text-muted-foreground/70 tabular-nums">{row.old ?? ""}</td>
                <td className="w-px select-none border-r px-2 text-right text-xs whitespace-nowrap text-muted-foreground/70 tabular-nums">{row.new ?? ""}</td>
                <td className="px-2 whitespace-pre-wrap break-all [tab-size:4]">
                  <span className={cn("mr-2 inline-block w-2 select-none", row.kind === "add" ? "text-green-700 dark:text-green-400" : row.kind === "del" ? "text-red-700 dark:text-red-400" : "text-transparent")} aria-hidden>
                    {row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}
                  </span>
                  {row.text || " "}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  )
}
