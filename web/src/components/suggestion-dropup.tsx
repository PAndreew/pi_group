import { Presence } from "@radix-ui/react-presence"
import { useLayoutEffect, useRef, type ComponentProps } from "react"
import { cn } from "@/lib/utils"

/** Keep the last results visible but inert until the exit fade completes. */
export function SuggestionDropup({ children, className, ...props }: ComponentProps<"div">) {
  const open = Boolean(children)
  const lastResults = useRef(children)
  useLayoutEffect(() => {
    if (children) lastResults.current = children
  }, [children])

  return (
    <Presence present={open}>
      <div {...props} data-suggestions data-state={open ? "open" : "closed"} inert={!open} className={cn("absolute bottom-full left-0 z-20 mb-1 flex max-h-64 w-full max-w-sm flex-col rounded-md border bg-[var(--composer-background)] text-[var(--composer-foreground)] shadow-md", className)}>
        {open ? children : lastResults.current}
      </div>
    </Presence>
  )
}
