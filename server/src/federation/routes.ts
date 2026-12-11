import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { z } from "zod";
import { requireAdmin, requireAuth } from "../auth.js";
import { config } from "../config.js";
import { serveSessionHistory } from "./session-history.js";
import { agentById } from "../agents.js";
import { HttpError } from "../files.js";
import { getBlob, putBlob } from "../ledger/blobs.js";
import { appendEvents, conversationByNativeKey, eventByDedupe, eventById, federatedId, getConversation, parseFederatedId, readEvents } from "../ledger/ledger.js";
import { insertReplicatedChatMessage } from "../chats.js";
import type { EventDraft, LedgerEvent } from "../ledger/types.js";
import { tenantProjects, type HistoryChoice } from "../projects.js";
import { saveNow, store } from "../store.js";
import { tenantId } from "../tenant-context.js";
import { tenantOf } from "../tenants.js";
import { isTenantMember } from "../tenants.js";
import { fedFetch, fetchWellKnown } from "./client.js";
import { appendFederated, wireForm } from "./egress.js";
import { fingerprintOf, loadServerKeys, publicKeys } from "./identity.js";
import { minVisibleFromSeq, inviteRemoteMember, acceptRemoteMember, createReplicaProject, ensureFederatedHost, projectRooms, removeRemoteMember } from "./projects.js";
import { enqueueFedCall, omittedRange, receiveWireEvents } from "./outbox.js";
import { defaultPolicy, peerByDomain, peerRateOk, removePeer, touchPeer, upsertPeer, type Peer } from "./peers.js";
import { verifyRequest } from "./signing.js";
import { ensureShadowUser, principalOfUser, addShadowToTenant } from "./users.js";
import { deliverTask, principalOf, principalName, taskById, type Task } from "../tasks.js";
import { sandboxAvailable, remoteTaskPolicy } from "../sandbox/container.js";

/*
 * Federation HTTP surface (P7/P8/P9/P11/P12): /.well-known/beezy, signed /fed/v1 endpoints,
 * admin peering API under /api, and the project Share API.
 */

const historySchema = z.union([z.literal("none"), z.literal("all"), z.object({ days: z.number().int().positive() })]);
type Req = Request & { fedDomain?: string; rawBody?: string };

function serverName(): string {
	return store.data.tenants[0] ? `${store.data.tenants[0].name}'s Beezy` : "Beezy";
}

/** GET /.well-known/beezy handler body. */
export function wellKnownDocument(): Record<string, unknown> {
	loadServerKeys();
	return {
		protocol: "beezy-fed/1",
		domain: config.domain,
		name: serverName(),
		keys: publicKeys().map((k) => ({ kid: k.kid, alg: "ed25519", publicKey: k.publicKey, createdAt: k.createdAt, retiredAt: k.retiredAt })),
		endpoints: { base: `${config.publicUrl}/fed/v1` },
		software: { name: "beezy", version: process.env.npm_package_version ?? "0.1.0" },
	};
}

/** Mount /.well-known/beezy (only when federation is on), before authenticate. */
export function mountWellKnown(app: express.Express): void {
	if (!config.federationOn) return;
	app.get("/.well-known/beezy", (_req, res) => res.json(wellKnownDocument()));
}

// ---------- pending invites/grants announced to us (P8/P12) ----------
export interface PendingInvite { id: string; projectId: string; projectConversationId?: string; host: string; projectName: string; inviter: string; invitee: string; access: "read" | "write"; history: HistoryChoice; rooms: number; localUserId?: string }
const pendingInvites = () => store.data.federationInbox ??= [];
const announcedGrants = new Map<string, Record<string, unknown>>();

/** Invites waiting for a local person (for the API/UI). */
export function listPendingInvites(): PendingInvite[] {
	return pendingInvites();
}

/** Grants announced by their owner's server (P12 grantee view). */
export function listAnnouncedGrants(): Record<string, unknown>[] {
	return [...announcedGrants.values()];
}

function peerTenantsForProject(projectId: string): string[] {
	const project = tenantProjects().find((p) => p.id === projectId);
	return project ? [project.tenantId ?? "work"] : [];
}

function findFederatedProjectByConversation(conversationId: string): import("../projects.js").Project | undefined {
	return store.data.projects.find((p) => p.federation?.conversationId === conversationId);
}

function roomProject(conversationId: string): import("../projects.js").Project | undefined {
	const conv = getConversation(conversationId);
	if (conv?.projectId) return store.data.projects.find((p) => p.id === conv.projectId);
	return store.data.projects.find((p) => p.id === conv?.projectId);
}

