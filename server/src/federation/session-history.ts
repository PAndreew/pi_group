import { randomUUID } from "node:crypto";
import { stripProjectMemory } from "../../extensions/lib/context-policy.mjs";
import { config } from "../config.js";
import { HttpError } from "../files.js";
import type { AgentMessage } from "../harness/types.js";
import { ledgerDb } from "../ledger/db.js";
import { conversationByNativeKey, readEvents } from "../ledger/ledger.js";
import { projectMessages } from "../ledger/projection.js";
import { redactStored } from "../live-redaction.js";
import { toRel } from "../paths.js";
import { canAccessProject, tenantProjects, type Project } from "../projects.js";
import { REMOTE_OPEN, REMOTE_CLOSE } from "../remote-machines.js";
import { store, type User } from "../store.js";
import { tenantOf } from "../tenants.js";
import { fedFetch } from "./client.js";
import { peerByDomain } from "./peers.js";
import { projectRooms } from "./projects.js";

// A read-only view of host transcripts. It does not depend on the receiver having a complete ledger
// or create runnable sessions there. Page boundaries use ledger sequence, not transport batch numbers.
const prefix = "federated-history:";
const remoteNotes = new RegExp(`${escapeRegex(REMOTE_OPEN)}[\\s\\S]*?${escapeRegex(REMOTE_CLOSE)}`, "g");
const pageSize = 100;
function escapeRegex(text: string) { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

type Room = { id: string; title: string; harness: string; createdAt: string; updatedAt: string };
type HistoryPage = { room: Room; messages: AgentMessage[]; next?: number };

export async function serveSessionHistory(projectId: string, domain: string, principal: string, roomId: string | undefined, after: number, summary: boolean) {
	const project = store.data.projects.find((p) => p.id === projectId && p.federation?.role === "host" && p.federation.host === config.domain);
	const grant = project?.federation?.remoteMembers.find((m) => m.server === domain && m.principal === principal);
	const tenant = project?.tenantId ?? "work";
	const peer = peerByDomain(domain);
	if (!project || !grant || peer?.status !== "active" || !peer.tenants.includes(tenant)) throw new HttpError(404, "Shared project not found");
	const cutoff = grant.history === "all" ? -Infinity : Date.parse(grant.addedAt) - (grant.history === "none" ? 0 : grant.history.days * 86400_000);
	const membership = ledgerDb().prepare("SELECT visible_from_seq FROM room_members WHERE conversation_id = ? AND principal = ? AND server = ? AND removed = 0");
	const authorized = projectRooms(project).flatMap((room) => {
		if (room.kind !== "session") return [];
		const meta = store.session(room.id);
		if (!meta || meta.memory || meta.applet || meta.memoryPrivate) return [];
		const conv = conversationByNativeKey(room.nativeKey);
		if (!conv || (roomId && conv.id !== roomId)) return [];
		const access = membership.get(conv.id, principal, domain) as { visible_from_seq: number } | undefined;
		if (!access) return [];
		const updatedAt = readEvents(conv.id, { afterSeq: Math.max(0, conv.headSeq - 1), limit: 1 })[0]?.createdAt ?? meta.updatedAt ?? meta.createdAt;
		return [{ conv, meta, from: access.visible_from_seq, updatedAt }];
	});
	const protect = async (text: string, cwd: string) => {
		let result = await redactStored(`tenant:${tenant}`, stripProjectMemory(text).replace(remoteNotes, ""));
		for (const path of [cwd, tenantOf(tenant)?.root].filter((path): path is string => Boolean(path && path !== "/")).sort((a, b) => b.length - a.length)) {
			result = result.replaceAll(`${path}/`, "./").replaceAll(path, ".");
		}
		return result;
	};
	const describe = async ({ conv, meta, updatedAt }: (typeof authorized)[number]): Promise<Room> => ({
		id: conv.id, title: await protect(meta.name || "Shared session", meta.cwd), harness: meta.harness, createdAt: meta.createdAt, updatedAt,
	});
	if (!roomId) return { rooms: await Promise.all(authorized.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 100).map(describe)) };
	const target = authorized[0];
	if (!target) throw new HttpError(404, "Shared session not found");
	const room = await describe(target);
	if (summary) return { room, messages: [] };
	const candidates = projectMessages(target.conv.id, { fromSeq: Math.max(target.from, after + 1) }).filter(({ message, createdAt }) =>
		(message.role === "user" || message.role === "assistant") && (message.timestamp ?? Date.parse(createdAt)) >= cutoff);
	const messages: AgentMessage[] = [];
	let size = 0, last = after, count = 0;
	for (const { message, seq } of candidates.slice(0, pageSize)) {
		const parts: unknown[] = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }];
		const text = parts.flatMap(part => part && typeof part === "object" && "type" in part && part.type === "text" && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n");
		if (text) {
			const clean = await protect(text, target.meta.cwd);
			const projected = { role: message.role, timestamp: message.timestamp, content: [{ type: "text", text: clean }] };
			const bytes = Buffer.byteLength(JSON.stringify(projected));
			if (bytes > 1_000_000) throw new HttpError(413, "Shared message is too large to display");
			if (size + bytes > 1_000_000) break;
			if (clean.trim()) messages.push(projected);
			size += bytes;
		}
		count++;
		last = seq;
	}
	return { room, messages, next: count < candidates.length ? last : undefined };
}

