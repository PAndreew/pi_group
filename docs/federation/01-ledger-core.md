# P1 — Ledger core

**Goal:** a Beezy-owned, append-only, hash-chained event store in SQLite, with a projection that turns events into a message list. Nothing in the app uses it yet (that's P2).

**Prerequisites:** none.

**Read first:** `server/src/ports/index.ts` (SqlDatabase), `server/src/ports/node.ts` (how `openSql` opens `node:sqlite`), `server/src/chats.ts` lines 55–100 (how an existing SQLite store sets up its schema and WAL), `server/src/harness/types.ts` (`AgentMessage`, `UsageRecord`), `server/src/authorship.ts` (message fingerprints).

## Files

| File | Content |
|---|---|
| `server/src/ledger/ids.ts` | `ulid()`, `newId(prefix)` |
| `server/src/ledger/canonical.ts` | `canonicalJson(value)`, `sha256Hex(text)` |
| `server/src/ledger/types.ts` | TypeScript types and zod schemas of events |
| `server/src/ledger/db.ts` | opening the database, schema, migrations, `transaction()` |
| `server/src/ledger/ledger.ts` | public API: create conversation, append, read, verify |
| `server/src/ledger/projection.ts` | `projectMessages()` |
| `server/src/ledger/blobs.ts` | content-addressed blob storage |
| `server/src/ledger/index.ts` | re-exports the public API |
| `server/src/ledger.test.ts` | tests |

## 1. Ids (`ids.ts`)

```ts
/** 26-char Crockford base32 ULID: 48-bit ms timestamp + 80 random bits. Lexicographically sortable by time. */
export function ulid(now = Date.now()): string;
/** e.g. newId("cnv") -> "cnv_01J9Z…" ; newId("evt") -> "evt_01J9Z…" */
export function newId(prefix: "cnv" | "evt" | "agt" | "tsk" | "inv"): string;
```

- Alphabet: `0123456789ABCDEFGHJKMNPQRSTVWXYZ`.
- Time part: 10 chars encoding `now` (big-endian, 5 bits per char). Random part: 16 chars from `crypto.randomBytes(10)`.
- No monotonic guarantee needed; ordering inside a conversation comes from `seq`, not from ids.

## 2. Canonical JSON and hashing (`canonical.ts`)

```ts
/** Deterministic JSON: object keys sorted by UTF-16 code unit order, recursively; no whitespace;
 *  `undefined` properties dropped; arrays keep order. Throws on NaN, Infinity, bigint, functions, symbols, cycles. */
export function canonicalJson(value: unknown): string;
export function sha256Hex(text: string | Uint8Array): string;
```

Implementation sketch:
```ts
function canon(v: unknown, seen: Set<object>): string {
	if (v === null) return "null";
	if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
	if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("Non-finite number"); return JSON.stringify(v); }
	if (Array.isArray(v)) { /* cycle check */ return "[" + v.map(x => x === undefined ? "null" : canon(x, seen)).join(",") + "]"; }
	if (typeof v === "object") { /* cycle check */ const keys = Object.keys(v).filter(k => (v as any)[k] !== undefined).sort();
		return "{" + keys.map(k => JSON.stringify(k) + ":" + canon((v as any)[k], seen)).join(",") + "}"; }
	throw new Error(`Cannot canonicalize ${typeof v}`);
}
```
(`undefined` inside arrays becomes `null`, matching `JSON.stringify`.)

## 3. Types (`types.ts`)

```ts
import type { AgentMessage, UsageRecord } from "../harness/types.js";

export type ConversationKind = "session" | "chat" | "task" | "project";

export interface Conversation {
	id: string;              // "cnv_…" locally; federated form is `${id}@${host}` (P8)
	tenantId: string;
	projectId?: string;
	kind: ConversationKind;
	harness?: string;        // sessions only: "pi", "claude-code", …
	nativeKey?: string;      // "pi:<id>", "claude-code:<id>", "chat:<chatId>", "task:<taskId>"
	ownerId?: string;        // local user id
	host: string;            // "local" until P7 gives the server a domain
	createdAt: string;       // ISO
	headSeq: number;         // 0 when empty
	headHash: string;        // genesis hash when empty
}

/** Principals, as strings: "usr:<localUserId>", "agt_<ulid>", "srv", or (P7+) "@name@domain" / "agt_…@domain". */
export type Principal = string;

export interface LedgerEvent<T extends EventType = EventType> {
	conversationId: string;
	seq: number;             // 1, 2, 3, … per conversation, no gaps
	id: string;              // "evt_…", globally unique
	parentId?: string;       // previous event on the same branch (messages only; see §6)
	origin: string;          // server that authored it: "local" until P7
	author: Principal;
	type: T;
	body: EventBodies[T];
	createdAt: string;       // ISO, set by the appender
	prevHash: string;
	hash: string;
	sig?: string;            // P7+: base64 Ed25519 signature of `hash` by `origin`
	dedupe?: string;         // optional idempotency key, unique per conversation
}

export interface MessageBody {
	/** The harness message, with large binary content moved to blobs (see §8). */
	message: AgentMessage;
	agentId?: string;                          // P5
	model?: { provider: string; id: string };  // model that produced an assistant message
	initiator?: Principal;                     // P6: who started the run this belongs to
	requestedBy?: Principal;                   // P6: who asked for it, when different
	/** Stable fingerprint of the harness message (see P2), used to match harness history to ledger history. */
	fingerprint?: string;
}

export interface EventBodies {
	"conversation.created": { kind: ConversationKind; harness?: string; nativeKey?: string; title?: string; cwd?: string };
	"message": MessageBody;
	"edit": { target: string; message: AgentMessage };      // target = event id of a "message"
	"redact": { target: string; reason?: string };            // hides a "message" (or an "edit")
	"leaf": { eventId: string };                              // makes eventId the active branch tip
	"meta": { title?: string; model?: { provider: string; id: string }; thinkingLevel?: string; projectId?: string | null };
	"usage": { records: UsageRecord[] };
	"checkpoint": { commit: string; phase: "before" | "after"; turnOf?: string };   // P4
	"member.add": { principal: Principal; access: "read" | "write"; visibleFromSeq: number };  // P8
	"member.remove": { principal: Principal };                                       // P8
	"note": { text: string };                                 // free-form system note (e.g. "imported from pi file")
}
export type EventType = keyof EventBodies;

/** What callers pass to append; the ledger fills in seq, id, createdAt, hashes. */
export interface EventDraft<T extends EventType = EventType> {
	type: T;
	author: Principal;
	body: EventBodies[T];
	parentId?: string;
	dedupe?: string;
	id?: string;          // only for replicas (P8) that receive host-assigned ids
	createdAt?: string;   // only for imports (P3) and replicas (P8)
}
```

Also export zod schemas `eventBodySchemas: { [K in EventType]: z.ZodType<EventBodies[K]> }` and validate every draft's body in `appendEvents`. Use `.passthrough()`/`z.record` for `message` (AgentMessage is loose) but require `message.role` to be a non-empty string.

## 4. Database (`db.ts`)

```ts
export function ledgerDb(): SqlDatabase;        // opens once: platform().openSql("ledger"), runs migrations
export function closeLedger(): void;            // for shutdown and tests
export function transaction<T>(fn: () => T): T; // BEGIN IMMEDIATE … COMMIT / ROLLBACK; nested calls run inline
```

On open: `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;` then migrations.

### Schema v1

```sql
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS conversations (
	id TEXT PRIMARY KEY,
	tenant_id TEXT NOT NULL,
	project_id TEXT,
	kind TEXT NOT NULL CHECK (kind IN ('session','chat','task','project')),
	harness TEXT,
	native_key TEXT UNIQUE,
	owner_id TEXT,
	host TEXT NOT NULL DEFAULT 'local',
	created_at TEXT NOT NULL,
	head_seq INTEGER NOT NULL DEFAULT 0,
	head_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_by_tenant ON conversations (tenant_id, kind);
CREATE INDEX IF NOT EXISTS conversations_by_project ON conversations (project_id);

CREATE TABLE IF NOT EXISTS events (
	conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	seq INTEGER NOT NULL,
	id TEXT NOT NULL UNIQUE,
	parent_id TEXT,
	origin TEXT NOT NULL,
	author TEXT NOT NULL,
	type TEXT NOT NULL,
	body TEXT NOT NULL,          -- canonicalJson(body)
	prev_hash TEXT NOT NULL,
	hash TEXT NOT NULL,
	sig TEXT,
	dedupe TEXT,
	created_at TEXT NOT NULL,
	PRIMARY KEY (conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS events_by_type ON events (conversation_id, type, seq);
CREATE UNIQUE INDEX IF NOT EXISTS events_dedupe ON events (conversation_id, dedupe) WHERE dedupe IS NOT NULL;

CREATE TABLE IF NOT EXISTS blobs (
	sha256 TEXT PRIMARY KEY,
	size INTEGER NOT NULL,
	mime TEXT,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cursors (
	conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	principal TEXT NOT NULL,
	seq INTEGER NOT NULL,
	PRIMARY KEY (conversation_id, principal)
);

-- P8 uses these; create them now so the schema is stable.
CREATE TABLE IF NOT EXISTS outbox (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	peer TEXT NOT NULL,
	conversation_id TEXT NOT NULL,
	seq INTEGER NOT NULL,
	attempts INTEGER NOT NULL DEFAULT 0,
	next_at INTEGER NOT NULL,
	last_error TEXT,
	UNIQUE (peer, conversation_id, seq)
);
CREATE TABLE IF NOT EXISTS inbox_seen (event_id TEXT PRIMARY KEY, received_at TEXT NOT NULL);
```

Migration runner: read `schema_version` (insert `0` if empty); for each migration with a higher number, run it inside `transaction()` and update the version. Migration 1 = the SQL above. Later phases append migrations; never edit migration 1 after it ships.

`transaction()`: keep a module-level depth counter. Depth 0 → `exec("BEGIN IMMEDIATE")`, run `fn`, `exec("COMMIT")`; on throw `exec("ROLLBACK")` and rethrow. Depth > 0 → just run `fn`. `fn` must be synchronous (no `await` inside; node:sqlite is synchronous).

## 5. Public API (`ledger.ts`)

```ts
export function genesisHash(conversationId: string): string;   // sha256Hex("beezy-ledger-v1:" + conversationId)

export function createConversation(input: {
	kind: ConversationKind; tenantId: string; projectId?: string; harness?: string;
	nativeKey?: string; ownerId?: string; host?: string; title?: string; cwd?: string; author: Principal;
	id?: string;            // replicas only
}): Conversation;
// Inserts the row AND appends a first "conversation.created" event, in one transaction.
// If nativeKey is given and already exists, returns the existing conversation (idempotent).

export function getConversation(id: string): Conversation | undefined;
export function conversationByNativeKey(nativeKey: string): Conversation | undefined;
export function listConversations(filter: { tenantId: string; kind?: ConversationKind; projectId?: string }): Conversation[];

export function appendEvents(conversationId: string, drafts: EventDraft[]): LedgerEvent[];
// One transaction. For each draft, in order:
//  - validate body with eventBodySchemas[type]
//  - if draft.dedupe is set and an event with the same (conversation, dedupe) exists: skip it and
//    return the existing event in its place (idempotent)
//  - seq = headSeq + 1; id = draft.id ?? newId("evt"); createdAt = draft.createdAt ?? now ISO
//  - origin = "local" (P7 changes this to the server domain)
//  - prevHash = headHash; hash = eventHash(...) (below)
//  - insert; headSeq/headHash updated in the conversations row
// Returns the stored events (including skipped duplicates' existing events).

export function appendEvent<T extends EventType>(conversationId: string, draft: EventDraft<T>): LedgerEvent<T>;

export function readEvents(conversationId: string, opts?: { afterSeq?: number; limit?: number; types?: EventType[] }): LedgerEvent[];
// Ordered by seq ascending. limit default 1000, max 5000.

export function eventById(id: string): LedgerEvent | undefined;

export function verifyChain(conversationId: string): { ok: true } | { ok: false; seq: number; reason: string };
// Recompute every hash from genesis; compare prev_hash and hash; check seq has no gaps.

export function setCursor(conversationId: string, principal: Principal, seq: number): void;
export function getCursor(conversationId: string, principal: Principal): number;  // 0 when unset

export function deleteConversation(id: string): void;  // CASCADE removes events and cursors
```

### Hash

```ts
export function eventHash(e: Omit<LedgerEvent, "hash" | "sig">): string {
	return sha256Hex(e.prevHash + "\n" + canonicalJson({
		v: 1, conversationId: e.conversationId, seq: e.seq, id: e.id, parentId: e.parentId,
		origin: e.origin, author: e.author, type: e.type, body: e.body, createdAt: e.createdAt, dedupe: e.dedupe,
	}));
}
```
`body` is stored as `canonicalJson(body)` and parsed with `JSON.parse` on read. Row ↔ object mapping lives in one function `rowToEvent(row)`; `undefined` optional fields become SQL `NULL` and back.

## 6. Branches and the active branch

- Only `message` events take part in branching. Every `message` event's `parentId` is the id of the `message` event it follows on its branch, or absent for the first message.
- `appendEvents` with a `message` draft that has **no** `parentId` sets it automatically to the **current active leaf** (below). Callers pass an explicit `parentId` only to create a branch.
- **Active leaf**: the target of the most recent `leaf` event, if that event is newer than every `message` event; otherwise the most recent `message` event. Implement `activeLeaf(conversationId): string | undefined` with two queries.
- When a `message` is appended with an explicit `parentId` that isn't the active leaf (a branch), the new message becomes the active leaf automatically (it's the newest message). No extra `leaf` event is needed.

