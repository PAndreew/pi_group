import { config } from "../config.js";
import { ledgerDb } from "../ledger/db.js";
import { eventHash, federatedId, getConversation, insertReplicatedEvent, parseFederatedId, readEvents } from "../ledger/ledger.js";
import type { LedgerEvent } from "../ledger/types.js";
import type { EventDraft } from "../ledger/types.js";
import { platform } from "../ports/index.js";
import { fedFetch, fedFetchBytes } from "./client.js";
import { wireForm } from "./egress.js";
import { peerByDomain, touchPeer } from "./peers.js";
import { verifyText } from "./signing.js";
import { publicKeyFromRaw } from "./identity.js";
import { verify } from "node:crypto";

/*
 * Outbox worker + fed_calls queue (P8/P11): drains rows from the ledger outbox to member servers
 * and signed task/grant calls through fed_calls with exponential backoff.
 */

type Row = Record<string, unknown>;

/** Enqueue a signed call to a peer (idempotent-ish: body carries its own idempotency keys). */
export function enqueueFedCall(peer: string, path: string, body: unknown): void {
	try {
		ledgerDb().prepare("INSERT INTO fed_calls (peer, path, body, attempts, next_at) VALUES (?, ?, ?, 0, ?)").run(peer, path, JSON.stringify(body), Date.now());
	} catch (error) { console.error("fed_calls enqueue:", (error as Error).message); }
}

/** Enqueue (peer, conversation, seq) outbox rows for a range (host catch-up after invite accept). */
export function enqueueOutboxRange(conversationId: string, peer: string, fromSeq: number): void {
	const conv = getConversation(conversationId);
	if (!conv) return;
	const head = conv.headSeq;
	for (let seq = Math.max(1, fromSeq); seq <= head; seq++) {
		ledgerDb().prepare("INSERT OR IGNORE INTO outbox (peer, conversation_id, seq, attempts, next_at) VALUES (?, ?, ?, 0, ?)").run(peer, conversationId, seq, Date.now());
	}
}

function verifyWireEvent(e: { hash: string; sig?: string; kid?: string; origin: string }): boolean {
	if (!e.sig || !e.kid) return false;
	const peer = peerByDomain(e.origin);
	const key = peer?.keys.find((k) => k.kid === e.kid)?.publicKey;
	if (!key) return false;
	try { return verify(null, Buffer.from(e.hash, "hex"), publicKeyFromRaw(key), Buffer.from(e.sig, "base64")); } catch { return false; }
}

/** Insert wire events from a peer into local replica conversations; returns accepted count and optional gap. */
export function receiveWireEvents(events: Record<string, unknown>[]): { accepted: number; need?: { conversation: string; afterSeq: number } } {
	let accepted = 0;
	for (const raw of events) {
		const fid = String(raw.conversation ?? "");
		const { id } = parseFederatedId(fid);
		const conv = getConversation(id);
		const seq = Number(raw.seq);
		if (conv && seq <= conv.headSeq) continue; // already have it (dedupe by position; ids deduped below)
		const event: LedgerEvent = {
			conversationId: id, seq, id: String(raw.id), parentId: raw.parentId ? String(raw.parentId) : undefined,
			origin: String(raw.origin ?? ""), author: String(raw.author ?? "srv"), type: String(raw.type) as LedgerEvent["type"],
			body: (raw.body ?? {}) as never, createdAt: String(raw.createdAt ?? new Date().toISOString()),
			prevHash: String(raw.prevHash ?? ""), hash: String(raw.hash ?? ""), sig: raw.sig ? String(raw.sig) : undefined,
			kid: raw.kid ? String(raw.kid) : undefined, dedupe: raw.dedupe ? String(raw.dedupe) : undefined,
		};
		if (event.type === "omitted") {
			event.origin = event.origin || (conv?.host ?? "");
			event.author = event.author || "srv";
			event.createdAt = event.createdAt || new Date().toISOString();
		}
		// Verify signature for non-omitted events when the origin peer is known.
		if (event.type !== "omitted" && event.sig && peerByDomain(event.origin) && !verifyWireEvent(event)) {
			throw new Error(`Bad signature on event ${event.id}`);
		}
		if (event.type !== "omitted" && eventHash(event) !== event.hash) throw new Error(`Hash mismatch on event ${event.id}`);
		try {
			if (insertReplicatedEvent(event)) accepted++;
		} catch (error) {
			if (String((error as Error).message).startsWith("gap")) return { accepted, need: { conversation: fid, afterSeq: conv?.headSeq ?? 0 } };
			throw error;
		}
	}
	return { accepted };
}

