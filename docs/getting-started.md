<p align="center">
  <img src="../web/public/beezy-logo.svg" width="110" alt="Beezy bee logo">
</p>

# Beezy

**A shared chat app for people and their coding agent.**

Run Beezy on your computer or Raspberry Pi, then use it from a browser or phone. Chat with each other, bring in the [pi coding agent](https://github.com/earendil-works/pi) with `@pi`, and work on files together. Agents keep working when you close the browser.

- Human-only chats, private agent chats, or both in the same conversation.
- Choose a working folder, browse files, and preview the agent’s output.
- A [shared browser](browser.md) per session: see your app live together and pick elements to ask about.
- Pick your model, reply to messages, and steer or stop an agent.
- [Process watches](process-watches.md): the agent starts a long job (on this machine or over SSH), stops, and is woken with the result when it ends, without spending tokens on polling.
- Separate accounts for your group; an installable mobile web app.

## Install

You need **Node.js 24.24+** (or 22.24+ / 26.15+; earlier releases have known security vulnerabilities), npm and Git on Linux or macOS. A model-provider login or API key is needed to use the agent; provider charges are separate.

One command installs **Beezy `beezy-v0.1.0` + Pi `1.10.0`**, using Beezy’s dependency lockfiles:

```bash
curl -fsSL https://raw.githubusercontent.com/PAndreew/pi_group/main/deploy/install.sh | bash
```

Prefer to inspect scripts first? [Read the installer](../deploy/install.sh), download it, then run it with Bash. It needs no sudo, keeps pi private to this installation, and refuses to overwrite an existing install.

Then log in to your model provider and start Beezy:

```bash
cd ~/.local/share/beezy
.runtime/node_modules/.bin/pi  # type /login, then /quit when finished
npm start
```

Open **http://localhost:8787** and sign in as **admin** with the password printed by the installer (also saved in `.env`). Stop with Ctrl+C; run `npm start` again whenever you need it.

The installer binds to localhost. To connect from your phone on the same network, set `HOST=0.0.0.0` in `.env`, restart, and open `http://<computer-address>:8787`. Use HTTPS for remote access and notifications, and set `COOKIE_SECURE=true` when serving over HTTPS.

<details>
<summary>Install manually / run from source</summary>

```bash
npm install -g @earendil-works/pi-coding-agent@1.10.0
pi  # /login, then /quit

git clone --branch beezy-v0.1.0 https://github.com/PAndreew/pi_group.git
cd pi_group
cp .env.example .env  # choose FS_ROOT and a strong ADMIN_PASSWORD
npm run setup
npm run build
npm start
```

If you omit `ADMIN_PASSWORD`, the first start prints a generated password. If you already use pi, Beezy can use that installation and its provider login.

</details>

## Start a chat

On the home screen, a message with no people mentioned goes to Beezy. Tap **@** in the message box (or type `@`) to pick Beezy or a person. Repeat to mention more people.

- **With the agent:** `Help me build a small website.`
- **With people:** `@Sam @Alice What should we work on?`
- **Together:** `@Sam @pi /weekend-planner Let’s plan something together.`

Type `$` and choose a folder to set where the agent works; otherwise Beezy uses the project's folder or, in General, the shared chat folder. In a group chat, mention `@pi` when you want the agent to respond. In an agent session, owners and admins can mention new people and confirm sharing the full session with them. Add accounts from your user menu → **Manage users**.

![Starting a chat with a person, the agent and a working folder](screenshots/start-chat.png)

## People + agent, one conversation

Alice and Sam discuss a weekend planner, then ask Beezy to help.

![Two people collaborating with Beezy](screenshots/group-chat.png)

## Choose your defaults

Open your user menu → **Session defaults**, choose a model and thinking level, then **Save as my defaults**. The controls below the message box let you change a session’s settings too.

**GPT-6.3 Astra** is available in Pi with an OpenAI API key (`openai`) or ChatGPT/Codex sign-in (`openai-codex`), subject to account access. Installing Pi does not change your selected model.

![Configuring the provider, model and thinking level](screenshots/session-defaults.png)

## On your phone

Use the same chats in your mobile browser. Add Beezy to your home screen for an app-like experience.

<img src="screenshots/mobile-chat.png" width="320" alt="A group chat with Beezy on a phone">

*Screenshots show the real UI with fictional Alice/Sam accounts and scripted agent replies—not a live model run. [Regenerate the demo screenshots](../web/test/readme-screenshots.mjs).*

## A few settings worth knowing

Edit `.env` and restart Beezy. See [`.env.example`](../.env.example) for all options.

| Setting | What it controls |
|---|---|
| `FS_ROOT` | Files everyone can browse; the installer creates a dedicated `workspace` folder. |
| `CHAT_FOLDER` | Working folder for chats without a `#folder`. |
| `HOST` / `PORT` | Listen address and port. |
| `ADMIN_PASSWORD` | Initial admin password; change existing passwords in the app. |
| `PI_BIN` | Which pi executable to use. |

### Agent runtimes

Each person picks their runtime, provider, model and reasoning level under user menu → **Settings**; new sessions and chats start with them, and a session's model and reasoning can still be switched under its message box.

- **pi** (default): pi over RPC, with Beezy's agent tools (secret vault, scheduled jobs, applets, questions, file links, shared browser).
- **pi durable**: runs inside the server and survives restarts.

**Only invite people you trust with shell access to this machine.** Anyone who can prompt the agent can ask it to run commands with the server user’s permissions. `FS_ROOT` limits the file browser, not the agent.

Service setup, updates and development commands: [Operations](operations.md). How it fits together, and how a deployment swaps the storage and runtime underneath: [Architecture](architecture.md).

## Experimental silent dictation

The empty composer’s audio-lines button records a short silent English clip and inserts an editable draft. A persistent native service on your Beezy server keeps the model warm—no browser model download, microphone, preview or modal. Clips upload to that server after Stop; optional external LLM text correction requires separate configuration. This is experimental, not reliable dictation. [Install the model and read the limitations](lipreading.md).

## Tenants

Project memory keeps a compact `MEMORY.md` in each project's own folder, with timestamped snapshots and restorable session archives. Configure periodic or manual runs in **Model settings → Project memory**; mark sessions **Private** to exclude them or **Keep live** to prevent archiving. See [project memory](project-memory.md).

Use the home toolbar's **Tenant** selector to keep Work and Family conversations, default agent folders and memory separate. Access checks run on the server; OS-level agent isolation is still a separate deployment step. See [tenant setup and boundaries](tenants.md).

## Secrets

Keep API tokens and passwords in the **Secret vault** (user menu). Agents see each secret's key and description, and read a value only when a task needs it. The vault runs as a separate service (`npm run start:vault`). See [secret vault](vault.md).

## License

[GNU AGPL-3.0](../LICENSE). You may use, change and self-host Beezy freely; if you offer a modified version to others over a network, you must publish your changes under the same license.
