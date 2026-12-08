// Settings kept in chrome.storage.sync: the Beezy address, the default folder for new sessions, and
// folders for particular sites ("localhost:5173 = projects/shop", one per line), and whether the
// chat bar comes with every page.

export const DEFAULTS = { base: "", folder: "", sites: "", everywhere: false }

export const normalizeBase = (value) => {
  const text = String(value ?? "").trim()
  if (!text) return ""
  const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`)
  return url.origin
}

export async function loadConfig() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(Object.keys(DEFAULTS))) }
}

/** Site rules, most specific first: a full URL prefix, an origin, or a host (with or without port). */
export function parseSites(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const at = line.indexOf("=")
      return at < 0 ? undefined : { pattern: line.slice(0, at).trim(), folder: line.slice(at + 1).trim().replace(/^\/+|\/+$/g, "") }
    })
    .filter((rule) => rule?.pattern)
}

export function folderFor(config, pageUrl) {
  let url
  try { url = new URL(pageUrl) } catch { return config.folder ?? "" }
  const matches = (pattern) =>
    /^https?:\/\//i.test(pattern) ? pageUrl.startsWith(pattern) : pattern === url.host || pattern === url.hostname
  const rule = parseSites(config.sites).sort((a, b) => b.pattern.length - a.pattern.length).find((r) => matches(r.pattern))
  return rule ? rule.folder : (config.folder ?? "").replace(/^\/+|\/+$/g, "")
}
