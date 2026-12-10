import { FileIcon } from "@react-symbols/icons/utils"
import { useContext, useEffect, useRef, useState } from "react"
import { ArrowDown, ArrowUp, Check, CircleDot, GitBranch } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { api, type ChangeKind, type GitChange, type GitStatus } from "@/lib/api"
import { NavContext } from "@/lib/nav"
import { cn } from "@/lib/utils"

/**
 * The session folder's git state, refreshed when it is likely to have changed: on open, while the
 * agent works (debounced on new messages), when a run ends, on return to the tab and every 30 s.
 */
function useGitStatus(sessionKey: string, running: boolean, activity: number) {
  const [git, setGit] = useState<GitStatus | null>()
  const inFlight = useRef(false)
  const refresh = useRef(() => {})
  refresh.current = () => {
    if (inFlight.current || document.visibilityState !== "visible") return
    inFlight.current = true
    api.git(sessionKey).then(({ git }) => setGit(git), () => {}).finally(() => (inFlight.current = false))
  }

  useEffect(() => {
    setGit(undefined)
    refresh.current()
    const timer = setInterval(() => refresh.current(), 30_000)
    const onVisible = () => refresh.current()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [sessionKey])

  useEffect(() => {
    const timer = setTimeout(() => refresh.current(), running ? 2000 : 500)
    return () => clearTimeout(timer)
  }, [running, activity])

  return git
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

const CHANGE: Record<ChangeKind, { label: string; className: string }> = {
  M: { label: "Modified", className: "text-amber-600 dark:text-amber-400" },
  A: { label: "Added", className: "text-green-600 dark:text-green-500" },
  "?": { label: "Untracked", className: "text-green-600 dark:text-green-500" },
  D: { label: "Deleted", className: "text-red-600 dark:text-red-400" },
  R: { label: "Renamed", className: "text-sky-600 dark:text-sky-400" },
  C: { label: "Copied", className: "text-sky-600 dark:text-sky-400" },
  T: { label: "Type changed", className: "text-amber-600 dark:text-amber-400" },
  U: { label: "Conflict", className: "text-red-600 dark:text-red-400" },
}

/** The changed files under the branch name, in the avatar menu's style; each opens on its changes. */
function ChangedFiles({ branch, files, changes, tip }: { branch: string; files: number; changes: GitChange[]; tip: string }) {
  const nav = useContext(NavContext)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="min-w-0 truncate rounded-sm underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" title={tip} aria-label={`${branch}: ${plural(files, "changed file")}`}>
          {branch}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[min(22rem,calc(100vw-1rem))] rounded-xl [&_[role=menuitem]]:gap-3 [&_[role=menuitem]]:rounded-md">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {plural(files, "changed file")} on {branch}
        </DropdownMenuLabel>
        <div className="max-h-[min(60vh,24rem)] overflow-y-auto">
          {changes.map((change) => {
            const name = change.path.split("/").pop() ?? change.path
            const folder = change.path.slice(0, change.path.length - name.length).replace(/\/$/, "")
            const kind = CHANGE[change.status]
            return (
              <DropdownMenuItem key={change.path} onSelect={() => nav?.openFile(change.path, { diff: true })} title={`${kind.label}: /${change.path}${change.from ? ` (from /${change.from})` : ""}`}>
                <FileIcon fileName={name} autoAssign width={16} height={16} className="shrink-0 file-icon" aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("truncate", change.status === "D" && "line-through opacity-70")}>{name}</span>
                  {folder && <span className="truncate text-xs text-muted-foreground">{folder}</span>}
                </span>
                <span className={cn("shrink-0 font-mono text-xs font-semibold", kind.className)} aria-label={kind.label}>{change.status === "?" ? "U" : change.status === "U" ? "!" : change.status}</span>
              </DropdownMenuItem>
            )
          })}
          {files > changes.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">{plural(files - changes.length, "more file")} not listed</p>}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Git icon · changed files · clean/dirty/behind · branch, for the line under the session title. */
export function GitStatusIndicator({ sessionKey, running, activity }: { sessionKey: string; running: boolean; activity: number }) {
  const git = useGitStatus(sessionKey, running, activity)
  if (!git) return null

  const dirty = git.files > 0
  const tip = [
    `${git.detached ? "Detached at" : "Branch"} ${git.branch}`,
    dirty ? `${plural(git.files, "changed file")}` : "No local changes",
    git.upstream
      ? [git.behind ? `${plural(git.behind, "commit")} behind ${git.upstream}` : `Up to date with ${git.upstream}`, git.ahead ? `${plural(git.ahead, "commit")} ahead` : ""].filter(Boolean).join(", ")
      : "No remote tracking branch",
    git.fetchFailed ? "Could not fetch the remote; behind count may be out of date" : git.fetchedAt ? `Remote checked ${new Date(git.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "",
  ].filter(Boolean).join("\n")

  return (
    <span className="flex min-w-0 items-center gap-1" title={tip} aria-label={tip.replaceAll("\n", ". ")}>
      <span aria-hidden>·</span>
      <GitBranch className="size-3 shrink-0" />
      <span className={cn("tabular-nums", dirty && "text-amber-600 dark:text-amber-400")}>{git.files}</span>
      {git.behind > 0 ? (
        <span className={cn("flex items-center text-sky-600 dark:text-sky-400", git.fetchFailed && "opacity-60")}>
          <ArrowDown className="size-3" />
          <span className="tabular-nums">{git.behind}</span>
        </span>
      ) : dirty ? (
        <CircleDot className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
      ) : (
        <Check className="size-3 shrink-0 text-green-600 dark:text-green-500" />
      )}
      {git.ahead > 0 && (
        <span className="flex items-center">
          <ArrowUp className="size-3" />
          <span className="tabular-nums">{git.ahead}</span>
        </span>
      )}
      {dirty && git.changes?.length ? <ChangedFiles branch={git.branch} files={git.files} changes={git.changes} tip={tip} /> : <span className="min-w-0 truncate">{git.branch}</span>}
    </span>
  )
}
