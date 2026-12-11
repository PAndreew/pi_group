import { FileIcon } from "@react-symbols/icons/utils"
import { useContext } from "react"
import { useMissingFiles } from "@/lib/missing-files"
import { NavContext } from "@/lib/nav"
import { cn } from "@/lib/utils"

export function FileReferenceLabel({ name }: { name: string }) {
  return <>
    <FileIcon fileName={name} autoAssign width={16} height={16} className="mr-1 inline-block align-text-bottom file-icon" aria-hidden="true" />
    <span>{name}</span>
  </>
}

/** A link that opens a file in the preview. `mention` shows it as the composer shows a picked file: blue, with its icon, and `label` as written. */
export function FileReference({ path, label: text, mention }: { path: string; label?: string; mention?: boolean }) {
  const nav = useContext(NavContext)
  const missing = useMissingFiles(nav ? [path] : []).has(path)
  const label = mention ? text ?? path : <FileReferenceLabel name={path.split("/").pop() ?? path} />
  const mentionProps = mention ? { "data-inline-mention": "file" } : {}
  const style = mention ? "wrap-anywhere text-sky-600 no-underline hover:underline dark:text-sky-400" : "wrap-anywhere underline underline-offset-2"
  if (!nav) return <span {...mentionProps} className={mention ? style : "underline underline-offset-2"}>{label}</span>
  return (
    <a
      {...mentionProps}
      href={`#${new URLSearchParams({ file: path })}`}
      title={missing ? `/${path} was moved or deleted` : `Open /${path}`}
      className={cn(style, missing && "line-through opacity-60")}
      onClick={(e) => { e.preventDefault(); nav.openFile(path) }}
    >{label}</a>
  )
}