/** Pull missing events from a host after a gap. */
export async function catchUpConversation(fid: string): Promise<number> {
	const { id, host } = parseFederatedId(fid);
	const conv = getConversation(id);
	const after = conv?.headSeq ?? 0;
	const target = host ?? conv?.host;
	if (!target || target === "local") return 0;
	const res = await fedFetch(target, `/conversations/${encodeURIComponent(fid)}/events?after=${after}&limit=200`, { method: "GET" });
	if (res.status !== 200) throw new Error(`catch-up failed (${res.status})`);
	const events = ((res.json as { events?: Record<string, unknown>[] })?.events ?? []);
	const received = receiveWireEvents(events);
	return received.accepted;
}

async function drainFedCalls(): Promise<void> {
	const rows = ledgerDb().prepare("SELECT * FROM fed_calls WHERE next_at <= ? ORDER BY id LIMIT 20").all(Date.now()) as Row[];
	for (const row of rows) {
		const peer = String(row.peer);
		const peerRec = peerByDomain(peer);
		if (peerRec && peerRec.status !== "active") continue;
		try {
			const res = await fedFetch(peer, String(row.path), { method: "POST", body: JSON.parse(String(row.body)) });
			if (res.status >= 200 && res.status < 300) ledgerDb().prepare("DELETE FROM fed_calls WHERE id = ?").run(Number(row.id));
			else throw new Error(`peer answered ${res.status}`);
		} catch (error) {
			const attempts = Number(row.attempts) + 1;
			const next = Date.now() + Math.min(2 ** attempts * 1000, 3600_000);
			ledgerDb().prepare("UPDATE fed_calls SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?").run(attempts, next, (error as Error).message.slice(0, 300), Number(row.id));
		}
	}
}

async function drainOutbox(): Promise<void> {
	const rows = ledgerDb().prepare("SELECT * FROM outbox WHERE next_at <= ? ORDER BY peer, conversation_id, seq LIMIT 500").all(Date.now()) as Row[];
	const byPeer = new Map<string, Row[]>();
	for (const row of rows) {
		const list = byPeer.get(String(row.peer)) ?? [];
		list.push(row);
		byPeer.set(String(row.peer), list);
	}
	for (const [peerDomain, peerRows] of byPeer) {
		const peer = peerByDomain(peerDomain);
		if (!peer || peer.status !== "active") continue;
		// Group by conversation, send in seq order (up to 200 per call).
		const byConv = new Map<string, Row[]>();
		for (const row of peerRows) {
			const list = byConv.get(String(row.conversation_id)) ?? [];
			list.push(row);
			byConv.set(String(row.conversation_id), list);
		}
		for (const [convId, convRows] of byConv) {
			const conv = getConversation(convId);
			if (!conv) continue;
			const fid = federatedId(convId);
			const seqs = convRows.map((r) => Number(r.seq)).sort((a, b) => a - b);
			const events = readEvents(convId, { afterSeq: (seqs[0] ?? 1) - 1, limit: 200 }).filter((e) => seqs.includes(e.seq));
			const wire: (ReturnType<typeof wireForm>)[] = [];
			// History cutoff: fill the unseen range with omitted markers so the replica chain stays contiguous.
			if ((seqs[0] ?? 1) > 2) {
				for (const e of readEvents(convId, { afterSeq: 1, limit: 5000 })) {
					if (e.seq >= seqs[0]) break;
					wire.push(wireForm(e, fid));
				}
				// wireForm keeps checkpoint/usage/note omitted but passes others through; force omitted below the cutoff:
				for (let i = 0; i < wire.length; i++) {
					const w = wire[i];
					wire[i] = { conversation: w.conversation, seq: w.seq, id: w.id, prevHash: w.prevHash, hash: w.hash, type: "omitted" };
				}
			}
			wire.push(...events.map((e) => wireForm(e, fid)));
			try {
				const res = await fedFetch(peerDomain, "/inbox", { method: "POST", body: { events: wire } });
				if (res.status < 200 || res.status >= 300) throw new Error(`inbox answered ${res.status}`);
				const need = (res.json as { need?: { conversation: string; afterSeq: number } })?.need;
				for (const seq of seqs) ledgerDb().prepare("DELETE FROM outbox WHERE peer = ? AND conversation_id = ? AND seq = ?").run(peerDomain, convId, seq);
				touchPeer(peer);
				if (need) await catchUpConversation(need.conversation).catch((e) => console.error("catch-up:", (e as Error).message));
				void events;
			} catch (error) {
				for (const row of convRows) {
					const attempts = Number(row.attempts) + 1;
					const next = Date.now() + Math.min(2 ** attempts * 1000, 3600_000);
					ledgerDb().prepare("UPDATE outbox SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?").run(attempts, next, (error as Error).message.slice(0, 300), Number(row.id));
				}
				touchPeer(peer, (error as Error).message);
			}
		}
	}
}