function replicaFor(user: User, id: string) {
	return config.federationOn ? tenantProjects().find(project => project.id === id && project.federation?.role === "replica" && !project.federationRemoved && canAccessProject(user, project)) : undefined;
}

async function hostHistory<T>(project: Project, user: User, options: Record<string, string> = {}): Promise<T> {
	const host = project.federation!.host;
	if (peerByDomain(host)?.status !== "active") throw new HttpError(503, "The project host is unavailable");
	const query = new URLSearchParams({ principal: `@${user.username}@${config.domain}`, nonce: randomUUID(), ...options });
	const result = await fedFetch(host, `/projects/${encodeURIComponent(project.id)}/session-history?${query}`, { method: "GET" });
	if (result.status !== 200) throw new HttpError(result.status === 404 ? 404 : 502, "Could not load shared session history from the host");
	return result.json as T;
}

const sessionKey = (project: Project, room: string) => `${prefix}${project.id}:${room}`;
export async function sharedSessionRows(user: User, projectId: string | undefined) {
	const project = projectId ? replicaFor(user, projectId) : undefined;
	if (!project) return [];
	const { rooms } = await hostHistory<{ rooms: Room[] }>(project, user);
	return rooms.map(room => ({ kind: "session" as const, id: sessionKey(project, room.id), title: room.title, harness: room.harness,
		folder: toRel(project.cwd), updatedAt: room.updatedAt, running: false, live: false, canMove: false, canDelete: false, projectId: project.id }));
}

export function sharedSession(key: string, user: User) {
	if (!key.startsWith(prefix)) return undefined;
	const [projectId, roomId, extra] = key.slice(prefix.length).split(":");
	const project = replicaFor(user, projectId);
	if (!project || !roomId || extra !== undefined) throw new HttpError(404, "Shared session not found");
	return {
		async summary() {
			const { room } = await hostHistory<HistoryPage>(project, user, { room: roomId, summary: "1" });
			return { key, id: room.id, name: room.title, harness: room.harness, path: toRel(project.cwd), projectId,
				createdAt: room.createdAt, updatedAt: room.updatedAt, live: false, running: false, pinned: false, messageCount: 0,
				visibility: "shared", shares: [], access: "read" };
		},
		async history() {
			let after = 0;
			const messages: AgentMessage[] = [];
			for (let page = 0; page < 50; page++) {
				const data = await hostHistory<HistoryPage>(project, user, { room: roomId, after: String(after) });
				messages.push(...data.messages);
				if (data.next === undefined) return { messages, name: data.room.title };
				if (!(data.next > after)) break;
				after = data.next;
			}
			throw new HttpError(502, "Shared history exceeded the display limit");
		},
	};
}
