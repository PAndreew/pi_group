import { useLocale } from "@/lib/i18n"
import { Crosshair, Loader2, MessageCircle, Pause, Send, SendHorizontal, X } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { Markdown } from "@/components/markdown"
import { MessageTime } from "@/components/message-time"
import { Button } from "@/components/ui/button"
import { type ElementRef, refLabel } from "@/lib/element-refs"
import { cn } from "@/lib/utils"

/** The agent's answer to the last question asked from the browser. */
export type BrowserAnswer = { id: string; question: string; text?: string; error?: string; running: boolean; at?: number }

/**
 * A round button floating over the browser page that opens a small ask box: the question, the
 * elements picked while it is open, and send. The answer shows in a bubble above it. Both go into
 * the session like any message.
 */
export function BrowserAsk({
  open,
  onOpenChange,
  picks,
  quote,
  onRemoveQuote,
  onRemovePick,
  onSend,
  onStop,
  disabled,
  replies,
  folder,
  className,
  answerClassName,
  leading,
  footer,
  answerActions,
  placeholder,
  composer = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  picks: ElementRef[]
  quote?: string
  onRemoveQuote: () => void
  onRemovePick: (id: string) => void
  /** Resolves once the question is sent; rejects (and keeps the text) when it was not. */
  onSend: (text: string) => Promise<void>
  onStop?: () => void
  disabled?: string
  replies: BrowserAnswer[]
  folder?: string
  /** Where it sits; by default floating over the shared browser's page. */
  className?: string
  answerClassName?: string
  /** Controls in front of the question field. */
  leading?: ReactNode
  /** Session details below the open input. */
  footer?: ReactNode
  /** Extra buttons in the answer's header. */
  answerActions?: ReactNode
  placeholder?: string
  /** Look like the app's own message box (ComposerBox): fully rounded, its colours and icon sizes. The extension uses it. */
  composer?: boolean
}) {
  const { t: tr } = useLocale()
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const [expanded, setExpanded] = useState<string | null>("latest")
  const latest = replies.at(-1)
  const answer = expanded === "latest" ? latest : replies.find((reply) => reply.id === expanded)
  const input = useRef<HTMLTextAreaElement>(null)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Opening with a pick should not cover the browser with the on-screen keyboard.
    if (open && !matchMedia("(pointer: coarse)").matches) input.current?.focus()
  }, [open])
  // Follow the answer as it streams in.
  useEffect(() => {
    const el = body.current
    if (el) el.scrollTop = el.scrollHeight
  }, [answer?.text])

  const stopLabel = tr("composer.pause")
  const send = async () => {
    if (onStop || (!text.trim() && !picks.length && !quote) || disabled || sending) return
    setSending(true)
    try {
      await onSend(text.trim())
      setText("")
      setExpanded("latest")
    } catch {
      // The caller reports the error; the question stays for another try.
    } finally {
      setSending(false)
    }
  }

  return (
    <div className={cn("pointer-events-none absolute inset-x-0 bottom-20 z-10 flex flex-col items-center gap-2 px-3", className)}>
      {answer && (
        <section data-edge aria-label={tr("ui.browser-answer-7c8e07")} className={cn("pointer-events-auto flex max-h-[40vh] min-h-0 w-full max-w-xl flex-col rounded-2xl border bg-background shadow-lg", answerClassName)}>
          <div className="flex items-center gap-2 px-3.5 pt-2 text-xs">
            <span className="font-semibold text-gray-500 dark:text-gray-300">Beezy</span>
            {answer.running && <span className="running-shimmer">{tr("ui.running-7ef25a")}</span>}
            <span className="ml-auto" />
            {answerActions}
            <button type="button" onClick={() => setExpanded(null)} className=" rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={tr("ui.collapse-answer-4e618f")} title={tr("ui.collapse-answer-4e618f")}>
              <X className="size-4" />
            </button>
          </div>
          <div ref={body} className="min-h-0 overflow-y-auto px-3.5 pb-2 text-sm">
            <p className="mb-2 whitespace-pre-wrap break-words text-muted-foreground">{answer.question}</p>
            {answer.text ? <Markdown text={answer.text} base={folder} /> : answer.running ? <Loader2 className="my-1 size-4 animate-spin text-muted-foreground" /> : !answer.error && <p>{tr("ui.no-text-reply-9288b8")}</p>}
            {answer.error && <p className="whitespace-pre-wrap wrap-anywhere text-destructive">{answer.error}</p>}
            {!answer.running && <MessageTime at={answer.at} className="mt-1 block text-right" />}
          </div>
        </section>
      )}
      {replies.length > 0 && (
        <div data-edge aria-label={tr("ui.browser-conversation-history-51085c")} role="group" className="pointer-events-auto flex max-w-full gap-1.5 overflow-x-auto rounded-full bg-background/95 p-1 shadow">
          {replies.map((reply, index) => (
            <Button key={reply.id} type="button" size="icon-sm" variant={answer?.id === reply.id ? "default" : "outline"} className={cn("shrink-0 rounded-full", reply.running && "step-shimmer")} aria-busy={reply.running || undefined} aria-expanded={answer?.id === reply.id} aria-label={`Question ${index + 1}: ${reply.question.slice(0, 100)}`} title={reply.question.slice(0, 100)} onClick={() => setExpanded(answer?.id === reply.id ? null : reply.id)}>
              {index + 1}
            </Button>
          ))}
        </div>
      )}
      {open && quote && <div data-edge className="pointer-events-auto flex w-full max-w-lg items-start gap-2 rounded-lg bg-background p-2 text-sm shadow"><blockquote className="line-clamp-3 min-w-0 flex-1 break-words">{quote}</blockquote><Button type="button" size="icon-sm" variant="ghost" onClick={onRemoveQuote} aria-label={tr("ui.remove-selected-text-5bb410")}><X /></Button></div>}
      {open ? (<>
        <form
          data-edge
          data-composer-box={composer || undefined}
          className={cn("pointer-events-auto w-full max-w-xl", composer ? "rounded-[28px] shadow-[0_2px_8px_rgba(0,0,0,0.12)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)]" : "rounded-2xl border bg-background p-2 shadow-lg")}
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onOpenChange(false)
          }}
        >
          {picks.length > 0 && (
            <div className={cn("flex flex-wrap gap-1", composer ? "px-3 pt-2.5" : "mb-1.5")}>
              {picks.map((ref) => (
                <span key={ref.id} className="flex max-w-full items-center gap-1 rounded-full bg-sky-500/10 py-0.5 pr-1 pl-2 text-xs text-sky-700 dark:text-sky-300">
                  <Crosshair className="size-3 shrink-0" />
                  <span className="truncate">{refLabel(ref)}</span>
                  <button type="button" onClick={() => onRemovePick(ref.id)} className="rounded-full p-0.5 hover:bg-sky-500/20" aria-label={tr("ui.remove-pick-7d041a")}>
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className={cn("flex items-end", composer ? "gap-1 p-1.5" : "gap-1.5")}>
            {leading}
            <textarea
              ref={input}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) {
                  e.preventDefault()
                  void send()
                }
              }}
              rows={1}
              placeholder={placeholder ?? (picks.length ? "Ask about the picked elements" : latest ? "Ask a follow-up…" : "Ask about this page (pick elements with ⌖)")}
              className={cn("flex-1 resize-none bg-transparent text-sm outline-none [field-sizing:content]", composer ? "max-h-48 min-h-8 min-w-0 px-1 py-1 leading-6" : "max-h-32 min-h-9 px-2 py-2")}
              aria-label={tr("ui.ask-about-this-page-fd49bd")}
            />
            <Button type={onStop ? "button" : "submit"} onClick={onStop} size="icon" className={cn("shrink-0 rounded-full", composer ? "composer-send size-8 disabled:opacity-35 [&_svg]:size-[18px]" : "size-9")} disabled={!onStop && (Boolean(disabled) || sending || (!text.trim() && !picks.length && !quote))} title={onStop ? stopLabel : disabled ?? "Send"} aria-label={onStop ? stopLabel : tr("ui.send-9bc257")}>
              {onStop ? <Pause className="pause-shimmer" /> : sending ? <Loader2 className="animate-spin" /> : composer ? <SendHorizontal /> : <Send />}
            </Button>
          </div>
        </form>
        {footer}
      </>) : (
        <Button
          type="button"
          size="icon"
          data-edge
          className={cn("pointer-events-auto size-11 rounded-full shadow-lg", picks.length > 0 && "ring-2 ring-sky-500")}
          onClick={() => onOpenChange(true)}
          aria-label={tr("ui.ask-about-this-page-fd49bd")}
          title={tr("ui.ask-about-this-page-fd49bd")}
        >
          <MessageCircle className="size-5" />
        </Button>
      )}
    </div>
  )
}
