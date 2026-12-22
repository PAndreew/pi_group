import { FileIcon } from "@react-symbols/icons/utils"
import GithubSlugger from "github-slugger"
import type { Element, ElementContent, Root } from "hast"
import { memo, useContext, useEffect, useMemo, useRef, useState, type ComponentProps } from "react"
import ReactMarkdown from "react-markdown"
import rehypeHighlight from "rehype-highlight"
import rehypeKatex from "rehype-katex"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math-extended"
import "katex/dist/katex.min.css"
import { CopyBlockButton, CopyCode, InPre } from "@/components/copy-code"
import { FileReference } from "@/components/file-reference"
import { ImageGallery } from "@/components/image-gallery"
import { WebLink } from "@/components/web-link"
import { PageNotesCard, parsePageNotes } from "@/components/page-notes"
import { Chart, LinkPreviewCard } from "@/components/rich-blocks"
import { SurfaceActionBlock } from "@/components/surface-actions"
import { api } from "@/lib/api"
import { inlineFilePath } from "@/lib/attachments"
import type { MentionNames } from "@/lib/mention-directory"
import { fileLinkPath } from "@/lib/file-link"
import { NavContext } from "@/lib/nav"
import { parseChart, previewUrls } from "@/lib/rich-blocks"
import { cn } from "@/lib/utils"

let rootRequest: Promise<string | undefined> | undefined
/** The shared root's absolute path, so agent links written as absolute paths can open too. */
function useFsRoot(enabled: boolean) {
  const [root, setRoot] = useState<string>()
  useEffect(() => {
    if (!enabled) return
    rootRequest ??= api.fsInfo().then(({ root }) => root, () => undefined)
    let alive = true
    void rootRequest.then((r) => { if (alive) setRoot(r) })
    return () => { alive = false }
  }, [enabled])
  return root
}

const textOf = (node: ElementContent): string => node.type === "text" ? node.value : "children" in node ? node.children.map(textOf).join("") : ""
const isImage = (node: ElementContent) => node.type === "element" && node.tagName === "img"
const blank = (node: ElementContent) => node.type === "text" && !node.value.trim()

/** Keep document anchors local to this preview; Beezy owns the page's URL hash. */
function rehypeFileHeadings() {
  return (tree: Root) => {
    const slugger = new GithubSlugger()
    function walk(node: Root | Element) {
      for (const child of node.children) {
        if (child.type !== "element") continue
        if (/^h[1-6]$/.test(child.tagName)) {
          child.properties.dataFileHeading = slugger.slug(textOf(child))
          child.properties.tabIndex = -1
        }
        walk(child)
      }
    }
    walk(tree)
  }
}

/** A fenced block's language and source, when `pre` holds one. */
function fence(node?: Element) {
  const code = node?.children.find((child): child is Element => child.type === "element" && child.tagName === "code")
  const classes = code?.properties.className
  const language = (Array.isArray(classes) ? classes : []).map(String).find((c) => c.startsWith("language-"))?.slice("language-".length)
  return code && language ? { language, source: textOf(code) } : undefined
}