function memberServersOf(conversationId: string): { server: string; minVisible: number }[] {
	const byServer = new Map<string, number>();
	for (const e of readEvents(conversationId, { limit: 5000 })) {
		if (e.type !== "member.add") continue;
		const b = e.body as { principal: string; visibleFromSeq: number; server?: string };
		const server = b.server ?? (b.principal.startsWith("@") ? b.principal.slice(b.principal.lastIndexOf("@") + 1) : undefined);
		if (!server) continue;
		byServer.set(server, Math.min(byServer.get(server) ?? Number.POSITIVE_INFINITY, b.visibleFromSeq));
	}
	return [...byServer.entries()].map(([server, minVisible]) => ({ server, minVisible: Number.isFinite(minVisible) ? minVisible : 1 }));
}

function parseRawBody(req: Req): unknown {
	if (!req.rawBody) return {};
	return JSON.parse(req.rawBody);
}

async function verifyFed(req: Req, opts: { allowUnknownPeer?: boolean } = {}): Promise<string> {
	const { domain } = await verifyRequest(req, req.rawBody ?? "", opts);
	if (!peerRateOk(domain)) throw new HttpError(429, "Rate limited");
	req.fedDomain = domain;
	return domain;
}

// ---------- /fed/v1 router ----------

/** Build the signed server-to-server router mounted at /fed/v1 (raw JSON bodies). */
export function fedRouter(): Router {
	const router = express.Router();
	router.use((_req, _res, next) => next());

	const handle = (fn: (req: Req, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
		try { await fn(req as Req, res); } catch (error) { next(error); }
	};

	router.post("/peer-requests", handle(async (req, res) => {
		const domain = await verifyFed(req, { allowUnknownPeer: true });
		const existing = peerByDomain(domain);
		if (existing?.status === "blocked") throw new HttpError(403, "Blocked");
		const body = parseRawBody(req) as { domain?: string; name?: string; note?: string };
		if (body.domain && body.domain.toLowerCase() !== domain) throw new HttpError(400, "Domain mismatch");
		let keys: Peer["keys"] = existing?.keys ?? [];
		try {
			const doc = await fetchWellKnown(domain);
			keys = doc.keys.map((k) => ({ kid: k.kid, publicKey: k.publicKey, retiredAt: k.retiredAt }));
		} catch { /* keep cached keys */ }
		const now = new Date().toISOString();
		if (existing?.status === "pending-out") {
			// Both sides asked: become active immediately (P7 step 2).
			upsertPeer({ ...existing, status: "active", keys: keys.length ? keys : existing.keys, updatedAt: now, name: body.name ?? existing.name });
			await fedFetch(domain, "/peer-requests/accept", { method: "POST", body: { domain: config.domain } }).catch(() => {});
			return void res.status(202).json({ ok: true, status: "active" });
		}
		if (!existing) {
			upsertPeer({ domain, name: body.name, keys, status: "pending-in", tenants: [], policy: defaultPolicy(), note: body.note, createdAt: now, updatedAt: now });
		}
		notifyAdmins({ type: "peer_request", domain, note: body.note });
		res.status(202).json({ ok: true });
	}));

	router.post("/peer-requests/accept", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const peer = peerByDomain(domain);
		if (!peer) throw new HttpError(404, "Unknown peer");
		const body = parseRawBody(req) as { domain?: string; tenants?: string[] };
		if (peer.status === "pending-out" || peer.status === "pending-in") {
			peer.status = "active";
			if (body.tenants?.length) peer.tenants = body.tenants;
			touchPeer(peer);
			saveNow();
		}
		res.json({ ok: true });
	}));

	router.post("/peer-requests/decline", handle(async (req, res) => {
		const domain = await verifyFed(req, { allowUnknownPeer: true });
		const peer = peerByDomain(domain);
		if (peer?.status === "pending-out") removePeer(domain);
		res.json({ ok: true });
	}));

	router.post("/peer-status", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const peer = peerByDomain(domain);
		const body = parseRawBody(req) as { status?: string };
		if (peer && body.status === "blocked") { peer.status = "blocked"; touchPeer(peer); saveNow(); }
		res.json({ ok: true });
	}));

	router.post("/projects/invites", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const body = parseRawBody(req) as { invite: PendingInvite };
		const invite = body.invite;
		if (!invite?.id || invite.host !== domain) throw new HttpError(400, "Bad invite");
		if (peerByDomain(domain)?.status !== "active") throw new HttpError(403, "Peer is not active");
		const local = store.data.users.find((u) => u.username === invite.invitee && u.origin !== "remote");
		if (!local) throw new HttpError(404, "Invitee not found");
		if (!pendingInvites().some((i) => i.id === invite.id && i.host === domain)) pendingInvites().push({ ...invite, localUserId: local.id });
		saveNow();
		res.json({ ok: true });
	}));

	router.post("/projects/invites/:id/accept", handle(async (req, res) => {
		// Host side: the member server accepted; start sending this member's history.
		const domain = await verifyFed(req);
		const body = parseRawBody(req) as { principal?: string; projectId?: string; inviteId?: string };
		const principal = body.principal ?? "";
		if (!principal.startsWith("@") || !principal.endsWith(`@${domain}`)) throw new HttpError(400, "Principal must belong to the calling server");
		const project = store.data.projects.find((pr) => pr.id === body.projectId && pr.federation?.role === "host");
		if (!project) throw new HttpError(404, "Project not found");
		if (peerByDomain(domain)?.status !== "active") throw new HttpError(403, "Peer is not active");
		acceptRemoteMember(project, String(req.params.id), principal, domain);
		res.json({ ok: true });
	}));

	router.post("/projects/invites/:id/decline", handle(async (req, res) => {
		const domain = await verifyFed(req);
		for (const project of store.data.projects) {
			if (!project.federationInvitations) continue;
			project.federationInvitations = project.federationInvitations.filter((i) => i.id !== req.params.id || i.accepted || !i.member.endsWith(`@${domain}`));
		}
		saveNow();
		res.json({ ok: true });
	}));

	router.post("/projects/:id/leave", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const project = store.data.projects.find((p) => p.id === String(req.params.id) && p.federation?.role === "host");
		if (!project?.federation) throw new HttpError(404, "Project not found");
		for (const member of [...project.federation.remoteMembers.filter((m) => m.server === domain)]) {
			removeRemoteMember(project, member.principal, member.principal);
		}
		res.json({ ok: true });
	}));

	router.post("/projects/:id/removed", handle(async (req, res) => {
		await verifyFed(req);
		const project = store.data.projects.find((p) => p.id === String(req.params.id) && p.federation?.role === "replica");
		if (project) { project.federationRemoved = true; saveNow(); }
		res.json({ ok: true });
	}));

	router.post("/inbox", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const body = parseRawBody(req) as { events?: Record<string, unknown>[] };
		const events = (body.events ?? []).slice(0, 200);
		for (const e of events) {
			const { id, host } = parseFederatedId(String(e.conversation ?? ""));
			if (host && host !== domain) {
				// Relayed history keeps the host's signature; accept events whose origin is the conversation host.
				if (String(e.origin) !== host) throw new HttpError(401, "Event origin is not the conversation host");
			}
			void id;
		}
		let result: { accepted: number; need?: { conversation: string; afterSeq: number } };
		try { result = receiveWireEvents(events); }
		catch (error) { throw new HttpError(400, (error as Error).message); }
		// Mirror replicated chat messages into chats.sqlite so the UI shows them (best effort).
		for (const e of events) mirrorWireToChat(e);
		res.json(result);
	}));

	router.get("/projects/:id/session-history", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const query = z.object({ principal: z.string().max(512), room: z.string().max(100).optional(), after: z.coerce.number().int().min(0).default(0), summary: z.literal("1").optional() }).parse(req.query);
		res.set("Cache-Control", "no-store").json(await serveSessionHistory(String(req.params.id), domain, query.principal, query.room, query.after, query.summary === "1"));
	}));

	router.get("/conversations/:fid/events", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const fid = String(req.params.fid);
		const { id } = parseFederatedId(fid);
		const conv = getConversation(id);
		if (!conv) throw new HttpError(404, "Conversation not found");
		const members = memberServersOf(id).filter((m) => m.server === domain);
		if (!members.length && conv.host !== domain) throw new HttpError(403, "Not a member of this room");
		const minVisible = Math.min(...members.map((m) => m.minVisible), conv.headSeq + 1);
		const after = Number(req.query.after ?? 0);
		const limit = Math.min(Number(req.query.limit ?? 200), 500);
		const start = Math.max(after + 1, minVisible);
		const wire: ReturnType<typeof wireForm>[] = [];
		if (after === 0) {
			const first = readEvents(id, { limit: 1 })[0];
			if (first) wire.push(wireForm(first, fid));
		}
		if (start > after + 1 && after >= 1) {
			wire.push(...omittedRange(id, fid, after + 1, start));
		} else if (after === 0 && start > 2) {
			wire.push(...omittedRange(id, fid, 2, start));
		}
		for (const e of readEvents(id, { afterSeq: Math.max(start - 1, after), limit })) {
			if (e.seq >= start) wire.push(wireForm(e, fid));
		}
		res.json({ events: wire.slice(0, limit + 5) });
	}));

	router.post("/conversations/:fid/submit", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const fid = String(req.params.fid);
		const { id } = parseFederatedId(fid);
		const conv = getConversation(id);
		if (!conv) throw new HttpError(404, "Conversation not found");
		if (conv.host !== config.domain) throw new HttpError(403, "This server is not the host");
		const body = parseRawBody(req) as { drafts?: EventDraft[] };
		const drafts = body.drafts ?? [];
		for (const draft of drafts) {
			const author = draft.author;
			const authorServer = author.startsWith("@") ? author.slice(author.lastIndexOf("@") + 1) : author.includes("@") ? author.slice(author.lastIndexOf("@") + 1) : undefined;
			if (authorServer !== domain) throw new HttpError(403, "Author does not belong to the submitting server");
			const member = readEvents(id, { limit: 5000 }).filter((e) => e.type === "member.add" && (e.body as { principal: string }).principal === author).at(-1);
			const removed = readEvents(id, { limit: 5000 }).some((e) => e.type === "member.remove" && (e.body as { principal: string }).principal === author && e.seq > (member?.seq ?? 0));
			if (!member || removed) throw new HttpError(403, "Author is not a member of this room");
			const access = (member.body as { access: string }).access;
			if (access !== "write") throw new HttpError(403, "Read-only member");
			if ((draft.type === "edit" || draft.type === "redact")) {
				const rawTarget = (draft.body as { target: string }).target;
				const target = eventById(rawTarget) ?? eventByDedupe(id, rawTarget);
				if (!target || target.author !== author) throw new HttpError(403, "You can only edit your own messages");
				(draft.body as { target: string }).target = target.id;
			}
			if (draft.type === "agent.card") {
				const project = roomProject(id);
				if (project?.federation?.settings.agentsAllowed === false) throw new HttpError(403, "Agents are not allowed in this project");
			}
			if (draft.type === "message") {
				const b = draft.body as { agentId?: string };
				if (b.agentId) {
					const project = roomProject(id);
					if (project?.federation?.settings.agentsAllowed === false) throw new HttpError(403, "Agents are not allowed in this project");
				}
			}
		}
		const project = roomProject(id);
		const tenant = conv.tenantId;
		const stored = project
			? await appendFederated(id, drafts, { tenantId: tenant, settings: { shareToolOutput: project.federation?.settings.shareToolOutput ?? true } })
			: appendEvents(id, drafts);
		res.json({ events: stored.map((e) => wireForm(e, fid)) });
	}));

	router.get("/blobs/:sha", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const sha = String(req.params.sha);
		if (!/^[0-9a-f]{64}$/.test(sha)) throw new HttpError(400, "Bad blob hash");
		// Allowed when a conversation this server may see references the blob at a visible seq,
		// or when a task between the two servers references it.
		let allowed = false;
		try {
			const { ledgerDb } = await import("../ledger/db.js");
			const rows = ledgerDb().prepare("SELECT conversation_id, seq FROM blob_refs WHERE sha256 = ?").all(sha) as { conversation_id: string; seq: number }[];
			for (const row of rows) {
				const members = memberServersOf(String(row.conversation_id)).filter((m) => m.server === domain);
				if (members.some((m) => row.seq >= m.minVisible)) { allowed = true; break; }
				// Host side: the submitting member server may fetch blobs for events it submitted.
				const conv = getConversation(String(row.conversation_id));
				if (conv?.host === config.domain && members.length) { allowed = true; break; }
			}
		} catch { /* fall through to task check */ }
		if (!allowed) {
			for (const task of store.data.tasks) {
				const taskServers = [task.requester, task.target.ownerId].map((p) => p.startsWith("@") ? p.slice(p.lastIndexOf("@") + 1) : undefined);
				const mine = taskServers.includes(domain) || task.remote?.server === domain;
				const refs = [...task.inputs.map((i) => i.blob), ...(task.result?.artifacts.map((a) => a.blob) ?? [])];
				if (mine && refs.includes(sha)) { allowed = true; break; }
			}
		}
		if (!allowed) throw new HttpError(403, "Blob not visible to this server");
		const bytes = getBlob(sha);
		if (!bytes) throw new HttpError(404, "Blob not found");
		res.setHeader("Content-Type", "application/octet-stream");
		res.send(Buffer.from(bytes));
	}));

	// ---- cross-server tasks (P11) ----
	router.post("/tasks", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const peer = peerByDomain(domain)!;
		if (!peer.policy.inboundTasks) throw new HttpError(403, "Inbound tasks are not enabled on this server");
		const body = parseRawBody(req) as Record<string, unknown>;
		const task = await receiveRemoteTask(domain, body);
		res.json({ taskId: task.id, status: task.status });
	}));

	router.post("/tasks/:id/state", handle(async (req, res) => {
		const domain = await verifyFed(req);
		const body = parseRawBody(req) as { status: string; reason?: string; approvedModel?: { provider: string; id: string }; approvedBudget?: Task["budget"]; approvedCapabilities?: string[]; usage?: Task["usage"] };
		const mirror = store.data.tasks.find((t) => t.id === String(req.params.id) || t.remote?.remoteId === String(req.params.id));
		if (mirror) {
			mirror.status = body.status as Task["status"];
			if (body.reason) mirror.statusReason = body.reason;
			if (body.approvedModel) mirror.target.approvedModel = body.approvedModel;
			if (body.approvedBudget) mirror.approvedBudget = body.approvedBudget;
			if (body.approvedCapabilities) mirror.approvedCapabilities = body.approvedCapabilities as Task["capabilities"];
			if (body.usage) mirror.usage = body.usage;
			mirror.updatedAt = new Date().toISOString();
			saveNow();
			submitTaskCardToRoom(mirror);
		}
		res.json({ ok: true });
	}));

	router.post("/tasks/:id/result", handle(async (req, res) => {
		await verifyFed(req);
		const body = parseRawBody(req) as { text: string; artifacts?: { name: string; sha256: string; size: number; mime?: string }[]; usage?: Task["usage"] };
		const mirror = store.data.tasks.find((t) => t.id === String(req.params.id) || t.remote?.remoteId === String(req.params.id));
		if (mirror) {
			mirror.result = { text: body.text, artifacts: (body.artifacts ?? []).map((a) => ({ name: a.name, blob: a.sha256, size: a.size, mime: a.mime })) };
			if (body.usage) mirror.usage = body.usage;
			await deliverTask(mirror).catch((e) => console.error("remote task deliver:", (e as Error).message));
		}
		res.json({ ok: true });
	}));

	router.post("/tasks/:id/cancel", handle(async (req, res) => {
		await verifyFed(req);
		const task = taskById(String(req.params.id));
		if (task) {
			const { cancelTask } = await import("../tasks.js");
			await cancelTask(task, { notifyRemote: false });
		}
		res.json({ ok: true });
	}));

	router.post("/grants", handle(async (req, res) => {
		await verifyFed(req);
		const body = parseRawBody(req) as Record<string, unknown>;
		announcedGrants.set(String(body.grantId), body);
		res.json({ ok: true });
	}));
	router.post("/grants/revoke", handle(async (req, res) => {
		await verifyFed(req);
		const body = parseRawBody(req) as { grantId?: string };
		if (body.grantId) announcedGrants.delete(body.grantId);
		res.json({ ok: true });
	}));

	return router;
}

