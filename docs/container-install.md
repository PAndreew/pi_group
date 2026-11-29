# Beezy container installer (trusted-team preview)

From a Beezy checkout on a Linux host with Docker, Compose, and `whiptail`, run `./deploy/container/install.sh`. Use Space to toggle the checklist. Choose Pi, Claude Code, or both. Python, uv, Git, and common file tools are always included; the Office and data pack is on by default. TypeScript tooling, SciPy, Chromium, and Blender are optional. Node itself is always present because Beezy runs on it.

For a headless install, `./deploy/container/install.sh --defaults` uses the defaults on first run and the last successful selection thereafter. Rerun the checklist to add or remove tools. The rebuild replaces the image, not the workspace or state volumes. Back up both volumes before upgrades; do not use `docker compose down -v` unless you intend to delete them.

Beezy listens on loopback on port 8787 (override with `BEEZY_PORT`). Retrieve the initial admin password locally with `docker compose -f deploy/container/compose.yaml logs beezy`, then change it. Keep the service private. Users connect their own accounts under **Harness login**. The Chromium pack provides system Chromium at `/usr/bin/chromium`; Blender is CPU-only.

With Trivy installed on the Docker host, `bash deploy/container/scan.sh` checks the built image for high and critical CVEs. This is an on-demand scan, not automatic patching or continuous monitoring.

**Security boundary:** The container is non-root and has no Docker socket or host workspace mount, but Beezy and agent processes share the same container identity. Agents can access its state and workspace files directly; application permissions do not isolate them. This preview does not ship per-user or per-project sandboxes, managed HTTPS, the separate vault service, or a bundled Google Workspace connector. Do not use it for mutually untrusted users or workloads.
