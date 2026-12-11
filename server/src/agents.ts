import express, { type Router } from "express";
import { z } from "zod";
import { requireAuth } from "./auth.js";
import { HttpError } from "./files.js";
import type { ModelInfo } from "./harness/types.js";
import { newId } from "./ledger/ids.js";
import { save, saveNow, store, type User } from "./store.js";
import { tenantId } from "./tenant-context.js";
import { isTenantMember } from "./tenants.js";

/*
 * Agents (P5): a person's named harness + allowed models. Stable id `agt_<ulid>`, nickname unique
 * per owner, model swappable without changing identity. Stored in db.json (`agents`).
 */

export interface ModelRef { provider: string; id: string }

/** A named agent identity owned by a person. */
export interface Agent {
	id: string;
	tenantId: string;
	ownerId: string;
	nickname: string;
	avatar?: string;
	harness: string;
	authProfile?: string;
	models: ModelRef[] | "all";
	defaultModel?: ModelRef;
	thinkingLevel?: string;
	requestableModels: ModelRef[];
	delegation: { acceptsTasks: boolean; maxCostPerTaskUsd?: number; inboundRemoteTasks?: boolean; sandboxLocalTasks?: boolean };
	visibility: "private" | "tenant" | "federated";
	createdAt: string;
	updatedAt: string;
	archived?: boolean;
}

const NICKNAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/;

/** Validate an agent nickname (used by routes and tests). */
export function validNickname(nickname: string): boolean {
	return NICKNAME.test(nickname) && !nickname.includes("/") && !nickname.includes("@");
}

/** Agent by id. */
export function agentById(id: string): Agent | undefined {
	return store.data.agents.find((a) => a.id === id);
}

/** All agents of an owner in a tenant. */
export function agentsOf(ownerId: string, tenant = tenantId()): Agent[] {
	return store.data.agents.filter((a) => a.ownerId === ownerId && a.tenantId === tenant);
}

/** Display name of an agent. */
export function displayName(agent: Agent): string {
	return agent.nickname;
}

/** Qualified name "owner/Agent1". */
export function qualifiedName(agent: Agent): string {
	const owner = store.userById(agent.ownerId)?.username ?? agent.ownerId;
	return `${owner}/${agent.nickname}`;
}

/** The agent a user starts sessions with: their saved default, else their first non-archived agent. */
export function defaultAgentOf(userId: string, tenant = tenantId()): Agent | undefined {
	const user = store.userById(userId);
	const mine = agentsOf(userId, tenant).filter((a) => !a.archived);
	if (user?.sessionDefaults?.agentId) {
		const chosen = mine.find((a) => a.id === user.sessionDefaults!.agentId);
		if (chosen) return chosen;
	}
	return mine[0];
}

/** Resolve a requested model against an agent's allowed models and the harness's available list. */
export function resolveAgentModel(agent: Agent, requested: ModelRef | undefined, available: ModelInfo[]): ModelRef {
	const wanted = requested ?? agent.defaultModel;
	if (!wanted) {
		const first = available[0];
		if (!first) throw new HttpError(400, `Agent ${agent.nickname} has no available model`);
		return { provider: first.provider, id: first.id };
	}
	const inAgent = agent.models === "all" || agent.models.some((m) => m.provider === wanted.provider && m.id === wanted.id);
	const inAvailable = available.some((m) => m.provider === wanted.provider && m.id === wanted.id);
	if (!inAgent) throw new HttpError(400, `Model ${wanted.provider}/${wanted.id} is not one of ${agent.nickname}'s models`);
	if (!inAvailable) throw new HttpError(400, `Model ${wanted.provider}/${wanted.id} is not available to your account`);
	return wanted;
}

/** Create an agent record (validation by caller/routes). */
export function createAgentRecord(input: Partial<Agent> & { ownerId: string; tenantId?: string; nickname: string; harness: string }): Agent {
	const now = new Date().toISOString();
	const agent: Agent = {
		id: newId("agt"), tenantId: input.tenantId ?? tenantId(), ownerId: input.ownerId, nickname: input.nickname,
		avatar: input.avatar, harness: input.harness, authProfile: input.authProfile,
		models: input.models ?? "all", defaultModel: input.defaultModel, thinkingLevel: input.thinkingLevel,
		requestableModels: input.requestableModels ?? [], delegation: input.delegation ?? { acceptsTasks: false },
		visibility: input.visibility ?? "tenant", createdAt: now, updatedAt: now, archived: input.archived,
	};
	store.data.agents.push(agent);
	return agent;
}

