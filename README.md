<p align="center">
  <img src="web/public/beezy-logo.svg" width="110" alt="Beezy bee logo">
</p>

# Beezy

Beezy is a self-hosted chat workspace for people and their coding agents. Run it on your computer, a server or a Raspberry Pi and use it from a browser or phone. People and agents chat together, agents work on files and run tools in a project folder, and a shared browser shows the app being built. Sessions keep running after you close the tab.

[Interactive demo](https://pandreew.github.io/pi_group/) (fictional data, no sign-in).

![Group chat: Alice and Sam talk, Alice mentions @pi, Beezy runs the tests and answers in the chat](docs/screenshots/group-chat-demo.gif)

In a group chat, people talk to each other and bring the agent in with `@pi`. Its steps show while it works, and its answer lands in the same thread.

## Supported harnesses

- **pi**: the [pi coding agent](https://github.com/earendil-works/pi) over RPC, with Beezy's tools (vault, scheduled jobs, applets, shared browser). The default.
- **pi durable**: pi running inside the server, so sessions survive restarts.
- **Claude Code**: Claude Code CLI sessions, each Beezy account with its own login. See [Harness login](docs/claude-code.md).

## Install

Needs Node.js 24.24+ (or 22.24+ / 26.15+; earlier releases have known vulnerabilities), npm and Git on Linux or macOS, and a model-provider login or API key.

```bash
curl -fsSL https://raw.githubusercontent.com/PAndreew/pi_group/beezy-v0.1.0/deploy/install.sh | bash
cd ~/.local/share/beezy
.runtime/node_modules/.bin/pi   # /login, then /quit
npm start
```

Open http://localhost:8787 and sign in as `admin` with the password the installer printed (also in `.env`). From source, other platforms and phone access: [Getting started](docs/getting-started.md).

## Browser extension

![The extension: pick an element, ask, the agent answers and pins a note while Beezy's side panel shows the same session, then the bar is minimised](docs/screenshots/extension-demo.gif)

A Chromium extension (Chrome, Edge, Brave; version 116+) that puts a Beezy chat bar on any page in your own browser.

### Install

1. `npm run build:extension` (included in `npm run build`).
2. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, **Load unpacked**, and select the `extension` folder.
3. In the settings page that opens, enter your Beezy address (for example `http://raspberrypi.local:8787`) and save.
4. Sign in to Beezy in the same browser. The extension uses that login.
5. Optional: map sites to folders (`localhost:5173 = projects/shop`) and allow the bar on every page.

### How it works

Click the toolbar button or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> to pick: click an element, Shift+click several, or drag over an area. Each pick sends its selector, text, HTML, a cropped screenshot and, for React or Vue dev builds, the source file and component. Your question and the picks go to a Beezy session in the project for that site. The answer streams into the bar, and the agent can pin numbered notes to elements on the page. The agent never controls your tab. It edits the source in the session folder or checks the result in its own shared browser, and your dev server's hot reload shows the change. The conversation follows you across tabs and sites, follows the session open in Beezy, and opens in the side panel with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>. Minimise the bar to a chat button with the button in the answer or <kbd>Esc</kbd>.

Details: [docs/browser-extension.md](docs/browser-extension.md).
