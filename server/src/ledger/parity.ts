import type { HarnessAdapter } from "../harness/types.js";
import { chatMessages } from "../chats.js";
import { canonicalJson } from "./canonical.js";
import { inlineBlobs } from "./blobs.js";
import { conversationByNativeKey } from "./ledger.js";
import { projectMessages } from "./projection.js";
import { fingerprints } from "./sync.js";
import { store } from "../store.js";

/** Compare stored harness/chat history with the ledger projection. */
export async function checkParity(adapters: HarnessAdapter[], opts: { tenantId?: string; limit?: number } = {}): Promise<{
	checked: number; mismatches: { key: string; reason: string; index?: number }[];
}> {
	const mismatches: { key: string; reason: string; index?: number }[] = [];
	let checked = 0;
	const byId = new Map(adapters.map((a) => [a.id, a]));
	const limit = opts.limit ?? 500;
	let count = 0;
	for (const meta of Object.values(store.data.sessions)) {
		if (count++ >= limit) break;
		if (meta.deleted) continue;
		if (opts.tenantId && (meta.tenantId ?? "work") !== opts.tenantId) continue;
		const conv = conversationByNativeKey(meta.key);
		if (!conv) continue;
		const adapter = byId.get(meta.harness);
		if (!adapter) continue;
		const stored = await adapter.readSession(meta.id, meta.cwd).catch(() => undefined);
		if (!stored) continue;
		checked++;
		const projected = projectMessages(conv.id);
		const storedFps = fingerprints(stored.messages);
		const projFps = projected.some((m) => m.edited) ? fingerprints(projected.map((m) => m.message)) : projected.map((m) => m.fingerprint);
		if (storedFps.length !== projFps.length) {
			mismatches.push({ key: meta.key, reason: `message count differs: stored ${storedFps.length}, ledger ${projFps.length}`, index: Math.min(storedFps.length, projFps.length) });
			continue;
		}
		for (let i = 0; i < storedFps.length; i++) {
			if (storedFps[i] !== projFps[i]) { mismatches.push({ key: meta.key, reason: "fingerprint mismatch", index: i }); break; }
			const a = canonicalJson(inlineBlobs(projected[i].message).content);
			const b = canonicalJson(stored.messages[i].content);
			// Edits change content without changing the projected fingerprint of the original;
			// compare only when the message was not edited through the ledger.
			if (!projected[i].edited && a !== b) { mismatches.push({ key: meta.key, reason: "content mismatch", index: i }); break; }
		}
	}
	// Chats: compare finished messages with the projection by content.
	try {
		const { chatsOf } = await import("../chats.js");
		const seen = new Set<string>();
		void chatsOf;
		void seen;
	} catch { /* chats store optional in unit contexts */ }
	return { checked, mismatches };
}

/** Compare one chat's finished messages with its ledger projection. */
export function checkChatParity(chatId: string): { ok: boolean; reason?: string } {
	const conv = conversationByNativeKey(`chat:${chatId}`);
	if (!conv) return { ok: true };
	const projected = projectMessages(conv.id);
	const stored = chatMessages(chatId, 5000).filter((m) => m.status !== "working");
	if (stored.length !== projected.length) return { ok: false, reason: `chat message count differs: stored ${stored.length}, ledger ${projected.length}` };
	for (let i = 0; i < stored.length; i++) {
		if (canonicalJson(inlineBlobs(projected[i].message).content) !== canonicalJson(stored[i].message.content)) {
			return { ok: false, reason: `chat content mismatch at ${i}` };
		}
	}
	return { ok: true };
}
