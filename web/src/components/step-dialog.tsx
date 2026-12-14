import { useLocale } from "@/lib/i18n"
import { ChevronLeft, ChevronRight, ChevronUp, Loader2 } from "lucide-react"
import { useEffect, useRef } from "react"
import { CodeBlock, languageFor } from "@/components/code-block"
import { Markdown } from "@/components/markdown"
import { STEP_ICON, STEP_LABEL, StepSquare } from "@/components/step-strip"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { imageBlockSrc, isImageBlock } from "@/lib/image-blocks"
import { messageText, type Step } from "@/lib/steps"

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</div>
      {children}
    </div>
  )
}

function ResultImages({ step }: { step: Step }) {
  const images = (Array.isArray(step.result?.content) ? step.result!.content : []).filter(isImageBlock)
  if (images.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2">
      {images.map((img, i) => (
        <a key={i} href={imageBlockSrc(img)} target="_blank" rel="noreferrer noopener">
          <img src={imageBlockSrc(img, "m")} alt="" loading="lazy" decoding="async" className="max-h-80 rounded border" />
        </a>
      ))}
    </div>
  )
}

function output(step: Step) {
  if (step.result) return messageText(step.result.content)
  return step.liveOutput ?? ""
}

function Diff({ oldText, newText }: { oldText?: string; newText?: string }) {
  return (
    <div className="overflow-hidden rounded-md border font-mono text-xs">
      {oldText !== undefined && (
        <pre className="scrollbar-thin overflow-x-auto bg-red-500/10 p-2 whitespace-pre text-red-700 dark:text-red-300">
          {oldText
            .split("\n")
            .map((l) => `- ${l}`)
            .join("\n")}
        </pre>
      )}
      {newText !== undefined && (
        <pre className="scrollbar-thin overflow-x-auto bg-green-500/10 p-2 whitespace-pre text-green-700 dark:text-green-300">
          {newText
            .split("\n")
            .map((l) => `+ ${l}`)
            .join("\n")}
        </pre>
      )}
    </div>
  )
}

function StepBody({ step }: { step: Step }) {
  const { t: tr } = useLocale()
  const args = step.toolCall?.arguments ?? {}
  const path: string | undefined = args.path ?? args.file_path ?? args.filePath
  const out = output(step)
  const isError = step.status === "error"
  const outBlock = (title = "Output") =>
    step.status === "running" && !out ? (
      <Section title={title}>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> {tr("ui.running-c85296")}
        </div>
      </Section>
    ) : (
      <Section title={isError ? "Error" : title}>
        <CodeBlock copy code={out || "(empty)"} wrap className={isError ? "text-destructive" : undefined} />
      </Section>
    )

  switch (step.kind) {
    case "thinking":
      return <div className="text-sm whitespace-pre-wrap text-muted-foreground italic">{step.text || "…"}</div>
    case "text":
    case "summary":
      return <Markdown text={step.text ?? ""} />
    case "error":
      return <div className="min-w-0 text-sm whitespace-pre-wrap wrap-anywhere text-destructive">{step.text}</div>
    case "bash":
      return (
        <div className="space-y-4">
          <Section title={tr("ui.command-890189")}>
            <CodeBlock copy code={String(args.command ?? step.toolCall?.partialArgs ?? "")} language="bash" wrap />
          </Section>
          {args.timeout && <div className="text-xs text-muted-foreground">{tr("ui.timeout-8008ae")} {args.timeout}s</div>}
          {outBlock()}
        </div>
      )
    case "read":
      return (
        <div className="space-y-4">
          <Section title={tr("ui.file-2c3caf")}>
            <code className="text-sm break-all">{path}</code>
            {(args.offset || args.limit) && (
              <div className="text-xs text-muted-foreground">
                {tr("ui.lines-8525aa")} {args.offset ?? 1}
                {args.limit ? `–${(args.offset ?? 1) + args.limit - 1}` : "+"}
              </div>
            )}
          </Section>
          <ResultImages step={step} />
          {step.result && !isError ? (
            <Section title={tr("ui.content-4f9be0")}>
              <CodeBlock copy code={out} language={path ? languageFor(path) : undefined} />
            </Section>
          ) : (
            outBlock()
          )}
        </div>
      )
    case "edit": {
      const edits: { oldText?: string; newText?: string }[] = Array.isArray(args.edits) ? args.edits : [{ oldText: args.oldText ?? args.old_string, newText: args.newText ?? args.new_string }]
      return (
        <div className="space-y-4">
          <Section title={tr("ui.file-2c3caf")}>
            <code className="text-sm break-all">{path}</code>
          </Section>
          <Section title={edits.length > 1 ? `${edits.length} changes` : "Change"}>
            <div className="space-y-2">
              {edits.map((e, i) => (
                <Diff key={i} oldText={e.oldText} newText={e.newText} />
              ))}
            </div>
          </Section>
          {(step.result || step.status === "running") && outBlock("Result")}
        </div>
      )
    }
    case "write":
      return (
        <div className="space-y-4">
          <Section title={tr("ui.file-2c3caf")}>
            <code className="text-sm break-all">{path}</code>
          </Section>
          <Section title={tr("ui.content-4f9be0")}>
            <CodeBlock copy code={String(args.content ?? step.toolCall?.partialArgs ?? "")} language={path ? languageFor(path) : undefined} />
          </Section>
          {(step.result || step.status === "running") && outBlock("Result")}
        </div>
      )
    default:
      return (
        <div className="space-y-4">
          <Section title={`Arguments · ${step.toolCall?.name ?? step.result?.toolName ?? "tool"}`}>
            <CodeBlock copy code={step.toolCall?.partialArgs && !Object.keys(args).length ? step.toolCall.partialArgs : JSON.stringify(args, null, 2)} language="json" wrap />
          </Section>
          <ResultImages step={step} />
          {outBlock("Result")}
        </div>
      )
  }
}

