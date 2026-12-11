import { config } from "../config.js";
import { canonicalJson, sha256Hex } from "./canonical.js";
import { ledgerDb, transaction } from "./db.js";
import { newId } from "./ids.js";
import { eventBodySchemas, type Conversation, type ConversationKind, type EventDraft, type EventType, type LedgerEvent, type Principal } from "./types.js";
import { collectBlobShas } from "./blobs.js";

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
const num = (v: unknown) => Number(v ?? 0);

/** Genesis hash of a conversation. */
export function genesisHash(conversationId: string): string {
	return sha256Hex("beezy-ledger-v1:" + conversationId);
}

/** Hash of an event from its fields (excluding hash and sig). */
export function eventHash(e: Omit<LedgerEvent, "hash" | "sig" | "kid">): string {
	return sha256Hex(e.prevHash + "\n" + canonicalJson({
		v: 1, conversationId: e.conversationId, seq: e.seq, id: e.id, parentId: e.parentId,
		origin: e.origin, author: e.author, type: e.type, body: e.body, createdAt: e.createdAt, dedupe: e.dedupe,
	}));
}

/** Local origin label for new events. */
export function localOrigin(): string {
	return config.federationOn ? config.domain : "local";
}

function rowToConversation(r: Row): Conversation {
	return {
		id: String(r.id), tenantId: String(r.tenant_id), projectId: str(r.project_id),
		kind: String(r.kind) as ConversationKind, harness: str(r.harness), nativeKey: str(r.native_key),
		ownerId: str(r.owner_id), host: String(r.host), createdAt: String(r.created_at),
		headSeq: num(r.head_seq), headHash: String(r.head_hash), federated: Boolean(num(r.federated ?? 0)),
	};
}

/** Map a stored row back to a LedgerEvent. */
export function rowToEvent(r: Row): LedgerEvent {
	return {
		conversationId: String(r.conversation_id), seq: num(r.seq), id: String(r.id),
		parentId: str(r.parent_id), origin: String(r.origin), author: String(r.author),
		type: String(r.type) as EventType, body: JSON.parse(String(r.body)),
		createdAt: String(r.created_at), prevHash: String(r.prev_hash), hash: String(r.hash),
		sig: str(r.sig), kid: str(r.kid), dedupe: str(r.dedupe),
	};
}

function insertEventRow(e: LedgerEvent): void {
	ledgerDb().prepare(
		`INSERT INTO events (conversation_id, seq, id, parent_id, origin, author, type, body, prev_hash, hash, sig, kid, dedupe, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(e.conversationId, e.seq, e.id, e.parentId ?? null, e.origin, e.author, e.type, canonicalJson(e.body), e.prevHash, e.hash, e.sig ?? null, e.kid ?? null, e.dedupe ?? null, e.createdAt);
	ledgerDb().prepare("UPDATE conversations SET head_seq = ?, head_hash = ? WHERE id = ?").run(e.seq, e.hash, e.conversationId);
	for (const sha of collectBlobShas(e.body)) {
		ledgerDb().prepare("INSERT OR IGNORE INTO blob_refs (conversation_id, seq, sha256) VALUES (?, ?, ?)").run(e.conversationId, e.seq, sha);
	}
}

/** Update the room_members projection from a member event. */
export function projectMemberEvent(e: LedgerEvent): void {
	const db = ledgerDb();
	if (e.type === "member.add") {
		const b = e.body as { principal: string; access: "read" | "write"; visibleFromSeq: number; server?: string };
		const server = b.server ?? serverOfPrincipal(b.principal) ?? e.origin;
		db.prepare(`INSERT INTO room_members (conversation_id, principal, server, access, visible_from_seq, removed) VALUES (?, ?, ?, ?, ?, 0)
			ON CONFLICT(conversation_id, principal) DO UPDATE SET server=excluded.server, access=excluded.access, visible_from_seq=excluded.visible_from_seq, removed=0`)
			.run(e.conversationId, b.principal, server, b.access, b.visibleFromSeq);
	} else if (e.type === "member.remove") {
		const b = e.body as { principal: string };
		db.prepare("UPDATE room_members SET removed = 1 WHERE conversation_id = ? AND principal = ?").run(e.conversationId, b.principal);
	}
}

/** Server domain a principal belongs to, when it carries one. */
export function serverOfPrincipal(principal: string): string | undefined {
	if (principal.startsWith("@")) return principal.slice(principal.lastIndexOf("@") + 1) || undefined;
	const at = principal.lastIndexOf("@");
	return at > 0 ? principal.slice(at + 1) : undefined;
}

/** Member servers of a federated conversation (distinct, excluding its host). */
export function memberServers(conversationId: string): string[] {
	const rows = ledgerDb().prepare("SELECT DISTINCT server FROM room_members WHERE conversation_id = ? AND removed = 0").all(conversationId) as Row[];
	const conv = getConversation(conversationId);
	return rows.map((r) => String(r.server)).filter((s) => s && s !== conv?.host && s !== "local");
}

/** Create a conversation and append its conversation.created event, in one transaction. Idempotent by nativeKey. */
export function createConversation(input: {
	kind: ConversationKind; tenantId: string; projectId?: string; harness?: string;
	nativeKey?: string; ownerId?: string; host?: string; title?: string; cwd?: string; author: Principal;
	id?: string; federated?: boolean;
}): Conversation {
	return transaction(() => {
		if (input.nativeKey) {
			const existing = conversationByNativeKey(input.nativeKey);
			if (existing) return existing;
		}
		const id = input.id ?? newId("cnv");
		const host = input.host ?? "local";
		const createdAt = new Date().toISOString();
		ledgerDb().prepare(
			`INSERT INTO conversations (id, tenant_id, project_id, kind, harness, native_key, owner_id, host, created_at, head_seq, head_hash, federated)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
		).run(id, input.tenantId, input.projectId ?? null, input.kind, input.harness ?? null, input.nativeKey ?? null, input.ownerId ?? null, host, createdAt, genesisHash(id), input.federated ? 1 : 0);
		appendEventsInternal(id, [{
			type: "conversation.created", author: input.author,
			body: { kind: input.kind, harness: input.harness, nativeKey: input.nativeKey, title: input.title, cwd: input.cwd },
		}], createdAt);
		return getConversation(id)!;
	});
}

