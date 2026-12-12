import { useEffect, useRef, useState } from "react"
import { useMediaQuery } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

export type BeeState = "idle" | "running" | "still"

/** Idle look-around cycle and running cycle (s); index.css has the keyframes. */
const CYCLE = { idle: 11, running: 7, still: 0 }

// Block digits are 97 units tall, matching the original eyes. The zero has an open center.
const ONE = "M14 0H29V76H43V97H0V76H14V36H0V15H14Z"
const ZERO = "M0 0H43V97H0Z M15 21H28V76H15Z"

function BinaryFace() {
  const left = useRef<SVGPathElement>(null)
  const right = useRef<SVGPathElement>(null)
  const animate = useMediaQuery("(prefers-reduced-motion: no-preference)")
  useEffect(() => {
    if (!animate) return
    const shuffle = () => {
      if (document.hidden) return
      left.current?.setAttribute("d", Math.random() < 0.5 ? ZERO : ONE)
      right.current?.setAttribute("d", Math.random() < 0.5 ? ZERO : ONE)
    }
    shuffle()
    const timer = window.setInterval(shuffle, 90)
    return () => window.clearInterval(timer)
  }, [animate])

  return (
    <g className="bee-bits" fillRule="evenodd" aria-hidden="true">
      <path ref={left} d={ONE} transform="translate(47 -80)" />
      <path ref={right} d={ZERO} transform="translate(113 -80)" />
      <path d="M96 40H114V49A9 9 0 0 1 96 49Z" />
    </g>
  )
}

/**
 * The beezy bee (public/beezy-logo.svg) inline, so it can move (styles in index.css, `.bee`).
 * idle: blinks and now and then looks around (face and stripes slide left and back).
 * running: alternates between a color wave and independently flickering binary eyes.
 * Each bee starts at a random point of its cycle so a list of them does not move in step.
 */
export function BeezyLogo({ state = "idle", className, title = "Beezy" }: { state?: BeeState; className?: string; title?: string }) {
  const [offset] = useState(() => Math.random())
  const delay = CYCLE[state] ? `${-(offset * CYCLE[state]).toFixed(2)}s` : undefined
  return (
    <svg viewBox="-222 -222 444 444" className={cn("bee size-16", state !== "still" && `bee-${state}`, className)} style={delay ? ({ "--bee-delay": delay } as React.CSSProperties) : undefined} role="img" aria-label={title}>
      <title>{title}</title>
      <circle className="bee-l0" r="220" />
      <circle className="bee-l1" cx="18" r="200" />
      <circle className="bee-l2" cx="43" cy="1" r="176" />
      <circle className="bee-l3" cx="65" r="150" />
      <g className="bee-face">
        <g className="bee-expression">
          <path className="bee-eyes" d="M44,-80H64V-63H92V17H44Z M115,-80H135V-60H162V17H115Z" />
          <path d="M90,42H115V54A12.5,12.5 0 0 1 90,54Z" />
        </g>
        {state === "running" && <BinaryFace />}
      </g>
    </svg>
  )
}
