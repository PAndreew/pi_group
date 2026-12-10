# Harness login in Beezy

Open **Avatar → Harness login** to connect provider accounts. You don't need access to the server terminal.

- **Pi Coding Agent:** To use your ChatGPT subscription, select **Sign in with ChatGPT** and enter Beezy's one-time code on OpenAI's device sign-in page. If prompted, enable device code authorization in ChatGPT security settings. For API billing instead, select a provider and save its API key. Keys are stored per Beezy user and provider in Pi's native profile. Choose a Pi model in **Model settings**. An admin-configured shared Pi fallback is separate from personal credentials.
- **Claude Code:** Select **Sign in to Claude Code**, follow the link to Claude, then paste the one-time code into Beezy. Or run it on one of your custom endpoints (below). Create a private **Claude Code** session once connected. Each Beezy account has its own CLI profile and login. Claude chat resumes in the original owner's profile and cannot be shared or transferred.

## Custom endpoints

A custom endpoint is your own model gateway: Databricks AI Gateway, LiteLLM, a company proxy. Add it under **Harness login → Custom endpoints** with:

- **Anthropic URL** and/or **OpenAI URL** (for Databricks: `https://<workspace>/ai-gateway/anthropic` and `https://<workspace>/ai-gateway/openai/v1`). https only, http for localhost.
- **Token**, sent as `Authorization: Bearer`. It is write-only: Beezy never shows it again, and editing keeps it unless you enter a new one.
- **Headers** the gateway needs, such as `x-databricks-use-coding-agent-mode: true`.
- **Models**: ids exactly as the gateway names them (`databricks-claude-opus-5-5`, `model_service.models.1adp-gpt-5-5`), each with its API.
- **Offer these models in pi**, and a **Claude Code model** if Claude Code should be able to run on it.

**Test** sends a one-token request to each configured API and shows the HTTP answer.

**Pi** gets each endpoint as a custom provider in your own Pi profile (`models.json`, which Beezy owns; Beezy creates the profile if you have none). A model whose id ends in a catalog id (`…claude-opus-5-5`, `…gpt-5-5`) takes its context window, limits, thinking levels and prices from pi's catalog; others get conservative defaults. Anthropic models are sent without mid-conversation changes to effort, system messages or tools, which gateways in front of Bedrock reject. With both URLs, OpenAI models are routed to the OpenAI URL per model, so all of an endpoint's models are in one list. Pi durable runs on the server's Pi login and does not use personal endpoints.

**Claude Code** runs on an endpoint when you pick it under **Claude Code runs on**. Beezy then starts the CLI with `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_CUSTOM_HEADERS` and the model, instead of checking for a subscription. The model is usually one of the endpoint's Anthropic models, with the gateway's own id (`databricks-claude-opus-5-5`); auto mode works with such ids from CLI v2.1.332 (older versions silently fell back to the default mode for some). The optional background model is used for Claude Code's small tasks.

**Models.** The model picker under the message box lists Claude Code's models like pi's: on an endpoint its Claude Code model, then its other Anthropic models; on a subscription the CLI's `opus`, `sonnet` and `haiku` aliases. A new session starts on the model picked on the home screen (else the first), a session can switch between runs, and each run passes `--model`. Titles (the menu item, or automatic titles) come from your own Claude login: a one-shot `claude -p` on the `haiku` alias (the background model on an endpoint) with no tools.

Endpoints are personal: stored in `DATA_DIR/endpoints/` (mode 600), one file per user, used only for that user's sessions.

## Permission modes

Claude Code sessions run with `Read`, `Glob`, `Grep`, `Bash`, `Edit`, `Write`, `NotebookEdit`, `WebFetch` and `TodoWrite`. Reading never asks. Everything else follows the session's mode, shown in the session header:

- **Auto** (new sessions): the CLI's auto mode decides, and refuses risky steps on its own. When a run had a step refused, the refused tool and command appear under the answer with a **Manual mode** button. Switching to manual retries the blocked step right away.
- **Manual**: every step that needs permission waits for you under the answer: **Approve**, **Approve for this session**, or **Deny**. Approve for this session remembers the exact command for `Bash` and the whole tool otherwise, for the rest of the session. An **Auto mode** button switches back.

The mode, a pending block and the session's approvals are saved with the session. Stopping a run while an approval waits denies it. The mode can only change between runs.

## Turn end and Stop

A turn ends at the CLI's `result`. If the CLI hasn't exited 3 seconds later (it is waiting on a shell it started in the background), Beezy stops it together with every process it started: off Windows the CLI runs in its own process group, on Windows `taskkill /T` stops the tree. Background processes still running after the CLI exits on its own are left alone. They no longer hold the turn, because Beezy waits for the CLI's exit, not for its output pipes to close.

**Background shells.** While a turn runs, the shells Claude Code starts in the background (`run_in_background`, or a command moved to the background after its timeout) show above the message box under **In the background**, next to the **Waiting on** pills of armed process watches: the command, how long it has run, and an × that stops just that shell (a `stop_task` control request to the CLI). Beezy follows the CLI's `background_tasks_changed` events (`task_started`, `task_updated` and `task_notification` fill in details); a CLI without them is covered by the Bash result's "running in background with ID" line. The list empties when the turn ends, because the CLI ends its background shells with its final answer (Claude Code sessions have no process-watch tool to wait past the turn).

**Stop** ends the run the same way, stopping the whole tree. The answer is kept: text still streaming is saved in the stopped message, and a Stop that comes after the `result` leaves a finished turn rather than an interrupted one. In the session view, an answer followed by **Interrupted** still shows under the strip.

How it works: in auto mode the CLI runs with `--permission-mode auto` and reports refusals as `permission_denials`. In manual mode it runs with `--permission-mode default --permission-prompt-tool stdio --input-format stream-json`, sends each permission prompt as a `can_use_tool` control request on stdout and waits for Beezy's answer on stdin.

## Server setup

Install the official Claude Code CLI (v2.1.332 or newer; `npm install @anthropic-ai/claude-code` into any folder works) and set `BEEZY_CLAUDE_BINARY` to its absolute path in the Beezy server environment. Restart Beezy. Proxy settings (`HTTPS_PROXY`, `NO_PROXY`, …), `NODE_EXTRA_CA_CERTS` and `CLAUDE_CODE_SHELL` pass through to the CLI.

If `Bash` steps finish instantly with no output, check `bash -l -c 'echo ok'` without a terminal on the host. Claude Code prepares its shell with a login shell (`bash -c -l`), and some managed hosts have a profile script that exits login shells without a TTY. Point `CLAUDE_CODE_SHELL` at a wrapper whose file name is `bash` (the CLI only accepts paths ending in `bash` or `zsh`) that drops `-l` and `--login` and runs `/bin/bash` with the rest. The previous `BEEZY_CLAUDE_OWNER_ID` setting is no longer used. Historical sessions without an owner-bound CLI profile cannot be resumed.

The Claude adapter doesn't support shared MCP, images or steering. A subscription login requires a Claude.ai Pro or Max plan; check your plan rules and usage dashboard for subscription and extra-credit billing.

Beezy stores normalized transcripts under `DATA_DIR/claude-code` and native Claude profiles and history under `DATA_DIR/claude-accounts`. Deleting a Beezy session doesn't delete native history. Beezy separates credentials by account at the application layer; it does **not** sandbox Pi, Claude Code or the admin terminal into separate OS identities, and Claude Code's `Bash` runs as the server user. Use a shared server only with trusted users.
