import { redactStored } from "../live-redaction.js";
import type { EventDraft, LedgerEvent } from "../ledger/types.js";
import { appendEvents } from "../ledger/ledger.js";
import { canonicalJson } from "../ledger/canonical.js";
import type { Project } from "../projects.js";
import { store, type SessionMeta } from "../store.js";

/*
 * Egress filter (P8): for federated conversations the filter runs before appending, so the stored
 * event is the shared event. Vault secrets and absolute local paths never leave the host.
 */

/** Settings that shape egress for a project. */
export interface EgressSettings { shareToolOutput: boolean }

/** Depth-first string transform over a JSON value. */
async function mapStrings<T>(value: T, fn: (s: string) => Promise<string>): Promise<T> {
	if (typeof value === "string") return fn(value) as Promise<T>;
	if (Array.isArray(value)) return Promise.all(value.map((v) => mapStrings(v, fn))) as Promise<T>;
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = await mapStrings(v, fn);
		return out as T;
	}
	return value;
}

/** Replace a value's strings: vault redaction, then local path prefixes with ./. */
export async function sanitizeValue(value: unknown, ctx: { tenantId: string; cwd?: string; tenantRoot?: string }): Promise<unknown> {
	const prefixes = [ctx.tenantRoot, ctx.cwd].filter((p): p is string => Boolean(p)).sort((a, b) => b.length - a.length);
	return mapStrings(value, async (s) => {
		let out = s;
		if (out.length) out = await redactStored(`tenant:${ctx.tenantId}`, out).catch(() => out);
		for (const prefix of prefixes) {
			out = out.split(prefix + "/").join("./");
			out = out.split(prefix).join(".");
		}
		return out;
	});
}

/** Local-only event types sent as `omitted` markers on the wire. */
export const LOCAL_ONLY_TYPES = new Set(["checkpoint", "usage", "note"]);

/** Sanitize one draft for a federated conversation (used by appendFederated). */
export async function sanitizeDraft(draft: EventDraft, ctx: { tenantId: string; cwd?: string; tenantRoot?: string; settings: EgressSettings }): Promise<EventDraft> {
	let body: unknown = draft.body;
	if (draft.type === "message") {
		const b = body as { message: { role?: string; content?: unknown } };
		const isToolResult = b.message?.role === "toolResult" || b.message?.role === "tool";
		if (!ctx.settings.shareToolOutput && isToolResult) {
			body = { ...b, message: { ...b.message, content: [{ type: "text", text: "[tool output not shared]" }] } };
		}
	}
	body = await sanitizeValue(body, ctx);
	if (canonicalJson(body).length > 1024 * 1024) throw new Error("Event body too large for a federated conversation (over 1 MB); use blobs");
	return { ...draft, body: body as EventDraft["body"] };
}

/** Append drafts to a federated conversation after egress sanitization. */
export async function appendFederated(conversationId: string, drafts: EventDraft[], ctx: { tenantId: string; cwd?: string; tenantRoot?: string; settings: EgressSettings }): Promise<LedgerEvent[]> {
	const sanitized: EventDraft[] = [];
	for (const draft of drafts) sanitized.push(await sanitizeDraft(draft, ctx));
	return appendEvents(conversationId, sanitized);
}

/** Wire event shape sent to peers. */
export interface WireEvent {
	conversation: string; seq: number; id: string; parentId?: string; origin: string; author: string;
	type: string; body: unknown; createdAt: string; prevHash: string; hash: string; sig: string; kid: string; dedupe?: string;
}

/** Marker for a locally-kept event, keeping the replica's chain gap-free. */
export interface OmittedEvent { conversation: string; seq: number; id: string; prevHash: string; hash: string; type: "omitted" }

/** Convert a stored event to its wire form for a given federated conversation id. */
export function wireForm(event: LedgerEvent, federatedConversationId: string): WireEvent | OmittedEvent {
	if (LOCAL_ONLY_TYPES.has(event.type) || event.type === "omitted") {
		return { conversation: federatedConversationId, seq: event.seq, id: event.id, prevHash: event.prevHash, hash: event.hash, type: "omitted" };
	}
	return {
		conversation: federatedConversationId, seq: event.seq, id: event.id, parentId: event.parentId,
		origin: event.origin, author: event.author, type: event.type, body: event.body,
		createdAt: event.createdAt, prevHash: event.prevHash, hash: event.hash,
		sig: event.sig ?? "", kid: event.kid ?? "", dedupe: event.dedupe,
	};
}

/** Settings of the federated project a conversation belongs to, when known. */
export function egressSettingsOf(projectId?: string): EgressSettings {
	const project: Project | undefined = projectId ? store.data.projects.find((p) => p.id === projectId) : undefined;
	return { shareToolOutput: project?.federation?.settings.shareToolOutput ?? true };
}

/** Session meta lookup helper for egress contexts. */
export function cwdOfSession(key: string): string | undefined {
	return store.data.sessions[key]?.cwd;
}

export type { SessionMeta };