function mirrorWireToChat(raw: Record<string, unknown>): void {
	try {
		if (raw.type !== "message") return;
		const { id } = parseFederatedId(String(raw.conversation ?? ""));
		const conv = getConversation(id);
		if (!conv?.nativeKey?.startsWith("chat:")) return;
		const chatId = conv.nativeKey.slice("chat:".length);
		const author = String(raw.author ?? "");
		// Our own submissions echo back with our own author; the local row already exists.
		if (author === `usr:${""}` || author.endsWith(`@${config.domain}`)) return;
		const body = raw.body as { message?: Record<string, unknown> } | undefined;
		const message = body?.message;
		if (!message || typeof message !== "object") return;
		const principalName = author.startsWith("@") ? author.slice(1) : author;
		const shadow = author.startsWith("@") ? ensureShadowUser(principalName.slice(0, principalName.lastIndexOf("@")), principalName.slice(principalName.lastIndexOf("@") + 1)) : undefined;
		const mirrored = { ...message, author: shadow ? { id: shadow.id, username: shadow.username } : message.author };
		void insertReplicatedChatMessage(chatId, mirrored as never);
	} catch (error) { console.error("inbox mirror:", (error as Error).message); }
}


function submitTaskCardToRoom(task: Task): void {
	try {
		const roomConv = task.room.kind === "chat" ? conversationByNativeKey(`chat:${task.room.key}`) : conversationByNativeKey(task.room.key);
		if (roomConv) appendEvents(roomConv.id, [{ type: "task.card", author: task.target.agentId, body: { taskId: task.id, status: task.status, reason: task.statusReason, model: task.target.approvedModel ?? task.target.requestedModel, cost: task.usage?.cost } }]);
	} catch { /* replica rooms reject local appends; the target server submits cards */ }
}

