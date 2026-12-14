import { createHash } from "node:crypto";
import path from "node:path";
import { attributeMessages } from "../authorship.js";
import { config } from "../config.js";
import type { AgentMessage, HarnessAdapter } from "../harness/types.js";
import { toRel } from "../files.js";
import type { SessionMeta, User } from "../store.js";
import { store } from "../store.js";
import { externalizeBlobs, ledgerSafe } from "./blobs.js";
import { appendEvent, appendEvents, conversationByNativeKey, createConversation, eventByDedupe, getConversation } from "./ledger.js";
import { projectMessages, projectMeta } from "./projection.js";
import type { Conversation, EventDraft } from "./types.js";

/** Fingerprint of one harness message: hash of role, timestamp and content, plus occurrence. */
export function fingerprints(messages: AgentMessage[]): string[] {
	const counts = new Map<string, number>();
	return messages.map((message) => {
		const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
		const normalized = Array.isArray(content) ? content.map((block) => {
			const b = block as { type?: string; text?: string; data?: string; mimeType?: string };
			if (b?.type === "text") return { type: "text", text: b.text };
			if (b?.type === "image") return { type: "image", data: b.data, mimeType: b.mimeType };
			return block;
		}) : content;
		const key = createHash("sha256").update(JSON.stringify({ role: message.role, timestamp: message.timestamp, content: normalized }) ?? "undefined").digest("hex");
		const occurrence = counts.get(key) ?? 0;
		counts.set(key, occurrence + 1);
		return `${key}:${occurrence}`;
	});
}

/** The ledger conversation of a session, created on first use. */
export function sessionConversation(meta: SessionMeta): Conversation {
	const tenantId = meta.tenantId ?? "work";
	let cwdRel: string | undefined;
	try { cwdRel = toRel(meta.cwd) || path.basename(meta.cwd); } catch { cwdRel = undefined; }
	return createConversation({
		kind: "session", tenantId, projectId: meta.projectId, harness: meta.harness,
		nativeKey: meta.key, ownerId: meta.ownerId,
		author: meta.ownerId ? `usr:${meta.ownerId}` : "srv", title: meta.name, cwd: cwdRel,
	});
}

/** The ledger conversation of a chat, created on first use. */
export function chatConversation(chatId: string, tenantId = "work", ownerId?: string, projectId?: string): Conversation {
	return createConversation({
		kind: "chat", tenantId, projectId, nativeKey: `chat:${chatId}`, ownerId,
		author: ownerId ? `usr:${ownerId}` : "srv",
	});
}

/** Model of an assistant harness message, when it carries one. */
export function modelOf(message: AgentMessage): { provider: string; id: string } | undefined {
	const provider = message.provider;
	const id = message.model ?? message.modelId;
	if (message.role === "assistant" && typeof provider === "string" && typeof id === "string" && provider && id) return { provider, id };
	return undefined;
}

function authorOf(meta: SessionMeta, attributed: AgentMessage, original: AgentMessage): string {
	if (original.role === "user") {
		const author = (attributed.author as { id?: string } | undefined)?.id ?? (original.author as { id?: string } | undefined)?.id;
		if (author) return `usr:${author}`;
		if (meta.ownerId) return `usr:${meta.ownerId}`;
		return "srv";
	}
	return meta.agentId ?? "srv";
}

/** Bring the ledger in line with the harness's current message list (active branch). */
export function syncSession(meta: SessionMeta, messages: AgentMessage[], context: { model?: { provider: string; id: string } } = {}): { appended: number; branched: boolean } {
	if (config.ledgerMode === "off") return { appended: 0, branched: false };
	return ledgerSafe(() => syncSessionInner(meta, messages, context), { appended: 0, branched: false });
}

function syncSessionInner(meta: SessionMeta, messages: AgentMessage[], context: { model?: { provider: string; id: string } }): { appended: number; branched: boolean } {
	const conv = sessionConversation(meta);
	const projected = projectMessages(conv.id);
	const fps = fingerprints(messages);
	// Beezy edits are ledger events: the stored harness message now carries the edited content,
	// so compare against the fingerprint of the projected (edited) messages.
	const effectiveFps = projected.some((p) => p.edited) ? fingerprints(projected.map((p) => p.message)) : projected.map((p) => p.fingerprint);
	let k = 0;
	while (k < projected.length && k < fps.length && effectiveFps[k] === fps[k]) k++;
	const attributed = meta.authorship ? attributeMessages(structuredCloneSafe(meta.authorship), messages) : messages;
	const drafts: EventDraft[] = [];
	let branched = false;
	const parentFor = (i: number): string | undefined => (branched && i === k ? projected[k - 1]?.eventId : undefined);
	if (k < projected.length) branched = true;
	for (let i = k; i < messages.length; i++) {
		const m = messages[i];
		const parentId = parentFor(i);
		drafts.push({
			type: "message", author: authorOf(meta, attributed[i] ?? m, m), parentId,
			body: {
				message: externalizeBlobs(m), fingerprint: fps[i],
				agentId: meta.agentId,
				model: m.role === "assistant" ? (modelOf(m) ?? context.model) : undefined,
				initiator: m.role === "user" ? authorOf(meta, attributed[i] ?? m, m) : meta.taskId ? `usr:${meta.ownerId ?? ""}` : undefined,
			},
			dedupe: parentId ? `${parentId}/${fps[i]}` : fps[i],
		});
	}
	if (branched && messages.length === k && k > 0) {
		drafts.push({ type: "leaf", author: "srv", body: { eventId: projected[k - 1].eventId } });
	}
	if (drafts.length) appendEvents(conv.id, drafts);
	return { appended: drafts.filter((d) => d.type === "message").length, branched };
}