function checkNickname(ownerId: string, tenant: string, nickname: string, exceptId?: string): void {
	if (!validNickname(nickname)) throw new HttpError(400, "Nickname must be 1–32 letters, digits, spaces, dots, underscores or dashes, without / or @");
	const clash = store.data.agents.some((a) => a.ownerId === ownerId && a.tenantId === tenant && a.id !== exceptId && a.nickname.toLowerCase() === nickname.toLowerCase());
	if (clash) throw new HttpError(409, `You already have an agent called ${nickname}`);
}

function checkModels(agent: Pick<Agent, "models" | "defaultModel" | "requestableModels">): void {
	if (agent.defaultModel && agent.models !== "all" && !agent.models.some((m) => m.provider === agent.defaultModel!.provider && m.id === agent.defaultModel!.id)) {
		throw new HttpError(400, "The default model must be one of the agent's models");
	}
	if (agent.models !== "all") {
		for (const m of agent.requestableModels) {
			if (!agent.models.some((x) => x.provider === m.provider && x.id === m.id)) throw new HttpError(400, "Requestable models must be among the agent's models");
		}
	}
}

/** Idempotent migration: every local user gets Agent1 from their session defaults; sessions are tagged. */
export function ensureAgents(): void {
	let changed = false;
	for (const user of store.data.users) {
		if (user.origin === "remote") continue;
		for (const tenant of store.data.tenants) {
			if (!tenant.memberIds.includes(user.id)) continue;
			if (agentsOf(user.id, tenant.id).length) continue;
			const defaults = user.sessionDefaults;
			const harness = defaults?.harness ?? "pi";
			const agent = createAgentRecord({
				ownerId: user.id, tenantId: tenant.id, nickname: "Agent1", harness,
				models: "all", defaultModel: defaults?.model, thinkingLevel: defaults?.thinkingLevel,
				requestableModels: [], delegation: { acceptsTasks: false }, visibility: "tenant",
			});
			changed = true;
			for (const meta of Object.values(store.data.sessions)) {
				if (meta.ownerId !== user.id || (meta.tenantId ?? "work") !== tenant.id || meta.agentId) continue;
				if (meta.harness === harness) { meta.agentId = agent.id; changed = true; }
			}
		}
	}
	if (changed) saveNow();
}

/** Lazily create an agent for a session whose harness is not the owner's default agent's (P5 migration). */
export function agentForSession(meta: { ownerId?: string; tenantId?: string; harness: string; agentId?: string }): Agent | undefined {
	if (meta.agentId) return agentById(meta.agentId);
	if (!meta.ownerId) return undefined;
	const tenant = meta.tenantId ?? "work";
	const mine = agentsOf(meta.ownerId, tenant).filter((a) => !a.archived);
	const matching = mine.find((a) => a.harness === meta.harness);
	if (matching) return matching;
	const n = mine.length + 1;
	const agent = createAgentRecord({
		ownerId: meta.ownerId, tenantId: tenant, nickname: `Agent${n}`, harness: meta.harness,
		models: "all", requestableModels: [], delegation: { acceptsTasks: false }, visibility: "tenant",
	});
	save();
	return agent;
}

/** Public (never credential-bearing) view of an agent for other people. */
export function publicAgent(agent: Agent, modelNames?: Map<string, ModelInfo>): Record<string, unknown> {
	const owner = store.userById(agent.ownerId);
	return {
		id: agent.id, ownerId: agent.ownerId, ownerName: owner?.username ?? "unknown", nickname: agent.nickname,
		avatar: agent.avatar, harness: agent.harness, visibility: agent.visibility, archived: Boolean(agent.archived),
		requestableModels: agent.requestableModels.map((m) => {
			const info = modelNames?.get(`${m.provider}/${m.id}`);
			return { ...m, name: info?.name ?? m.id, cost: info?.cost };
		}),
		acceptsTasks: agent.delegation.acceptsTasks,
	};
}

const modelRefSchema = z.object({ provider: z.string().min(1).max(120), id: z.string().min(1).max(200) });
const delegationSchema = z.object({ acceptsTasks: z.boolean(), maxCostPerTaskUsd: z.number().min(0).max(10_000).optional(), inboundRemoteTasks: z.boolean().optional(), sandboxLocalTasks: z.boolean().optional() }).passthrough();

