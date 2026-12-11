import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { getChat } from "../chats.js";
import { HttpError, resolveSafe, toRel } from "../files.js";
import { appendEvent, conversationByNativeKey, createConversation, getConversation, listConversations, readEvents, setFederated } from "../ledger/ledger.js";
import { ledgerDb } from "../ledger/db.js";
import type { HistoryChoice, Project } from "../projects.js";
import { tenantProjects } from "../projects.js";
import { save, saveNow, store } from "../store.js";
import { tenantOf } from "../tenants.js";
import { fedFetch } from "./client.js";
import { enqueueOutboxRange } from "./outbox.js";
import { peerByDomain } from "./peers.js";
import { ensureShadowUser, addShadowToTenant, principalOfUser } from "./users.js";
import { newId } from "../ledger/ids.js";

/*
 * Federated projects (P8): host/replica bookkeeping, history cutoffs, invites.
 */

/** visibleFromSeq for a history choice at this moment in one room. */
export function visibleFromSeqFor(conversationId: string, history: HistoryChoice, now = Date.now()): number {
	if (history === "all") return 1;
	const conv = getConversation(conversationId);
	if (!conv) return 1;
	if (history === "none") return conv.headSeq + 1;
	const cutoff = now - history.days * 24 * 3600_000;
	for (const e of readEvents(conversationId, { limit: 5000 })) {
		if (Date.parse(e.createdAt) >= cutoff) return e.seq;
	}
	return conv.headSeq + 1;
}

/** The project conversation of a federated project, creating the federation record if needed (host). */
export function ensureFederatedHost(project: Project): NonNullable<Project["federation"]> {
	if (project.federation?.role === "host") return project.federation;
	const tenant = project.tenantId ?? "work";
	const conv = createConversation({
		kind: "project", tenantId: tenant, projectId: project.id, nativeKey: `project:${project.id}`,
		ownerId: project.createdBy, author: `usr:${project.createdBy}`, title: project.name, host: config.domain,
	});
	project.federation = {
		role: "host", host: config.domain, conversationId: conv.id, remoteMembers: [],
		settings: { agentsAllowed: true, shareToolOutput: true, defaultHistory: "all", memoryIncludesRemote: true, shareOverview: true },
	};
	// Register existing rooms of the project.
	for (const room of projectRooms(project)) {
		const roomConv = conversationByNativeKey(room.nativeKey);
		if (roomConv) {
			setFederated(roomConv.id, true);
			appendEvent(conv.id, { type: "project.room", author: `usr:${project.createdBy}`, body: { conversationId: roomConv.id, kind: room.kind, title: room.title } });
		}
	}
	saveNow();
	return project.federation;
}

/** Rooms (sessions/chats) belonging to a project, with ledger conversations when present. */
export function projectRooms(project: Project): { kind: "session" | "chat"; nativeKey: string; title?: string; id: string }[] {
	const rooms: { kind: "session" | "chat"; nativeKey: string; title?: string; id: string }[] = [];
	for (const meta of Object.values(store.data.sessions)) {
		if (meta.deleted) continue;
		const tenant = meta.tenantId ?? "work";
		if (tenant !== (project.tenantId ?? "work")) continue;
		if (meta.projectId === project.id || (!meta.projectId && withinFolder(meta.cwd, project))) {
			rooms.push({ kind: "session", nativeKey: meta.key, title: meta.name, id: meta.key });
		}
	}
	for (const conv of listConversations({ tenantId: project.tenantId ?? "work", kind: "chat" })) {
		if (conv.projectId !== project.id || !conv.nativeKey) continue;
		const chatId = conv.nativeKey.slice("chat:".length);
		rooms.push({ kind: "chat", nativeKey: conv.nativeKey, title: getChat(chatId)?.title, id: chatId });
	}
	return rooms;
}

function withinFolder(cwd: string, project: Project): boolean {
	const dirs = [project.cwd, ...(project.links ?? [])];
	return dirs.some((d) => cwd === d || cwd.startsWith(d + path.sep));
}

