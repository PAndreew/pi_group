import { Popover } from "radix-ui"
import { useMemo } from "react"
import type { AgentMessage, ModelInfo } from "@/lib/api"
import { lastContextTokens } from "@/lib/context-window"
import { useLocale } from "@/lib/i18n"
import { cn } from "@/lib/utils"

export function ContextWindowIndicator({ messages, model, capacity, inline }: { messages: AgentMessage[]; model: ModelInfo; capacity: number; inline?: boolean }) {
  const { language, t } = useLocale()
  const used = useMemo(() => lastContextTokens(messages, model), [messages, model])
  const remaining = used === undefined ? undefined : Math.max(0, capacity - used)
  const fraction = remaining === undefined ? undefined : remaining / capacity
  const title = t("composer.contextWindow")
  const summary = fraction === undefined ? t("composer.contextUnavailable") : t("composer.contextRemaining", {
    percent: fraction.toLocaleString(language, { style: "percent", maximumFractionDigits: 1 }),
  })
  const label = `${title}: ${summary}`
  // What is left (the filled arc) is green; what is full (the track left behind) is red.
  const tone = fraction === undefined ? "text-muted-foreground" : fraction === 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"
  const track = fraction === undefined ? "text-muted-foreground" : "text-destructive"
  const triggerClass = cn("grid size-7 shrink-0 place-items-center rounded-full hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring", tone)
  const ring = <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" strokeWidth="1.8">
    <circle cx="8" cy="8" r="6" className={track} stroke="currentColor" opacity={fraction === undefined ? 0.6 : 0.9} strokeDasharray={fraction === undefined ? "2 2" : undefined} />
    {fraction !== undefined && fraction > 0 && <circle cx="8" cy="8" r="6" stroke="currentColor" pathLength="100" strokeDasharray={`${fraction * 100} 100`} transform="rotate(-90 8 8)" />}
  </svg>
  const info = <>
    <div className="font-medium">{title}</div>
    <div>{summary}</div>
    {remaining !== undefined && <div className="text-muted-foreground">{t("composer.contextTokens", {
      remaining: remaining.toLocaleString(language), capacity: capacity.toLocaleString(language),
    })}</div>}
  </>
  // In the extension the iframe grows with the bar; a floating portal could be clipped.
  if (inline) return <details>
    <summary aria-label={label} title={label} className={cn(triggerClass, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>{ring}</summary>
    <div className="max-w-40 pb-1 [overflow-wrap:anywhere]">{info}</div>
  </details>
  return <Popover.Root>
    <Popover.Trigger asChild>
      <button type="button" aria-label={label} title={label} className={triggerClass}>{ring}</button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label={title} side="top" align="end" sideOffset={6} collisionPadding={8} className="z-[100] max-w-[min(16rem,calc(100vw-1rem))] rounded-xl border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
        {info}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
