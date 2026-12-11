# Sandbox for delegated agent runs

When someone on **another server** asks your agent for work (see [federation.md](federation.md)),
the run executes in a throwaway container instead of on your machine with your normal tools.
Local tasks can opt in per agent (Settings → Agents → "sandbox local tasks" is planned behind the
same switch; cross-server tasks always require it).

## What runs where

- Runtime: `podman` or `docker`, autodetected (`SANDBOX_RUNTIME=podman|docker|off`, default auto).
  `GET /api/capabilities` reports `sandbox: true|false`.
- Image: `SANDBOX_IMAGE` (default `beezy-sandbox:latest`), built from
  [`deploy/sandbox/Dockerfile`](../deploy/sandbox/Dockerfile): Node 22 slim, the pi CLI, git,
  python3 and common tools, a non-root `agent` user (uid 1000), **no secrets baked in**.
- Only **pi** agents run in the sandbox. Claude Code agents are not offered for remote tasks.
- The container gets the task folder mounted at `/work` (inputs in `./inputs`, outputs in
  `./out`), a read-only root filesystem, all Linux capabilities dropped, no-new-privileges,
  2 GB RAM / 2 CPUs / 512 pids, and `--rm` (the container vanishes afterwards; the task folder is
  kept for the owner).
- Network: without the `web` capability the container has **no network** except it must still
  reach the model gateway (the gateway is expected on the host/container network namespace —
  set `SANDBOX_GATEWAY_URL`, default `http://host.containers.internal:8791`). With `web`, it gets
  the default bridge network.
- Without the `shell` capability pi is started with `BEEZY_NO_SHELL=1` for the in-container
  configuration to disable its bash tool. With `shell`, bash still only exists inside the
  container.

## Credentials: the model gateway

The container never sees your provider keys. For each run the server issues a short-lived
**run token** from the [model gateway](model-gateway.md) (`BEEZY_GATEWAY_URL` +
`BEEZY_GATEWAY_ADMIN_TOKEN`), scoped to your account, provider and model, with request/output
limits. The container receives only the gateway URL and that token, and pi is pointed at the
gateway as its provider endpoint.

Consequences:

- Only **API-key models through the gateway** can be offered for remote requests (OpenAI,
  Anthropic, OpenRouter, Gemini-compatible, Zhipu). OAuth/subscription logins are never used in
  the sandbox — this enforces "only offer models whose provider terms allow running them on other
  people's requests".
- If no gateway is configured, or no container runtime exists, cross-server tasks are refused
  with `sandbox unavailable` and the agent cannot accept remote requests.

## Building the image

```sh
docker build -t beezy-sandbox:latest deploy/sandbox
# or: podman build -t beezy-sandbox:latest deploy/sandbox
```

## What it protects against — and what it does not

Protects against: a delegated run reading your home folder, vault, SSH keys or other projects;
writing outside its task folder on the host; using your provider credentials directly; exceeding
its CPU/memory/pid or budget limits (cancel/timeout kills the container).

Does not protect against: kernel-level container escapes; a malicious model/provider seeing the
task contents it was given (that is the point of the run); the gateway host itself being
compromised. Keep the gateway's admin token and master key outside the agent's reach, as
[model-gateway.md](model-gateway.md) describes.
