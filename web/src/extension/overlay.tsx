// Entry of the extension's chat bar (see overlay-app.tsx). In a page's frame it is a third party:
// Edge gives it neither storage nor Beezy's cookie there, so its requests go through the
// extension's service worker, and the login's tenant comes from the server.
import "@/index.css"
import "./overlay.css"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any

async function start() {
  if (matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.classList.add("dark")
  // The page side hands over its end of a channel; the page itself never sees this frame's port.
  const page = await new Promise<MessagePort>((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== "beezy-overlay" || !event.ports[0]) return
      removeEventListener("message", onMessage)
      resolve(event.ports[0])
    }
    addEventListener("message", onMessage)
  })
  const hello = await chrome.runtime.sendMessage({ type: "overlay-hello" }).then((r: { value: import("./overlay-app").Hello }) => r.value)
  const transport = (method: string, url: string, init: { headers: Record<string, string>; body?: string }) =>
    chrome.runtime.sendMessage({ type: "api", method, url, ...init }).then((r: { value?: { status: number; data: unknown }; error?: string }) => r.value ?? { status: 502, data: { error: r.error } })
  const me = await transport("GET", "/api/auth/me", { headers: {} }).then((r: { status: number; data: { tenantId?: string } }) => (r.status === 200 ? r.data : undefined))
  const [{ StrictMode, createElement }, { createRoot }, { setApiTransport }, { startInTenant }, { Overlay }] = await Promise.all([import("react"), import("react-dom/client"), import("@/lib/api"), import("@/lib/tenant"), import("./overlay-app")])
  if (me?.tenantId) startInTenant(me.tenantId)
  setApiTransport(transport)
  createRoot(document.getElementById("root")!).render(createElement(StrictMode, null, createElement(Overlay, { page, hello })))
}

void start()
