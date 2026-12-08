/** One element picked in a session's shared browser. */
export interface PickedElement {
  selector: string
  tag: string
  role?: string
  text: string
  html: string
  box: { x: number; y: number; width: number; height: number }
  component?: string
  source?: string
}

/** A pick: one element, or the outermost elements inside a dragged rectangle, with a screenshot of the area. */
export interface ElementRef {
  id: string
  url: string
  title: string
  elements: PickedElement[]
  /** PNG, base64. */
  image?: string
}

const HEADER = "Referenced page elements (picked in the shared browser):"
/** Picks sent from the browser extension (server/src/extension.ts), in the same format. */
const HEADERS = [HEADER, "Referenced page elements (picked in the user's own browser):"]

export function refLabel(ref: ElementRef) {
  const first = ref.elements[0]
  const name = first.text ? `"${first.text.slice(0, 30)}${first.text.length > 30 ? "…" : ""}"` : first.selector
  return ref.elements.length > 1 ? `${ref.elements.length} elements` : `${first.tag} ${name}`
}

/** The screenshot as a file for the message's attachments, so the model sees it. */
export function refImageFile(ref: ElementRef, index: number): File | undefined {
  if (!ref.image) return undefined
  const bytes = Uint8Array.from(atob(ref.image), (c) => c.charCodeAt(0))
  return new File([bytes], `picked-${Date.now()}-${index + 1}.png`, { type: "image/png" })
}

/** The picks as text for the prompt; `images[i]` is the name of pick i's screenshot among the attachments. */
export function refsPrompt(refs: ElementRef[], images: (string | undefined)[]) {
  const lines = [HEADER]
  refs.forEach((ref, i) => {
    lines.push(`${i + 1}. On ${ref.url}${ref.title ? ` (${ref.title})` : ""}${images[i] ? `, screenshot ${images[i]}` : ""}:`)
    for (const el of ref.elements) {
      const origin = [el.component && `component ${el.component}`, el.source && `source ${el.source}`].filter(Boolean).join(", ")
      lines.push(`   - \`${el.selector}\`${el.text ? ` "${el.text.slice(0, 120)}"` : ""}${origin ? ` (${origin})` : ""} at ${el.box.x},${el.box.y} ${el.box.width}×${el.box.height}`)
      lines.push(`     \`${el.html.replace(/\s+/g, " ").slice(0, ref.elements.length > 1 ? 300 : 1200)}\``)
    }
  })
  return lines.join("\n")
}

interface DisplayPick {
  screenshot?: string
  elements: { selector: string; text?: string; origin?: string; bounds: string }[]
}

export interface ReferencePage {
  url: string
  title?: string
  picks: DisplayPick[]
}

/** Read the persisted prompt format (including older messages) without changing what the agent sees. */
export function splitBrowserRefs(text: string): { text: string; pages: ReferencePage[] } {
  const unchanged = { text, pages: [] }
  if (!HEADERS.some((header) => text.includes(header))) return unchanged
  const paragraphs = text.split(/\r?\n\r?\n/)
  const index = paragraphs.findLastIndex((part) => HEADERS.includes(part.split(/\r?\n/, 1)[0]))
  if (index < 0) return unchanged

  const pages = new Map<string, ReferencePage>()
  let pick: DisplayPick | undefined
  let number = 0
  for (const line of paragraphs[index].split(/\r?\n/).slice(1)) {
    const shot = /, screenshot (picked-\d+-\d+(?: \(\d+\))?\.png):$/.exec(line)
    const page = /^(\d+)\. On (\S+)(?: \((.*)\))?:$/.exec(shot ? `${line.slice(0, shot.index)}:` : line)
    if (page) {
      if (Number(page[1]) !== ++number || (pick && !pick.elements.length)) return unchanged
      const [, , url, title] = page
      const group = pages.get(url) ?? { url, title, picks: [] }
      pages.set(url, group)
      pick = { screenshot: shot?.[1], elements: [] }
      group.picks.push(pick)
      continue
    }
    if (!pick) return unchanged
    // The original HTML can contain backticks; it is never rendered in the card.
    if (pick.elements.length && line.startsWith("     `")) continue
    const element = /^   - `(.*?)`(?: "(.*)")?(?: \((.*)\))? at (-?\d+,-?\d+ \d+×\d+)$/.exec(line)
    if (!element) return unchanged
    const [, selector, label, origin, bounds] = element
    pick.elements.push({ selector, text: label, origin, bounds })
  }
  if (!pick?.elements.length) return unchanged
  paragraphs.splice(index, 1)
  return { text: paragraphs.join("\n\n"), pages: [...pages.values()] }
}
