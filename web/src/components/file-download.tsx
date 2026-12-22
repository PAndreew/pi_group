import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { api } from "@/lib/api"
import { useLocale } from "@/lib/i18n"

interface FileDownloadProps {
  path: string
  children: ReactNode
  className?: string
  "aria-label"?: string
  title?: string
}

type SaveState = { kind: "loading" | "error" | "unsupported" } | { kind: "ready"; file: File; sharing?: boolean }

export function FileDownload({ path, ...props }: FileDownloadProps) {
  const href = api.downloadUrl(path)
  const name = path.split("/").pop() || path
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia("(display-mode: standalone)").matches
  const supportsShare = typeof navigator.share === "function" && typeof navigator.canShare === "function"
  if (ios && (standalone || supportsShare)) {
    return <IosFileDownload key={href} href={href} name={name} standalone={standalone} supportsShare={supportsShare} {...props} />
  }
  return <a href={href} download={name} {...props} />
}

function IosFileDownload({ href, name, standalone, supportsShare, ...props }: Omit<FileDownloadProps, "path"> & {
  href: string; name: string; standalone: boolean; supportsShare: boolean
}) {
  const { t } = useLocale()
  const [state, setState] = useState<SaveState | null>(null)
  const work = useRef<AbortController | null>(null)
  useEffect(() => () => work.current?.abort(), [])

  function close() {
    work.current?.abort()
    work.current = null
    setState(null)
  }

  async function prepare() {
    if (!supportsShare) return setState({ kind: "unsupported" })
    const controller = new AbortController()
    work.current = controller
    setState({ kind: "loading" })
    try {
      const response = await fetch(href, { credentials: "same-origin", signal: controller.signal, redirect: "error" })
      if (!response.ok) throw new Error(response.statusText)
      const blob = await response.blob()
      if (controller.signal.aborted) return
      const file = new File([blob], name, { type: blob.type.split(";")[0] })
      setState(navigator.canShare({ files: [file] }) ? { kind: "ready", file } : { kind: "unsupported" })
    } catch {
      if (!controller.signal.aborted) setState({ kind: "error" })
    }
  }

  async function share(file: File) {
    const signal = work.current?.signal
    setState({ kind: "ready", file, sharing: true })
    try {
      // A fresh tap is required: WebKit can expire the activation while the file is fetching.
      await navigator.share({ files: [file] })
      if (!signal?.aborted) close()
    } catch (error) {
      if (signal?.aborted) return
      if (error instanceof DOMException && error.name === "AbortError") setState({ kind: "ready", file })
      else setState({ kind: "error" })
    }
  }

  const failed = state?.kind === "error" || state?.kind === "unsupported"
  return (
    <Dialog open={state !== null} onOpenChange={open => open ? void prepare() : close()}>
      <DialogTrigger asChild><button type="button" {...props} /></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("download.saveFile")}</DialogTitle>
          <DialogDescription className="break-all">{name}</DialogDescription>
        </DialogHeader>
        <p aria-live="polite" className="text-sm">
          {state?.kind === "loading" && t("download.preparing")}
          {state?.kind === "ready" && t("download.chooseSaveToFiles")}
          {failed && t("download.shareUnavailable")}
          {failed && standalone && ` ${t("download.trySafari")}`}
        </p>
        <DialogFooter>
          {state?.kind === "ready" && <Button disabled={state.sharing} onClick={() => void share(state.file)}>{t("download.openShareSheet")}</Button>}
          {failed && !standalone && <Button asChild><a href={href} download={name} onClick={close}>{t("ui.download-a479c9")}</a></Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