let started = false;

/** Start the outbox/fed-call workers (called once when federation is on). */
export function startFederationWorkers(): void {
	if (started || !config.federationOn) return;
	started = true;
	platform().scheduler.every(2000, () => void drainOutbox().catch((e) => console.error("outbox:", (e as Error).message)));
	platform().scheduler.every(2000, () => void drainFedCalls().catch((e) => console.error("fed_calls:", (e as Error).message)));
	platform().scheduler.every(10 * 60_000, () => {
		// Catch-up for replica conversations.
		try {
			const rows = ledgerDb().prepare("SELECT id, host FROM conversations WHERE federated = 1 AND host != ? AND host != 'local'").all(config.domain) as Row[];
			for (const row of rows) void catchUpConversation(`${row.id}@${row.host}`).catch(() => {});
		} catch { /* ledger not created yet */ }
	});
}

/** Omitted markers filling seqs [from, to) of a conversation (history-cutoff gaps). */
export function omittedRange(conversationId: string, fid: string, fromSeq: number, toSeq: number): { conversation: string; seq: number; id: string; prevHash: string; hash: string; type: "omitted" }[] {
	const out: { conversation: string; seq: number; id: string; prevHash: string; hash: string; type: "omitted" }[] = [];
	for (const e of readEvents(conversationId, { afterSeq: fromSeq - 1, limit: 5000 })) {
		if (e.seq >= toSeq) break;
		out.push({ conversation: fid, seq: e.seq, id: e.id, prevHash: e.prevHash, hash: e.hash, type: "omitted" });
	}
	return out;
}

/** Submit drafts to a conversation's host (P8 8b): the host assigns seq and fans them out. */
export async function submitDraftsToHost(fid: string, drafts: EventDraft[]): Promise<{ status: number; json: unknown }> {
	const { host } = parseFederatedId(fid);
	if (!host) throw new Error(`Conversation ${fid} has no host`);
	return fedFetch(host, `/conversations/${encodeURIComponent(fid)}/submit`, { method: "POST", body: { drafts } });
}

/** Fetch a blob from a peer (task inputs/artifacts, lazy replica blobs). */
export async function fetchPeerBlob(peerDomain: string, sha256: string): Promise<Uint8Array> {
	const res = await fedFetchBytes(peerDomain, `/blobs/${sha256}`);
	if (res.status !== 200) throw new Error(`blob fetch answered ${res.status}`);
	return res.bytes;
}

export { verifyText };
export type { EventDraft };
