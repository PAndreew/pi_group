import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { config } from "./config.js";
import { HttpError } from "./paths.js";
import { savePiModels } from "./pi-profiles.js";

/**
 * A user's own model endpoint: an Anthropic- and/or OpenAI-compatible gateway (Databricks AI Gateway,
 * LiteLLM, a company proxy) with one token and fixed headers. Pi gets it as a custom provider in the
 * user's profile; Claude Code can run against its Anthropic URL instead of a subscription login.
 */
export interface Endpoint {
	/** Also the pi provider id. */
	id: string;
	name: string;
	anthropicUrl?: string;
	openaiUrl?: string;
	token: string;
	headers: Record<string, string>;
	models: { id: string; api: "anthropic" | "openai" }[];
	/** Offer the models in the user's pi model list. */
	pi: boolean;
	/** The model Claude Code runs. It must be a name Claude Code recognises, or its auto mode stays off. */
	claudeModel?: string;
	/** Claude Code's small model for background work; the main model when unset. */
	claudeFastModel?: string;
}

interface Saved {
	endpoints: Endpoint[];
	/** The endpoint Claude Code uses instead of the subscription login. */
	claude?: string;
}

const file = (userId: string) => path.join(config.dataDir, "endpoints", `${Buffer.from(userId).toString("hex")}.json`);

async function load(userId: string): Promise<Saved> {
	try {
		const saved = JSON.parse(await readFile(file(userId), "utf8")) as Saved;
		return { endpoints: Array.isArray(saved.endpoints) ? saved.endpoints : [], claude: saved.claude };
	} catch {
		return { endpoints: [] };
	}
}

async function store(userId: string, saved: Saved) {
	const target = file(userId);
	await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
	const temp = `${target}.${randomUUID()}.tmp`;
	await writeFile(temp, JSON.stringify(saved), { mode: 0o600, flag: "wx" });
	await rename(temp, target);
}

const writes = new Map<string, Promise<unknown>>();
/** One change at a time per user: read, change, save, then bring the pi profile in line. */
function change<T>(userId: string, fn: (saved: Saved) => T | Promise<T>): Promise<T> {
	const next = (writes.get(userId) ?? Promise.resolve()).catch(() => {}).then(async () => {
		const saved = await load(userId);
		const result = await fn(saved);
		await store(userId, saved);
		await savePiModels(userId, piProviders(saved.endpoints));
		return result;
	});
	writes.set(userId, next);
	return next;
}

// Catalog matching: "databricks-claude-opus-5-5" is claude-opus-5-5, "model_service.models.1adp-gpt-5-5" is gpt-5.5.
const normal = (id: string) => id.toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/[._]/g, "-");
const MODEL_FIELDS = ["name", "reasoning", "thinkingLevelMap", "input", "inputLimits", "cost", "promptCache", "contextWindow", "maxTokens", "compat"] as const;

/** The catalog entry a gateway model id stands for: the longest catalog id it ends with, at a word boundary. */
export function catalogModel(id: string, api: "anthropic" | "openai"): Record<string, unknown> | undefined {
	const wanted = normal(id);
	let best: Record<string, unknown> | undefined;
	let length = 0;
	for (const model of getBuiltinModels(api) as unknown as Record<string, unknown>[]) {
		const known = normal(String(model.id));
		const boundary = wanted === known || wanted.endsWith(`-${known}`);
		if (boundary && known.length > length) {
			best = model;
			length = known.length;
		}
	}
	return best;
}

function piModel(model: Endpoint["models"][number], endpoint: Endpoint, mixed: boolean) {
	const known = catalogModel(model.id, model.api);
	const base = known
		? Object.fromEntries(MODEL_FIELDS.filter((key) => known[key] !== undefined).map((key) => [key, known[key]]))
		: { name: model.id, reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 32_000 };
	// Gateways in front of Bedrock and similar backends reject mid-conversation changes Anthropic's own API accepts.
	const compat = model.api === "anthropic"
		? { ...(base.compat as object | undefined), supportsMidConvoEffort: false, supportsMidConvoSystemMessages: false, supportsMidConvoToolChanges: false }
		: { supportsStrictMode: true };
	return {
		...base,
		id: model.id,
		compat,
		...(mixed && model.api === "openai" ? { api: "openai-responses", baseUrl: endpoint.openaiUrl } : {}),
	};
}

