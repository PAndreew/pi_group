import type { HarnessAdapter } from "../harness/types.js";
import { chatMessages, chatsOf } from "../chats.js";
import { store } from "../store.js";
import { externalizeBlobs } from "./blobs.js";
import { appendEvent, appendEvents, conversationByNativeKey, createConversation } from "./ledger.js";
import { fingerprints, modelOf } from "./sync.js";
import type { EventDraft } from "./types.js";
import { activeBranchPiIds, allEntriesOfPi } from "./pi-entries.js";

/** Import all sessions and chats into the ledger; idempotent, dry-run writes nothing. */
export async function importAll(adapters: HarnessAdapter[], opts: { dryRun: boolean; log: (line: string) => void }): Promise<{ sessions: number; chats: number; skipped: number; failed: { key: string; error: string }[] }> {
	const result = { sessions: 0, chats: 0, skipped: 0, failed: [] as { key: string; error: string }[] };
	const byId = new Map(adapters.map((a) => [a.id, a]));
	for (const meta of Object.values(store.data.sessions)) {
		if (meta.deleted) continue;
		if (conversationByNativeKey(meta.key)) { result.skipped++; continue; }
		try {
			const adapter = byId.get(meta.harness);
			if (!adapter) { result.skipped++; continue; }
			if (opts.dryRun) { opts.log(`would import session ${meta.key}`); result.sessions++; continue; }
			await importSession(meta, adapter);
			result.sessions++;
			opts.log(`imported session ${meta.key}`);
		} catch (error) {
			result.failed.push({ key: meta.key, error: (error as Error).message });
		}
	}
	// Chats: every chat of every user, deduped.
	const seen = new Set<string>();
	for (const user of store.data.users) {
		for (const chat of chatsOf(user.id)) {
			if (seen.has(chat.id)) continue;
			seen.add(chat.id);
			if (conversationByNativeKey(`chat:${chat.id}`)) { result.skipped++; continue; }
			try {
				if (opts.dryRun) { opts.log(`would import chat ${chat.id}`); result.chats++; continue; }
				const conv = createConversation({
					kind: "chat", tenantId: chat.tenantId ?? "work", projectId: chat.projectId,
					nativeKey: `chat:${chat.id}`, ownerId: chat.createdBy, author: `usr:${chat.createdBy}`,
				});
				const stored = chatMessages(chat.id, 5000).filter((m) => m.status !== "working");
				const drafts: EventDraft[] = stored.map((m) => {
					const authorId = (m.message.author as { id?: string } | undefined)?.id;
					return {
						type: "message" as const, dedupe: `chatmsg:${m.id}`,
						author: m.message.role === "assistant" ? "srv" : authorId ? `usr:${authorId}` : `usr:${chat.createdBy}`,
						body: { message: externalizeBlobs(m.message), fingerprint: fingerprints([m.message])[0] },
						createdAt: m.message.timestamp ? new Date(m.message.timestamp).toISOString() : m.createdAt,
					};
				});
				if (drafts.length) appendEvents(conv.id, drafts);
				result.chats++;
				opts.log(`imported chat ${chat.id}`);
			} catch (error) {
				result.failed.push({ key: `chat:${chat.id}`, error: (error as Error).message });
			}
		}
	}
	return result;
}

async function importSession(meta: import("../store.js").SessionMeta, adapter: HarnessAdapter): Promise<void> {
	const conv = createConversation({
		kind: "session", tenantId: meta.tenantId ?? "work", projectId: meta.projectId, harness: meta.harness,
		nativeKey: meta.key, ownerId: meta.ownerId, author: meta.ownerId ? `usr:${meta.ownerId}` : "srv", title: meta.name,
	});
	// pi: import every branch, mapping pi entry ids to ledger event ids.
	const entries = typeof (adapter as unknown as { allMessageEntries?: unknown }).allMessageEntries === "function"
		? await allEntriesOfPi(adapter, meta.id, meta.cwd)
		: undefined;
	if (entries?.length) {
		const piToLedger = new Map<string, string>();
		const fps = fingerprints(entries.map((e) => e.message));
		// Append one by one (parents precede children in file order) so parent ids can be mapped.
		entries.forEach((entry, i) => {
			const stored = appendEvent(conv.id, {
				type: "message", author: entry.message.role === "user" ? `usr:${meta.ownerId ?? ""}` : meta.agentId ?? "srv",
				parentId: entry.parentPiId ? piToLedger.get(entry.parentPiId) : i === 0 ? undefined : undefined,
				body: { message: externalizeBlobs(entry.message), fingerprint: fps[i], agentId: meta.agentId, model: modelOf(entry.message) },
				createdAt: entry.timestamp ?? (typeof entry.message.timestamp === "number" ? new Date(entry.message.timestamp).toISOString() : undefined),
			});
			piToLedger.set(entry.piId, stored.id);
		});
		const activeLeafPi = activeBranchPiIds(entries).at(-1);
		const leafEvent = activeLeafPi ? piToLedger.get(activeLeafPi) : undefined;
		if (leafEvent) appendEvent(conv.id, { type: "leaf", author: "srv", body: { eventId: leafEvent } });
		appendEvent(conv.id, { type: "note", author: "srv", body: { text: `imported from ${meta.harness} transcript` } });
		return;
	}
	const stored = await adapter.readSession(meta.id, meta.cwd);
	if (!stored) return;
	const fps = fingerprints(stored.messages);
	const drafts: EventDraft[] = stored.messages.map((m, i) => ({
		type: "message" as const,
		author: m.role === "user" ? `usr:${meta.ownerId ?? ""}` : meta.agentId ?? "srv",
		body: { message: externalizeBlobs(m), fingerprint: fps[i], agentId: meta.agentId, model: modelOf(m) ?? stored.model },
		createdAt: typeof m.timestamp === "number" ? new Date(m.timestamp).toISOString() : undefined,
	}));
	if (drafts.length) appendEvents(conv.id, drafts);
	appendEvent(conv.id, { type: "note", author: "srv", body: { text: `imported from ${meta.harness} transcript` } });
}
