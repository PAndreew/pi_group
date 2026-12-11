# P5 — Agents as named identities

**Goal:** each person has one or more **agents**: a stable id, a nickname, a harness (+ pi/Claude login profile) and a set of models. Sessions belong to an agent; the model can change per session or per message without changing the agent. Chats and the composer mention agents as `@Agent1` or `@Agent1 / GPT-6.2 Sol`. In this phase you can only use **your own** agents; using someone else's is P6.

**Prerequisites:** P2 (messages record `agentId` and `model`).

**Read first:** `server/src/preferences.ts` (`SessionDefaults`, `creationOptions`), `server/src/pi-profiles.ts`, `server/src/sessions.ts` (session creation endpoint, `harnessFor`), `server/src/chats.ts` (mentions, `@pi`, `piCursor`, `sessionKey`), `web/src/components/mention-composer.tsx` (`parseMessage`, `MENTION`), the model dropup component in `web/src/components/` (grep `listModels`/`model` in `composer-box.tsx`).

## Data model (`server/src/agents.ts`, stored in `db.json`)

```ts
export interface ModelRef { provider: string; id: string }

export interface Agent {
	id: string;                 // newId("agt")
	tenantId: string;
	ownerId: string;            // local user id
	nickname: string;           // 1–32 chars, /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/, unique per owner (case-insensitive), no "/" or "@"
	avatar?: string;            // same format as User.avatar
	harness: string;            // adapter id: "pi", "pi-durable", "claude-code"
	authProfile?: string;       // pi profile / Claude login, as sessions use today
	models: ModelRef[] | "all"; // "all" = whatever the harness offers this owner
	defaultModel?: ModelRef;
	thinkingLevel?: string;
	/** Models other people may request in tasks (P6). Empty = nobody may request a specific model. */
	requestableModels: ModelRef[];
	delegation: { acceptsTasks: boolean; maxCostPerTaskUsd?: number };
	visibility: "private" | "tenant";   // P8 adds "federated"
	createdAt: string;
	updatedAt: string;
	archived?: boolean;          // archived agents can't start new sessions; history keeps their name
}
```

- Add `agents: Agent[]` to `Data` in `store.ts` (and to its default object).
- Add `agentId?: string` to `SessionMeta`.
- Helper functions in `agents.ts`: `agentById(id)`, `agentsOf(ownerId, tenant = tenantId())`, `defaultAgentOf(userId)` (first non-archived agent, or the one in `User.sessionDefaults.agentId` if set), `resolveAgentModel(agent, requested?: ModelRef, available: ModelInfo[]): ModelRef` (requested must be in `agent.models` (or any available if `"all"`) and in `available`; else 400), `displayName(agent)` → `"Agent1"`, `qualifiedName(agent)` → `"joe/Agent1"`.

### Migration (idempotent, in `loadStore()` or an `ensureAgents()` called after it)

For every user without agents in a tenant they belong to: create `Agent1` with `harness = sessionDefaults.harness ?? "pi"` (or `"claude-code"` if pi is disabled), `models: "all"`, `defaultModel = sessionDefaults.model`, `thinkingLevel = sessionDefaults.thinkingLevel`, `requestableModels: []`, `delegation.acceptsTasks = false`, `visibility: "tenant"`. Then set `agentId` on that user's existing sessions in that tenant whose `harness` matches; other sessions get an agent created on demand (`Agent2` = the other harness) — create lazily when such a session is next listed.

Add `agentId?: string` to `sessionDefaultsSchema`.

## API (`agentRoutes()` mounted in `index.ts`)

| Method | Path | Who | Body / result |
|---|---|---|---|
| GET | `/api/agents` | any | `{ mine: Agent[], others: PublicAgent[] }` — others = tenant members' agents with `visibility: "tenant"` |
| POST | `/api/agents` | any | create: `{ nickname, harness, authProfile?, models, defaultModel?, thinkingLevel?, avatar? }` |
| PATCH | `/api/agents/:id` | owner | any editable field incl. `requestableModels`, `delegation`, `visibility`, `archived` |
| DELETE | `/api/agents/:id` | owner | only if no sessions reference it; otherwise 409 "archive it instead" |
| GET | `/api/agents/:id/models` | owner, or anyone for requestable | `{ models: ModelInfo[], default?: ModelRef }` resolved via the harness `listModels(profile, ownerId)`; non-owners only get `requestableModels` |

`PublicAgent = { id, ownerId, ownerName, nickname, avatar, harness, requestableModels: (ModelRef & { name: string; cost? })[], acceptsTasks }` — never `authProfile`.

