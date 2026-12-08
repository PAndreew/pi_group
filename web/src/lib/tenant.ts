// A page is permanently pinned to its starting tenant. Switching changes
// storage and reloads; old unload handlers must never save Work state as Family.
const saved = () => {
  try {
    return localStorage.getItem("pi-group:tenant")
  } catch {
    // No storage, e.g. the extension's chat bar in a page's frame.
    return null
  }
}
let active = saved() || "work"
export const activeTenant = () => active
/** For the extension's chat bar, which has no storage of its own: its tenant, before its first request. */
export function startInTenant(id: string) {
  active = id
}
export function setActiveTenant(id: string) {
  localStorage.setItem("pi-group:tenant", id)
}
export const tenantUrl = (url: string) => `${url}${url.includes("?") ? "&" : "?"}tenant=${encodeURIComponent(active)}`
