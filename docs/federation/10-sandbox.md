# P10 — Sandbox for delegated runs

**Goal:** task runs requested by people on **other servers** (P11) run isolated: a container with only the task folder mounted, no access to the host's files, vault, SSH keys or provider credentials. Model calls go through Beezy's **model gateway** with a short-lived run token. Local tasks (P6) may opt in.

**Prerequisites:** P6.

**Read first:** `docs/model-gateway.md` and `gateway/` (run tokens scoped to account/provider/model), `server/src/ports/index.ts` (`Sandbox`, `SpawnOptions`), `server/src/ports/node.ts`, `server/src/harness/pi-rpc.ts` (how pi is spawned and its env), `docs/tenants.md` (Trust boundary), `docs/container-install.md`.

## Design

- Container runtime: `podman` or `docker`, autodetected (`SANDBOX_RUNTIME=podman|docker|off`, default auto; off if neither is found). Capability flag `sandbox: true|false` in `/api/capabilities`.
- Image: `SANDBOX_IMAGE` (default `beezy-sandbox:latest`), built from a new `deploy/sandbox/Dockerfile`: Node 22 slim + pi CLI (same version as the server's runtime) + git + python3 + common CLI tools; non-root user `agent` (uid 1000); no secrets baked in.
- Only **pi** runs in the sandbox in this phase. Claude Code agents are not offered for remote tasks (`acceptsTasks` from remote servers requires harness `pi`; UI explains).
- Credentials: the agent's model must be an **API-key model available through the gateway** (providers listed in `docs/model-gateway.md`). For each run the server: stores/refreshes the owner's provider key in the gateway (`PUT /admin/credentials/:account/:provider`, account = `<tenant>.<ownerId>`), then issues a run token (`POST /admin/runs { account, provider, model, ttlSeconds: 900, requests, maxOutputTokens }`) and renews it every 10 minutes while the run lasts. The container gets only the gateway URL and the run token. OAuth/subscription logins are never used in the sandbox → this is also the enforcement of "only offer models whose terms allow it": remote-requestable models must be gateway-capable (validate in P5's `PATCH /api/agents/:id` when `requestableModels` change and the agent's visibility is federated).
- pi configuration inside the container: a generated `models.json`/provider config pointing the provider's base URL at the gateway (`http://host.containers.internal:8791` or the docker equivalent `host.docker.internal`; configurable `SANDBOX_GATEWAY_URL`) with the run token as API key. Check pi's docs (`docs/models.md`, `docs/custom-provider.md` in the pi package) for the exact provider config format.

## Container run

`server/src/sandbox/container.ts` implements the `Sandbox` port's `spawn` for one task:
```
<runtime> run --rm -i --name beezy-task-<taskId>
  --user 1000:1000 --read-only --tmpfs /tmp:rw,size=512m
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 512
  --memory 2g --cpus 2
  --network <net> -v <taskdir>:/work:rw -w /work
  -e BEEZY_GATEWAY_URL=… -e BEEZY_RUN_TOKEN=… -e HOME=/tmp
  <image> pi --mode rpc …
```
- Network: `web` capability → a dedicated network that allows outbound internet **and** the gateway; without `web` → a network that only reaches the gateway (`--network none` plus a gateway socket is the ideal; acceptable first version: an internal network with the gateway attached; document whichever is implemented).
- `shell` capability: pi's bash tool works only inside the container anyway; without `shell`, start pi with bash disabled (check pi's flags for disabling tools; if none, use a pi extension that blocks `bash`).
- The RPC stream works over the container's stdin/stdout exactly like a local pi process, so `PiRpcAdapter` can be reused with an injected spawner: add an optional `spawner?: (args, env) => SandboxProcess` to its session creation path (keep the default unchanged).
- Kill: on cancel/budget/deadline, `kill("tree")` → `<runtime> kill beezy-task-<id>`.
- Cleanup: the container is `--rm`; the task folder is kept for 7 days for the owner, then deleted by a sweep.

## Policy

- Tasks from other servers: sandbox **required**; if unavailable, `acceptsTasks` for remote requesters can't be enabled (UI explains why) and incoming remote tasks are rejected with reason `"sandbox unavailable"`.
- Local tasks (P6): new agent setting `delegation.sandboxLocalTasks` (default false).
- The owner's approval dialog states where it runs: "Runs in an isolated container with only the task files" vs "Runs on your machine with your agent's normal tools".

## Tests (`server/src/sandbox.test.ts`; skip when no runtime)

1. Container can read `/work/inputs`, write `/work/out`, can't read the host's home (`ls /host`, or check a known host path doesn't exist), runs as uid 1000, root filesystem read-only.
2. Without `web`, `curl https://example.com` fails; the gateway is reachable.
3. Run token expiry/revocation stops model calls; cancel kills the container within 5 s.
4. An env dump inside the container contains no provider keys (only the run token).
5. Unit test (always runs): the generated `run` argument list for given capabilities.

## Acceptance

- [ ] A P6 task with `sandboxLocalTasks` runs end to end in a container through the gateway.
- [ ] `docs/sandbox.md` (new): requirements, building the image, runtime choice, limits, what it protects against and what not (kernel-level escapes, the gateway being reachable).

## Implementation notes

- Implemented in `sandbox/container.ts`: runtime autodetection, `containerArgs` (unit-tested),
  read-only root, dropped caps, uid 1000, `--network none` without `web`, gateway run-token
  issuance/renewal hooks, and the remote-task policy (pi + gateway-capable model + sandbox).
- `PiRpcAdapter` accepts a `sandboxCommand` spawn override (CreateOptions); the task runner uses
  it via `runSandboxed` in `sessions.ts`. Container processes do not load server extensions or
  bridge env (they do not exist in the image); `BEEZY_NO_SHELL=1` is passed for the in-container
  config to consume.
- Image Dockerfile added under `deploy/sandbox/`. Container integration tests skip without a
  runtime (none in CI); argument/policy behavior is unit-tested.