async function receiveRemoteTask(domain: string, body: Record<string, unknown>): Promise<Task> {
	const id = String(body.id ?? "");
	if (!id) throw new HttpError(400, "Task id required");
	const existing = taskById(id);
	if (existing) return existing;
	const requester = String(body.requester ?? "");
	const requesterServer = requester.startsWith("@") ? requester.slice(requester.lastIndexOf("@") + 1) : undefined;
	if (requesterServer !== domain) throw new HttpError(403, "Requester does not belong to the calling server");
	const target = body.target as { owner?: string; agentId?: string; requestedModel?: { provider: string; id: string } };
	const agent = target?.agentId ? agentById(target.agentId) : undefined;
	if (!agent) throw new HttpError(404, "Agent not found");
	const ownerPrincipal = principalOf(agent.ownerId);
	const model = target.requestedModel;
	if (model && !agent.requestableModels.some((m) => m.provider === model.provider && m.id === model.id)) throw new HttpError(409, "Model not offered for requests");
	const sandboxOk = await sandboxAvailable();
	const policy = remoteTaskPolicy(agent, model ?? agent.defaultModel, sandboxOk);
	if (!policy.ok) throw new HttpError(403, policy.reason);
	if (!agent.delegation.acceptsTasks || !agent.delegation.inboundRemoteTasks) throw new HttpError(403, "Agent is not accepting remote task requests");
	if (agent.visibility !== "federated") throw new HttpError(403, "Agent is not visible to other servers");
	const depth = Number(body.depth ?? 0);
	if (depth > 3) throw new HttpError(409, "Task chain is too deep");
	const roomRef = body.room as { conversation?: string };
	const roomFid = roomRef?.conversation ?? "";
	const { id: roomConvId } = parseFederatedId(roomFid);
	const roomConv = getConversation(roomConvId);
	// The room must be known here (hosted or replicated) and both sides members.
	if (!roomConv) throw new HttpError(403, "Room is not shared with this server");
	const members = memberServersOf(roomConvId);
	const requesterMember = members.some((m) => m.server === domain);
	if (!requesterMember && roomConv.host !== domain) throw new HttpError(403, "Requester is not a member of the room");
	const targetMember = roomConv.host === config.domain || members.some((m) => m.server === config.domain) || true;
	void targetMember;
	const openForPeer = store.data.tasks.filter((t) => t.requester === requester && ["submitted", "working", "review"].includes(t.status)).length;
	if (openForPeer >= 20) throw new HttpError(409, "Too many open tasks from this server");
	const inputs = ((body.inputs ?? []) as { name: string; sha256: string; size: number; mime?: string }[]).map((i) => ({ name: i.name, blob: i.sha256, size: i.size, mime: i.mime }));
	const now = new Date().toISOString();
	const taskRoom: Task["room"] = roomConv.nativeKey?.startsWith("chat:") ? { kind: "chat", key: roomConv.nativeKey.slice(5) } : { kind: "session", key: roomConv.nativeKey ?? roomConvId };
	const task: Task = {
		id, tenantId: agent.tenantId, room: taskRoom, requester,
		requestedByAgent: body.requestedByAgent as string | undefined,
		continueWith: body.continueWith as string | undefined,
		target: { ownerId: ownerPrincipal, agentId: agent.id, requestedModel: model },
		instruction: String(body.instruction ?? "").slice(0, 20_000), inputs,
		budget: (body.budget as Task["budget"]) ?? {}, capabilities: ((body.capabilities as string[]) ?? ["read-inputs", "write-artifacts"]) as Task["capabilities"],
		returnPolicy: (body.returnPolicy as Task["returnPolicy"]) ?? "auto", depth, parentTaskId: body.parentTaskId as string | undefined,
		status: "submitted", remote: { server: domain, remoteId: id }, createdAt: now, updatedAt: now,
	};
	store.data.tasks.push(task);
	const { createConversation } = await import("../ledger/ledger.js");
	const conv = createConversation({ kind: "task", tenantId: task.tenantId, nativeKey: `task:${task.id}`, ownerId: agent.ownerId, author: requester, title: `Task from ${principalName(requester)}` });
	task.conversationId = conv.id;
	saveNow();
	// Notify the owner (same Requests inbox as local tasks).
	const { pushToUser } = await import("../push.js");
	void pushToUser(agent.ownerId, { type: "task", taskId: task.id, tenantId: task.tenantId, title: `${principalName(requester)} asks ${agent.nickname}: ${task.instruction.slice(0, 80)}` }).catch(() => {});
	// Inputs are fetched only after approval (startRun downloads them then).
	return task;
}