/** pi's models.json providers for the endpoints offered to pi: one provider per endpoint, OpenAI models routed per model when both APIs are set. */
export function piProviders(endpoints: Endpoint[]): Record<string, object> {
	const providers: Record<string, object> = {};
	for (const endpoint of endpoints) {
		const models = endpoint.models.filter((m) => (m.api === "anthropic" ? endpoint.anthropicUrl : endpoint.openaiUrl));
		if (!endpoint.pi || !models.length) continue;
		const anthropic = Boolean(endpoint.anthropicUrl && models.some((m) => m.api === "anthropic"));
		providers[endpoint.id] = {
			name: endpoint.name,
			baseUrl: anthropic ? endpoint.anthropicUrl : endpoint.openaiUrl,
			api: anthropic ? "anthropic-messages" : "openai-responses",
			apiKey: endpoint.token,
			authHeader: true,
			headers: endpoint.headers,
			models: models.map((m) => piModel(m, endpoint, anthropic)),
		};
	}
	return providers;
}

/**
 * Environment for a Claude Code run on the user's chosen endpoint, or undefined when Claude Code uses the
 * subscription login. Header values never contain newlines (validated), so they fit the newline-separated format.
 */
export async function claudeEndpointEnv(userId: string): Promise<Record<string, string> | undefined> {
	const saved = await load(userId);
	const endpoint = saved.endpoints.find((e) => e.id === saved.claude);
	if (!endpoint?.anthropicUrl || !endpoint.claudeModel) return;
	return {
		ANTHROPIC_BASE_URL: endpoint.anthropicUrl,
		ANTHROPIC_AUTH_TOKEN: endpoint.token,
		...(Object.keys(endpoint.headers).length ? { ANTHROPIC_CUSTOM_HEADERS: Object.entries(endpoint.headers).map(([k, v]) => `${k}: ${v}`).join("\n") } : {}),
		ANTHROPIC_MODEL: endpoint.claudeModel,
		ANTHROPIC_DEFAULT_OPUS_MODEL: endpoint.claudeModel,
		ANTHROPIC_DEFAULT_SONNET_MODEL: endpoint.claudeModel,
		ANTHROPIC_DEFAULT_HAIKU_MODEL: endpoint.claudeFastModel || endpoint.claudeModel,
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	};
}

/**
 * Models Claude Code can run for a user: on the chosen endpoint its Claude Code model first, then the endpoint's
 * other Anthropic models; on a subscription the CLI's own aliases.
 */
export async function claudeModels(userId: string): Promise<{ id: string; name: string }[]> {
	const saved = await load(userId);
	const endpoint = saved.endpoints.find((e) => e.id === saved.claude);
	if (!endpoint?.anthropicUrl || !endpoint.claudeModel) return [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet" }, { id: "haiku", name: "Haiku" }];
	const ids = [...new Set([endpoint.claudeModel, ...endpoint.models.filter((m) => m.api === "anthropic").map((m) => m.id)])];
	return ids.map((id) => ({ id, name: String(catalogModel(id, "anthropic")?.name ?? id) }));
}

const url = z.string().trim().url().max(500).refine((value) => {
	const parsed = new URL(value);
	return parsed.protocol === "https:" || (parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname));
}, "Use https (http only for localhost)").transform((value) => value.replace(/\/+$/, ""));
const modelId = z.string().trim().min(1).max(200).regex(/^[\w.:@/\-[\]]+$/, "Model ids are letters, digits and . _ - : @ / [ ]");
const body = z.object({
	name: z.string().trim().min(1).max(60),
	anthropicUrl: url.optional().or(z.literal("").transform(() => undefined)),
	openaiUrl: url.optional().or(z.literal("").transform(() => undefined)),
	/** Omitted when editing: keep the saved token. */
	token: z.string().trim().min(1).max(8192).regex(/^[!-~]+$/, "The token has spaces or line breaks").optional(),
	headers: z.record(z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, "Invalid header name"), z.string().max(2000).regex(/^[^\r\n]*$/, "Header values are one line")).default({}),
	models: z.array(z.object({ id: modelId, api: z.enum(["anthropic", "openai"]) })).max(50).default([]),
	pi: z.boolean().default(true),
	claudeModel: modelId.optional().or(z.literal("").transform(() => undefined)),
	claudeFastModel: modelId.optional().or(z.literal("").transform(() => undefined)),
}).refine((e) => e.anthropicUrl || e.openaiUrl, "Set an Anthropic or an OpenAI URL");

const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "endpoint";
const view = (endpoint: Endpoint) => {
	const { token, ...rest } = endpoint;
	return { ...rest, hasToken: Boolean(token) };
};

