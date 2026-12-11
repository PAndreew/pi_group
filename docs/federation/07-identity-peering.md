# P7 — Server identity, signed requests, peering, shadow users

**Goal:** a Beezy server gets a public identity (domain + Ed25519 key), can sign and verify server-to-server requests, and two admins can pair their servers. Remote people can be represented locally as shadow users. No content is shared yet (that's P8).

**Prerequisites:** P1 (ledger `origin` field), P5 (agent cards).

**Read first:** `server/src/index.ts` (middleware order: `deploymentGate`, `authenticate`, the `/api` router), `server/src/auth.ts` (login, `requireAuth`, `requireAdmin`-style check at line ~127), `server/src/store.ts` (`User`), `server/src/tenants.ts`, `server/src/link-preview.ts` (existing outbound fetch with SSRF protections — reuse its private-address checks).

## Config (`config.ts`)

| Var | Default | Meaning |
|---|---|---|
| `BEEZY_FEDERATION` | `off` | `on` enables everything in P7+ |
| `BEEZY_PUBLIC_URL` | — | Required when on. `https://beezy.example.org` (no path). Its host is the **server domain**. |
| `BEEZY_FEDERATION_INSECURE` | `off` | Dev only: allow `http://` and private addresses for peers (for two local servers in tests). Log a warning at startup when on. |

When federation is on but `BEEZY_PUBLIC_URL` is missing or not https (and insecure is off), log an error and keep federation disabled.

`config.domain` = lowercase host of `BEEZY_PUBLIC_URL` (with `:port` if non-default).

## Keys (`server/src/federation/identity.ts`)

- File `DATA_DIR/federation/server-key.json`, mode `0600`: `{ keys: [{ kid, publicKeyPem, privateKeyPem, createdAt, retiredAt? }] }`. Created on first start with federation on: `crypto.generateKeyPairSync("ed25519")`, `kid = "k" + YYYYMMDD`.
- `currentKey()` = newest non-retired; `publicKeys()` = all with `retiredAt` within the last 30 days or not retired.
- CLI `rotate-server-key` in `cli.ts`: adds a new key, marks the old one retired now.
- Never log or serve private keys.

## Well-known document

`GET /.well-known/beezy` (no auth, mounted before `authenticate`, only when federation is on):
```json
{
  "protocol": "beezy-fed/1",
  "domain": "beezy.example.org",
  "name": "Andris's Beezy",
  "keys": [{ "kid": "k20261211", "alg": "ed25519", "publicKey": "<base64 raw 32 bytes>", "createdAt": "…", "retiredAt": null }],
  "endpoints": { "base": "https://beezy.example.org/fed/v1" },
  "software": { "name": "beezy", "version": "<package version>" }
}
```
Raw public key: export with `key.export({ format: "der", type: "spki" })` and take the last 32 bytes; import back by prefixing the fixed Ed25519 SPKI header `302a300506032b6570032100`. Agent cards are **not** listed here (privacy); they're served per project in P8.

## Signing (`server/src/federation/signing.ts`) — RFC 9421 profile

Every `/fed/v1` request and response body is JSON. Requests are signed; responses aren't (TLS authenticates the responder; payloads that matter — events — carry their own signatures).

Headers on a signed request:
```
Content-Type: application/json                     (only with a body)
Content-Digest: sha-256=:<base64 sha256 of body>:   (only with a body)
Signature-Input: sig1=("@method" "@target-uri" "content-digest" "content-type");created=1765400000;keyid="a.org#k20261211";alg="ed25519"
Signature: sig1=:<base64 signature>:
```
Without a body the component list is `("@method" "@target-uri")`.

Signature base (lines joined with `\n`, no trailing newline):
```
"@method": POST
"@target-uri": https://b.org/fed/v1/inbox
"content-digest": sha-256=:…:
"content-type": application/json
"@signature-params": ("@method" "@target-uri" "content-digest" "content-type");created=1765400000;keyid="a.org#k20261211";alg="ed25519"
```
`@method` uppercase; `@target-uri` the full URL exactly as requested (scheme, host, path, query). Signature = `crypto.sign(null, Buffer.from(base), privateKey)`.

```ts
export function signRequest(method: string, url: string, body?: string): Record<string, string>;  // headers to add
export async function verifyRequest(req: express.Request, rawBody: string): Promise<{ domain: string; kid: string }>;  // throws HttpError(401)
```
Verification:
1. Parse `Signature-Input` / `Signature` (only label `sig1`; strict format; reject anything else).
2. `created` within ±300 s of now.
3. `keyid` = `<domain>#<kid>`; domain must be an **active peer** (except for `/fed/v1/peer-requests`, where it must not be blocked) — see below.
4. Public key: from the peer record's cached keys; if `kid` unknown, refetch that peer's well-known once (rate-limit: at most once per minute per peer) and retry.
5. Recompute `Content-Digest` from the raw body and compare.
6. Rebuild the base, `crypto.verify(null, base, publicKey, signature)`.
7. Replay cache: reject if `(keyid, signature)` was seen in the last 600 s (in-memory Map with expiry).

`@target-uri` on the receiving side: `config.publicUrl + req.originalUrl` (the server may be behind a proxy; don't trust `Host`).

Raw body: mount `express.raw({ type: "application/json", limit: "8mb" })` on `/fed/v1` and parse JSON yourself after verification.

## Outbound client (`server/src/federation/client.ts`)

```ts
export async function fedFetch(domain: string, path: string, init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number }): Promise<{ status: number; json: unknown }>;
export async function fetchWellKnown(domain: string): Promise<WellKnown>;
```
- URL = `https://<domain>/fed/v1<path>` (well-known: `https://<domain>/.well-known/beezy`). With insecure mode: `http://` allowed if the domain is `localhost:<port>` or `127.0.0.1:<port>`.
- Refuse domains resolving to private/loopback/link-local addresses unless insecure (reuse the checks in `link-preview.ts`; resolve with `dns.lookup(all: true)` and check every address).
- No redirects (`redirect: "manual"`; treat 3xx as error). Timeout default 10 s. Max response 5 MB (read the stream and abort beyond).
- Validate `fetchWellKnown` with zod; `domain` in the doc must equal the requested domain.

## Peers (`server/src/federation/peers.ts`, stored in `db.json` as `peers: Peer[]`)

```ts
export interface Peer {
	domain: string;
	name?: string;
	keys: { kid: string; publicKey: string; retiredAt?: string | null }[];
	status: "pending-out" | "pending-in" | "active" | "suspended" | "blocked";
	tenants: string[];            // local tenants allowed to federate with this peer; set on accept
	policy: { inboundTasks: boolean; maxBlobMb: number; requestsPerMinute: number };
	note?: string;                // shown to admins: the message in the request
	createdAt: string; updatedAt: string; lastSeenAt?: string;
}
```
Default policy: `{ inboundTasks: false, maxBlobMb: 50, requestsPerMinute: 600 }`.

### Handshake

1. Admin A: `POST /api/federation/peers { domain, note?, tenants }` → A fetches B's well-known, stores peer `pending-out` with B's keys, sends signed `POST /fed/v1/peer-requests { domain: "a.org", name, note }` to B. Returns the peer with B's key fingerprint (`sha256(publicKey)` hex, first 16 chars grouped by 4) so the admin can compare out of band.
2. B receives: verifies signature with keys fetched from **A's** well-known (peer not yet known). Stores `pending-in` with A's keys and note. Notifies B's admins (push + user stream). Responds 202. If B already has A as `pending-out` (both asked), both become active immediately (B sends accept, below).
3. Admin B: `POST /api/federation/peers/:domain/accept { tenants }` → status `active`, signed `POST /fed/v1/peer-requests/accept { domain: "b.org" }` to A; A sets `active` (if it was `pending-out`).
4. `POST /api/federation/peers/:domain/decline` → deletes `pending-in`, sends `…/peer-requests/decline`; A marks… delete its `pending-out`.
5. `POST /api/federation/peers/:domain/suspend|resume|block` (admin): suspend = stop sending and reject incoming (401) but keep data; block = also refuse new peer requests from it; resume → active. Notify the other side with `POST /fed/v1/peer-status { status }` (informational).
6. `PATCH /api/federation/peers/:domain { tenants?, policy? }`.
7. `GET /api/federation/peers` (admin) → list; `GET /api/federation/identity` (admin) → own domain, key fingerprints, well-known URL.

Rate limit: per peer token bucket of `requestsPerMinute`; exceed → 429.

## Shadow users

- Extend `User` (`store.ts`): `origin?: "local" | "remote"`, `homeServer?: string`, `remoteName?: string`.
- Id: `fed:<remoteName>@<domain>` (e.g. `fed:joe@b.org`); `username`: `joe@b.org`; `passwordHash: ""`; `role: "member"`.
- `ensureShadowUser(remoteName, domain, profile?: { avatar?: string }): User` in `federation/users.ts`.
- **Login must reject** users with `origin === "remote"` (add the check next to `verifyPassword` in `auth.ts`), and so must every password change / admin endpoint. The users admin list shows them in a separate "Remote people" section, read-only.
- Principal mapping helpers: `principalOfUser(user)` → `"usr:<id>"` for local users, `"@joe@b.org"` for shadow users; `userOfPrincipal(p)`.
- From P7 on, ledger events appended locally get `origin = config.domain` when federation is on (keep `"local"` otherwise). Add `sig` = base64 Ed25519 signature of the event `hash` with the current key, and `kid` — add `kid TEXT` column via ledger migration 2.

## Web UI (admin)

Settings → **Federation** (visible to admins when federation is on): own domain and key fingerprint; peers table with status, tenants, last seen; "Connect to a server" dialog (domain, tenants, note) showing the remote fingerprint before sending; pending requests with Accept (choose tenants) / Decline; Suspend / Block / Resume; policy editing (inbound tasks switch with explanation).

## Tests

`server/src/federation-signing.test.ts`:
1. Sign → verify round trip (POST with body, GET without).
2. Tampered body, method, URL, created ±301 s, wrong kid, replayed signature → 401 each.
3. Unknown kid triggers a single well-known refetch (stub fetch).
4. SPKI raw key export/import round trip.

`server/src/federation-peering.test.ts` — run **two app instances** in one test process is hard with module singletons; instead start two server **processes** (`tsx src/index.ts`) on random ports with separate `DATA_DIR`s, `BEEZY_FEDERATION=on`, `BEEZY_FEDERATION_INSECURE=on`, `BEEZY_PUBLIC_URL=http://127.0.0.1:<port>`, admin users created via the CLI beforehand. Put helpers in `server/src/fixtures/two-servers.ts` (P8 and P11 reuse them):
1. A requests, B sees pending-in, B accepts → both active.
2. Simultaneous requests → both active.
3. Block → B's requests to A get 401; new peer request refused.
4. Requests from a non-peer to `/fed/v1/inbox` → 401.
5. Shadow user can't log in.

## Acceptance

- [ ] Two servers on one machine can pair through the UI.
- [ ] `/.well-known/beezy` is reachable without login only when federation is on; `/fed/v1/*` returns 404 when off.
- [ ] `docs/federation.md` (new, user/admin-facing) explains setup: public URL, TLS via reverse proxy, pairing, fingerprints, suspend/block.

## Implementation notes

- Implemented as specified (`federation/identity.ts`, `signing.ts`, `client.ts`, `peers.ts`,
  admin routes in `federation/routes.ts`): Ed25519 keys, `/.well-known/beezy`, RFC 9421-subset
  signing with replay cache and one-shot key refetch, SSRF-safe client, pending/active/suspended/
  blocked lifecycle including simultaneous-request auto-accept, shadow users (`fed:name@domain`,
  login and password changes refused).
- Ledger events are signed when federation is on via a signer registered at startup
  (`registerEventSigner`); `kid` is migration 2.
- No `agent.card` section in the well-known document (served per project in P8/P9, as specified).