/** One step expanded below the grid, with prev/next. */
function StepDetail({ step, index, count, onIndex }: { step: Step; index: number; count: number; onIndex: (index: number | null) => void }) {
  const { t: tr } = useLocale()
  const Icon = STEP_ICON[step.kind]
  const usage = step.message?.usage
  const subtitle = step.kind === "thinking" || step.kind === "text" ? (step.message?.model ? `${step.message.provider}/${step.message.model}` : "") : step.title
  return (
    <div className="rounded-lg border">
      <div className="flex items-center gap-1.5 border-b px-3 py-2">
        <Icon className="size-4 shrink-0" />
        <span className="shrink-0 text-sm font-medium">
          {step.index}. {step.kind === "tool" ? (step.toolCall?.name ?? "Tool") : STEP_LABEL[step.kind]}
        </span>
        {step.status === "running" && <Badge variant="secondary">{tr("ui.running-3c49d9")}</Badge>}
        {step.status === "error" && <Badge variant="destructive">{tr("ui.error-11f957")}</Badge>}
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{subtitle}</span>
        <Button variant="ghost" size="icon-sm" disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label={tr("ui.previous-step-da5705")}>
          <ChevronLeft />
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={index === count - 1} onClick={() => onIndex(index + 1)} aria-label={tr("ui.next-step-5500ee")}>
          <ChevronRight />
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={() => onIndex(null)} aria-label={tr("ui.collapse-step-55c244")}>
          <ChevronUp />
        </Button>
      </div>
      <div className="p-3">
        <StepBody step={step} />
      </div>
      {(usage?.totalTokens || step.timestamp) && (
        <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">
          {[usage?.totalTokens ? `${usage.totalTokens.toLocaleString()} tok` : "", step.timestamp ? new Date(step.timestamp).toLocaleTimeString() : ""].filter(Boolean).join(" · ")}
        </div>
      )}
    </div>
  )
}

/** All steps of a run as a grid; tapping one expands its details inside the modal. */
export function StepsDialog({ steps, open, index, onIndex, onClose }: { steps: Step[]; open: boolean; index: number | null; onIndex: (index: number | null) => void; onClose: () => void }) {
  const { t: tr } = useLocale()
  const detail = useRef<HTMLDivElement>(null)
  const step = index === null ? undefined : steps[index]

  useEffect(() => {
    if (!open || index === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1)
      if (e.key === "ArrowRight" && index < steps.length - 1) onIndex(index + 1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, index, steps.length, onIndex])

  useEffect(() => {
    if (open && index !== null) detail.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [open, index])

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-3 p-4 sm:max-w-3xl sm:p-5">
        <DialogHeader>
          <DialogTitle className="text-base">{tr("ui.steps-cdde4f")}</DialogTitle>
          <DialogDescription>
            {tr(steps.length === 1 ? "steps.descriptionOne" : "steps.descriptionMany", { count: steps.length })}
          </DialogDescription>
        </DialogHeader>
        <div className="scrollbar-thin -mx-1 min-h-0 flex-1 space-y-3 overflow-y-auto px-1 pb-1">
          <div className="flex flex-wrap gap-1.5 p-0.5">
            {steps.map((s, i) => (
              <StepSquare key={s.key} step={s} selected={i === index} onClick={() => onIndex(i === index ? null : i)} />
            ))}
          </div>
          {step && index !== null && (
            <div ref={detail}>
              <StepDetail step={step} index={index} count={steps.length} onIndex={onIndex} />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
