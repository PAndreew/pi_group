import { Folder, Monitor, Trash2 } from "lucide-react"

export function ComposerReference({ kind, name, onRemove }: { kind: "folder" | "machine"; name: string; onRemove: () => void }) {
  const Icon = kind === "folder" ? Folder : Monitor
  const label = `Remove ${kind} ${name}`
  return (
    <button type="button" aria-label={label} title={label} className="inline-flex min-w-0 max-w-full items-center gap-1 leading-6 text-sky-600 underline-offset-2 hover:underline dark:text-sky-400" onPointerDown={(e) => e.preventDefault()} onClick={onRemove}>
      <Icon aria-hidden="true" className="size-[1em] shrink-0" />
      <span className="truncate">{name}</span>
      <Trash2 aria-hidden="true" className="size-[0.85em] shrink-0" />
    </button>
  )
}