## 7. Projection (`projection.ts`)

```ts
export interface ProjectedMessage {
	eventId: string;
	seq: number;
	message: AgentMessage;    // after edits; blobs resolved back to inline data only if opts.inlineBlobs
	author: Principal;
	agentId?: string;
	model?: { provider: string; id: string };
	initiator?: Principal;
	requestedBy?: Principal;
	fingerprint?: string;
	edited: boolean;
	createdAt: string;
}

export function projectMessages(conversationId: string, opts?: { inlineBlobs?: boolean; fromSeq?: number }): ProjectedMessage[];
```

Algorithm:
1. Load all events of the conversation (`readEvents` in pages until done).
2. Build `messages: Map<eventId, LedgerEvent<"message">>`, `edits: Map<targetId, LedgerEvent<"edit">>` (latest edit by seq wins), `redacted: Set<eventId>` (from `redact` events; a redacted edit is ignored, falling back to the previous edit or the original).
3. Walk from `activeLeaf` back through `parentId` to the root; reverse → the active branch.
4. Drop redacted messages; apply edits (`message` replaced by the edit's `message`, `edited: true`).
5. `fromSeq`: drop messages whose original `seq` < `fromSeq` (used by P8 history cutoffs).
6. `inlineBlobs`: replace blob references with inline data (§8).

Also export `projectMeta(conversationId): { title?: string; model?: {provider: string; id: string}; thinkingLevel?: string; projectId?: string | null }` — the fields of all `meta` events merged in seq order (later wins; `null` clears `projectId`).

## 8. Blobs (`blobs.ts`)

Large binary data (images in messages; later files) is stored once by content hash.

```ts
export function putBlob(data: Uint8Array, mime?: string): { sha256: string; size: number };
export function getBlob(sha256: string): Uint8Array | undefined;
export function hasBlob(sha256: string): boolean;
export function blobPath(sha256: string): string;  // config.dataDir/blobs/<first 2 hex>/<rest>
```

- Write to a temp file in the same folder, then `rename` (atomic); skip if it exists. Insert the `blobs` row with `INSERT OR IGNORE`.
- Validate `sha256` is 64 lowercase hex characters before touching the filesystem.

Message content rewriting (used by P2 when ingesting):
```ts
/** Replace inline base64 images (content blocks {type:"image", data, mimeType}) bigger than 16 KiB with
 *  {type:"image", blob: sha256, mimeType, size}. Returns a new message; never mutates the input. */
export function externalizeBlobs(message: AgentMessage): AgentMessage;
/** The reverse; unknown blobs stay as references. */
export function inlineBlobs(message: AgentMessage): AgentMessage;
```
Look at how `harness/types.ts` / pi messages represent images (`content` arrays with `{ type: "image", data, mimeType }`) and handle `message.content` being a string, an array, or absent.

## 9. Tests (`server/src/ledger.test.ts`)

Use a temporary `DATA_DIR` the way other tests do (look at `chats.test.ts` setup: they create a temp dir with `mkdtempSync` and set env vars **before** importing modules). Call `closeLedger()` in `after()`.

Cases (each its own `test()`):
1. `canonicalJson` sorts keys recursively, drops `undefined`, keeps array order, throws on `NaN` and cycles; two objects with the same content in different key order produce identical strings.
2. `ulid()` is 26 chars of the alphabet; two ids made 2 ms apart sort in time order.
3. `createConversation` appends `conversation.created` at seq 1; `headSeq` = 1; calling again with the same `nativeKey` returns the same id and doesn't add events.
4. `appendEvents` with 3 drafts → seq 2,3,4, each `prevHash` equals the previous `hash`; `verifyChain` ok.
5. Tampering: update one row's `body` via raw SQL → `verifyChain` returns `{ok:false, seq}` with that seq.
6. Dedupe: appending the same `dedupe` twice stores one event and returns the same id both times.
7. Invalid body (e.g. `message` without `role`) throws and leaves `headSeq` unchanged (transaction rolled back), including when it's the 2nd draft of a batch (the 1st must not be stored either).
8. Branching: messages A→B→C; then append D with `parentId: B.id` → active branch is A,B,D; then append `leaf {eventId: C.id}` → active branch A,B,C; then append E (no parentId) → A,B,C,E.
9. Edits and redactions: edit B twice → projection shows the second edit, `edited: true`; redact the second edit → shows the first edit; redact B → B disappears.
10. `fromSeq` cutoff drops earlier messages.
11. Blobs: a message with a 20 KiB image → `externalizeBlobs` replaces data with a ref; `putBlob` file exists at `blobPath`; `inlineBlobs` restores identical data; a 1 KiB image stays inline.
12. `projectMeta` merges titles and clears `projectId` with `null`.
13. Cursors: unset → 0; set/get round trip.

## Acceptance

- [ ] `npm run typecheck` and `npm test` pass.
- [ ] No existing file changed except (if needed) `ports/node.ts` to support `openSql("ledger")` — it should already work for any name.
- [ ] `ledger` database file appears in `DATA_DIR` only when the ledger is first used.
- [ ] All public functions have a one-line doc comment.

## Implementation notes

- Implemented as specified. Migrations 2–4 (event `kid`, federation tables, `fed_calls`) were
  created up front in `ledger/db.ts` so later phases did not need to edit migration 1.
- `insertReplicatedEvent`, room-member projection upkeep and outbox enqueue on append live in
  `ledger.ts` (needed already by the P8 wire tests); replica conversations reject local appends.
