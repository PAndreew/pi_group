# P8 — Federated projects

**Goal:** a project owner invites people from peered servers. Their servers get replicas of the project's rooms (sessions and chats), limited by the history cutoff the owner chose per person. Phase 8a is read-only for remote members; 8b lets them post, mention people and react.

**Prerequisites:** P3 (ledger is primary), P7.

**Read first:** `server/src/projects.ts` (`Project`, `memberIds`, moving sessions/chats into projects), `server/src/chats.ts`, `server/src/live-redaction.ts` and vault redaction, `server/src/memory.ts` (consolidation inputs), P1–P7 specs.

## Concepts

- **Host**: the server where the project lives. It owns the authoritative ledger conversations of the project and its rooms. It assigns every `seq`.
- **Replica**: a member server's local copy: a local `Project` record with `federation.role = "replica"` and ledger conversations with `host = <host domain>` and the host's conversation ids.
- **Federated id**: `<conversationId>@<hostDomain>`. Replicas store conversations under the **same `id`** as the host (ids are globally unique ULIDs) with `host` set; the `@host` suffix is used only on the wire and in URLs.
- **Members**: local users and shadow users. Remote members' servers are the project's **member servers**.

## Data model changes

`Project` (projects.ts):
```ts
federation?: {
	role: "host" | "replica";
	host: string;                       // domain of the host (own domain when role = host)
	conversationId: string;             // ledger conversation (kind "project") holding member events
	remoteMembers: { principal: string; server: string; access: "read" | "write"; history: HistoryChoice; addedAt: string }[];
	settings: { agentsAllowed: boolean; shareToolOutput: boolean; defaultHistory: HistoryChoice };
};
type HistoryChoice = "none" | { days: number } | "all";
```

Ledger migration 3:
```sql
ALTER TABLE conversations ADD COLUMN federated INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS room_members (
	conversation_id TEXT NOT NULL, principal TEXT NOT NULL, server TEXT NOT NULL,
	access TEXT NOT NULL, visible_from_seq INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (conversation_id, principal)
);
```
`room_members` is a projection of `member.add`/`member.remove` events kept up to date on append (host and replicas).

New event types in `EventBodies`:
```ts
"project.room": { conversationId: string; kind: "session" | "chat"; title?: string; removed?: boolean };  // on the project conversation
"reaction": { target: string; emoji: string; on: boolean };
"agent.card": { agentId: string; owner: Principal; nickname: string; avatar?: string; harness: string; provider: string;
                requestableModels: { provider: string; id: string; name: string }[]; acceptsTasks: boolean };  // P9 uses it
```

## History cutoff

Choice → `visibleFromSeq` at the moment of adding, **per room**:
- `none` → `headSeq + 1` of the room.
- `{ days: N }` → seq of the first event with `createdAt ≥ now − N days` (or `headSeq + 1` if none).
- `all` → `1`.
For rooms added to the project **later**, every existing member gets `visibleFromSeq = 1` for rooms that were created inside the project, and the project's `defaultHistory` applied to rooms **moved in** from outside.

The host sends a member server only events with `seq ≥ min(visibleFromSeq of that server's members in the room)`. If two members from the same server have different cutoffs, the server gets events from the lower one and **must** itself enforce each local member's cutoff when serving its UI (`projectMessages(…, { fromSeq })`). The `conversation.created` event (seq 1) is always sent so replicas can create the conversation.

Widening a member's history = a new `member.add` with lower `visibleFromSeq`; the host then sends the missing range. Narrowing is not offered (UI explains that history already sent can't be taken back).

## Egress filter (`server/src/federation/egress.ts`)

Redacting an event after it's hashed would break the hash chain, so for federated conversations the filter runs **before appending**: the stored event *is* the shared event.

```ts
/** Applied by appendEvents to every draft of a conversation with federated = 1, before hashing. */
export async function sanitizeDraft(draft: EventDraft, ctx: { tenantId: string; cwd?: string; settings: ProjectFederationSettings }): Promise<EventDraft>;
/** Applied by the outbox when sending: local-only types go out as `omitted`. */
export function wireForm(event: LedgerEvent): WireEvent | OmittedEvent;
```
`sanitizeDraft`:
1. Vault redaction on all string content (add `redactStored(tenant, text)` in `live-redaction.ts`, using the same redactor as `redactLive`).
2. Absolute paths: replace the tenant root prefix and the room's cwd prefix with `./` in all strings.
3. If `settings.shareToolOutput` is false: replace `toolResult` message content with `[tool output not shared]`.
4. Bodies > 1 MB after this → throw (big data goes in blobs).