Validation: nickname rules above; `requestableModels ⊆ models` (when `models` isn't `"all"`); `defaultModel ∈ models`.

Every change also appends nothing to the ledger in P5 (agents aren't conversations); P8 adds `agent.update` events for federated projects.

## Sessions

- Session creation accepts `agentId` (and still accepts the old `harness`/`model` fields; if `agentId` is missing, use `defaultAgentOf(user)`). The agent's owner must be the requesting user, else 403 `"Use a task to ask someone else's agent"` (P6).
- Harness, auth profile, default model and thinking level come from the agent; an explicit `model` overrides the default but must pass `resolveAgentModel`.
- Changing the model of a session (`setModel` endpoint) validates against the agent's models.
- In `syncSession` (P2), assistant messages get `agentId = meta.agentId` and `model` (already there); `author` becomes `agentId` instead of `"srv"`.

## Chats

Today a chat has one `sessionKey` and `@pi` means "the chat's pi". Change to one session **per agent** in the chat:

- New table in `chats.sqlite` (migration in `chats.ts` schema): `CREATE TABLE IF NOT EXISTS chat_agents (chat_id TEXT NOT NULL, agent_id TEXT NOT NULL, session_key TEXT, cursor INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (chat_id, agent_id));`
- Migration: for every chat with `session_key`, insert `(chat_id, <agent of that session or the creator's default agent>, session_key, pi_cursor)`. Keep the old columns (read-only) for rollback.
- `POST /chats/:id/messages` body gains `mentions?: { kind: "agent"; agentId: string; model?: ModelRef }[]`. The server trusts only this structured list for agents; free text is display only. Backwards compatibility: if the text contains `@pi` and `mentions` has no agent, treat it as a mention of the **sender's** default agent.
- For each mentioned agent (must be the sender's own in P5; others → 409 with `code: "task_required"` so the UI can offer P6's flow): get or create its chat session (`chat_agents`), prompt it with everything since its own `cursor` (same transcript logic as `piCursor` today), using the mention's `model` for this turn if given (call `setModel` before prompting; record it).
- Agent replies are posted to the chat with the agent as author (store `agentId` in the chat message object; the UI shows avatar + nickname + "· model name").
- `@username` mentions of people stay as they are.

## Web UI

1. **Settings → Agents** page: list your agents (avatar, nickname, harness, default model), create, rename, archive; edit models (checkbox list from `GET /api/agents/:id/models`, plus "all models"), default model, thinking level, requestable models (subset; with a note: *"Only offer models whose provider terms allow you to run them on other people's requests, usually API-key models."*), "Accept task requests" switch, optional per-task cost cap.
2. **Mention dropup** (`mention-composer.tsx`): typing `@` lists people and agents. Agent rows: avatar, nickname, owner ("yours" or the owner's name), harness icon. After picking an agent, the token is `@Agent1` and the dropup switches to that agent's models (own agent: all its models; others: requestable ones); picking one makes the token `@Agent1 / GPT-6.2 Sol`; `Escape` keeps the default model. Store mentions as structured data in the composer state (the same way file/folder references are tracked as tokens) and send them as `mentions`. Deleting the token removes the mention.
3. `parseMessage` keeps working for people; agent mentions come from the structured list. Name collisions (two `Agent1`s) are shown as `Agent1 (joe)` in the dropup and in the token.
4. **Session composer**: the model dropup shows the session's agent ("Agent1 ·") followed by the model; switching agents isn't allowed inside a session (start a new one), switching models is.
5. **Message headers**: assistant messages show `Agent1 · GPT-6.2 Sol` using `agentId`/`model` from the message (the API must pass them through; add them to the message DTO the session view uses, reading from the ledger projection in primary mode or from `syncSession` metadata otherwise — simplest: extend the existing message objects with `beezy: { agentId, model }` when serving).
6. Strings in both locale files.

## Tests (`server/src/agents.test.ts`)

1. Migration creates `Agent1` per user and assigns existing sessions; running it twice changes nothing.
2. Nickname validation and per-owner uniqueness (case-insensitive); two owners may both have `Agent1`.
3. Creating a session with someone else's agent → 403.
4. `resolveAgentModel` accepts listed models, rejects others; `"all"` accepts any available model.
5. Chat: sender mentions own agent with a model → that agent's session is prompted with that model; the reply carries `agentId`; two different agents in one chat keep separate sessions and cursors.
6. Legacy `@pi` text without structured mentions → sender's default agent.
7. Mentioning another user's agent → 409 `task_required`.
8. `GET /api/agents` never returns `authProfile` of other people's agents.

## Acceptance

- [ ] Existing users see `Agent1` with their current harness/model; nothing else changes for them.
- [ ] Renaming an agent updates old message headers (headers resolve names at render time by `agentId`).
- [ ] Changing an agent's default model doesn't change its id, its sessions or old message headers' model labels.
- [ ] `docs/app-guide.md` (or a new `docs/agents.md`) explains agents and mentions.

## Implementation notes

- Implemented in `agents.ts` (migration `ensureAgents`, routes, `resolveAgentModel`) and wired
  into session creation (own-agent guard with the specified 403 wording) and `syncSession`
  (`agentId` author for assistant messages).
- Chats gained `chat_agents` (one session + cursor per agent) and structured `mentions`;
  a typed `@Nickname` also resolves server-side. Mentioning another person's agent returns
  `409 {code:"task_required"}`; the web dropup lists agents (own first) and sends structured
  mentions, with an `@Nickname / model` text form when a model is picked in later UI work.
- Web: Settings → Agents section (list, create, archive/restore, visibility, accepts-tasks).