/** Register a room conversation with the project conversation (host). */
export function announceRoom(project: Project, conversationId: string, kind: "session" | "chat", title?: string): void {
	const fed = project.federation;
	if (!fed || fed.role !== "host") return;
	setFederated(conversationId, true);
	const conv = getConversation(conversationId);
	try {
		appendEvent(fed.conversationId, { type: "project.room", author: `usr:${project.createdBy}`, body: { conversationId, kind: kind, title } });
	} catch { /* duplicate announcements are harmlessly logged */ }
	void conv;
}

/** Invite a remote person ("joe@b.org") to a host project. Returns the invite id. */
export async function inviteRemoteMember(project: Project, member: string, access: "read" | "write", history: HistoryChoice, inviterPrincipal: string): Promise<{ inviteId: string }> {
	const at = member.lastIndexOf("@");
	if (at <= 0) throw new HttpError(400, "Member must look like name@server");
	const name = member.slice(0, at);
	const domain = member.slice(at + 1).toLowerCase();
	const peer = peerByDomain(domain);
	if (!peer || peer.status !== "active") throw new HttpError(400, `Server ${domain} is not a paired peer`);
	if (!peer.tenants.includes(project.tenantId ?? "work")) throw new HttpError(403, "This workspace is not enabled for that peer");
	const fed = ensureFederatedHost(project);
	const inviteId = newId("inv");
	const pending = { id: inviteId, member: `${name}@${domain}`, access, history, inviter: inviterPrincipal };
	project.federationInvitations = [...(project.federationInvitations ?? []), pending];
	saveNow();
	try {
		const received = await fedFetch(domain, "/projects/invites", {
			method: "POST",
			body: { invite: { id: inviteId, projectId: project.id, projectConversationId: fed.conversationId, host: config.domain, projectName: project.name, inviter: inviterPrincipal, invitee: name, access, history, rooms: projectRooms(project).length } },
		});
		if (received.status === 404) throw new HttpError(404, "No matching account on the other server, or project invitations are not enabled there");
		if (received.status < 200 || received.status >= 300) throw new HttpError(502, `The other server did not accept the invite (${received.status})`);
	} catch (error) {
		project.federationInvitations = project.federationInvitations.filter((i) => i.id !== inviteId);
		saveNow();
		throw error;
	}
	return { inviteId };
}

/** Grant access only after the named recipient accepts on their paired server. */
export function acceptRemoteMember(project: Project, inviteId: string, principal: string, domain: string): void {
	const invitation = project.federationInvitations?.find((i) => i.id === inviteId && `@${i.member}` === principal);
	if (!invitation) throw new HttpError(404, "Invite not found");
	if (invitation.accepted) return;
	const fed = ensureFederatedHost(project);
	const { access, history, inviter: inviterPrincipal } = invitation;
	const shadow = ensureShadowUser(invitation.member.slice(0, invitation.member.lastIndexOf("@")), domain);
	addShadowToTenant(shadow.id, project.tenantId ?? "work");
	if (project.memberIds) project.memberIds = [...new Set([...project.memberIds, shadow.id])];
	if (!fed.remoteMembers.some((m) => m.principal === principal)) {
		fed.remoteMembers.push({ principal, server: domain, access, history, addedAt: new Date().toISOString() });
	}
	appendEvent(fed.conversationId, { type: "member.add", author: inviterPrincipal, body: { principal, access, visibleFromSeq: 1, server: domain, history } });
	for (const room of projectRooms(project)) {
		const conv = conversationByNativeKey(room.nativeKey);
		if (!conv) continue;
		const fromSeq = visibleFromSeqFor(conv.id, history);
		appendEvent(conv.id, { type: "member.add", author: inviterPrincipal, body: { principal, access, visibleFromSeq: fromSeq, server: domain, history } });
	}
	invitation.accepted = true;
	saveNow();
	enqueueMemberHistory(project, domain);
}

