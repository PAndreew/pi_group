# Running and maintaining Beezy

## Service and HTTPS

For a persistent service, adapt [`deploy/pi-group.service`](../deploy/pi-group.service) to your checkout and OS user. Check its paths and environment before enabling it.

The optional secret vault is a separate service: [`deploy/beezy-vault.service`](../deploy/beezy-vault.service). See [secret vault](vault.md).

Use an HTTPS reverse proxy for remote access. Disable proxy buffering for event streams and set `COOKIE_SECURE=true` over HTTPS.

Android: browser menu → Install app. iPhone: Safari → Share → Add to Home Screen.

## Updating the development machine

Build the checkout and restart the server directly. There is no queued deployment controller, release extraction, drain wait, or automatic rollback.

```bash
npm run build
export XDG_RUNTIME_DIR=/run/user/$(id -u)
export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
systemctl --user restart pi-group.service
curl --fail http://127.0.0.1:8788/healthz
```

The user service must point at this checkout's `server` working directory and `server/dist/index.js`. Remove obsolete `90-beezy-release.conf` overrides when moving back from an immutable release. A restart interrupts active work; do it when requested or when agents/jobs are idle. Do not run two production backends against the same data.

This machine's Beezy server uses port 8788. Do not restart pi-web on port 8787, the vault, or the Cloudflare tunnel when updating Beezy.

Inspect failures directly:

```bash
systemctl --user status pi-group.service --no-pager
journalctl --user -u pi-group.service -n 80 --no-pager
```

The pinned one-command installer is for a separate new installation, not for updating this checkout. Never overwrite an installation's `.env` or data directory.

## Accounts from the command line

```bash
npm run user -- add alice 'a-long-password'
npm run user -- add bob 'another-password' --admin
npm run user -- list
```

## Development

```bash
npm run setup
npm run dev:server
npm run dev:web
npm test --prefix server
npm test --prefix web
npm test --prefix vault
npm run lint --prefix web
npm run build
```

Browser regression checks use mocked APIs and create no real sessions:

```bash
(cd web && npx playwright install chromium --only-shell)
# With npm run dev:web running:
TEST_URL=http://localhost:5173 npm run test:browser --prefix web
node web/test/folder-composer.mjs
node web/test/readme-screenshots.mjs
```

## The session ledger

Beezy keeps an append-only, hash-chained event ledger (`DATA_DIR/ledger.sqlite` plus
`DATA_DIR/blobs/`) behind sessions and chats. Mode is set with `BEEZY_LEDGER`:

- `shadow` (default) — every finished session turn and chat message is also written to the ledger;
  the old stores (pi JSONL, Claude Code transcripts, `chats.sqlite`, `db.json`) stay authoritative.
  Check agreement any time with `GET /api/admin/ledger/parity` (admin only).
- `primary` — history is read from the ledger; edits and deletes are ledger events, and harness
  files are regenerated from the ledger when a session resumes (the original pi file is kept once
  as `<file>.bak`).
- `off` — no ledger writes at all.

Import pre-ledger data (idempotent; `--dry-run` writes nothing):

```bash
cd server && npm run user:dev -- ledger-import --dry-run
cd server && npm run user:dev -- ledger-import
```

Back up `ledger.sqlite*` and `blobs/` **together with** `db.json`: the ledger references blobs by
content hash, and session metadata lives in `db.json`.

## Images

Images in session messages (pasted images, screenshots, `read` on a PNG) are never sent to
browsers inline. The server stores each one once in `DATA_DIR/blobs/` (whatever the ledger mode)
and sends a reference; the browser loads `/api/sessions/:key/images/:sha` lazily and caches it for
good. With `?size=s` (640×400) or `?size=m` (1280×800) it gets a thumbnail, which also works on
`/api/fs/raw` for raster files (PNG, JPEG, WebP, BMP; not SVG or GIF). Thumbnails are made by Photon
(WebAssembly) in a worker thread that stops after a minute idle, and cached in `DATA_DIR/thumbs/`;
that folder can be deleted at any time and need not be backed up.

Images attached to a prompt are downscaled in the browser to 2000 px on the long edge before they
are sent to the model; the uploaded file stays as it is. Agent screenshots of the shared browser
are taken at CSS pixel size (1280×800 for the default viewport), not at its 2× device pixel ratio.
