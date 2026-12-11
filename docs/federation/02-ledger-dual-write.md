# P2 — Ledger dual-write

**Goal:** every session and chat is also written to the ledger while the old stores (pi JSONL, Claude Code transcripts, `chats.sqlite`, `db.json`) remain the source of truth. A parity check proves both agree.

**Prerequisites:** P1.

**Read first:** `server/src/sessions.ts` (class with `attach()`, `observe()`, `finish()`; `editSession`, `locatePrompt`, `deleteFromSession`), `server/src/chats.ts` (`insert`, `update`, routes `POST /chats/:id/messages`, `…/edit`, `DELETE …/messages/:messageId`, `DELETE /chats/:id`), `server/src/authorship.ts` (`attributeMessages`, `messageKeys`), `server/src/store.ts` (`SessionMeta`).

## Config

Add to `config.ts`: `ledgerMode: env("BEEZY_LEDGER", "shadow") as "off" | "shadow" | "primary"`. In P2 only `off` and `shadow` are used. With `off`, nothing in this phase runs. Every hook below starts with `if (config.ledgerMode === "off") return;` and is wrapped in `try/catch` that logs `console.error("ledger:", …)` and **never throws into the caller**: in shadow mode a ledger bug must not break sessions or chats.

## New file `server/src/ledger/sync.ts`

```ts
/** Fingerprint of one harness message: same idea as authorship.ts messageKeys (role, timestamp, content hash, occurrence). */
export function fingerprints(messages: AgentMessage[]): string[];

/** The ledger conversation of a session, created on first use. */
export function sessionConversation(meta: SessionMeta): Conversation;
// createConversation({ kind:"session", tenantId: meta.tenantId ?? "work", projectId: meta.projectId, harness: meta.harness,
//   nativeKey: meta.key, ownerId: meta.ownerId, author: meta.ownerId ? `usr:${meta.ownerId}` : "srv", title: meta.name, cwd: relative cwd })

/** Bring the ledger in line with the harness's current message list (active branch). */
export function syncSession(meta: SessionMeta, messages: AgentMessage[], context?: { model?: {provider: string; id: string} }): { appended: number; branched: boolean };
```

### `syncSession` algorithm

