import type { AgentMessage } from "../harness/types.js";
import { inlineBlobs } from "./blobs.js";
import { activeLeaf, readEvents } from "./ledger.js";
import type { LedgerEvent, Principal } from "./types.js";

/** One message of the projected active branch. */
export interface ProjectedMessage {
	eventId: string;
	seq: number;
	message: AgentMessage;
	author: Principal;
	agentId?: string;
	model?: { provider: string; id: string };
	initiator?: Principal;
	requestedBy?: Principal;
	fingerprint?: string;
	edited: boolean;
	createdAt: string;
}

/** Load every event of a conversation in seq order. */
export function allEvents(conversationId: string): LedgerEvent[] {
	const out: LedgerEvent[] = [];
	for (let after = 0; ; ) {
		const page = readEvents(conversationId, { afterSeq: after, limit: 1000 });
		if (!page.length) break;
		out.push(...page);
		after = page[page.length - 1].seq;
	}
	return out;
}

/** Project the active branch to a message list, applying edits and redactions. */
export function projectMessages(conversationId: string, opts: { inlineBlobs?: boolean; fromSeq?: number } = {}): ProjectedMessage[] {
	const events = allEvents(conversationId);
	const byId = new Map<string, LedgerEvent>();
	const editsByTarget = new Map<string, LedgerEvent[]>();
	const redacted = new Set<string>();
	for (const e of events) {
		byId.set(e.id, e);
		if (e.type === "edit") {
			const arr = editsByTarget.get((e.body as { target: string }).target) ?? [];
			arr.push(e);
			editsByTarget.set((e.body as { target: string }).target, arr);
		} else if (e.type === "redact") redacted.add((e.body as { target: string }).target);
	}
	const leaf = activeLeaf(conversationId);
	if (!leaf) return [];
	const chain: LedgerEvent[] = [];
	let cur: LedgerEvent | undefined = byId.get(leaf);
	const guard = new Set<string>();
	while (cur && cur.type === "message" && !guard.has(cur.id)) {
		guard.add(cur.id);
		chain.push(cur);
		cur = cur.parentId ? byId.get(cur.parentId) : undefined;
	}
	chain.reverse();
	const out: ProjectedMessage[] = [];
	for (const e of chain) {
		if (opts.fromSeq !== undefined && e.seq < opts.fromSeq) continue;
		if (redacted.has(e.id)) continue;
		const body = e.body as { message: AgentMessage; agentId?: string; model?: { provider: string; id: string }; initiator?: Principal; requestedBy?: Principal; fingerprint?: string };
		let message = body.message;
		let edited = false;
		const candidates = (editsByTarget.get(e.id) ?? []).filter((x) => !redacted.has(x.id));
		const latest = candidates[candidates.length - 1];
		if (latest) {
			message = (latest.body as { message: AgentMessage }).message;
			edited = true;
		}
		if (opts.inlineBlobs) message = inlineBlobs(message);
		out.push({
			eventId: e.id, seq: e.seq, message, author: e.author, agentId: body.agentId, model: body.model,
			initiator: body.initiator, requestedBy: body.requestedBy, fingerprint: body.fingerprint, edited, createdAt: e.createdAt,
		});
	}
	return out;
}

/** Merged meta fields of a conversation (later events win; null clears projectId). */
export function projectMeta(conversationId: string): { title?: string; model?: { provider: string; id: string }; thinkingLevel?: string; projectId?: string | null } {
	const out: { title?: string; model?: { provider: string; id: string }; thinkingLevel?: string; projectId?: string | null } = {};
	for (const e of allEvents(conversationId)) {
		if (e.type !== "meta") continue;
		const b = e.body as typeof out;
		if (b.title !== undefined) out.title = b.title;
		if (b.model !== undefined) out.model = b.model;
		if (b.thinkingLevel !== undefined) out.thinkingLevel = b.thinkingLevel;
		if (b.projectId !== undefined) out.projectId = b.projectId;
	}
	return out;
}

/** Latest agent.card events per agent id in a conversation (projected presence). */
export function agentCards(conversationId: string): Map<string, Extract<LedgerEvent<"agent.card">, { type: "agent.card" }>> {
	const out = new Map<string, Extract<LedgerEvent<"agent.card">, { type: "agent.card" }>>();
	for (const e of allEvents(conversationId)) if (e.type === "agent.card") out.set((e.body as { agentId: string }).agentId, e as never);
	return out;
}
