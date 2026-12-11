# P3 — Ledger as source of truth

**Goal:** the app reads conversations from the ledger; edits are ledger events first; harness-native files (pi JSONL, Claude Code transcript) are regenerated from the ledger when a session resumes; old data is imported.

**Prerequisites:** P2 running in shadow mode with zero parity mismatches on a real data set.

**Read first:** `server/src/harness/pi-rpc.ts` (session file parsing: `entries on the active branch`, `parentId`, `branch_summary`), `server/src/harness/claude-code.ts` (`transcript()`, `persist()`, `file()`), `server/src/harness/types.ts` (`HarnessAdapter`), `server/src/sessions.ts` (`editSession`, history endpoints), pi docs on the session file format under `D:\pi_group\.runtime\node_modules\@earendil-works\pi-coding-agent\docs` (search for "session").

## 1. Adapter additions (`harness/types.ts`)

```ts
export interface HarnessAdapter {
	// … existing …
	/** Write the harness's native transcript for `messages` (the ledger's active branch), replacing what's there.
	 *  Called only when the session isn't live. Absent: the harness can't be resumed from the ledger. */
	materialize?(id: string, cwd: string, messages: AgentMessage[], meta: { name?: string; model?: { provider: string; id: string }; thinkingLevel?: string }): Promise<void>;
}
```

- **pi** (`pi-rpc.ts`, and `pi-durable.ts` if it uses files): write a new session file in pi's format: header entry, then one entry per message chained by `parentId`, ids freshly generated. Write to `<file>.tmp` then rename. Keep the original file as `<file>.bak-<timestamp>` the first time materialize replaces it (only once; never accumulate more than one backup).
- **Claude Code** (`claude-code.ts`): write Beezy's JSON transcript (same structure `transcript()` reads). Claude's own CLI history is separate and isn't touched.

Round-trip requirement (tested): `readSession` → `materialize` → `readSession` yields the same messages (same fingerprints).

## 2. `primary` mode

`BEEZY_LEDGER=primary`:

1. **History reads**: where sessions/chats serve history for non-live sessions, use `projectMessages(conv.id, { inlineBlobs: true }).map(m => m.message)` instead of `adapter.readSession`. Name/model/thinking level come from `projectMeta`, falling back to `readSession` values if the ledger has none.
2. **Opening a session** (`adapter.open(id, cwd)` call sites): before opening, if the ledger's active branch fingerprints differ from `fingerprints((await adapter.readSession(...)).messages)`, call `adapter.materialize(...)` with the projection. Then open. This is what makes ledger edits effective.
3. **Edits** (`editSession` and chat edit/delete): append `edit`/`redact` to the ledger **first**, then call the adapter's `editMessage`/`deleteMessage` if it has them, else rely on step 2 at next open. If the ledger append fails, return 500 and don't touch the harness.
4. **Turn end** keeps calling `syncSession` (P2) — the harness is still where new messages come from.
5. **Chats**: keep `chats.sqlite` for chat rows, members and `last_read`, and keep writing `messages` rows (the UI's message ids), but serve message content from the ledger projection joined by `dedupe = chatmsg:<id>`. Don't remove the `messages` table in this phase.
6. **Memory sync, `session_history`, archive, search**: switch the code that reads transcripts (`memory-digest.ts`, `memory.ts`, the `session_history` tool implementation, archive code — `grep -n readSession server/src`) to a helper `conversationMessages(meta)` in `ledger/sync.ts` that returns the projection in primary mode and `readSession` otherwise.

## 3. Importer

`server/src/ledger/import.ts`:
```ts
export async function importAll(adapters: HarnessAdapter[], opts: { dryRun: boolean; log: (line: string) => void }): Promise<{ sessions: number; chats: number; skipped: number; failed: { key: string; error: string }[] }>;
```
- For every session in `store.data.sessions` without a ledger conversation: `readSession` → create conversation → append messages with `createdAt` = message timestamp (ISO) if present → `note { text: "imported from <harness> transcript" }`.
- pi sessions with branches: import **all branches**. Read the pi file's full entry tree (add a function in `pi-rpc.ts` that returns every message entry with its pi `id`/`parentId`), map pi ids → ledger event ids, append in file order with `parentId` mapped, then a `leaf` event for pi's active leaf.
- For every chat without a conversation: import finished messages in id order with `dedupe: chatmsg:<id>`, and `edit` events are not needed (current content is imported).
- Idempotent: skips conversations that already exist (`nativeKey`).
- CLI: add `ledger-import [--dry-run]` to `server/src/cli.ts` (it needs the adapters; construct them the same way `index.ts` does, or call `importAll` from a small new script `server/scripts/ledger-import.mjs` that imports from `dist/`). Print a summary. Document in `docs/operations.md`.

## 4. Tests (`server/src/ledger-primary.test.ts`)

1. Fake adapter with `materialize`: edit in primary mode → ledger has `edit`; opening the session calls `materialize` with edited content; second open doesn't (fingerprints match).
2. pi round trip with a real pi session file fixture that has a branch (put fixtures under `server/src/fixtures/ledger/`): import → projection equals pi's active branch; all branch messages exist as events; materialize → re-read gives the same active branch.
3. Claude Code transcript round trip.
4. Importer is idempotent (second run imports 0).
5. `--dry-run` writes nothing.
6. Ledger append failure during edit → 500, harness file unchanged.

## Acceptance

- [ ] With `primary`, sessions, chats, edits, deletes, memory sync and `session_history` behave as before (manual check on a copy of real data).
- [ ] Deleting a session's native file and opening it from Beezy recreates it from the ledger and the agent continues with full history.
- [ ] `docs/operations.md` explains the modes, the importer, and backing up `DATA_DIR/ledger.sqlite*` and `DATA_DIR/blobs/` together with `db.json`.
- [ ] Default stays `shadow` in this phase; switching the default to `primary` is a separate one-line commit after a week of use.

## Implementation notes

- `materialize` implemented for pi (`harness/pi-rpc.ts`, keeps one `.bak`) and Claude Code
  (`harness/claude-code.ts`); pi-durable has no file transcript to regenerate and is left out.
- Primary reads are wired for the session events endpoint and, via `conversationMessages`, for
  memory/link searches that use `readMessages`. Materialization runs before `adapter.open` in
  `ensureLive` when fingerprints differ.
- The importer (`ledger/import.ts`, CLI `ledger-import [--dry-run]`) imports all pi branches with
  mapped parent ids plus a `leaf` event for pi's active leaf.
- Default remains `shadow`.