function structuredCloneSafe<T>(value: T): T {
	try { return structuredClone(value); } catch { return value; }
}

/** Append a session edit/redact from Beezy's edit flow (P2 hook 3). */
export function syncSessionEdit(meta: SessionMeta, index: number, edited: AgentMessage | undefined, actorId?: string): void {
	if (config.ledgerMode === "off") return;
	ledgerSafe(() => {
		const conv = conversationByNativeKey(meta.key);
		if (!conv) return;
		const projected = projectMessages(conv.id);
		const target = projected[index];
		if (!target) return;
		const author = actorId ? `usr:${actorId}` : meta.ownerId ? `usr:${meta.ownerId}` : "srv";
		if (edited) appendEvent(conv.id, { type: "edit", author, body: { target: target.eventId, message: externalizeBlobs(edited) } });
		else appendEvent(conv.id, { type: "redact", author, body: { target: target.eventId } });
		return undefined;
	}, undefined);
}

/** Append a session meta event (rename / move / model). */
export function syncSessionMeta(meta: SessionMeta, patch: { title?: string; model?: { provider: string; id: string }; thinkingLevel?: string; projectId?: string | null }): void {
	if (config.ledgerMode === "off") return;
	ledgerSafe(() => {
		const conv = conversationByNativeKey(meta.key);
		if (!conv) return;
		appendEvent(conv.id, { type: "meta", author: meta.ownerId ? `usr:${meta.ownerId}` : "srv", body: patch });
		return undefined;
	}, undefined);
}

/** Append one finished chat message (dedupe chatmsg:<id>). */
export function syncChatMessage(chatId: string, tenantId: string, ownerId: string | undefined, projectId: string | undefined, messageId: number, message: AgentMessage, author: { id: string } | undefined, agentId?: string): void {
	if (config.ledgerMode === "off") return;
	ledgerSafe(() => {
		const conv = chatConversation(chatId, tenantId, ownerId, projectId);
		const dedupe = `chatmsg:${messageId}`;
		if (eventByDedupe(conv.id, dedupe)) return;
		appendEvent(conv.id, {
			type: "message", dedupe,
			author: message.role === "assistant" ? (agentId ?? "srv") : author?.id ? `usr:${author.id}` : ownerId ? `usr:${ownerId}` : "srv",
			body: { message: externalizeBlobs(message), fingerprint: fingerprints([message])[0], agentId, initiator: author?.id ? `usr:${author.id}` : undefined },
		});
		return undefined;
	}, undefined);
}

/** Append a chat edit/redact by its chatmsg dedupe. */
export function syncChatEdit(chatId: string, messageId: number, edited: AgentMessage | undefined, actorId?: string): void {
	if (config.ledgerMode === "off") return;
	ledgerSafe(() => {
		const conv = conversationByNativeKey(`chat:${chatId}`);
		if (!conv) return;
		const target = eventByDedupe(conv.id, `chatmsg:${messageId}`);
		if (!target) return;
		const author = actorId ? `usr:${actorId}` : "srv";
		if (edited) appendEvent(conv.id, { type: "edit", author, body: { target: target.id, message: externalizeBlobs(edited) } });
		else appendEvent(conv.id, { type: "redact", author, body: { target: target.id } });
		return undefined;
	}, undefined);
}

/** Projected messages of a session in primary mode, else undefined (P3: conversationMessages). */
export function conversationMessages(meta: SessionMeta, opts: { inlineBlobs?: boolean } = {}): AgentMessage[] | undefined {
	if (config.ledgerMode !== "primary") return undefined;
	const conv = conversationByNativeKey(meta.key);
	if (!conv) return undefined;
	// Viewers can take blob references (images.ts serves them); the harness and the model need the bytes.
	return projectMessages(conv.id, { inlineBlobs: opts.inlineBlobs ?? true }).map((m) => m.message);
}

/** Ledger messages for a session, falling back to the harness read (P3 helper). */
export async function conversationMessagesWithFallback(meta: SessionMeta, adapter: HarnessAdapter): Promise<AgentMessage[]> {
	const fromLedger = conversationMessages(meta);
	if (fromLedger) return fromLedger;
	return (await adapter.readSession(meta.id, meta.cwd))?.messages ?? [];
}

/** Meta (name/model/thinking) for a session from the ledger, when primary. */
export function conversationMeta(meta: SessionMeta): { name?: string; model?: { provider: string; id: string }; thinkingLevel?: string } | undefined {
	if (config.ledgerMode !== "primary") return undefined;
	const conv = conversationByNativeKey(meta.key);
	if (!conv) return undefined;
	const m = projectMeta(conv.id);
	return { name: m.title, model: m.model, thinkingLevel: m.thinkingLevel };
}

/** Whether a user may see a session by ledger owner (helper for task privacy). */
export function ledgerOwnerOf(key: string): string | undefined {
	return getConversation(conversationByNativeKey(key)?.id ?? "")?.ownerId;
}

/** All users, for parity/session iteration in tests. */
export function allUsers(): User[] {
	return store.data.users;
}
