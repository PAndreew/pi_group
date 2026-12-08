// What the extension's chat bar shows of a session: the questions asked from the extension and
// their answers, in the shared browser's BrowserAnswer shape, plus notes the agent pinned on the page.
import type { BrowserAnswer } from "@/components/browser-ask"
import type { AgentMessage, SessionState } from "@/lib/api"
// Relative, with extensions, so node's test runner can load it too.
import { splitBrowserRefs } from "../lib/element-refs.ts"
import { splitProjectMemory } from "../lib/project-memory.ts"

/** Marks prompts sent by the extension (server/src/extension.ts). */
const MARK = "\n\n<browser-extension>\n"

export interface PageNote {
  selector: string
  note: string
}

export type ExtensionReply = BrowserAnswer & { notes: PageNote[]; /** The page it was asked on. */ url?: string }

/** The page a question was asked on, from its picks or its page line. */
export function pageOf(text: string) {
  return /^\d+\. On (\S+?)(?: \(.*\))?:$/m.exec(text)?.[1] ?? /(?:^|\n\n)Asked about the page (\S+?)(?: \(.*\))?\.(?:\n|$)/.exec(text)?.[1]
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p?.type === "text").map((p) => p.text).join("") : ""

/** The question as typed: without project memory, picks, the selected text and the note. */
export function questionOf(text: string) {
  const { body } = splitProjectMemory(text)
  return splitBrowserRefs(body).text.split(/\n\n(?:Selected text on the page:\n|Asked about the page )/, 1)[0].trim()
}

/** An answer without its ```page-notes blocks, and the notes in them. */
export function splitNotes(text: string): { text: string; notes: PageNote[] } {
  const notes: PageNote[] = []
  const rest = text.replace(/```page-notes[^\n]*\n([\s\S]*?)(?:```|$)/g, (_, json: string) => {
    try {
      const parsed: unknown = JSON.parse(json)
      for (const n of Array.isArray(parsed) ? parsed : []) {
        if (typeof n?.selector === "string" && typeof n?.note === "string") notes.push({ selector: n.selector, note: n.note })
      }
    } catch {
      // Still being written, or not JSON: no notes.
    }
    return ""
  })
  return { text: rest.trim(), notes: notes.slice(0, 20) }
}

/** Questions from the extension with what the agent said after each, oldest first. */
export function repliesOf(state: Pick<SessionState, "messages" | "partial" | "running" | "notice">): ExtensionReply[] {
  const messages: AgentMessage[] = state.messages ?? []
  const replies: ExtensionReply[] = []
  messages.forEach((message, index) => {
    if (message.role !== "user") return
    const raw = textOf(message.content)
    if (!raw.includes(MARK)) return
    let text: string | undefined
    let at: number | undefined
    let error: string | undefined
    let next = index + 1
    for (; next < messages.length && messages[next].role !== "user"; next++) {
      const m = messages[next]
      if (m.role !== "assistant") continue
      const said = textOf(m.content).trim()
      if (said) {
        text = said
        at = m.timestamp
      }
      if (m.stopReason === "error" && m.errorMessage) error = String(m.errorMessage)
    }
    const last = next >= messages.length
    const running = last && Boolean(state.running)
    if (running && state.partial?.role === "assistant") {
      const partial = textOf(state.partial.content).trim()
      if (partial) text = partial
    }
    if (last && !running && state.notice?.level === "error") error ??= state.notice.text
    const split = splitNotes(text ?? "")
    replies.push({ id: `${message.timestamp ?? index}`, question: questionOf(raw), text: split.text || undefined, notes: split.notes, url: pageOf(raw), running, error, at })
  })
  return replies
}
