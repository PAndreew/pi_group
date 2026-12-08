import { loadConfig, normalizeBase } from "./config.js"

const form = document.querySelector("form")
const status = document.querySelector(".status")

function say(html, ok) {
  status.className = `status ${ok ? "ok" : "bad"}`
  status.innerHTML = html
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])

async function check(base) {
  if (!base) return
  if (!(await chrome.permissions.contains({ origins: [`${base}/*`] }))) return say("Save to give the extension access to this address.", false)
  try {
    const res = await fetch(`${base}/api/auth/me`, { credentials: "include" })
    if (res.status === 401) return say(`Connected, but not signed in. <a href="${escape(base)}/" target="_blank">Sign in to Beezy</a> in this browser, then come back.`, false)
    if (!res.ok) return say(`Beezy answered ${res.status}.`, false)
    const { user } = await res.json()
    say(`Connected as <b>${escape(user.username)}</b>.`, true)
  } catch (error) {
    say(`Cannot reach ${escape(base)}: ${escape(error.message)}`, false)
  }
}

const config = await loadConfig()
for (const [key, value] of Object.entries(config)) {
  const field = form.elements[key]
  if (field?.type === "checkbox") field.checked = Boolean(value)
  else if (field) field.value = value
}
void check(config.base)

form.addEventListener("submit", async (event) => {
  event.preventDefault()
  let base
  try {
    base = normalizeBase(form.elements.base.value)
  } catch {
    return say("That is not a web address.", false)
  }
  // Asked straight away, while the click still counts as a user gesture.
  const everywhere = form.elements.everywhere.checked
  let granted = false
  try {
    granted = await chrome.permissions.request({ origins: everywhere ? [`${base}/*`, "<all_urls>"] : [`${base}/*`] })
  } catch (error) {
    // E.g. a company policy that blocks extensions from sites: say so instead of failing silently.
    return say(`The browser refused access: ${escape(error.message)}`, false)
  }
  await chrome.storage.sync.set({ base, folder: form.elements.folder.value.trim(), sites: form.elements.sites.value, everywhere: everywhere && granted })
  if (!granted) form.elements.everywhere.checked = false
  form.elements.base.value = base
  if (!granted) return say("Saved, but without access to the address the extension cannot reach Beezy.", false)
  await check(base)
})
