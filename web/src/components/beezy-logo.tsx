import { useState } from "react"
import { cn } from "@/lib/utils"

export type BeeState = "idle" | "running" | "still"

/** Idle look-around cycle and running cycle (s); index.css has the keyframes. */
const CYCLE = { idle: 11, running: 7, still: 0 }

// Block digits drawn at the same size, with a transparent cutout in the zero.
const ONE = "M14 0H29V57H43V73H0V57H14V27H0V11H14Z"
const ZERO = "M0 0H43V73H0Z M15 16H28V57H15Z"

/**
 * The beezy bee (public/beezy-logo.svg) inline, so it can move (styles in index.css, `.bee`).
 * idle: blinks and now and then looks around (face and stripes slide left and back).
 * running: alternates between swapping its colors and flipping its eyes from 10 to 01.
 * Each bee starts at a random point of its cycle so a list of them does not move in step.
 */
export function BeezyLogo({ state = "idle", className, title = "Beezy" }: { state?: BeeState; className?: string; title?: string }) {
  const [offset] = useState(() => Math.random())
  const delay = CYCLE[state] ? `${-(offset * CYCLE[state]).toFixed(2)}s` : undefined
  return (
    <svg viewBox="-222 -222 444 444" className={cn("bee size-16", state !== "still" && `bee-${state}`, className)} style={delay ? ({ "--bee-delay": delay } as React.CSSProperties) : undefined} role="img" aria-label={title}>
      <title>{title}</title>
      <circle r="220" />
      <circle className="bee-l1" cx="18" r="200" />
      <circle className="bee-l2" cx="43" cy="1" r="176" />
      <circle className="bee-l3" cx="65" r="150" />
      <g className="bee-face">
        <g className="bee-expression">
          <path className="bee-eyes" d="M44,-80H64V-63H92V17H44Z M115,-80H135V-60H162V17H115Z" />
          <path d="M90,42H115V54A12.5,12.5 0 0 1 90,54Z" />
        </g>
        {state === "running" && (
          <g className="bee-bits" fillRule="evenodd" aria-hidden="true">
            <g className="bee-bit-pair">
              <path d={ONE} transform="translate(47 -74)" />
              <path d={ZERO} transform="translate(113 -74)" />
            </g>
            <g className="bee-bit-pair bee-bit-pair-reversed">
              <path d={ZERO} transform="translate(47 -74)" />
              <path d={ONE} transform="translate(113 -74)" />
            </g>
            <path d="M96 18H114V27A9 9 0 0 1 96 27Z" />
          </g>
        )}
      </g>
    </svg>
  )
}
