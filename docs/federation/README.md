# Federation implementation spec

This folder is the **build spec** for the federation plan in [../federation-plan.md](../federation-plan.md). The plan explains *why*; these files say *exactly what to build, in which order, in which files, and how to test it*. They're written so that each phase can be implemented on its own, in a separate session, by someone (or some model) who hasn't read the conversation that produced them.

## How to use this spec

1. Do phases **in order**. Each phase lists its prerequisites. Don't start a phase until the previous one is merged and its acceptance checks pass.
2. Read the whole phase file before writing code. Then read every existing file it names under "Read first".
3. Follow the types, table definitions, function names and endpoint shapes **exactly** as written. If something in the spec is impossible or contradicts the code, stop and write the problem into the phase file under a heading `## Implementation notes`, choose the smallest deviation, and say so in the commit message. Don't silently redesign.
4. Every phase ends with tests and an acceptance checklist. A phase is done when `cd server && npm run typecheck && npm test` passes, the web app builds (`cd web && npm run build`), and every checklist item is true.
5. Commit per phase (or per numbered step inside a large phase) with a message starting `federation(Pn): …`.

## Phases

| # | File | What | Needs network? |
|---|---|---|---|
| P1 | [01-ledger-core.md](01-ledger-core.md) | SQLite ledger: schema, ids, canonical JSON, hash chain, append, projection | no |
| P2 | [02-ledger-dual-write.md](02-ledger-dual-write.md) | Write every session and chat into the ledger alongside the old stores; parity check | no |
| P3 | [03-ledger-primary.md](03-ledger-primary.md) | Read from the ledger; edits as events; import old data; rebuild harness files | no |
| P4 | [04-git-snapshots.md](04-git-snapshots.md) | Per-turn workspace snapshots in a shadow git repository; revert a turn | no |
| P5 | [05-agents.md](05-agents.md) | Agents as named identities (id, nickname, harness, models); `@Agent1 / model` mentions | no |
| P6 | [06-local-tasks.md](06-local-tasks.md) | Asking another person's agent for work on the same server: approval, budget, result, auto-continue | no |
| P7 | [07-identity-peering.md](07-identity-peering.md) | Server keys, `/.well-known/beezy`, signed requests, admin peering, shadow users | yes |
| P8 | [08-federated-projects.md](08-federated-projects.md) | Share a project with people on other servers: invites, replication, history cutoff, two-way rooms | yes |
| P9 | [09-agents-in-federated-rooms.md](09-agents-in-federated-rooms.md) | Participants' own agents in rooms hosted elsewhere; agent/provider list | yes |
| P10 | [10-sandbox.md](10-sandbox.md) | Container sandbox for delegated runs, credentials via the model gateway | no |
| P11 | [11-cross-server-tasks.md](11-cross-server-tasks.md) | P6 tasks across servers | yes |
| P12 | [12-shared-memory-artifacts-grants.md](12-shared-memory-artifacts-grants.md) | Shared memory topics, artifact library, standing grants | yes |

P1–P6 are useful on a single server and ship value without any federation.

## Fixed decisions (don't revisit while implementing)

- Agents never leave their home server. Only events, tasks and blobs travel.
- The ledger stores **finished messages only**. Streaming deltas stay in memory.
- Workspace snapshots are **git** commits in a shadow git directory outside the project.
- Sharing unit across servers is the **whole project**.
- History for a newly added member is chosen by the owner: `none`, `days:N`, or `all`.
- Participants' agents see the **whole room** from their owner's history cutoff.
- Own protocol over HTTPS with Ed25519 signatures (RFC 9421 subset). **No end-to-end encryption.** TLS only.
- Delegation tasks are shaped after A2A (task states, agent cards).
- Agents: stable id `agt_<ulid>`, nickname unique **per owner**, no team/group agents.
- Approving a task makes the agent's owner the **initiator of record**. No cost tracking or settlement between servers; an approved run is a gift.
- The requester's agent may continue on its own from a task result.

## Codebase conventions (read before any phase)

- Server: TypeScript, ESM, Node ≥ 22.19, Express 5, zod 4. Imports use the `.js` suffix even for `.ts` files (`import { store } from "./store.js"`).
- Server code is indented with **tabs**; web code (`web/src`) with **2 spaces**. Match the file you edit.
- Tests: `node:test` + `node:assert/strict`, run by `tsx --test src/*.test.ts`. **Test files must live directly in `server/src/`** (the glob doesn't recurse). Name them `ledger.test.ts`, `agents.test.ts`, etc. Code may live in subfolders (`server/src/ledger/…`).
- Persistence goes through ports (`server/src/ports/index.ts`): `platform().openSql(name)` for SQLite, `platform().documents` for JSON, `platform().scheduler.every()` for timers, `platform().realtime` for live fan-out. Don't open `node:sqlite` or use `setInterval` directly in new code.
- App state in `db.json` is `store.data` (`server/src/store.ts`). Add new top-level arrays to the `Data` interface **and** to the default object in the same file, and call `save()` (debounced) or `saveNow()` after changes.
- Tenancy: almost every request runs inside a tenant context (`tenant-context.ts`). Use `tenantId()` for the current tenant and store `tenantId` on every new record. Background work must wrap itself in `inTenant(tenant, fn)`.
- Routes: export a function returning an `express.Router` and mount it in `server/src/index.ts` inside the `api` router (browser-facing, under `/api`). Federation server-to-server routes (P7+) mount **outside** `/api`, under `/fed/v1`, and **before** `app.use(authenticate)` because peers have no login cookie.
- Errors: throw `new HttpError(status, message)` from `files.ts`; zod parse errors become 400 automatically.
- Session keys are `${harness}:${id}` (e.g. `pi:abc`, `claude-code:xyz`). Chats are rows in `chats.sqlite`.
- Never log secrets, tokens, private keys or vault values.
- Web: React + TypeScript + Tailwind, API client in `web/src/lib/api.ts`, strings in `web/src/locales/en.json` **and** `hu.json`. Add every new key to both files; write a real Hungarian translation (JSON has no comments, so don't leave TODO markers).
- Docs: user-facing behaviour goes into the matching `docs/*.md` file in the same commit.

## Glossary

| Term | Meaning |
|---|---|
| Ledger | The SQLite database `ledger` (P1) holding conversations and their events |
| Conversation | One ledger log: a session, chat, task or project |
| Event | One immutable, hash-chained entry in a conversation |
| Projection | A view computed from events (e.g. the visible message list) |
| Principal | Something that can author events: a person (`usr:<id>` locally, `@name@domain` remotely), an agent (`agt_…`), or the server (`srv`) |
| Host | The server that orders a federated conversation's events |
| Replica | A copy of a conversation on a member server |
| Shadow user | Local `User` record standing for a person on another server |
| Agent | A person's named harness + allowed models (P5) |
| Task | A request to run someone else's agent (P6, P11) |
| Initiator | The person who is recorded as having started a run; for tasks, the approving owner |
