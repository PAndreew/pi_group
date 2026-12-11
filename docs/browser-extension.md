# Browser extension

The extension in [`extension/`](../extension) brings Beezy into your own browser: Chrome, Edge, Brave and other Chromium browsers, version 116 or later. In Edge, load it from `edge://extensions`.

- **Chat bar.** A chat bar at the bottom of the page uses the same components as the app: the shared browser's ask box, styled like the app's message box (fully rounded, its colours, 32px round buttons with 18px icons), and the app's Markdown. The input, answer and other surfaces of the bar have a 1.5px edge that stands out from the page: white on dark pages, black on light ones. `content.js` judges the page by the first solid background under the bar. Ask about the page, and the answer shows above the bar, with numbered buttons for earlier questions. Minimise the bar into a round chat button at the bottom right with the minimise button in the answer, or Esc. Open or folded applies to every tab.
- **Stop and new session.** While the agent works, Send turns into Pause, which stops the current run. When idle, + creates an empty, untitled session and opens it in Beezy: in the Beezy tab or side panel in use, or else in the side panel. The bar follows its session passively, so deleting the session in Beezy works while the bar is open: the bar then starts over.
- **Moving the bar.** When it covers part of a page, drag the bar by its grip (⋮⋮, at the left of the input), or drag the folded button. The spot is kept per site and stays inside the window. Double-click the grip to put the bar back.
- **The session open in Beezy.** When Beezy is open (the side panel, or a tab), the bar talks to the session it shows: the bar's questions, picks and answers go there, and the bar switches when Beezy opens another session. On Beezy's home page, or any view without a session, the next question starts a new, untitled session and Beezy opens it. With several, the side panel or Beezy tab used last counts. With Beezy closed the bar keeps its own conversation.
- **One conversation across tabs and sites.** The conversation follows you from tab to tab and site to site, so you can gather information from several pages in one session. Each question says which page it was asked on, and pinned notes only show on that page. **+** in an answer starts a new conversation, for every tab.
- **Session details.** Below the input, the bar shows the current session’s name, harness, model, and context window when available. It keeps the session’s project; if there is no session, it defaults to the project whose folder holds the site’s folder (see setup).
- **Picking.** Use the ⌖ button in the bar, the toolbar button, or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>:
  - click an element, Shift+click several, or drag over an area;
  - ↑ and ↓ step to the element around or inside the one under the pointer;
  - Esc stops.

  Picks show as chips in the bar and dashed outlines on the page. You can also select text and choose **Ask Beezy about “…”** from the context menu.
- **Pinned notes.** The agent can pin short notes to elements. They show as numbered markers on the page.
- **Side panel.** The panel button in an answer, <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>, or **Open Beezy in the side panel** in the right-click menu docks the full Beezy app on the right while you keep browsing. It never opens a tab.

The agent never controls your tab. It reads what you picked: the selector, text, HTML, a screenshot of the area, and the source file and component when the page is a React or Vue dev build. Then it answers and makes changes in its own environment. It edits the source in the session's folder, or opens the URL in its [shared browser](browser.md) to check the result. For web development, serve the site from the Beezy machine, for example a dev server in the project folder. Hot reload then shows the agent's edits in your tab.

## Setup

1. Build the chat bar with `npm run build:extension`. `npm run build` includes it.
2. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, choose **Load unpacked** and select the `extension` folder.
3. In the settings page that opens, enter your Beezy address (for example `http://raspberrypi.local:8787`) and save. The browser asks for access to that address only.
4. Sign in to Beezy in the same browser. The extension uses that login: its service worker has host access to Beezy, so its requests carry Beezy's session cookie.
5. Optionally set the following:
   - The folder for new conversations.
   - Folders per site, one per line:

     ```
     localhost:5173 = projects/shop
     https://docs.example.com/api = notes/api
     ```

   - **Show the chat bar on every page.** This asks for access to all sites. With it, the bar also joins tabs that were already open when you switch to them. Without it, the bar only appears in tabs where you clicked the toolbar button. The bar offers this the first time.

A conversation is a session named `🧭 <title of the page it started on>`. It is in the site's folder when that folder is inside the project, otherwise in the project's folder. Only the tab in front follows the session live; the others catch up when you switch to them.

