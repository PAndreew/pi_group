import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
const svg = readFileSync('public/beezy-logo.svg', 'utf8').replace(/<svg[^>]*>/, '').replace('</svg>', '')
const bee = (size, scale) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-222/scale} ${-222/scale} ${444/scale} ${444/scale}">${svg}</svg>`
// Badge: white silhouette; the inner black stripe and the face are cut out.
const badge = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="-222 -222 444 444"><mask id="m"><circle r="220" fill="#fff"/><circle cx="43" cy="1" r="176" fill="#000"/><circle cx="65" r="150" fill="#fff"/><path fill="#000" d="M44,-80H64V-63H92V17H44Z M115,-80H135V-60H162V17H115Z M90,42H115V54A12.5,12.5 0 0 1 90,54Z"/></mask><circle r="220" fill="#fff" mask="url(#m)"/></svg>`
const jobs = [
  ['public/icon-192.png', 192, bee(192, 0.86), '#171717'],
  ['public/icon-512.png', 512, bee(512, 0.86), '#171717'],
  ['public/icon-maskable-512.png', 512, bee(512, 0.7), '#171717'],
  ['public/apple-touch-icon.png', 180, bee(180, 0.8), '#171717'],
  ['public/badge-96.png', 96, badge, 'transparent'],
  ['../extension/icon.png', 192, bee(192, 0.98), 'transparent'],
]
const browser = await chromium.launch()
const page = await browser.newPage()
for (const [file, size, markup, bg] of jobs) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<html><body style="margin:0;background:${bg}">${markup}</body></html>`)
  await page.screenshot({ path: file, omitBackground: bg === 'transparent', clip: { x: 0, y: 0, width: size, height: size } })
  console.log(file)
}
await browser.close()
