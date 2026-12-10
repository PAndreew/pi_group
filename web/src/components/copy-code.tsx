import { useLocale } from "@/lib/i18n"
import { Check, Copy } from "lucide-react"
import { createContext, useState, type ComponentProps } from "react"
import { toast } from "sonner"
import { copyText } from "@/lib/clipboard"
import { cn } from "@/lib/utils"

function useCopy() {
  const [copied, setCopied] = useState(false)
  const copy = (text: string) =>
    void copyText(text).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      },
      (error) => toast.error((error as Error).message),
    )
  return { copied, copy }
}

/** True inside a fenced block, whose `code` is not an inline value. */
export const InPre = createContext(false)

/**
 * Inline code with a copy button, for the passwords, tokens and commands the agent puts in
 * backticks. The button shows on hover with a mouse; on touch screens it always shows and a tap
 * on the value copies too.
 */
export function CopyCode({ children, ...props }: ComponentProps<"code">) {
  const { t: tr } = useLocale()
  const { copied, copy } = useCopy()
  const text = (node: HTMLElement) => node.closest("[data-copy-code]")?.querySelector("code")?.textContent ?? ""
  return (
    <span data-copy-code className="group/copy inline">
      <code {...props} onClick={(e) => matchMedia("(hover: none)").matches && copy(text(e.currentTarget))}>{children}</code>
      <button
        type="button"
        aria-label={tr("ui.copy-af74f7")}
        title={tr("ui.copy-af74f7")}
        className="ml-0.5 inline-flex cursor-pointer rounded p-0.5 align-[-0.2em] text-gray-400 hover:text-gray-600 focus-visible:opacity-100 focus-visible:outline-2 dark:text-gray-500 dark:hover:text-gray-300 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/copy:opacity-100"
        onClick={(e) => copy(text(e.currentTarget))}
      >
        {copied ? <Check aria-hidden="true" className="size-3 text-green-600" /> : <Copy aria-hidden="true" className="size-3" />}
      </button>
    </span>
  )
}

/**
 * The copy button in the top right corner of a code block. Put it in a `relative group/block`
 * wrapper around the `pre`, so it stays in the corner while the code scrolls sideways. Shows on
 * hover with a mouse, always on touch screens.
 */
export function CopyBlockButton({ text, className }: { text: () => string; className?: string }) {
  const { t: tr } = useLocale()
  const { copied, copy } = useCopy()
  return (
    <button
      type="button"
      aria-label={tr("ui.copy-af74f7")}
      title={tr("ui.copy-af74f7")}
      className={cn(
        "absolute top-1.5 right-1.5 inline-flex cursor-pointer rounded-md border border-border/60 bg-background/80 p-1 text-muted-foreground shadow-xs backdrop-blur-sm hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/block:opacity-100",
        className,
      )}
      onClick={() => copy(text())}
    >
      {copied ? <Check aria-hidden="true" className="size-3.5 text-green-600" /> : <Copy aria-hidden="true" className="size-3.5" />}
    </button>
  )
}