/** Fetch a conversation by id. */
export function getConversation(id: string): Conversation | undefined {
	const row = ledgerDb().prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
	return row && rowToConversation(row);
}

/** Fetch a conversation by its native (harness/chat/task) key. */
export function conversationByNativeKey(nativeKey: string): Conversation | undefined {
	const row = ledgerDb().prepare("SELECT * FROM conversations WHERE native_key = ?").get(nativeKey) as Row | undefined;
	return row && rowToConversation(row);
}

/** List conversations for a tenant, optionally filtered by kind/project. */
export function listConversations(filter: { tenantId: string; kind?: ConversationKind; projectId?: string }): Conversation[] {
	const clauses = ["tenant_id = ?"];
	const params: unknown[] = [filter.tenantId];
	if (filter.kind) { clauses.push("kind = ?"); params.push(filter.kind); }
	if (filter.projectId) { clauses.push("project_id = ?"); params.push(filter.projectId); }
	const rows = ledgerDb().prepare(`SELECT * FROM conversations WHERE ${clauses.join(" AND ")} ORDER BY created_at`).all(...(params as never[])) as Row[];
	return rows.map(rowToConversation);
}

/** The active branch leaf message event id, if any. */
export function activeLeaf(conversationId: string): string | undefined {
	const db = ledgerDb();
	const leaf = db.prepare("SELECT seq, body FROM events WHERE conversation_id = ? AND type = 'leaf' ORDER BY seq DESC LIMIT 1").get(conversationId) as Row | undefined;
	const lastMsg = db.prepare("SELECT seq, id FROM events WHERE conversation_id = ? AND type = 'message' ORDER BY seq DESC LIMIT 1").get(conversationId) as Row | undefined;
	if (leaf && (!lastMsg || num(leaf.seq) > num(lastMsg.seq))) {
		try { return String((JSON.parse(String(leaf.body)) as { eventId: string }).eventId); } catch { return undefined; }
	}
	return lastMsg ? String(lastMsg.id) : undefined;
}

/** Append drafts in one transaction, assigning seq/ids/hashes; dedupe makes retries idempotent. */
export function appendEvents(conversationId: string, drafts: EventDraft[]): LedgerEvent[] {
	const conv = getConversation(conversationId);
	if (!conv) throw new Error(`Unknown conversation ${conversationId}`);
	if (conv.federated && conv.host && conv.host !== "local" && conv.host !== localOrigin()) {
		throw new Error("Replica conversations are read-only locally; submit through the host");
	}
	if (conv.host !== "local" && config.federationOn && conv.host !== config.domain) {
		throw new Error("Replica conversations are read-only locally; submit through the host");
	}
	return transaction(() => appendEventsInternal(conversationId, drafts));
}

