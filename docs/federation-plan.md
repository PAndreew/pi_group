# Federation: architecture plan (draft, no code)

Implementation spec, phase by phase: [federation/README.md](federation/README.md).

Goal: independent Beezy servers, each hosting its own people and agents, can **peer**, share **whole projects** (with their sessions and chats), let participants talk across servers, and **delegate work** — to their own agent freely, or to someone else's agent only with that owner's explicit approval, on that owner's tokens.

Decisions so far (2026-12-10):
- Sharing unit is the **whole project**: its rooms, members, opt-in memory and artifacts.
- History for new members is **the session owner's choice when adding them**, as in Teams: none / last N days / all.
- Participants' agents see the **whole room** (subject to the history the member was given).
- Before federation, build a **unified session ledger**: one durable, transactional SQLite store for all harnesses (§2). Federation replicates ledger events.
- Protocol: own small protocol on top of the ledger; delegation tasks shaped like A2A (§10).
- Ledger stores **finished messages only** (no streaming deltas); workspace snapshots are **git** commits in a shadow repository.
- The **requester's agent may continue on its own** from a task result.
- **Agents are named, stable identities** (§3a): harness + available models, an id and a nickname. The model can change; the agent stays the same. Requesters may mention `@Agent1 / GPT-6.2 Sol`, and the owner approves that model (or another one). Nicknames are **unique per owner**. No team/group agents for now.
- **No cost tracking between servers.** An approved task is a gift: by approving, the owner becomes the **initiator of record** of that run (§6a).

## 1. Core principles

1. **Agents never travel.** An agent runs only on its home server with that server's credentials, vault, files and tools. Federation moves events, tasks and artifacts — never compute, tokens or secrets.
2. **The owner of the tokens approves, and thereby initiates.** Using someone else's agent spends their money and acts on their machine: their approval per task, or a standing grant they control. An approved run is the owner's own use of their own agent and provider account; the requester only suggested it.
3. **Remote content is untrusted data** (prompt injection). Only humans approve tasks and grants.
4. **One host per project.** The project's home server orders all events of the project and its rooms; other servers hold replicas.
5. **Explicit peering**, admin-approved, per tenant. No open discovery in v1.
6. **One egress choke point**: redaction, policy, audit for everything leaving a server.
7. **The ledger is the source of truth**; harness-native files are caches.

## 2. Unified session ledger (prerequisite, useful on its own)

### Today
Three formats, owned by different code:
- pi: pi's JSONL session files (a tree with `parentId`, branches, summaries); Beezy edits them in place (`editSession`, `pendingDeletes`).
- Claude Code: Beezy's own JSON transcript per session (`harness/claude-code.ts`).
- Chats: `chats.sqlite` (`chats`, `members`, `messages`).
- Metadata: `db.json` (`SessionMeta`, shares, projects).

Every new harness adds a format; editing, history, search, archiving, memory sync and sharing each have to understand all of them; nothing is transactional across them.

### Target
One Beezy-owned **append-only event log per conversation** in SQLite (through the existing `SqlDatabase` port, so the cloud target maps it to Durable Object SQLite). It's an opencode-style model: sessions → messages → typed **parts**, plus Beezy additions for branching, authorship and replication.

```sql
conversation(id, tenant_id, project_id, kind /*session|chat|task*/, harness, owner_id,
             host /*server domain*/, created_at, head_event)
event(conversation_id, seq, id /*ulid, global*/, parent_id /*branching*/, origin, author,
      type, body_json, hash /*sha256(prev hash + canonical body)*/, sig, created_at,
      PRIMARY KEY (conversation_id, seq))
part(event_id, idx, kind /*text|reasoning|tool_call|tool_result|file|patch|image|interaction|task*/,
     body_json, blob_sha)
blob(sha256 PRIMARY KEY, size, mime, storage_ref)           -- content-addressed, deduped
checkpoint(conversation_id, seq, git_commit)                -- file state per turn, in a shadow git repo
cursor(conversation_id, principal, last_seen_seq)           -- read state, agent cursors (piCursor)
outbox(id, peer, conversation_id, seq, attempts, next_at)   -- transactional outbox
inbox_dedupe(event_id PRIMARY KEY, received_at)
```

Event types (examples): `message.user`, `message.assistant` (final, with `agentId` and the `model` that produced it), `tool.call`, `tool.result`, `edit`, `redact`, `branch`, `summary`, `model.change`, `member.add/remove`, `interaction.*`, `task.*`, `usage`.