const FOLDER_TOKEN = /^[^`\s][^`\n]*\/$/
export const MENTION_CLASS = "wrap-anywhere text-sky-600 dark:text-sky-400"
/** A mention token: @person or @agent, or #machine, up to trailing punctuation. */
const MENTION_TOKEN = /(^|[ \t\r\n(])([@#])([^ \t\r\n]+?)(?=[.,;:!?)\]]*(?:[ \t\r\n]|$))/g

/** A rehype plugin: known @ and # mentions in the text become spans styled like the composer's. */
function rehypeMentions(names: MentionNames) {
  const kindOf = (trigger: string, name: string) => {
    const key = name.toLowerCase()
    if (trigger === "#") return names.machines.has(key) ? "machine" : undefined
    return names.agents.has(key) ? "agent" : names.people.has(key) ? "person" : undefined
  }
  const split = (value: string): ElementContent[] | undefined => {
    const out: ElementContent[] = []
    let last = 0
    for (const m of value.matchAll(MENTION_TOKEN)) {
      const kind = kindOf(m[2], m[3])
      if (!kind) continue
      const from = m.index! + m[1].length
      if (from > last) out.push({ type: "text", value: value.slice(last, from) })
      const token = m[2] + m[3]
      out.push({ type: "element", tagName: "span", properties: { dataInlineMention: kind, className: MENTION_CLASS.split(" ") }, children: [{ type: "text", value: token }] })
      last = from + token.length
    }
    if (!out.length) return undefined
    if (last < value.length) out.push({ type: "text", value: value.slice(last) })
    return out
  }
  const walk = (node: { children: ElementContent[] }) => {
    node.children = node.children.flatMap((child) => {
      if (child.type === "text") return split(child.value) ?? [child]
      if (child.type === "element" && !["code", "pre", "a"].includes(child.tagName)) walk(child)
      return [child]
    })
  }
  return () => (tree: { children: ElementContent[] }) => { walk(tree) }
}

/** Inline values get a copy button; code in fenced blocks stays plain. */
function MessageCode({ node, mode, ...props }: ComponentProps<"code"> & { node?: Element; mode: MarkdownMode }) {
  const block = useContext(InPre)
  const value = !block && mode !== "agent" && node ? textOf(node) : ""
  const path = value ? inlineFilePath(value) : undefined
  // Files and folders picked in the composer look as they did there: blue, with the same icon.
  if (path) return <FileReference path={path} label={value} mention />
  if (value && FOLDER_TOKEN.test(value)) return <span data-inline-mention="folder" className={MENTION_CLASS} title={value}>{value}</span>
  return block ? <code {...props} /> : <CopyCode {...props} />
}

function ChartBlock({ source }: { source: string }) {
  const spec = parseChart(source)
  if (typeof spec === "string") return <pre title={spec}><code>{source}</code></pre>
  return <Chart spec={spec} />
}

/** With `base` (the folder the text was written in), links to files open them in the app's preview. */
/** The number of columns of a markdown table: the cells of its first row. */
function tableColumns(node: unknown): number {
  type El = { type?: string; tagName?: string; children?: El[] }
  const elements = (el?: El) => (el?.children ?? []).filter((child) => child.type === "element")
  const row = elements(node as El).flatMap((section) => (section.tagName === "tr" ? [section] : elements(section)))[0]
  return elements(row).length
}

type MarkdownMode = "agent" | "message"

export const Markdown = memo(function Markdown({ text, className, filePath, base = filePath?.split("/").slice(0, -1).join("/"), mode = "agent", mentions }: { text: string; className?: string; filePath?: string; base?: string; mode?: MarkdownMode; mentions?: MentionNames }) {
  const nav = useContext(NavContext)
  const container = useRef<HTMLDivElement>(null)
  const mentionPlugin = useMemo(() => mentions && mode === "message" ? [rehypeMentions(mentions)] : [], [mentions, mode])
  const files = base !== undefined && nav !== null
  const root = useFsRoot(files)
  return (
    <div ref={container} className={cn("prose-pi", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[...(filePath ? [rehypeFileHeadings] : []), [rehypeKatex, { trust: false, maxExpand: 1000, maxSize: 20 }], [rehypeHighlight, { detect: false, ignoreMissing: true }], ...mentionPlugin]}
        components={{
          // A scroll box around the table so wide tables scroll sideways instead of stretching the bubble.
          // At least ~8rem per column, so many columns scroll rather than squeeze into tall, narrow cells.
          table: ({ node, style, ...props }) => <div className="md-table"><table {...props} style={{ ...style, minWidth: `${Math.min(tableColumns(node), 8) * 8}rem` }} /></div>,
          pre: ({ node, children, ...props }) => {
            const block = mode === "agent" ? fence(node) : undefined
            if (block?.language === "chart") return <ChartBlock source={block.source} />
            if (block?.language === "beezy-action") return <SurfaceActionBlock source={block.source} />
            if (block?.language === "page-notes") {
              const notes = parsePageNotes(block.source)
              if (notes) return <PageNotesCard notes={notes} />
            }
            if (block?.language === "preview") {
              const urls = previewUrls(block.source)
              if (urls.length) return <div className="grid gap-2">{urls.map((url) => <LinkPreviewCard key={url} url={url} />)}</div>
            }
            const source = node ? textOf(node).replace(/\n$/, "") : ""
            return (
              <div className="code-block group/block relative">
                <pre {...props}><InPre.Provider value={true}>{children}</InPre.Provider></pre>
                {source.trim() && <CopyBlockButton text={() => source} />}
              </div>
            )
          },
          code: (props) => <MessageCode {...props} mode={mode} />,
          // A paragraph of only images becomes a gallery that opens full screen.
          p: ({ node, children, ...props }) => {
            const parts = node?.children.filter((child) => !blank(child)) ?? []
            if (mode !== "agent" || !parts.length || !parts.every(isImage)) return <p {...props} className={mode === "agent" ? undefined : "whitespace-pre-wrap wrap-anywhere"}>{children}</p>
            const images = (parts as Element[]).map((img) => {
              const src = String(img.properties.src ?? "")
              const file = files ? fileLinkPath(src, base, root) : undefined
              return { src: file ? api.rawUrl(file) : src, thumb: file ? api.rawUrl(file, "s") : undefined, name: String(img.properties.alt || "") || (file ?? src).split("/").pop(), downloadPath: file ?? undefined }
            }).filter((img) => img.src)
            return <ImageGallery images={images} className="my-2" />
          },
          img: ({ node: _node, src, alt, ...props }) => {
            if (mode !== "agent") return <span>{alt}</span>
            const file = files && typeof src === "string" ? fileLinkPath(src, base, root) : undefined
            return <img {...props} src={file ? api.rawUrl(file, "m") : src} alt={alt ?? ""} loading="lazy" className="inline-block max-h-60 rounded align-middle" />
          },
          a: ({ node: _node, href, children, ...props }) => {
            const file = files ? fileLinkPath(href, base, root) : undefined
            if (href?.startsWith("#")) {
              // Chat messages can link to Beezy routes; file fragments refer to document headings.
              if (!filePath) return <a {...props} href={href}>{children}</a>
              return <a {...props} href={href} onClick={(e) => {
                e.preventDefault()
                let fragment = href.slice(1)
                try { fragment = decodeURIComponent(fragment) } catch { /* keep as written */ }
                const target = container.current?.querySelector<HTMLElement>(`[data-file-heading="${CSS.escape(fragment)}"]`)
                target?.focus({ preventScroll: true })
                target?.scrollIntoView({ block: "start" })
              }}>{children}</a>
            }
            if (!file && /^https?:\/\//i.test(href ?? "")) return <WebLink {...props} href={href}>{children}</WebLink>
            if (!file) return <a {...props} href={href} target="_blank" rel="noreferrer noopener">{children}</a>
            return (
              <a
                {...props}
                href={`#${new URLSearchParams({ file })}`}
                title={`Open /${file}`}
                className="inline-flex max-w-full items-baseline gap-1 wrap-anywhere"
                onClick={(e) => {
                  e.preventDefault()
                  nav!.openFile(file)
                }}
              >
                <FileIcon fileName={file.split("/").pop() ?? file} autoAssign width={18} height={18} className="shrink-0 self-center file-icon" aria-hidden="true" />
                {children}
              </a>
            )
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
