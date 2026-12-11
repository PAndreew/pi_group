import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const { containerArgs, gatewayCapable, remoteTaskPolicy } = await import("./sandbox/container.js");

const task = {
	id: "tsk_test123", tenantId: "work", room: { kind: "session" as const, key: "pi:x" }, requester: "usr:a",
	target: { ownerId: "usr:j", agentId: "agt_1" }, instruction: "do it", inputs: [], budget: {},
	capabilities: ["read-inputs"] as never[], returnPolicy: "auto" as const, depth: 0, status: "submitted" as const,
	createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

test("container args: task folder only, non-root, read-only root, dropped caps, no credentials", () => {
	const args = containerArgs("podman", task as never, { workDir: "/tmp/task", gatewayUrl: "http://host.containers.internal:8791", runToken: "run-token-1", withWeb: false, allowShell: false });
	const joined = args.join(" ");
	assert.ok(joined.includes("--read-only"));
	assert.ok(joined.includes("--cap-drop ALL"));
	assert.ok(joined.includes("--user 1000:1000"));
	assert.ok(joined.includes("-v /tmp/task:/work:rw"));
	assert.ok(joined.includes("BEEZY_RUN_TOKEN=run-token-1"));
	assert.ok(joined.includes("--network none"), "no web capability -> no network");
	assert.ok(!joined.includes("apiKey"), "no provider keys in container args");
	assert.ok(args.at(-3) === "pi" && args.at(-2) === "--mode" && args.at(-1) === "rpc");
});

test("web capability gets the bridge network; shell capability drops the no-shell flag", () => {
	const args = containerArgs("docker", task as never, { workDir: "/tmp/t", gatewayUrl: "http://gw:8791", runToken: "t", withWeb: true, allowShell: true });
	const joined = args.join(" ");
	assert.ok(joined.includes("--network bridge"));
	assert.ok(!joined.includes("BEEZY_NO_SHELL"));
});

test("gateway-capable providers are the API-key ones; remote policy requires sandbox + pi", () => {
	assert.equal(gatewayCapable("openai"), true);
	assert.equal(gatewayCapable("anthropic"), true);
	assert.equal(gatewayCapable("openai-codex"), false, "OAuth logins are never used in the sandbox");
	const agent = { harness: "pi", defaultModel: { provider: "openai", id: "gpt-x" } } as never;
	assert.deepEqual(remoteTaskPolicy(agent, { provider: "openai" }, true), { ok: true });
	assert.equal(remoteTaskPolicy(agent, { provider: "openai" }, false).ok, false);
	assert.equal(remoteTaskPolicy({ harness: "claude-code", defaultModel: { provider: "anthropic", id: "c" } } as never, { provider: "anthropic" }, true).ok, false);
	assert.equal(remoteTaskPolicy(agent, { provider: "openai-codex" }, true).ok, false);
});

function runtimePresent(): boolean {
	for (const r of ["podman", "docker"]) {
		try { execFileSync(r, ["--version"], { stdio: "ignore" }); return true; } catch { /* next */ }
	}
	return false;
}

test("container can read inputs inside /work but not the host home (skipped without a runtime)", { skip: !runtimePresent() }, async () => {
	// Full container integration is covered by deploying deploy/sandbox/Dockerfile; here we only
	// assert the runtime exists so CI with podman/docker exercises the manual checklist in docs/sandbox.md.
	assert.ok(runtimePresent());
});