Because `sanitizeDraft` is async and `appendEvents` is synchronous, callers of federated conversations use `await appendFederated(conversationId, drafts)` which sanitizes first and then calls `appendEvents`.

`wireForm`: types `checkpoint`, `usage` and `note` stay local; they're sent as `{ conversation, seq, id, prevHash, hash, type: "omitted" }` so the replica's chain still has no gaps.

Document in `docs/federation.md`: "In shared projects, secrets and local paths are removed from messages when they're saved."

## Wire format

```ts
interface WireEvent {
	conversation: string;        // "<id>@<host>"
	seq: number; id: string; parentId?: string; origin: string; author: string;
	type: string; body: unknown; createdAt: string; prevHash: string; hash: string;
	sig: string; kid: string;    // origin's signature of hash
	dedupe?: string;
}
interface OmittedEvent { conversation: string; seq: number; id: string; prevHash: string; hash: string; type: "omitted" }
```
The **host signs every event it appends**, including ones submitted by member servers: `origin` is always the host's domain, `sig` is the host's signature of `hash`, and `author` names who wrote it (e.g. `@joe@b.org`). The host only accepts a submission after checking the author belongs to the submitting server (see 8b), so the host's signature vouches for that check.

Receivers verify: hash recomputation (except `omitted`), `prevHash` = their stored head hash, `seq` = head + 1, `sig` with the host's key.

Store `omitted` events locally as type `omitted` (add it to `EventBodies` as `{}` and allow `verifyChain` to skip hash recomputation for it).

## Endpoints (`/fed/v1`, all signed, peer must be active and allowed for the project's tenant)

| Method | Path | Direction | Purpose |
|---|---|---|---|
| POST | `/projects/invites` | host → member server | `{ invite: { id, projectId, host, projectName, inviter, invitee: "joe", access, history, rooms: n } }` |
| POST | `/projects/invites/:id/accept` | member → host | `{ principal: "@joe@b.org" }` → host adds member, starts sending |
| POST | `/projects/invites/:id/decline` | member → host | |
| POST | `/inbox` | host → member | `{ events: (WireEvent \| OmittedEvent)[] }` ≤ 200 events, ≤ 8 MB; responds `{ accepted: n, need?: { conversation, afterSeq } }` when a gap is detected |
| GET | `/conversations/:fid/events?after=&limit=` | member → host | catch-up; host filters by the requesting server's members' cutoff; 403 if the server has no member in the room |
| POST | `/conversations/:fid/submit` | member → host | 8b: `{ drafts: EventDraft[] }` from that server's members |
| GET | `/blobs/:sha256` | either | blob bytes; allowed only if the sha is referenced by an event the requester may see (keep a `blob_refs(conversation_id, seq, sha256)` table, migration 3) |
| POST | `/projects/:id/leave` | member → host | remove all of that server's members |
| POST | `/projects/:id/removed` | host → member | member server freezes its replica (read-only, marked "removed from project") |

### Invite flow (UI and server)