/** Agent routes (P5), mounted under /api. */
export function agentRoutes(adapters: { id: string; listModels(profile?: string, userId?: string): Promise<ModelInfo[]> }[]): Router {
	const router = express.Router();
	const byId = new Map(adapters.map((a) => [a.id, a]));

	router.get("/agents", requireAuth, (req, res) => {
		ensureAgents();
		const tenant = tenantId();
		const mine = agentsOf(req.user!.id, tenant);
		const others = store.data.agents.filter((a) => a.tenantId === tenant && a.ownerId !== req.user!.id && a.visibility !== "private" && !a.archived && isTenantMember(a.ownerId, tenant));
		res.json({ mine, others: others.map((a) => publicAgent(a)) });
	});

	router.post("/agents", requireAuth, (req, res) => {
		const body = z.object({
			nickname: z.string(), harness: z.string().min(1).max(80), authProfile: z.string().max(200).optional(),
			models: z.union([z.literal("all"), z.array(modelRefSchema).max(100)]), defaultModel: modelRefSchema.optional(),
			thinkingLevel: z.string().max(40).optional(), avatar: z.string().max(200_000).optional(),
			requestableModels: z.array(modelRefSchema).max(100).default([]),
			delegation: delegationSchema.default({ acceptsTasks: false }),
			visibility: z.enum(["private", "tenant", "federated"]).default("tenant"),
		}).parse(req.body);
		checkNickname(req.user!.id, tenantId(), body.nickname);
		checkModels(body);
		const agent = createAgentRecord({ ownerId: req.user!.id, tenantId: tenantId(), ...body });
		saveNow();
		res.json({ agent });
	});

	router.patch("/agents/:id", requireAuth, (req, res) => {
		const agent = agentById(String(req.params.id));
		if (!agent || agent.ownerId !== req.user!.id) throw new HttpError(404, "Agent not found");
		const body = z.object({
			nickname: z.string().optional(), avatar: z.string().max(200_000).optional(), harness: z.string().min(1).max(80).optional(),
			authProfile: z.string().max(200).optional(), models: z.union([z.literal("all"), z.array(modelRefSchema).max(100)]).optional(),
			defaultModel: modelRefSchema.optional(), thinkingLevel: z.string().max(40).optional(),
			requestableModels: z.array(modelRefSchema).max(100).optional(), delegation: delegationSchema.optional(),
			visibility: z.enum(["private", "tenant", "federated"]).optional(), archived: z.boolean().optional(),
		}).parse(req.body);
		if (body.nickname) checkNickname(agent.ownerId, agent.tenantId, body.nickname, agent.id);
		const merged = { ...agent, ...body, delegation: body.delegation ?? agent.delegation };
		checkModels(merged);
		Object.assign(agent, body, { updatedAt: new Date().toISOString() });
		// Federated agents offering remote requests need gateway-capable requestable models (P11 hygiene): warn only.
		saveNow();
		res.json({ agent });
	});

	router.delete("/agents/:id", requireAuth, (req, res) => {
		const agent = agentById(String(req.params.id));
		if (!agent || agent.ownerId !== req.user!.id) throw new HttpError(404, "Agent not found");
		if (Object.values(store.data.sessions).some((s) => s.agentId === agent.id)) throw new HttpError(409, "This agent has sessions; archive it instead");
		store.data.agents = store.data.agents.filter((a) => a.id !== agent.id);
		saveNow();
		res.json({ ok: true });
	});

	router.get("/agents/:id/models", requireAuth, async (req, res) => {
		const agent = agentById(String(req.params.id));
		if (!agent) throw new HttpError(404, "Agent not found");
		const owner = agent.ownerId === req.user!.id;
		if (!owner && agent.visibility === "private") throw new HttpError(404, "Agent not found");
		const adapter = byId.get(agent.harness);
		if (!adapter) return void res.json({ models: [], default: agent.defaultModel });
		const available = await adapter.listModels(agent.authProfile, agent.ownerId).catch(() => [] as ModelInfo[]);
		if (owner) {
			const models = agent.models === "all" ? available : available.filter((m) => (agent.models as ModelRef[]).some((x) => x.provider === m.provider && x.id === m.id));
			return void res.json({ models, default: agent.defaultModel });
		}
		const wanted = new Set(agent.requestableModels.map((m) => `${m.provider}/${m.id}`));
		res.json({ models: available.filter((m) => wanted.has(`${m.provider}/${m.id}`)), default: agent.defaultModel });
	});

	return router;
}

/** Resolve an agent mention in a chat/session by nickname among an owner's visible agents (P6 bridge). */
export function resolveAgentByName(ownerId: string, name: string, tenant = tenantId()): Agent[] {
	const lower = name.toLowerCase();
	return agentsOf(ownerId, tenant).filter((a) => !a.archived && (a.nickname.toLowerCase() === lower || qualifiedName(a).toLowerCase() === lower));
}