Rules:
- **Append-only.** Edits and deletes are `edit`/`redact` events; the current view is a projection. That replaces in-place rewriting of pi files and gives versioning for free.
- **Hash chain** per conversation: replicas detect divergence and truncation by comparing `(seq, hash)`.
- **Branching** via `parent_id` (pi's tree maps directly; linear harnesses just chain).
- **One transaction** writes the event, its parts, metadata changes and outbox rows — so "saved locally" and "will be delivered to peers" can't disagree. No separate queue broker: the outbox table *is* the queue (cloud: DO alarms / Queues).
- Streaming stays in memory (`Realtime` port); **only finished messages are persisted** and replicated. A run that crashes mid-stream leaves nothing half-written; the harness's own partial output is discarded or saved as an `error` event.
- **Snapshots in git**: like opencode, each turn's workspace state is a commit in a shadow git directory kept outside the project (`DATA_DIR/snapshots/<project>.git`, `--work-tree` = project folder), so the user's own repository is never touched. `checkpoint` stores the commit; revert/diff per turn come from git. Across servers, only commits of *published* folders travel (later phase, via git bundles), never the whole workspace.

### Harness adapters
Each harness gets two functions in addition to the current `LiveSession`:
- `ingest(native event) → ledger events` while it runs (pi RPC events, Claude Code stream JSON, future ACP agents);
- `materialize(ledger, branch) → native transcript` to resume a session (write pi JSONL, Claude Code transcript) — so harness files become regenerable caches, and a conversation could even continue in another harness.

### Migration
1. Write ledger in parallel (dual-write) from pi, Claude Code and chats; UI still reads old stores. Compare projections in tests.
2. Switch reads (history, search, archive, memory sync, `session_history`) to the ledger.
3. Make edits ledger events; regenerate native files via `materialize`.
4. One-time importer for existing pi JSONL, Claude transcripts and `chats.sqlite`.

## 3. Identities

| Principal | Form | Key |
|---|---|---|
| Server | `beezy.example.org` | Ed25519 key in `/.well-known/beezy` (keys, endpoints, protocol version, agent cards) |
| Person | `@andris@beezy.example.org` | asserted by home server |
| Agent | `agt_01J…@beezy.example.org`, shown by nickname (`Agent1`) | owned by a person; acts only under their grants (§3a) |

- Server-to-server: HTTP Message Signatures (RFC 9421). Events signed by their origin server (`event.sig`), so relayed history stays verifiable.
- A remote person is a local **shadow user** (`origin: "remote"`, no login), so shares, `memberIds`, authorship and mentions work unchanged.

### 3a. Agents: stable ids, nicknames, swappable models

An **agent** is a person's configured harness plus the models it may use. It is a first-class principal, the same locally and across servers.

```ts
interface Agent {
  id: string;                 // "agt_01J9…" (ulid), never changes; global form id@server
  owner: string;              // @joe@b.org
  nickname: string;           // "Agent1", renamable; unique per owner
  avatar?: string;
  harness: "pi" | "claude-code" | string;   // + pi profile / auth profile
  models: { id: string; provider: string; name: string; cost?: {input:number; output:number} }[];
  defaultModel: string;
  visibility: "private" | "project" | "federated";   // who can see and mention it
  delegation: { acceptsTasks: boolean; requireApproval: true; maxCostPerTaskUsd?: number };
}
```

- Example: Joe's `Agent1` = pi + his GPT models; `Agent2` = Claude Code + Claude models. Joe changing Agent1's default model, or a turn using another model, never changes `Agent1`'s id, mentions, history or grants.
- Published to peers as an **agent card** (A2A-style) in `/.well-known/beezy` and in each federated project's member list; the card lists the models by display name and price, never credentials or provider accounts.
- Every assistant message in the ledger records `agentId` **and** `model`, so history shows "Agent1 · GPT-6.2 Sol" even after the default changes.
- Changes are `agent.update` events (rename, models added/removed, default changed), replicated to projects where the agent is visible.

**Mentions.** `@Agent1` uses the default model; `@Agent1 / GPT-6.2 Sol` asks for a specific model. The composer's mention picker inserts a structured token, `{agentId, model}`, so nicknames with spaces or collisions don't matter. Names are shown as `Agent1 (Joe)` when two members have an `Agent1`; the unambiguous text form is `@joe/Agent1@b.org`. Asking for a model the agent doesn't list is rejected in the picker.

## 4. Peering and trust

Admin enters peer domain → fingerprint shown → signed peer request → other admin accepts. `Peer { domain, keys, status: pending|active|suspended|blocked, policy: { allowedTenants, inboundDelegation, maxArtifactBytes, rateLimits } }`. Block = stop delivery, freeze replicas read-only, cancel open tasks.

## 5. Federated projects

The host server is where the project was created. Federating a project shares:

| Part | How |
|---|---|
| Membership | `member.add/remove` events on the project's own conversation; local people and shadow users |
| Rooms (sessions, chats) | ledger conversations with `host` = project host; replicated to every member server |
| Memory | topics marked *shared* replicate as events; private topics stay local. The host runs consolidation (and pays for it); remote contributions are included per project policy |
| Files | **not** the project folder. A shared **artifact library** (content-addressed blobs) of files people explicitly publish. Later: optional git remote sync per project |
| Jobs, applets, vault, remote machines | stay local to their server |

Flow: member server → `POST /fed/v1/conversations/:id/submit` → host checks membership/policy, assigns `seq`, appends, and its outbox pushes to member servers' `/fed/v1/inbox`. Receivers dedupe by event id, verify hash and signature, detect gaps and pull `GET /fed/v1/conversations/:id/events?after=seq`. Blobs are fetched lazily `GET /fed/v1/blobs/:sha`. Host offline ⇒ replicas read-only (migration later).

### History visibility (owner decides, Teams-style)
When the room owner adds a member: **none / last N days / all**. Stored on the `member.add` event as `visibleFromSeq`. The host enforces it: it never sends earlier events to that member's server, and blob access checks the same cutoff. Changing it later only widens (a new event); narrowing can't recall what was already sent.

### Agents in the room
Participants' agents see the whole room from their owner's `visibleFromSeq`. Consequence to show in the UI: the room lists the agents present and **which model provider each sends the conversation to**, because one member's agent ships everyone's messages to that provider. The project host may still set `agentsAllowed: false` per room.

## 6. Delegation

**To my own agent**: I mention it; my server runs the turn locally with room content marked as remote/untrusted, posts the result as signed events. My tokens, no cross-approval.

**To someone else's agent**: a `task` conversation (in the ledger, linked from the room as a card):

```ts
interface Task {
  id: string; room: string;
  requester: string;                          // @alice@a.org
  target: { owner: string; agentId: string; requestedModel?: string; approvedModel?: string };
  instruction: string;
  inputs: BlobRef[];                          // only what's explicitly attached
  budget: { maxCostUsd?: number; maxTokens?: number; deadline?: string };
  capabilities: ("read-inputs" | "write-artifacts" | "web" | "shell" | `project-folder:${string}`)[];
  returnPolicy: "auto" | "owner-review";
  status: "submitted" | "input-required" | "working" | "completed" | "failed" | "canceled" | "rejected";
  usage?: UsageTotals; grant?: string;
}
```

Lifecycle: Alice mentions `@Agent1 / GPT-6.2 Sol` with an instruction → a task card is proposed → Joe gets an approval (via `Interaction` + push) showing requester, instruction, inputs, requested model, an estimated cost from the model's price, budget and capabilities. He can **approve**, **approve with another model** from Agent1's list (Alice sees the swap), **narrow** budget/capabilities, or **decline** → Alice confirms input egress → runs in an isolated delegated session on Joe's server, metered by `usage.ts`, hard-stopped at budget → result (auto or after Joe's review) → either side may cancel. Standing grants later ("Alice may use Agent1 with GPT-6.2 Sol up to $5/day"), scoped to agent + models. Executing side pays; nothing is tracked or settled between servers.

