import { useState } from "react"
import { cn } from "@/lib/utils"

export type BeeState = "idle" | "running" | "still"

/** Idle look-around cycle and running cycle (s); index.css has the keyframes. */
const CYCLE = { idle: 11, running: 7, still: 0 }

/**
 * The beezy bee (public/beezy-logo.svg) inline, so it can move (styles in index.css, `.bee`).
 * idle: blinks and now and then looks around (face and stripes slide left and back).
 * running: now and then spins, and its eyes turn into quickly flipping 0s and 1s.
 * Each bee starts at a random point of its cycle so a list of them does not move in step.
 */
export function BeezyLogo({ state = "idle", className, title = "Beezy" }: { state?: BeeState; className?: string; title?: string }) {
  const [offset] = useState(() => Math.random())
  const delay = CYCLE[state] ? `${-(offset * CYCLE[state]).toFixed(2)}s` : undefined
  return (
    <svg viewBox="-222 -222 444 444" className={cn("bee size-16", state !== "still" && `bee-${state}`, className)} style={delay ? ({ "--bee-delay": delay } as React.CSSProperties) : undefined} role="img" aria-label={title}>
      <title>{title}</title>
      <g className="bee-body">
        <circle r="220" fill="#000" />
        <circle className="bee-l1" cx="18" r="200" fill="#ffff44" />
        <circle className="bee-l2" cx="43" cy="1" r="176" fill="#000" />
        <circle className="bee-l3" cx="65" r="150" fill="#ffff44" />
        <g className="bee-face">
          <path className="bee-eyes" fill="#000" d="M44,-80H64V-63H92V17H44Z M115,-80H135V-60H162V17H115Z" />
          {state === "running" && (
            <g className="bee-bits" aria-hidden="true">
              <text className="bee-bit-a" x="68" y="18" textAnchor="middle">0</text>
              <text className="bee-bit-b" x="68" y="18" textAnchor="middle">1</text>
              <text className="bee-bit-c" x="139" y="18" textAnchor="middle">1</text>
              <text className="bee-bit-d" x="139" y="18" textAnchor="middle">0</text>
            </g>
          )}
          <path fill="#000" d="M90,42H115V54A12.5,12.5 0 0 1 90,54Z" />
        </g>
      </g>
    </svg>
  )
}
