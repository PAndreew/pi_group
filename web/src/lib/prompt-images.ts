/**
 * Images sent with a prompt, made small enough for the model before they leave the browser. The
 * uploaded file itself stays as it is; this is only the inline copy the model sees. Models scale
 * images down to about 1.5–2 kpx anyway, so a 12-megapixel phone photo costs upload time, server
 * memory and session-file size for nothing.
 */

/** Longest edge sent to the model (pi's own limit, so it does not resize again). */
const MAX_EDGE = 2000
/** Smaller files that already fit are sent as they are. */
const KEEP_BYTES = 1.5 * 1024 * 1024
/** What the server accepts as one inline image. */
const MAX_BYTES = 5 * 1024 * 1024
/** Formats models take as they are; others (BMP…) are converted. */
const MODEL_FORMATS = /^image\/(png|jpeg|webp|gif)$/

export interface PromptImage {
  data: string
  mimeType: string
}

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "")
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))

async function original(file: Blob): Promise<PromptImage | undefined> {
  return file.size <= MAX_BYTES && MODEL_FORMATS.test(file.type) ? { data: await base64(file), mimeType: file.type } : undefined
}

/** The inline copy of an image for the model, or undefined when it cannot be sent (not an image, too large). */
export async function promptImage(file: Blob): Promise<PromptImage | undefined> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return undefined
  // Animations would lose their frames; send them as they are.
  if (file.type === "image/gif") return original(file)
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
  } catch {
    return original(file)
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && file.size <= KEEP_BYTES && MODEL_FORMATS.test(file.type)) {
    bitmap.close()
    return original(file)
  }
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  try {
    const context = canvas.getContext("2d")
    if (!context) return original(file)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    // Photos as JPEG; screenshots and drawings as PNG unless that stays big, then JPEG on white.
    let blob = await encode(canvas, file.type === "image/jpeg" ? "image/jpeg" : "image/png", 0.85)
    if (blob && blob.type === "image/png" && blob.size > KEEP_BYTES) {
      context.globalCompositeOperation = "destination-over"
      context.fillStyle = "#fff"
      context.fillRect(0, 0, canvas.width, canvas.height)
      const jpeg = await encode(canvas, "image/jpeg", 0.85)
      if (jpeg && jpeg.size < blob.size) blob = jpeg
    }
    if (!blob || (blob.size >= file.size && MODEL_FORMATS.test(file.type))) return original(file)
    return blob.size <= MAX_BYTES ? { data: await base64(blob), mimeType: blob.type } : undefined
  } finally {
    // Release the canvas memory now, not at the next garbage collection.
    canvas.width = canvas.height = 0
  }
}
