# P12 — Shared memory topics, artifact library, standing grants

**Goal:** long-running cross-server projects: memory topics everyone's agents can read, a shared library of published files, and standing grants so frequent requests don't need a click each time.

**Prerequisites:** P8, P11.

**Read first:** `server/src/memory.ts`, `server/src/memory-topics.ts`, `server/src/memory-digest.ts`, `docs/project-memory.md`, P6/P11 task approval code.

## 1. Shared memory topics

- A topic gets `shared: boolean` (default false; in federated projects new topics created by consolidation default to **true**, because the source conversations are shared anyway; existing topics stay as they are until the owner changes them).
- The host is the only writer of memory (it runs consolidation). Each shared topic write appends to the project conversation:
  `"memory.topic": { slug: string; title: string; description: string; body: string; deleted?: boolean }` and `"memory.overview": { body: string }` (only when the overview has no private content — the overview is shared only if the project setting `shareOverview` is true, default true).
- Replicas store these in a local read-only copy (`<replica folder>/.beezy-memory/`, or the same storage memory uses, flagged read-only) and expose them to their local agents through the same `project_memory` tool (read-only on replicas: `project_memory_update` returns "Memory of this project is kept by <host>").
- Member servers can **suggest** memory changes: `memory.suggest` submitted event `{ slug, text }`; the host's next consolidation reads suggestions as input. No direct writes.

## 2. Artifact library

- Per project: a list of published files. Event on the project conversation: `"artifact.publish": { id, name, path?: string, blob: BlobRef, publishedBy: Principal, note?: string }`, `"artifact.unpublish": { id }`.
- Anyone with write access can publish a file from their side (a local file or a task artifact); blobs are fetched lazily from the publishing server.
- UI: project → **Files shared with the project** list (name, size, who, when, download, "Save to my folder", unpublish for the publisher/owner).
- Publishing a newer version with the same `name` adds a new entry with `replaces: <old id>`; the list shows the latest with history.
- Size limits from `peer.policy.maxBlobMb`.

## 3. Standing grants

```ts
export interface Grant {
	id: string;                    // newId("grt") — add "grt" to newId prefixes
	tenantId: string;
	ownerId: string;               // Joe (local)
	agentId: string;
	grantee: string;               // principal: "usr:<id>" or "@alice@a.org"
	projectId?: string;            // limit to a project, or any shared room
	models: ModelRef[];            // subset of agent.requestableModels
	capabilities: Capability[];
	maxCostPerTaskUsd: number;
	maxCostPerDayUsd: number;
	returnPolicy: "auto" | "owner-review";
	expiresAt?: string;
	revokedAt?: string;
	createdAt: string;
}
```
- Stored on the **owner's** server (`db.json` `grants: Grant[]`); never replicated except as information: the grantee's server is told `{ grantId, agentId, models, limits, expiresAt }` via `POST /fed/v1/grants` (and `…/revoke`) so its UI can show "Joe lets you use Agent1 (GPT-6.2 Sol, up to $5/day)".
- On task creation (P6/P11), if a non-revoked, non-expired grant matches (grantee, agent, project, model ∈ models, capabilities ⊆, budget ≤ per-task cap, today's spend under this grant + estimated cost ≤ per-day cap): auto-approve with `task.grant = grant.id`, `initiator = ownerId`, status `working`. Joe is notified ("Agent1 started a task for Alice under your grant"), not asked.
- Today's spend = sum of `usage.cost` of tasks with this grant finished or running today (owner's local time); computed on the owner's server from its own records only (no cross-server accounting).
- UI: from a task approval, "Run it, and allow similar requests from Alice" → prefilled grant dialog; Settings → Agents → **Grants** list with revoke; grantee sees active grants in the agent's mention dropup.

## Tests

1. Shared topic written on host appears on replica; replica `project_memory_update` refused; suggestion reaches host consolidation input.
2. Private topics never leave the host (inspect wire).
3. Publish / replace / unpublish; download from the other server.
4. Grant auto-approves a matching task; mismatching model/capability/cost falls back to normal approval; per-day cap reached → normal approval; revoked/expired grant → normal approval; grantee's server shows and then removes the grant.

## Acceptance

- [ ] Long-running shared project: both sides' agents read the same shared memory; files shared via the library; a grant removes repeated approvals within limits.
- [ ] `docs/federation.md` and `docs/project-memory.md` updated.

## Implementation notes

- Implemented: `shared` topic flag (frontmatter; host consolidation writes append
  `memory.topic`/`memory.overview`), replica read-only copies with write refusal naming the host,
  `memory.suggest` events as consolidation input, artifact publish/replace/unpublish projection
  with peer size caps, and standing grants (`grt_…`) with per-task/per-day matching, auto-approve,
  owner notification, revoke, and `POST /fed/v1/grants` announcement to the grantee's server.
- Grant creation UI is the approval dialog's "Run it, and allow similar requests" action plus
  Settings → Requests (revoke); announced remote grants are listed via `/api/federation/grants-announced`.