## How it works

- **`content.js`** runs on the page, everything in a closed shadow root:
  - picking and the highlight;
  - outlines and pinned notes;
  - the frame that holds the chat bar, sized to what the bar needs so the rest of the page stays clickable.

  It talks to the bar over a private `MessageChannel`. Page scripts can see neither the frame nor the messages.
- **`pick-main.js`** and **`pick-local.js`** are the shared browser's picker (`PICK` in `server/src/browser.ts`), copied by `node extension/scripts/build.mjs`. `pick-main.js` runs in the page itself, where it can read React's and Vue's source locations; `pick-local.js` runs next to `content.js` for the hover highlight. They are two files on purpose: a file registered for both worlds is injected only once.
- **`overlay/`** is built from `web/src/extension/` by `web/vite.extension.config.ts`. It is the chat bar, made of the app's own components (`BrowserAsk`, `Markdown`, `Button`).
  - In a page's frame it is a third party. Edge gives it neither storage nor Beezy's cookie there, so its API requests go through the service worker: `setApiTransport` in `web/src/lib/api.ts`.
  - It reads the session with `repliesOf` in `web/src/extension/replies.ts`.
- **`background.js`** (the service worker):
  - takes the screenshot with `captureVisibleTab`, cropped to the picked area;
  - posts questions to `POST /api/extension/ask`;
  - forwards the session's `GET /api/sessions/:key/events` to the bar;
  - registers the content scripts for every page when that is switched on;
  - follows what Beezy shows: the URLs of Beezy tabs (`#s=<session>`), and the side panel's route, which the app posts to the panel when it is framed (`useRoute` in `web/src/App.tsx`, read by `panel.js`). The bar's conversation (`thread` in session storage) becomes that session; `beezyOpen` tells the bar whether + must open the side panel itself.
- **`POST /api/extension/ask`** (`server/src/extension.ts`) takes `{ key?, path, projectId?, text, page: { url, title }, selection?, refs: [{ elements, image? }] }`.
  - It starts a session with your default harness if there is no usable `key`, then sends the prompt. The session is named `🧭 <page title>`, or left untitled with `untitled: true` (Beezy is open).
  - The prompt has the question, then the picks in the same format as shared-browser picks (the session view shows them as cards), then a note the web app hides.
  - The note says where the question came from, and that a ```` ```page-notes ```` block of `[{"selector", "note"}]` pins notes on the page. In Beezy's session view the same block shows as a card listing the pinned notes (`web/src/components/page-notes.tsx`).
- **`POST /api/extension/session`** takes `{ path, projectId? }` and creates an empty, untitled session (the bar's +).
- **Side panel framing.** Beezy sends `Content-Security-Policy: frame-ancestors 'self' chrome-extension://kjfklifldbgokchceodboicinnfelnmk`, so the side panel can show the app. The `key` in the manifest fixes that ID for unpacked installs. A build with another ID, for example from a store, goes in `EXTENSION_ORIGINS` (comma-separated `chrome-extension://<id>`).

## Tests

`npm run test:extension` checks that `pick-main.js` and `pick-local.js` are current, then runs `extension/test/e2e.mjs`. The test loads the extension into Playwright's Chromium against a stand-in Beezy. Set `BROWSER_CHANNEL=msedge` to use an installed Edge. It covers:
- the login from the extension, the bar and the side panel;
- a pick with its screenshot;
- the streamed answer in the bar, with a pinned note;
- the session details, automatic project routing, and Send switching to Pause;
- opening the side panel;
- folding the bar, restoring it after a reload, and the bar on every page.

The README demo GIF comes from `node extension/test/demo.mjs <frames-dir>` (a scripted pick, question, streamed answer and minimise against a stand-in Beezy, with the web app's demo build beside it as the side panel, fed the same events through `window.beezyDemo`), then `python extension/test/make-gif.py <frames-dir> docs/screenshots/extension-demo.gif` (needs Pillow).

`server/src/extension.test.ts` covers the endpoint and the prompt format. `web/test/extension-replies.test.mjs` covers how the bar reads a session.