function appendEventsInternal(conversationId: string, drafts: EventDraft[], fixedCreatedAt?: string): LedgerEvent[] {
	const out: LedgerEvent[] = [];
	for (const draft of drafts) {
		const schema = eventBodySchemas[draft.type];
		if (!schema) throw new Error(`Unknown event type ${draft.type}`);
		schema.parse(draft.body);
		if (draft.dedupe) {
			const existing = eventByDedupe(conversationId, draft.dedupe);
			if (existing) { out.push(existing); continue; }
		}
		let conv = getConversation(conversationId)!;
		const parentId = draft.type === "message" && draft.parentId === undefined ? activeLeaf(conversationId) : draft.parentId;
		const e: LedgerEvent = {
			conversationId, seq: conv.headSeq + 1, id: draft.id ?? newId("evt"), parentId,
			origin: draft.origin ?? localOrigin(), author: draft.author, type: draft.type,
			body: draft.body, createdAt: draft.createdAt ?? fixedCreatedAt ?? new Date().toISOString(),
			prevHash: conv.headHash, hash: "", dedupe: draft.dedupe,
		};
		e.hash = eventHash(e);
		// Sign federated/local events when federation is on (lazy require to avoid a cycle at import time).
		if (config.federationOn && e.origin === config.domain) signEvent(e);
		insertEventRow(e);
		if (e.type === "member.add" || e.type === "member.remove") projectMemberEvent(e);
		enqueueOutbox(e);
		out.push(e);
	}
	return out;
}

let signer: ((hash: string) => { sig: string; kid: string }) | undefined;

/** Register the event signer (federation identity) once at startup. */
export function registerEventSigner(fn: ((hash: string) => { sig: string; kid: string }) | undefined): void {
	signer = fn;
}

function signEvent(e: LedgerEvent): void {
	if (!signer) return;
	try {
		const signed = signer(e.hash);
		e.sig = signed.sig;
		e.kid = signed.kid;
	} catch (error) { console.error("ledger: event signing failed:", (error as Error).message); }
}

/** Enqueue outbox rows for a federated host conversation. */
function enqueueOutbox(e: LedgerEvent): void {
	const conv = getConversation(e.conversationId);
	if (!conv?.federated) return;
	for (const peer of memberServers(e.conversationId)) {
		ledgerDb().prepare("INSERT OR IGNORE INTO outbox (peer, conversation_id, seq, attempts, next_at) VALUES (?, ?, ?, 0, ?)").run(peer, e.conversationId, e.seq, Date.now());
	}
}

/** Append one event. */
export function appendEvent<T extends EventType>(conversationId: string, draft: EventDraft<T>): LedgerEvent<T> {
	return appendEvents(conversationId, [draft])[0] as LedgerEvent<T>;
}

/** Read events after a seq, in seq order. */
export function readEvents(conversationId: string, opts: { afterSeq?: number; limit?: number; types?: EventType[] } = {}): LedgerEvent[] {
	const limit = Math.min(opts.limit ?? 1000, 5000);
	const params: unknown[] = [conversationId];
	let sql = "SELECT * FROM events WHERE conversation_id = ?";
	if (opts.afterSeq) { sql += " AND seq > ?"; params.push(opts.afterSeq); }
	if (opts.types?.length) { sql += ` AND type IN (${opts.types.map(() => "?").join(",")})`; params.push(...opts.types); }
	sql += " ORDER BY seq ASC LIMIT ?";
	params.push(limit);
	return (ledgerDb().prepare(sql).all(...(params as never[])) as Row[]).map(rowToEvent);
}

/** Fetch one event by id. */
export function eventById(id: string): LedgerEvent | undefined {
	const row = ledgerDb().prepare("SELECT * FROM events WHERE id = ?").get(id) as Row | undefined;
	return row && rowToEvent(row);
}

/** Fetch one event by its per-conversation dedupe key. */
export function eventByDedupe(conversationId: string, dedupe: string): LedgerEvent | undefined {
	const row = ledgerDb().prepare("SELECT * FROM events WHERE conversation_id = ? AND dedupe = ?").get(conversationId, dedupe) as Row | undefined;
	return row && rowToEvent(row);
}

