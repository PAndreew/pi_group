import { execFile, execFileSync } from "node:child_process";
import { config } from "../config.js";
import type { Agent } from "../agents.js";
import type { Task } from "../tasks.js";

/*
 * Container sandbox for delegated runs (P10): a throwaway container with only the task folder
 * mounted, model calls through the model gateway with a short-lived run token. Credentials never
 * enter the container.
 */

const PROBED = new Map<string, boolean>();

function execFileP(command: string, args: string[]): Promise<boolean> {
	return new Promise((resolve) => execFile(command, args, { timeout: 10_000 }, (error) => resolve(!error)));
}

/** Detected container runtime ("podman" | "docker" | undefined). */
export async function sandboxRuntime(): Promise<string | undefined> {
	const wanted = config.sandboxRuntime;
	if (wanted === "off") return undefined;
	if (wanted === "podman" || wanted === "docker") {
		if (!PROBED.has(wanted)) PROBED.set(wanted, await execFileP(wanted, ["--version"]));
		return PROBED.get(wanted) ? wanted : undefined;
	}
	for (const candidate of ["podman", "docker"]) {
		if (!PROBED.has(candidate)) PROBED.set(candidate, await execFileP(candidate, ["--version"]));
		if (PROBED.get(candidate)) return candidate;
	}
	return undefined;
}

let syncCache: boolean | undefined;

/** Synchronous cached probe for capability reporting (the async probe above stays authoritative for runs). */
export function sandboxAvailableSync(): boolean {
	if (syncCache !== undefined) return syncCache;
	if (config.sandboxRuntime === "off") { syncCache = false; return false; }
	try {
		for (const candidate of config.sandboxRuntime === "podman" || config.sandboxRuntime === "docker" ? [config.sandboxRuntime] : ["podman", "docker"]) {
			try { execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 5000 }); syncCache = true; return true; } catch { /* next */ }
		}
	} catch { /* probe unavailable */ }
	syncCache = false;
	return false;
}


/** Whether the sandbox can run delegated tasks here. */
export async function sandboxAvailable(): Promise<boolean> {
	return Boolean(await sandboxRuntime());
}

/** Gateway-capable providers (docs/model-gateway.md): API-key providers the gateway forwards to. */
export const GATEWAY_PROVIDERS = new Set(["openai", "openrouter", "gemini", "zhipu", "anthropic"]);

/** Whether a model can be served through the gateway (API-key models only, never OAuth logins). */
export function gatewayCapable(provider: string): boolean {
	return GATEWAY_PROVIDERS.has(provider.toLowerCase());
}

/** Build the container `run` argument list for a task (unit-tested). */
export function containerArgs(runtime: string, task: Task, opts: { workDir: string; gatewayUrl: string; runToken: string; image?: string; withWeb: boolean; allowShell: boolean }): string[] {
	void runtime;
	const name = `beezy-task-${task.id}`;
	const args = [
		"run", "--rm", "-i", "--name", name,
		"--user", "1000:1000",
		"--read-only",
		"--tmpfs", "/tmp:rw,size=512m",
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--pids-limit", "512",
		"--memory", "2g", "--cpus", "2",
		"--network", opts.withWeb ? "bridge" : "none",
		"-v", `${opts.workDir}:/work:rw`,
		"-w", "/work",
		"-e", `BEEZY_GATEWAY_URL=${opts.gatewayUrl}`,
		"-e", `BEEZY_RUN_TOKEN=${opts.runToken}`,
		"-e", "HOME=/tmp",
	];
	if (!opts.allowShell) {
		// pi is started with the bash tool disabled via a generated extension (see sandbox/pi-config).
		args.push("-e", "BEEZY_NO_SHELL=1");
	}
	args.push(opts.image ?? config.sandboxImage, "pi", "--mode", "rpc");
	return args;
}

/** Issue (or renew) a gateway run token for an owner's model; returns token/runId or undefined. */
export async function issueRunToken(input: { tenantId: string; ownerId: string; provider: string; model: string; apiKey?: string; ttlSeconds?: number }): Promise<{ token: string; runId: string } | undefined> {
	const base = config.gatewayUrl.replace(/\/+$/, "");
	const adminToken = config.gatewayAdminToken;
	if (!base || !adminToken) return undefined;
	const account = `${input.tenantId}.${input.ownerId}`;
	if (input.apiKey) {
		const stored = await fetch(`${base}/admin/credentials/${encodeURIComponent(account)}/${encodeURIComponent(input.provider)}`, {
			method: "PUT", headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ apiKey: input.apiKey }), signal: AbortSignal.timeout(10_000),
		}).catch(() => undefined);
		if (stored && !stored.ok) return undefined;
	}
	const response = await fetch(`${base}/admin/runs`, {
		method: "POST", headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
		body: JSON.stringify({ account, provider: input.provider, model: input.model, ttlSeconds: input.ttlSeconds ?? 900, requests: 200, maxOutputTokens: 8192 }),
		signal: AbortSignal.timeout(10_000),
	}).catch(() => undefined);
	if (!response?.ok) return undefined;
	const data = (await response.json().catch(() => ({}))) as { token?: string; runId?: string };
	return data.token && data.runId ? { token: data.token, runId: data.runId } : undefined;
}

/** Revoke a gateway run token. */
export async function revokeRunToken(runId: string): Promise<void> {
	const base = config.gatewayUrl.replace(/\/+$/, "");
	if (!base || !config.gatewayAdminToken) return;
	await fetch(`${base}/admin/runs/${encodeURIComponent(runId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${config.gatewayAdminToken}` }, signal: AbortSignal.timeout(10_000) }).catch(() => {});
}

/** Policy: remote tasks require the sandbox and a pi agent with a gateway-capable model. */
export function remoteTaskPolicy(agent: Agent, model: { provider: string } | undefined, sandboxOk: boolean): { ok: true } | { ok: false; reason: string } {
	if (!sandboxOk) return { ok: false, reason: "sandbox unavailable" };
	if (agent.harness !== "pi" && agent.harness !== "pi-durable") return { ok: false, reason: "only pi agents can run in the sandbox" };
	const provider = model?.provider ?? agent.defaultModel?.provider ?? "";
	if (provider && !gatewayCapable(provider)) return { ok: false, reason: "model is not available through the gateway (API-key models only)" };
	return { ok: true };
}
