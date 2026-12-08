# Browser extension

The extension in [`extension/`](../extension) brings Beezy into your own browser (Chrome, Edge, Brave and other Chromium browsers, version 116 or later; in Edge, load it from `edge://extensions`):

- **Ask about a page.** Click the toolbar button or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>, then pick something on the page: click an element, Shift+click several, or drag over an area. Use ↑ and ↓ to step to the element around or inside the one under the pointer. Type a question or a change you want, and the agent's answer appears in a bubble next to what you picked. You can also select text and choose **Ask Beezy about “…”** from the context menu.
- **Pinned notes.** The agent can pin short notes to elements on the page. Each note shows as a numbered marker, which is handy for learning how a page is built.
- **Side panel.** <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>, or **Open Beezy in the side panel** in the right-click menu of the page or the toolbar button, docks the full Beezy app on the right while you keep browsing. **Open** in a bubble shows its conversation there. It never opens a tab. Where the browser lets only its own controls open the panel (Edge), the bubble says so, and the panel shows the conversation when you open it.

The agent never controls your tab. It reads what you picked (selector, text, HTML, a screenshot of the area, and the source file and component when the page is a React or Vue dev build). Then it answers and makes changes in its own environment: it edits the source in the session's folder, or opens the URL in its [shared browser](browser.md) to check the result. For web development, serve the site from the Beezy machine (for example a dev server in the project folder). Hot reload then shows the agent's edits in your tab.

## Setup

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `extension` folder.
2. In the settings page that opens, enter your Beezy address (for example `http://raspberrypi.local:8787`) and save. The browser asks for access to that address only.
3. Sign in to Beezy in the same browser. The extension uses that login: it has host access to Beezy, so its requests carry Beezy's session cookie.
4. Optionally set the folder for new conversations, and folders per site, one per line:

   ```
   localhost:5173 = projects/shop
   https://docs.example.com/api = notes/api
   ```

Each tab keeps one conversation per site, a session named `🧭 <page title>` in the chosen folder. **New** in the bubble starts another one. After a reload, click the toolbar button again to bring the bubble back.

## How it works

- `content.js` draws the overlay in a closed shadow root, so page scripts cannot read the answers. `pick-main.js` is the shared browser's picker (`PICK` in `server/src/browser.ts`), copied by `node extension/scripts/build.mjs`. It runs in the page itself, where it can read React's and Vue's source locations.
- `background.js` takes the screenshot (`captureVisibleTab`, cropped to the picked area). It posts the question to `POST /api/extension/ask` and follows the session's `GET /api/sessions/:key/events` stream to update the bubble.
- `POST /api/extension/ask` (`server/src/extension.ts`) takes `{ key?, path, text, page: { url, title }, selection?, refs: [{ elements, image? }] }`. It starts a session with your default harness if there is no usable `key`, then sends the prompt. The prompt has the question, the picks in the same format as shared-browser picks (the session view shows them as cards), and a note the web app hides. The note tells the agent where the question came from, and that a ```` ```page-notes ```` block of `[{"selector", "note"}]` pins notes on the page.
- Beezy sends `Content-Security-Policy: frame-ancestors 'self' chrome-extension://kjfklifldbgokchceodboicinnfelnmk`, so the side panel can show the app. The `key` in the manifest fixes that ID for unpacked installs. A build with another ID, for example from the Chrome Web Store, goes in `EXTENSION_ORIGINS` (comma-separated `chrome-extension://<id>`).

## Tests

`node extension/test/e2e.mjs` (`BROWSER_CHANNEL=msedge` for an installed Edge) loads the extension into Playwright's Chromium against a stand-in Beezy. It checks the login cookie from the extension and the side panel frame, a pick with its screenshot, the streamed answer with a pinned note, and restoring the bubble after a reload. `server/src/extension.test.ts` covers the endpoint and the prompt format.