### 6a. Approval makes the owner the initiator

To stay within provider terms (which generally forbid sharing accounts or credentials, not using your own account on someone else's content), a delegated run is modelled as **the owner's own action**:
- Credentials never leave the owner's server and are never exposed to the requester, consistent with "agents never travel".
- Approving is the act of initiating. The ledger records the task run with `initiator = owner` (Joe) and `requestedBy = requester` (Alice); usage, audit and provider calls are attributed to Joe, exactly like his own sessions.
- A standing grant is Joe initiating in advance, within the limits he set; he can revoke it at any time, and every run under it is still listed as his.
- The requester gets results, not access: no prompts to the agent outside approved tasks, no view of Joe's other sessions, files or settings.
- No billing, cost ledger or settlement between servers. Joe sees the cost of runs he approved (the same usage view as his own sessions); Alice sees an estimate and the final usage on the task card, for information only.
- UI wording follows this: "Alice asks you to run Agent1 / GPT-6.2 Sol on this" → **Run it** / **Run with another model** / **Decline**.

**Requester's agent continues on its own.** A `task.result` is delivered into the room and wakes the requesting agent (the one that proposed the task, or the agent Alice names), which goes on without a human step. Guards:
- It may *propose* follow-up tasks, but each one still needs the target owner's approval. Whether it may propose without asking Alice first is Alice's setting (default: ask).
- Chain depth limit (default 3) and a per-room cap on open tasks, so agents can't ping-pong forever.
- Task results are remote content: they're marked untrusted in the continuing agent's context.

## 7. Mapping onto current code

| Existing | Change |
|---|---|
| `store.ts` `User` | `origin` / `homeServer` for shadow users |
| `SessionMeta`, `Chat`, `chats.sqlite` | become projections of ledger `conversation` + events |
| `harness/*` | add `ingest` / `materialize` |
| `sessions.ts` edit/rewrite, `pendingDeletes` | become `edit`/`redact` events |
| `authorship.ts` | fully qualified principals (people and agent ids) |
| `pi-profiles.ts`, `sessionDefaults`, model picker | become a person's **agents** (harness + profile + models + default); the model dropup picks a model of the chosen agent |
| `interactions.ts`, `push.ts` | approvals for tasks, grants, peers |
| `usage.ts` | per-task metering and budgets; `usage` events |
| `live-redaction.ts`, vault redaction | egress filter |
| `memory*.ts` | reads ledger; respects shared/private topics and remote-content policy |
| `ports/` | `SqlDatabase` hosts the ledger; new `Federation` port (signed client, inbox, outbox worker) |

New modules: `server/src/ledger/` (schema, append, projections, importers) and `server/src/federation/` (identity, peers, signing, replication, tasks, egress). `/fed/v1/*` routes stay separate from `/api/*`.

## 8. Security

- **Sandbox before cross-server tasks**: today tools run as the server's Unix user (tenants.md, Trust boundary). Delegated runs need a container/separate user, a scratch workspace with only the inputs, no vault/remote machines/terminal, network only with `web`. Until then: trusted peers only, read/write in scratch only.
- Remote content wrapped as untrusted in agent context; agents can't approve or propose on someone's behalf without that human confirming.
- Egress: redaction, private-memory exclusion, path stripping, size caps, audit log.
- Signatures + hash chain + event-id dedupe against spoofing, replay and tampering; per-peer rate limits; suspend/block; `redact` events.
- Removing someone stops future delivery; already-replicated history can't be recalled (say so in the UI).

## 9. Phases

| Phase | Deliverable |
|---|---|
| L1 | Ledger dual-write for pi, Claude Code, chats; parity tests |
| L2 | Reads from ledger; edits as events; importer; native files regenerated |
| A | Agents as local identities: ids, nicknames, avatars, `@Agent1 / model` mentions, model recorded per message |
| 0 | Server identity, well-known doc, signed requests, peering UI |
| 1 | Federated project read-only for remote members (history cutoff enforced) |
| 2 | Two-way rooms: remote humans post, mention, react |
| 3 | Own-agent delegation in federated rooms; agent/provider list in room |
| 4 | Sandbox for delegated runs (agent-host split) |
| 5 | Cross-server tasks: approval, budgets, owner review |
| 6 | Shared memory topics, artifact library, standing grants |
| 7 | Host migration, git sync, public directory |

## 10. Protocol choice: own vs Matrix vs ActivityPub vs A2A

**Own protocol (on the ledger)**
- Benefits: fits exactly (projects, tasks, approvals, budgets, history cutoffs, agents as principals); the ledger event *is* the wire format, so there's no translation layer; small surface (~5 endpoints); one Node codebase, nothing extra to run; single-host ordering fits our single-writer stores; we can change it fast while the product is still moving.
- Costs: all security design and review is ours (signatures, replay, key rotation, membership races, partitions); no ecosystem — nobody outside Beezy can join, no existing clients or bridges; we carry protocol versioning and compatibility forever once third parties run servers; no E2EE unless we build it; host-down means read-only until we build migration.

**Matrix**
- Benefits: battle-tested federation, E2EE, many clients (people could join from Element), bridges to Slack/Teams/IRC.
- Costs: very heavy — run a homeserver (Synapse/Conduit) per Beezy or implement the server spec (state resolution is hard); room DAG with no single host fights our model; tasks, approvals, budgets and agents are custom event types anyway; Beezy becomes a bridge/app service, and every feature crosses that bridge. E2EE gains little since agents must read plaintext on the server.

**ActivityPub**: good for follow/publish and public discovery; poor for ordered, private, access-controlled rooms. Not a fit for the core.

**A2A (Agent2Agent)**: an open standard for one agent asking another agent for work: agent cards at a well-known URL, task lifecycle, streaming, artifacts. It matches §6 closely, but it has no rooms, humans, membership or replication.

**Recommendation**: own protocol for projects/rooms/replication (it's mostly the ledger plus five endpoints), and **shape tasks after A2A** (agent cards in `/.well-known/beezy`, A2A task states, artifacts) so non-Beezy A2A agents can be delegated to later with an adapter. Keep a Matrix bridge as a possible later add-on for people who want to join from Matrix clients, instead of building on it.

## 11. Still open

Nothing open at plan level; implementation questions go into the phase files.

Decided and closed: no end-to-end encryption (TLS only; hosts and agents need plain text); nicknames unique per owner; no team agents for now; no cost ledger (approved runs are gifts, owner is initiator).