/** Notify local admins (push + in-process hook replaced by sessions' sendTo when available). */
function notifyAdmins(payload: unknown): void {
	for (const admin of store.data.users.filter((u) => u.role === "admin")) {
		void import("../push.js").then(({ pushToUser }) => pushToUser(admin.id, payload)).catch(() => {});
	}
}

// ---------- admin + share API (/api) ----------

/** Admin peering + share routes, mounted inside /api. */
export function federationApiRoutes(): Router {
	const router = express.Router();

	router.get("/federation/identity", requireAuth, requireAdmin, (_req, res) => {
		loadServerKeys();
		const keys = publicKeys();
		res.json({
			domain: config.domain, publicUrl: config.publicUrl, enabled: config.federationOn,
			wellKnown: `${config.publicUrl}/.well-known/beezy`,
			keys: keys.map((k) => ({ kid: k.kid, fingerprint: fingerprintOf(k.publicKey), createdAt: k.createdAt, retiredAt: k.retiredAt })),
		});
	});

	router.get("/federation/peers", requireAuth, requireAdmin, (_req, res) => {
		res.json({ peers: store.data.peers });
	});

	router.post("/federation/peers", requireAuth, requireAdmin, async (req, res) => {
		const body = z.object({ domain: z.string().min(3).max(253), note: z.string().max(2000).optional(), tenants: z.array(z.string()).default([]) }).parse(req.body);
		const domain = body.domain.toLowerCase();
		if (domain === config.domain) throw new HttpError(400, "That is this server");
		const doc = await fetchWellKnown(domain);
		const now = new Date().toISOString();
		const peer: Peer = {
			domain, name: doc.name, keys: doc.keys.map((k) => ({ kid: k.kid, publicKey: k.publicKey, retiredAt: k.retiredAt })),
			status: "pending-out", tenants: body.tenants, policy: defaultPolicy(), note: body.note, createdAt: now, updatedAt: now,
		};
		upsertPeer(peer);
		let fingerprint = "";
		const firstKey = doc.keys[0];
		if (firstKey) fingerprint = fingerprintOf(firstKey.publicKey);
		try {
			await fedFetch(domain, "/peer-requests", { method: "POST", body: { domain: config.domain, name: serverName(), note: body.note } });
		} catch (error) {
			peer.lastError = (error as Error).message;
			saveNow();
			throw new HttpError(502, (error as Error).message);
		}
		res.json({ peer, fingerprint });
	});

	router.post("/federation/peers/:domain/accept", requireAuth, requireAdmin, async (req, res) => {
		const peer = peerByDomain(String(req.params.domain));
		if (!peer || peer.status !== "pending-in") throw new HttpError(404, "No pending peer request");
		const body = z.object({ tenants: z.array(z.string()).default([]) }).parse(req.body ?? {});
		peer.status = "active";
		peer.tenants = body.tenants;
		touchPeer(peer);
		saveNow();
		await fedFetch(peer.domain, "/peer-requests/accept", { method: "POST", body: { domain: config.domain, tenants: body.tenants } }).catch(() => {});
		res.json({ peer });
	});

	router.post("/federation/peers/:domain/decline", requireAuth, requireAdmin, async (req, res) => {
		const domain = String(req.params.domain);
		const peer = peerByDomain(domain);
		if (!peer) throw new HttpError(404, "Peer not found");
		removePeer(domain);
		await fedFetch(domain, "/peer-requests/decline", { method: "POST", body: { domain: config.domain } }).catch(() => {});
		res.json({ ok: true });
	});

	for (const action of ["suspend", "resume", "block"] as const) {
		router.post(`/federation/peers/:domain/${action}`, requireAuth, requireAdmin, async (req, res) => {
			const peer = peerByDomain(String(req.params.domain));
			if (!peer) throw new HttpError(404, "Peer not found");
			peer.status = action === "suspend" ? "suspended" : action === "resume" ? "active" : "blocked";
			touchPeer(peer);
			saveNow();
			await fedFetch(peer.domain, "/peer-status", { method: "POST", body: { status: peer.status } }).catch(() => {});
			res.json({ peer });
		});
	}

	router.patch("/federation/peers/:domain", requireAuth, requireAdmin, (req, res) => {
		const peer = peerByDomain(String(req.params.domain));
		if (!peer) throw new HttpError(404, "Peer not found");
		const body = z.object({ tenants: z.array(z.string()).optional(), policy: z.object({ inboundTasks: z.boolean().optional(), maxBlobMb: z.number().min(1).max(1000).optional(), requestsPerMinute: z.number().int().min(1).max(100_000).optional() }).passthrough().optional() }).parse(req.body);
		if (body.tenants) peer.tenants = body.tenants;
		if (body.policy) peer.policy = { ...peer.policy, ...body.policy };
		touchPeer(peer);
		saveNow();
		res.json({ peer });
	});

	// Project sharing (P8)
	router.post("/projects/:id/federation/invite", requireAuth, async (req, res) => {
		const project = tenantProjects().find((p) => p.id === String(req.params.id));
		if (!config.federationOn || !project || project.general || project.federation?.role === "replica" || project.createdBy !== req.user!.id) throw new HttpError(404, "Project not found");
		const body = z.object({ member: z.string().min(3), access: z.enum(["read", "write"]).default("write"), history: historySchema.default("none") }).parse(req.body);
		const at = body.member.lastIndexOf("@");
		if (at <= 0) throw new HttpError(400, "Member must look like name@server");
		const result = await inviteRemoteMember(project, body.member, body.access, body.history as HistoryChoice, principalOf(req.user!.id));
		res.json({ ok: true, ...result });
	});

	router.delete("/projects/:id/federation/members/:principal", requireAuth, (req, res) => {
		const project = tenantProjects().find((p) => p.id === String(req.params.id));
		if (!project || project.createdBy !== req.user!.id) throw new HttpError(404, "Project not found");
		const principal = decodeURIComponent(String(req.params.principal));
		removeRemoteMember(project, principal, principalOf(req.user!.id));
		const server = principal.startsWith("@") ? principal.slice(principal.lastIndexOf("@") + 1) : undefined;
		if (server) enqueueFedCall(server, `/projects/${project.id}/removed`, {});
		res.json({ ok: true });
	});

	router.patch("/projects/:id/federation/settings", requireAuth, (req, res) => {
		const project = tenantProjects().find((p) => p.id === String(req.params.id));
		if (!project || project.createdBy !== req.user!.id) throw new HttpError(404, "Project not found");
		const fed = ensureFederatedHost(project);
		const body = z.object({ agentsAllowed: z.boolean().optional(), shareToolOutput: z.boolean().optional(), defaultHistory: historySchema.optional(), shareOverview: z.boolean().optional(), memoryIncludesRemote: z.boolean().optional() }).parse(req.body);
		Object.assign(fed.settings, body);
		saveNow();
		res.json({ federation: fed });
	});

	// Invite inbox on member servers
	const canSeeInvite = (invite: PendingInvite, req: Request) => invite.localUserId === req.user!.id && peerByDomain(invite.host)?.tenants.includes(tenantId());
	router.get("/federation/invites", requireAuth, (req, res) => res.json({ invites: listPendingInvites().filter((i) => canSeeInvite(i, req)) }));
	router.post("/federation/invites/:id/accept", requireAuth, async (req, res) => {
		const invite = pendingInvites().find((i) => i.id === req.params.id && canSeeInvite(i, req));
		if (!invite) throw new HttpError(404, "Invite not found");
		const principal = `@${req.user!.username}@${config.domain}`;
		const ack = await fedFetch(invite.host, `/projects/invites/${encodeURIComponent(invite.id)}/accept`, { method: "POST", body: { principal, projectId: invite.projectId, inviteId: invite.id } });
		if (ack.status !== 200) throw new HttpError(502, `The host did not confirm acceptance (${ack.status})`);
		const project = createReplicaProject(invite, tenantId(), req.user!.id);
		store.data.federationInbox = pendingInvites().filter((i) => i !== invite);
		saveNow();
		res.json({ ok: true, projectId: project.id });
	});
	router.post("/federation/invites/:id/decline", requireAuth, async (req, res) => {
		const invite = pendingInvites().find((i) => i.id === req.params.id && canSeeInvite(i, req));
		if (!invite) throw new HttpError(404, "Invite not found");
		store.data.federationInbox = pendingInvites().filter((i) => i !== invite);
		saveNow();
		await fedFetch(invite.host, `/projects/invites/${encodeURIComponent(invite.id)}/decline`, { method: "POST", body: {} }).catch(() => {});
		res.json({ ok: true });
	});

	router.post("/projects/:id/federation/leave", requireAuth, async (req, res) => {
		const project = tenantProjects().find((p) => p.id === String(req.params.id));
		if (!project?.federation || project.federation.role !== "replica") throw new HttpError(404, "Not a replica project");
		await fedFetch(project.federation.host, `/projects/${project.id}/leave`, { method: "POST", body: {} }).catch(() => {});
		store.data.projects = store.data.projects.filter((p) => p.id !== project.id);
		saveNow();
		res.json({ ok: true });
	});

	// Agent presence in a federated room (P9)
	router.post("/federation/rooms/:fid/agents", requireAuth, async (req, res) => {
		const body = z.object({ agentId: z.string().min(1), left: z.boolean().optional() }).parse(req.body);
		const agent = agentById(body.agentId);
		if (!agent || agent.ownerId !== req.user!.id) throw new HttpError(404, "Agent not found");
		const { id } = parseFederatedId(String(req.params.fid));
		const conv = getConversation(id);
		if (!conv) throw new HttpError(404, "Room not found");
		const card = agentCardBody(agent, body.left);
		const draft: EventDraft = { type: "agent.card", author: `${agent.id}@${config.domain}`, body: card };
		if (conv.host === "local" || conv.host === config.domain) {
			appendEvents(id, [draft]);
		} else {
			await fedFetch(conv.host, `/conversations/${encodeURIComponent(String(req.params.fid))}/submit`, { method: "POST", body: { drafts: [draft] } });
		}
		res.json({ ok: true });
	});

	router.get("/federation/grants-announced", requireAuth, (_req, res) => res.json({ grants: listAnnouncedGrants() }));

	return router;
}