/** Lowest visibleFromSeq among a server's current members in a room (seq 1 always included). */
export function minVisibleFromSeq(conversationId: string, serverDomain: string): number {
	let min = Number.POSITIVE_INFINITY;
	for (const e of readEvents(conversationId, { limit: 5000 })) {
		if (e.type !== "member.add") continue;
		const b = e.body as { principal: string; visibleFromSeq: number; server?: string };
		const server = b.server ?? (b.principal.startsWith("@") ? b.principal.slice(b.principal.lastIndexOf("@") + 1) : undefined);
		if (server === serverDomain) min = Math.min(min, b.visibleFromSeq);
	}
	return Number.isFinite(min) ? Math.max(1, min) : 1;
}

/** After a member accepts: enqueue history from each member's cutoff (host side). */
export function enqueueMemberHistory(project: Project, serverDomain: string): void {
	const fed = project.federation;
	if (!fed) return;
	if (!fed.remoteMembers.some((m) => m.server === serverDomain)) return;
	enqueueOutboxRange(fed.conversationId, serverDomain, 1);
	for (const room of projectRooms(project)) {
		const conv = conversationByNativeKey(room.nativeKey);
		if (!conv) continue;
		// The host never sends earlier than the lowest cutoff of this server's members;
		// seq 1 (conversation.created) is always included.
		const fromSeq = minVisibleFromSeq(conv.id, serverDomain);
		enqueueOutboxRange(conv.id, serverDomain, 1);
		if (fromSeq > 1) {
			ledgerDb().prepare("DELETE FROM outbox WHERE peer = ? AND conversation_id = ? AND seq > 1 AND seq < ?").run(serverDomain, conv.id, fromSeq);
		}
	}
}

/** Create the local replica project for an accepted invite (member server side). */
export function createReplicaProject(invite: { id: string; projectId: string; projectConversationId?: string; host: string; projectName: string }, tenant: string, createdBy: string): Project {
	const hostTenant = tenantOf(tenant);
	// The host (a peer's domain, possibly with a port) becomes a folder name: ":" is not allowed on
	// Windows, and a peer must not steer the path ("..", slashes), so keep only safe characters.
	const hostDir = invite.host.toLowerCase().replace(/[^a-z0-9.-]+/g, "_").replace(/^\.+/, "_") || "host";
	const slug = `${hostDir}/${invite.projectName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project"}`;
	const cwd = path.join(hostTenant?.root ?? resolveSafe(""), "federated", slug);
	mkdirSync(cwd, { recursive: true });
	const now = new Date().toISOString();
	const existing = store.data.projects.find((p) => p.federation?.role === "replica" && p.federation.conversationId === invite.projectConversationId);
	if (existing) {
		existing.memberIds = [...new Set([...(existing.memberIds ?? []), createdBy])];
		saveNow();
		return existing;
	}
	const project: Project = {
		id: invite.projectId, tenantId: tenant, name: invite.projectName, cwd, createdBy, memberIds: [], createdAt: now, updatedAt: now,
		federation: {
			role: "replica", host: invite.host, conversationId: invite.projectConversationId ?? "",
			remoteMembers: [], settings: { agentsAllowed: true, shareToolOutput: true, defaultHistory: "none" },
		},
	};
	store.data.projects.push(project);
	saveNow();
	return project;
}

/** Folder of a replica project (for agent runs/artifacts). */
export function replicaFolder(project: Project): string {
	return project.cwd;
}

/** Remove a remote member from a host project (member.remove events; stops future delivery). */
export function removeRemoteMember(project: Project, principal: string, by: string): void {
	const fed = project.federation;
	if (!fed) return;
	fed.remoteMembers = fed.remoteMembers.filter((m) => m.principal !== principal);
	appendEvent(fed.conversationId, { type: "member.remove", author: by, body: { principal } });
	for (const room of projectRooms(project)) {
		const conv = conversationByNativeKey(room.nativeKey);
		if (conv) appendEvent(conv.id, { type: "member.remove", author: by, body: { principal } });
	}
	saveNow();
}

/** All federated projects (host or replica) visible in a tenant. */
export function federatedProjects(tenant: string): Project[] {
	return tenantProjects(tenant).filter((p) => p.federation);
}

/** Relative display path for a replica folder. */
export function replicaRel(project: Project): string {
	try { return toRel(project.cwd); } catch { return project.cwd; }
}