1. `conv = sessionConversation(meta)`; `projected = projectMessages(conv.id)`; `fps = fingerprints(messages)`.
2. `k` = length of the longest common prefix where `projected[i].fingerprint === fps[i]`.
3. If `k === projected.length`: append `messages[k..]` as `message` events (no `parentId`; they extend the active leaf).
4. Else (history diverged, e.g. pi branched, or an edit happened outside Beezy): append `messages[k..]` as a **branch**: the first new message gets `parentId = projected[k-1]?.eventId` (absent if `k === 0`; then also append nothing else for the root — a message with no parent while others exist is allowed and becomes the active leaf). If `messages.length === k` (harness history is a strict prefix: messages were removed), append a `leaf` event pointing at `projected[k-1].eventId` (or skip if `k === 0`). Return `branched: true`.
5. Each appended message: body `{ message: externalizeBlobs(m), fingerprint: fps[i], model: m.role === "assistant" ? (modelOf(m) ?? context?.model) : undefined }`; `author` = for `user` messages, the attributed author from `attributeMessages(meta.authorship, messages)[i]` → `usr:<id>`, else `usr:<ownerId>`; for assistant/tool messages `agt:pending` is **not** used — use `"srv"` until P5 sets agents. `dedupe` = `${fps[i]}` (fingerprints include occurrence, so they're unique per branch position; on a branch use `${parentEventId}/${fps[i]}`).
6. `modelOf(m)`: pi assistant messages carry `provider` and `model` fields; read them if present (check a real pi message in a test fixture or in `pi-rpc.ts`).

Edits made *by Beezy* must arrive as `edit`/`redact` events **before** the next `syncSession`, so the fingerprints match again (see hooks 3–4).

## Hooks

1. **Turn end** — in `sessions.ts` `observe()`, right where a run finishes (the branch that calls `this.finish(key, …)` after `was && !running`), call `syncSession(store.session(key)!, live.state.messages, { model: live.state.model })`. Also call it on `event.type === "state"` when `!event.state.running` and the session has no ledger conversation yet (first attach of an existing session).
2. **Reading a stored session** — where the sessions API serves a non-live session's messages from `adapter.readSession()`, call `syncSession(meta, stored.messages)` after reading (cheap when nothing changed: only a prefix compare).
3. **Edit** — in `editSession`, after the adapter succeeded: find the projected message at `target.index` (`projectMessages(conv.id)[target.index]`; verify its fingerprint equals `fingerprints(stored.messages)[target.index]`, else skip and log) and append `edit { target: eventId, message: {...message, content} }` with `author: usr:<editing user>` (pass the user in; `editSession` callers know it — add an optional `actor?: string` parameter). For `remove`: append `redact { target: eventId }`.
4. **Chats** — in `chats.ts`:
   - `insert(chatId, message, extra)`: if `extra.status` is undefined or not `"working"`, append a `message` event to the chat's conversation (`nativeKey: "chat:" + chatId`, kind `chat`, created on first use with `ownerId = chat.createdBy`). `author` = `usr:<sender id>` for human messages (the message object carries the author; check how `insert` callers pass it), `"srv"` for pi messages. `dedupe: "chatmsg:" + rowId`.
   - `update(message)`: when `message.status` becomes `done`, `error` or `aborted`, append the finished pi message with `dedupe: "chatmsg:" + message.id` (so it's written once).
   - Edit route: append `edit` with `target` = the event whose `dedupe` is `chatmsg:<id>` (add `eventByDedupe(conversationId, dedupe)` to the ledger API).
   - Delete-message route: append `redact`.
   - Delete-chat route: `deleteConversation`.
5. **Session metadata** — when a session is renamed or moved to a project (find `name =` / `projectId =` assignments in `sessions.ts` and `projects.ts`), append a `meta` event.
6. **Session deletion** — when a session is really deleted (not hidden), `deleteConversation`.
7. **Usage** — skip in P2. (P6 needs per-task usage; it reads `adapter.usageRecords` directly.)

## Parity check

`server/src/ledger/parity.ts`:
```ts
export async function checkParity(adapters: HarnessAdapter[], opts?: { tenantId?: string; limit?: number }): Promise<{
	checked: number; mismatches: { key: string; reason: string; index?: number }[];
}>;
```
For each session in `store.data.sessions` (not deleted; optionally filtered): `stored = adapter.readSession(id, cwd)`; compare `fingerprints(stored.messages)` with `projectMessages(conv).map(m => m.fingerprint)`; also compare edited content (`canonicalJson(inlineBlobs(projected.message).content) === canonicalJson(stored.messages[i].content)`). For each chat: compare `chatMessages(id)` (finished ones) with the projection, in order, by content.

Route (admin only): `GET /api/admin/ledger/parity` → the result. Mount in `sessions.ts` route function (it has the adapters).

## Tests (`server/src/ledger-sync.test.ts`)

Use the fake harness pattern from `chats.test.ts`. Cases:
1. A session with 2 turns → ledger has 4 message events; second sync without changes appends nothing.
2. Harness history becomes a different tail (simulate pi branch: replace last 2 messages) → `branched: true`; projection equals the new harness list.
3. Harness history truncated → `leaf` event; projection equals the shorter list.
4. Beezy edit via `editSession` → `edit` event; next `syncSession` appends nothing; projection content equals edited content.
5. Beezy delete → `redact`; projection lacks it; next sync appends nothing.
6. Chat: human message, pi reply moving `working` → `done` → exactly 2 events; edit and delete produce `edit`/`redact`.
7. `BEEZY_LEDGER=off` → no `ledger` database file is created.
8. A thrown error inside the ledger (e.g. stub `appendEvents` to throw) doesn't break the chat request (it still returns 200).
9. `checkParity` reports zero mismatches after cases 1–6, and one mismatch after you corrupt a projected message via raw SQL.

## Acceptance

- [ ] Shadow mode is the default; a full manual session (pi and Claude Code) and a chat with an edit and a delete give `GET /api/admin/ledger/parity` → no mismatches.
- [ ] No user-visible change.
- [ ] Ledger errors are logged, never shown to users.

## Implementation notes

- Hooks landed in `sessions.ts` (turn end in `Hub.observe`, stored-session reads, `editSession`,
  rename, real deletion) and `chats.ts` (`insert`/`update`, edit/delete routes, chat deletion);
  all are no-ops and error-swallowing when `BEEZY_LEDGER=off`, and errors are logged, never shown.
- Fingerprint prefix matching compares against the *edited* projection when a message was edited
  through Beezy, so an edit event round-trips to "appended: 0" on the next sync instead of
  re-appending the edited message as a branch.
- Parity additionally compares chat content via `checkChatParity`; the route compares sessions.