/** Sends the smallest possible request to each configured API; a 4xx other than auth still proves the endpoint answers. */
async function probe(endpoint: Endpoint) {
	const results: { api: "anthropic" | "openai"; ok: boolean; detail: string }[] = [];
	const headers = { ...endpoint.headers, authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" };
	const check = async (api: "anthropic" | "openai", target: string, payload: object) => {
		try {
			const res = await fetch(target, { method: "POST", headers: { ...headers, ...(api === "anthropic" ? { "anthropic-version": "2023-06-01", "x-api-key": endpoint.token } : {}) }, body: JSON.stringify(payload), redirect: "error", signal: AbortSignal.timeout(30_000) });
			const text = (await res.text()).replace(/\s+/g, " ").slice(0, 200);
			results.push({ api, ok: res.ok, detail: res.ok ? `HTTP ${res.status}` : `HTTP ${res.status}: ${text}` });
		} catch (error) {
			results.push({ api, ok: false, detail: (error as Error).message });
		}
	};
	const first = (api: "anthropic" | "openai") => endpoint.models.find((m) => m.api === api)?.id;
	const anthropicModel = endpoint.claudeModel ?? first("anthropic");
	if (endpoint.anthropicUrl && anthropicModel) await check("anthropic", `${endpoint.anthropicUrl}/v1/messages`, { model: anthropicModel, max_tokens: 1, messages: [{ role: "user", content: "ping" }] });
	const openaiModel = first("openai");
	if (endpoint.openaiUrl && openaiModel) await check("openai", `${endpoint.openaiUrl}/responses`, { model: openaiModel, max_output_tokens: 16, input: "ping" });
	return results;
}

export function endpointRoutes(requireAuth: RequestHandler) {
	const router = Router();
	router.use("/endpoints", requireAuth, (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
	router.get("/endpoints", async (req, res) => {
		const saved = await load(req.user!.id);
		res.json({ endpoints: saved.endpoints.map(view), claude: saved.claude ?? null });
	});
	router.post("/endpoints", async (req, res) => {
		const input = body.parse(req.body);
		if (!input.token) throw new HttpError(400, "Enter the endpoint's token");
		const endpoint = await change(req.user!.id, (saved) => {
			if (saved.endpoints.length >= 10) throw new HttpError(409, "At most 10 endpoints");
			let id = slug(input.name);
			for (let n = 2; saved.endpoints.some((e) => e.id === id); n++) id = `${slug(input.name)}-${n}`;
			const created: Endpoint = { ...input, id, token: input.token! };
			saved.endpoints.push(created);
			return created;
		});
		res.json({ endpoint: view(endpoint) });
	});
	router.put("/endpoints/:id", async (req, res) => {
		const input = body.parse(req.body);
		const endpoint = await change(req.user!.id, (saved) => {
			const index = saved.endpoints.findIndex((e) => e.id === req.params.id);
			if (index < 0) throw new HttpError(404, "Endpoint not found");
			const updated: Endpoint = { ...input, id: saved.endpoints[index]!.id, token: input.token ?? saved.endpoints[index]!.token };
			saved.endpoints[index] = updated;
			return updated;
		});
		res.json({ endpoint: view(endpoint) });
	});
	router.delete("/endpoints/:id", async (req, res) => {
		await change(req.user!.id, (saved) => {
			saved.endpoints = saved.endpoints.filter((e) => e.id !== req.params.id);
			if (saved.claude === req.params.id) saved.claude = undefined;
		});
		res.json({ ok: true });
	});
	/** Which endpoint Claude Code runs on; null goes back to the subscription login. */
	router.put("/endpoints-claude", requireAuth, async (req, res) => {
		const { endpoint } = z.object({ endpoint: z.string().nullable() }).parse(req.body);
		await change(req.user!.id, (saved) => {
			const chosen = endpoint === null ? undefined : saved.endpoints.find((e) => e.id === endpoint);
			if (endpoint !== null && !chosen) throw new HttpError(404, "Endpoint not found");
			if (chosen && (!chosen.anthropicUrl || !chosen.claudeModel)) throw new HttpError(400, "Claude Code needs the endpoint's Anthropic URL and a Claude Code model");
			saved.claude = chosen?.id;
		});
		res.json({ ok: true });
	});
	router.post("/endpoints/:id/test", async (req, res) => {
		const endpoint = (await load(req.user!.id)).endpoints.find((e) => e.id === req.params.id);
		if (!endpoint) throw new HttpError(404, "Endpoint not found");
		res.json({ results: await probe(endpoint) });
	});
	return router;
}
