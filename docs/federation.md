# Federation: pairing Beezy servers

Two or more Beezy servers can peer and share **whole projects**: their rooms (sessions and chats),
the people in them, shared memory topics and published files. Agents never leave their home
server — only events, tasks and blobs travel. There is no end-to-end encryption; TLS protects the
wire, and the host of a project sees its content (it has to, to order events and run agents).

## Turning it on

```sh
BEEZY_FEDERATION=on
BEEZY_PUBLIC_URL=https://beezy.example.org   # bare origin, no path; its host is this server's domain
```

- The public URL must be https (terminate TLS at your reverse proxy). For two servers on one
  machine in development only, `BEEZY_FEDERATION_INSECURE=on` additionally allows
  `http://127.0.0.1:<port>` peers. Never use it in production.
- On first start the server creates an Ed25519 key in `DATA_DIR/federation/server-key.json`
  (mode 0600, never served). Rotate with `npm run user -- rotate-server-key` from `server/`;
  retired keys stay in `/.well-known/beezy` for 30 days so in-flight signatures still verify.
- `GET /.well-known/beezy` is public when federation is on: domain, keys and endpoints.

## Pairing

Settings → Federation (admins): enter the other server's domain, compare the **key fingerprint**
shown on both sides out of band, and send. The other admin accepts (choosing which local tenants
may federate). Both sides become *active*. Admins can suspend (stop exchanging), resume, or block
a peer; blocking also refuses new pairing requests from it.

Server-to-server requests are signed (HTTP Message Signatures, RFC 9421 subset) with a replay
cache and per-peer rate limits. Private peers are refused by default. For Tailscale Serve, each
server can set `BEEZY_FEDERATION_TAILNET_PINS=peer.example-tailnet.ts.net:8443=100.64.10.11`
with the other server's exact HTTPS hostname, port (omit for 443), and Tailscale IPv4 address.
Separate multiple peers with commas. The connection goes directly to that IP, still validates
the host's TLS certificate, and does not follow redirects. This setting does not grant peer
approval or project access. Keep insecure dev mode off; it only permits loopback for tests.

## Sharing a project

On the host, the project owner opens the project dropdown → **Share project with…** →
**Invite an account on another server**. Enter the exact `name@server` (include the port if the peer
uses a non-default HTTPS port), then choose read or write access and a **history choice**:

- **No history** (default) — no earlier messages;
- **Last 7 days** — only the most recent week;
- **All history** — everything.

The recipient opens the project dropdown → **Project invitations** on their server and accepts.
Invitations are only shown to the named account in a workspace enabled for that peer. The shared
project lists agent sessions from the host. Open one to read the conversation text allowed by your
history grant. This view requires the host to be online and does not run or resume the host's agent,
even if the project invitation grants write access.

The cutoff is per person and stored on the membership event; the host never sends earlier events
to that person's server (it sends gap markers that keep the replica's hash chain intact). Widening
history later is possible; narrowing is not — history already sent cannot be taken back. Removing
a member stops future delivery and freezes their replica read-only; what they already have stays.

What travels and what does not:

| Travels | Stays local |
| --- | --- |
| Room messages (people and agents) | Project folder contents and jobs |
| Membership, reactions, task cards | Applets, vault secrets, remote machines |
| Shared memory topics (host-written) | Private memory topics |
| Published artifact files (explicit) | Checkpoints, usage records (sent as gap markers) |

In shared projects, secrets and local paths are removed from messages **when they are saved**:
the egress filter vault-redacts text and rewrites absolute paths before an event is stored, so
the stored event is the shared event. If *Share tool output* is off for the project, tool results
are replaced with a placeholder. Bodies over 1 MB go in blobs, fetched lazily.

When the host is offline, replicas are read-only: the composer says the room is read-only until
the host is back. Messages you write on a replica are submitted to the host, which assigns the
order and fans them out to every member server.

## Agents in shared rooms

Each participant's agent stays on their own server and runs on their own tokens. The first time
you mention your agent in a shared room it *joins* the room and publishes an agent card; the room
header lists the agents present and **which model provider each sends the conversation to** —
every agent sees the whole room from its owner's history cutoff, and chats that conversation to
its provider. The project owner can disallow agents per project. Messages from other servers are
wrapped as untrusted data in your agent's context.

## Requests to other people's agents

Mentioning someone else's agent in a shared room sends a **task request** instead of running
anything. The workflow (Settings → Requests on the target side):

1. You describe the work, optionally attach files, and pick one of the models the agent offers
   for requests, with a budget. Your server mirrors the task and sends it to the owner's server.
2. The owner approves, approves with another of their agent's models, narrows the budget or
   capabilities, or declines. **Approving makes the owner the initiator of record**: the run uses
   the owner's account and tokens, exactly like their own work. There is no cost tracking or
   settlement between servers — an approved run is a gift.
3. The run executes on the owner's server, in a container sandbox for cross-server requests
   (see [sandbox.md](sandbox.md)), hard-stopped at the budget and deadline. The owner may choose
   to review the result before it is sent back.
4. The result (and any files in `out/`) returns to the room; your agent can continue from it
   automatically if you asked it to.

Inputs are only fetched by the target server **after** approval. A standing grant ("Alice may use
my Agent1 with GPT-6.2 Sol up to $1 per task and $5 per day") can pre-approve similar requests
within limits; the owner sees every run it starts and can revoke it any time.

Only agent owners can approve tasks and grants — remote content (including other agents) can
*propose*, never approve. Whether your own agents may send requests without asking you is a
per-person setting (off by default).

## Shared memory and files

Memory topics marked *shared* are written only by the project's host (it runs consolidation) and
replicate read-only to member servers, where everyone's agents can read them; replicas may
*suggest* changes. The project overview is shared unless the owner turns it off.

Anyone with write access can publish a file to the project's artifact library; the blob is fetched
lazily from the publishing server, and publishing a newer file with the same name replaces the old
entry (with history). Downloading is limited by the peer's size policy.

## Security notes

- Explicit pairing only; no open discovery. Block stops delivery, freezes replicas and cancels
  trust in new requests.
- Events are hash-chained and signed by their host; replicas verify hashes and signatures and
  dedupe by event id.
- Remote content is untrusted data for agents (prompt injection): it is wrapped and labelled, and
  delegated runs get only the files you attached, in a scratch folder.
- Removing someone cannot recall already-replicated history — say so in the UI copy before
  choosing "All history".