/** Verify the hash chain of a conversation. */
export function verifyChain(conversationId: string): { ok: true } | { ok: false; seq: number; reason: string } {
	const conv = getConversation(conversationId);
	if (!conv) return { ok: false, seq: 0, reason: "unknown conversation" };
	let prev = genesisHash(conversationId);
	let expected = 1;
	for (let after = 0; ; ) {
		const page = readEvents(conversationId, { afterSeq: after, limit: 1000 });
		if (!page.length) break;
		for (const e of page) {
			if (e.seq !== expected) return { ok: false, seq: e.seq, reason: `gap: expected seq ${expected}` };
			if (e.prevHash !== prev) return { ok: false, seq: e.seq, reason: "prevHash mismatch" };
			if (e.type !== "omitted") {
				const recomputed = eventHash(e);
				if (recomputed !== e.hash) return { ok: false, seq: e.seq, reason: "hash mismatch" };
			}
			prev = e.hash;
			expected++;
		}
		after = page[page.length - 1].seq;
	}
	if (conv.headSeq !== expected - 1) return { ok: false, seq: expected, reason: "head_seq mismatch" };
	if (conv.headSeq > 0 && conv.headHash !== prev) return { ok: false, seq: conv.headSeq, reason: "head_hash mismatch" };
	return { ok: true };
}

/** Set a principal's read cursor. */
export function setCursor(conversationId: string, principal: Principal, seq: number): void {
	ledgerDb().prepare(`INSERT INTO cursors (conversation_id, principal, seq) VALUES (?, ?, ?)
		ON CONFLICT(conversation_id, principal) DO UPDATE SET seq = excluded.seq`).run(conversationId, principal, seq);
}

/** Read a principal's cursor (0 when unset). */
export function getCursor(conversationId: string, principal: Principal): number {
	const row = ledgerDb().prepare("SELECT seq FROM cursors WHERE conversation_id = ? AND principal = ?").get(conversationId, principal) as Row | undefined;
	return row ? num(row.seq) : 0;
}

/** Delete a conversation and (by cascade) its events and cursors. */
export function deleteConversation(id: string): void {
	try { ledgerDb().prepare("DELETE FROM conversations WHERE id = ?").run(id); } catch { /* not created yet */ }
}

/** Mark a conversation federated (host side) or replica (host set by caller). */
export function setFederated(conversationId: string, federated: boolean): void {
	ledgerDb().prepare("UPDATE conversations SET federated = ? WHERE id = ?").run(federated ? 1 : 0, conversationId);
}

/** Insert an event exactly as received from its host (replication). Returns false when it is a duplicate. */
export function insertReplicatedEvent(e: LedgerEvent): boolean {
	return transaction(() => {
		const db = ledgerDb();
		if (db.prepare("SELECT event_id FROM inbox_seen WHERE event_id = ?").get(e.id)) return false;
		let conv = getConversation(e.conversationId);
		if (!conv) {
			const created = createdBodyOf(e);
			db.prepare(`INSERT INTO conversations (id, tenant_id, project_id, kind, harness, native_key, owner_id, host, created_at, head_seq, head_hash, federated)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1)`)
				.run(e.conversationId, created?.tenantId ?? "work", created?.projectId ?? null, created?.kind ?? "chat", created?.harness ?? null, created?.nativeKey ?? null, created?.ownerId ?? null, e.origin, e.createdAt, genesisHash(e.conversationId));
			conv = getConversation(e.conversationId)!;
		}
		if (e.seq !== conv.headSeq + 1) throw new Error(`gap: expected seq ${conv.headSeq + 1}, got ${e.seq}`);
		if (e.prevHash !== conv.headHash) throw new Error("prevHash mismatch");
		if (e.type !== "omitted" && eventHash(e) !== e.hash) throw new Error("hash mismatch");
		insertEventRow(e);
		if (e.type === "member.add" || e.type === "member.remove") projectMemberEvent(e);
		db.prepare("INSERT OR IGNORE INTO inbox_seen (event_id, received_at) VALUES (?, ?)").run(e.id, new Date().toISOString());
		return true;
	});
}

function createdBodyOf(e: LedgerEvent): { kind?: ConversationKind; harness?: string; nativeKey?: string; tenantId?: string; projectId?: string; ownerId?: string } | undefined {
	if (e.type !== "conversation.created") return undefined;
	const b = e.body as { kind?: ConversationKind; harness?: string; nativeKey?: string };
	return { kind: b.kind, harness: b.harness, nativeKey: b.nativeKey };
}

/** Wire form of an event plus its conversation's federated id. */
export function federatedId(conversationId: string): string {
	const conv = getConversation(conversationId);
	return conv && conv.host !== "local" ? `${conversationId}@${conv.host}` : conversationId;
}

/** Parse a federated id "<id>@<host>" (or a plain id) into its parts. */
export function parseFederatedId(fid: string): { id: string; host?: string } {
	const at = fid.lastIndexOf("@");
	return at > 0 ? { id: fid.slice(0, at), host: fid.slice(at + 1) } : { id: fid };
}