1. Owner opens project → **Share** → adds `joe@b.org` (autocomplete from known shadow users + free entry validated as `name@peerdomain` of an active peer allowed for this tenant), access read/write, history choice.
2. Host: if the project isn't federated yet, make it: `federation.role = "host"`, create the `project` conversation, append `project.room` for each existing room, set `federated = 1` on room conversations. From now on `sanitizeDraft` applies to new events. **Existing events** were stored unsanitized: when sending them, run `sanitizeDraft` on a copy and, if anything would change, send that event as `omitted` instead. Old secrets never leave; the replica sees a gap marker there.
3. Host: `ensureShadowUser("joe", "b.org")`, add to tenant membership (needed for access checks) and `project.memberIds`, append `member.add` to the project conversation and each room, send `POST /projects/invites` to b.org.
4. b.org: if `joe` exists locally, store a pending invite and notify Joe. Joe accepts in the UI → b.org creates the replica `Project` (name, `federation.role = "replica"`, `host`), a local folder `<tenant root>/federated/<host>/<project-slug>/` (used later for Joe's agent runs and downloaded artifacts), calls accept on the host.
5. Host: marks member active, enqueues outbox rows for every room event ≥ cutoff and the project conversation's events.

### Replication

- **Outbox worker** (`federation/outbox.ts`): `platform().scheduler.every(2000, drain)`. For each peer with due rows (`next_at ≤ now`), group by conversation, send up to 200 events in seq order in one `/inbox` call. Success → delete rows. Failure → `attempts++`, `next_at = now + min(2^attempts s, 1 h)`, `last_error`. After 7 days of failures, mark the peer `lastError` in the UI, keep rows.
- **Enqueue**: `appendEvents` on a federated conversation (host side) inserts an outbox row per member server in the same transaction (this is why the outbox table is in the ledger DB).
- **Inbox handler**: verify request; for each event in order: if `inbox_seen` has the id → skip; if conversation unknown and event is seq 1 `conversation.created` → create replica conversation; if `seq ≠ head + 1` → stop and return `need`; verify hash/prevHash/sig; insert as-is (bypassing the normal append path: add `insertReplicatedEvent(e)` to the ledger), update `room_members` projections, record `inbox_seen`; publish a live update to local viewers. Blob refs in bodies are fetched lazily (on first view/download) via `GET /blobs/:sha`.
- **Catch-up**: on `need`, on server start, and every 10 minutes per replica conversation, call `GET /conversations/:fid/events?after=<head>`.
- Replica conversations reject local `appendEvents` (throw) — local actions go through `submit` (8b).

### 8b: two-way rooms

- Member server UI action (post a chat message, react, edit/redact own message) in a replica room → build an `EventDraft` with `author` = the local user's principal as seen by the host (`@joe@b.org`), sign the request, `POST /conversations/:fid/submit`.
- Host validates: author's server = requesting peer; author is a member with `write` access (edits/redacts: only own events; reactions: any visible event); body passes schema and egress filter; then appends normally (assigning seq) → it flows back to every member server including the submitter via `/inbox`.
- Submitter shows the message optimistically as "sending" (keyed by a client `dedupe` = random id) until it arrives via the inbox with the same `dedupe`.
- Host offline → the replica room composer is disabled with "<host> is unreachable; the room is read-only until it's back."
- Sessions (agent rooms) in federated projects: remote members can **read** them and post into them only if the session's owner gave them write access (same as local shares). A remote member's message to a session room is a user message for the host agent: the host queues it like a local write-share prompt, attributed to `@joe@b.org`, wrapped in the untrusted-content preface (see P9).

## Memory

- `memory.ts` consolidation on the host includes remote members' messages only if a new project setting `memoryIncludesRemote` (default **true**, since the room is shared anyway) — but always marks them as remote content in the digest prompt.
- Replicas do **not** run memory consolidation for replica projects. Shared memory topics are P12.

## Web UI

- Project **Share** dialog: people (local and `name@server`), access, history choice (None / Last N days / All), shown as "Can see: from <date>" per person; remove person; project settings (agents allowed, share tool output).
- Invites inbox on member servers.
- Replica projects in the sidebar with a small server badge (`b.org`); rooms show remote authors as `joe@b.org` with their avatar; a banner when the host is unreachable or the replica was removed.
- Strings in both locales.

## Tests (two-server fixture from P7)

1. Invite → accept → replica has all rooms; `all` history: full projection equal on both; `none`: replica has seq 1 + new events only; `days: 1` with backdated events (insert with `createdAt`).
2. Egress: a message containing a vault value and an absolute path arrives redacted; host's stored event is the redacted one; `checkpoint` arrives as `omitted`; `verifyChain` OK on both.
3. Host down during appends → after restart outbox delivers everything in order.
4. Out-of-order delivery (simulate by dropping one inbox call) → replica returns `need`, catches up.
5. 8b: remote post appears on host and back on the replica exactly once; edit of someone else's message → 403.
6. Removing the member → member server gets `removed`, replica read-only, no further events.
7. Replica `appendEvents` throws.
8. Blob fetch for a sha not visible to the requesting server → 403.

## Acceptance

- [ ] Two paired servers: share a project, read rooms on both sides, chat across, reactions work, history cutoff respected.
- [ ] No secrets, absolute paths, checkpoints or usage leave the host (test 2 + manual check of wire logs).
- [ ] `docs/federation.md` covers sharing projects, history choices, what is and isn't shared, and read-only behaviour when the host is down.

## Implementation notes

- Implemented: host/replica project records, per-room `visibleFromSeq` from the history choice,
  invites/accept/leave/removed, `member.add/remove` projections (`room_members`), egress
  sanitization before append (`appendFederated`), `omitted` wire markers for local-only types and
  for history below the cutoff, outbox worker with backoff, inbox with hash/sig verification and
  gap catch-up, submit endpoint with author/membership/edit-ownership checks, blob access checks
  via `blob_refs`.
- Replica chat messages submit to the host from `chats.ts`; remote messages mirror into the local
  chat store (own submissions echoing back are skipped). Reactions/edits from remote authors are
  ledger events; the mirrored chat row is not re-edited in v1.
- Two-server integration is covered by `federation-projects.test.ts`.
