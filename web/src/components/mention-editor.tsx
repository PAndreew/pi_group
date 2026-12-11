import { useLayoutEffect, useRef } from "react"
import { Schema } from "prosemirror-model"
import { EditorState, TextSelection } from "prosemirror-state"
import { Decoration, DecorationSet, EditorView } from "prosemirror-view"
import { history, redo, undo } from "prosemirror-history"
import { keymap } from "prosemirror-keymap"
import "prosemirror-view/style/prosemirror.css"

const schema = new Schema({ nodes: { doc: { content: "text*", code: true }, text: {} } })
const plugins = [history(), keymap({ "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo })]
export type MentionKind = "machine" | "folder" | "file" | "person" | "agent"
export type InlineMention = { text: string; kind: MentionKind }

function mentionDecorations(state: EditorState, mentions: readonly InlineMention[]) {
  const value = state.doc.textContent
  if (!mentions.length || !value) return DecorationSet.empty
  // Find only whole tokens; e.g. picking #build does not decorate #builder.
  const byLength = [...mentions].sort((a, b) => b.text.length - a.text.length)
  const marks: Decoration[] = []
  for (let from = 0; from < value.length; from++) {
    if (from && !/[ \t\r\n]/.test(value[from - 1])) continue
    const mention = byLength.find(({ text }) => {
      const end = from + text.length
      return value.startsWith(text, from) && (end === value.length || /[ \t\r\n]/.test(value[end]))
    })
    if (!mention) continue
    const to = from + mention.text.length
    marks.push(Decoration.inline(from, to, { "data-inline-mention": mention.kind, class: "text-sky-600 dark:text-sky-400" }))
    from = to - 1
  }
  return DecorationSet.create(state.doc, marks)
}

export function setMentionSelection(view: EditorView, from: number, to = from) {
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)))
}

type EditorProps = {
  value: string
  mentions: readonly InlineMention[]
  label: string
  placeholder: string
  editor: React.RefObject<EditorView | null>
  onChange: (value: string, caret: number) => void
  onSelect: (value: string, caret: number) => void
  onBlur: () => void
  onKeyDown: (event: KeyboardEvent, view: EditorView) => boolean
}

/** A plain-text document with purely visual inline decorations; copy, paste and submission remain text. */
export function MentionEditor(props: EditorProps) {
  const mount = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const editor = props.editor
  useLayoutEffect(() => { latest.current = props })

  useLayoutEffect(() => {
    if (!mount.current) return
    const value = latest.current.value
    const view = new EditorView(mount.current, {
      state: EditorState.create({ doc: schema.node("doc", null, value ? schema.text(value) : undefined), plugins }),
      attributes: (state) => ({
        "data-mention-editor": "",
        class: "relative max-h-48 min-h-10 overflow-y-auto py-2 leading-6 outline-none [overflow-wrap:anywhere] lg:min-h-8 lg:py-1",
        "data-placeholder": latest.current.placeholder,
        "data-empty": String(state.doc.childCount === 0),
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": latest.current.label,
        "aria-placeholder": latest.current.placeholder,
        spellcheck: "false",
        autocapitalize: "off",
      }),
      decorations: (state) => mentionDecorations(state, latest.current.mentions),
      handleDOMEvents: {
        blur: () => { latest.current.onBlur(); return false },
        beforeinput: (view, event) => {
          if (event.defaultPrevented || event.isComposing || view.composing || !event.cancelable || !["insertParagraph", "insertLineBreak"].includes(event.inputType)) return false
          event.preventDefault()
          view.dispatch(view.state.tr.insertText("\n").scrollIntoView())
          return true
        },
      },
      handleKeyDown: (view, event) => {
        if (event.isComposing || view.composing) return false
        if (latest.current.onKeyDown(event, view)) return true
        if (event.key !== "Enter") return false
        view.dispatch(view.state.tr.insertText("\n").scrollIntoView())
        return true
      },
      dispatchTransaction(tr) {
        const state = view.state.apply(tr)
        view.updateState(state)
        const caret = state.selection.from
        if (tr.docChanged) latest.current.onChange(state.doc.textContent, caret)
        else if (tr.selectionSet && view.hasFocus()) {
          if (state.selection.empty) latest.current.onSelect(state.doc.textContent, caret)
          else latest.current.onBlur()
        }
      },
    })
    editor.current = view
    return () => { editor.current = null; view.destroy() }
  }, [editor])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const { state } = view
    if (state.doc.textContent === props.value) {
      view.updateState(state) // Pick metadata or hint can change with no document change.
      return
    }
    const next = schema.node("doc", null, props.value ? schema.text(props.value) : undefined)
    if (!props.value) {
      view.updateState(EditorState.create({ doc: next, plugins }))
      return
    }
    view.updateState(state.apply(state.tr.insertText(props.value, 0, state.doc.content.size)))
  }, [editor, props.value, props.mentions, props.placeholder, props.label])

  return <div ref={mount} className="min-w-0 flex-1 px-1 text-base md:text-sm" />
}
