import { api, type ImageSize } from "@/lib/api"

/** An image content block of an agent message: inline base64, or stored by the server (`url`, see server/src/images.ts). */
export interface ImageBlock {
  type: "image"
  data?: string
  mimeType?: string
  url?: string
  width?: number
  height?: number
}

export const isImageBlock = (value: unknown): value is ImageBlock => Boolean(value) && (value as { type?: unknown }).type === "image"

/** Where an image block shows from: the server's stored copy (a small preview with `size`), else its inline data. */
export function imageBlockSrc(block: ImageBlock, size?: ImageSize): string | undefined {
  if (block.url) return api.imageUrl(block.url, size)
  if (block.data) return `data:${block.mimeType ?? "image/png"};base64,${block.data}`
  return undefined
}

/** The images of message content, for ImageGallery: previews in the message, the original full screen. */
export function contentImages(content: unknown): { src: string; thumb?: string }[] {
  if (!Array.isArray(content)) return []
  return content.filter(isImageBlock).flatMap((block) => {
    const src = imageBlockSrc(block)
    return src ? [{ src, thumb: imageBlockSrc(block, "s") }] : []
  })
}