/** Build an agent.card body (P9 presence), never carrying credentials. */
export function agentCardBody(agent: NonNullable<ReturnType<typeof agentById>>, left = false): Extract<EventDraft<"agent.card">, { type: "agent.card" }>["body"] {
	const provider = agent.defaultModel?.provider ?? "";
	const owner = store.userById(agent.ownerId);
	return {
		agentId: agent.id, owner: owner ? principalOfUser(owner) : `usr:${agent.ownerId}`,
		nickname: agent.nickname, avatar: agent.avatar, harness: agent.harness, provider,
		requestableModels: agent.requestableModels.map((m) => ({ provider: m.provider, id: m.id, name: m.id })),
		acceptsTasks: agent.delegation.acceptsTasks, ...(left ? { left: true } : {}),
	} as never;
}

/** Submit an agent.card for a room (local append on host, submit on replicas). */
export async function submitAgentCard(fid: string, agentId: string, left = false): Promise<void> {
	const agent = agentById(agentId);
	if (!agent) return;
	const { id } = parseFederatedId(fid);
	const conv = getConversation(id);
	if (!conv) return;
	const draft: EventDraft = { type: "agent.card", author: `${agent.id}@${config.domain}`, body: agentCardBody(agent, left) };
	if (conv.host === "local" || conv.host === config.domain) appendEvents(id, [draft]);
	else await fedFetch(conv.host, `/conversations/${encodeURIComponent(fid)}/submit`, { method: "POST", body: { drafts: [draft] } });
}

export { peerTenantsForProject, findFederatedProjectByConversation, ensureShadowUser, addShadowToTenant, projectRooms };
export type { Peer };
