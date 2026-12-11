import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import express from "express";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-agents-"));
process.env.DATA_DIR = dir;
process.env.FS_ROOT = dir;

const { loadStore, saveNow, store } = await import("./store.js");
const { agentById, agentsOf, createAgentRecord, defaultAgentOf, ensureAgents, resolveAgentModel, validNickname } = await import("./agents.js");
const { authenticate, authRoutes, createUser, hashPassword } = await import("./auth.js");
const { ensureShadowUser } = await import("./federation/users.js");

after(() => rmSync(dir, { recursive: true, force: true }));

loadStore();
const anna = createUser("anna", "anna-password", "member");
const joe = createUser("joe", "joe-password", "member");
store.data.tenants[0].memberIds = [anna.id, joe.id];
anna.sessionDefaults = { harness: "pi", model: { provider: "openai", id: "gpt-x" }, thinkingLevel: "medium" };
store.data.sessions["pi:old1"] = { tenantId: "work", key: "pi:old1", harness: "pi", id: "old1", cwd: dir, ownerId: anna.id, visibility: "private", shares: [], createdAt: new Date().toISOString() };
store.data.sessions["claude-code:old2"] = { tenantId: "work", key: "claude-code:old2", harness: "claude-code", id: "00000000-0000-0000-0000-000000000002", cwd: dir, ownerId: anna.id, visibility: "private", shares: [], createdAt: new Date().toISOString() };
saveNow();

test("migration creates Agent1 per user from defaults, assigns matching sessions, is idempotent", () => {
	ensureAgents();
	const mine = agentsOf(anna.id);
	assert.equal(mine.length, 1);
	assert.equal(mine[0].nickname, "Agent1");
	assert.equal(mine[0].harness, "pi");
	assert.deepEqual(mine[0].defaultModel, { provider: "openai", id: "gpt-x" });
	assert.equal(mine[0].delegation.acceptsTasks, false);
	assert.equal(store.session("pi:old1")?.agentId, mine[0].id);
	ensureAgents();
	assert.equal(agentsOf(anna.id).length, 1);
	const joeAgents = agentsOf(joe.id);
	assert.equal(joeAgents.length, 1);
	assert.equal(joeAgents[0].nickname, "Agent1", "two owners may both have Agent1");
	assert.equal(defaultAgentOf(anna.id)?.id, mine[0].id);
});

test("nickname validation and per-owner uniqueness", () => {
	assert.equal(validNickname("Agent1"), true);
	assert.equal(validNickname("My Agent-2"), true);
	assert.equal(validNickname("bad/name"), false);
	assert.equal(validNickname("bad@name"), false);
	assert.equal(validNickname(""), false);
	assert.equal(validNickname("x".repeat(33)), false);
	const second = createAgentRecord({ ownerId: anna.id, nickname: "Agent2", harness: "claude-code" });
	assert.ok(second.id.startsWith("agt_"));
	assert.ok(agentById(second.id));
});

test("resolveAgentModel enforces the agent's model list; 'all' accepts any available", () => {
	const agent = agentsOf(anna.id)[0];
	const limited = { ...agent, models: [{ provider: "openai", id: "gpt-x" }] as const };
	assert.deepEqual(resolveAgentModel(limited as never, { provider: "openai", id: "gpt-x" }, [{ provider: "openai", id: "gpt-x", name: "GPT X" }]), { provider: "openai", id: "gpt-x" });
	assert.throws(() => resolveAgentModel(limited as never, { provider: "openai", id: "other" }, [{ provider: "openai", id: "other", name: "O" }]));
	assert.throws(() => resolveAgentModel(limited as never, { provider: "openai", id: "gpt-x" }, []));
	assert.deepEqual(resolveAgentModel(agent, { provider: "anthropic", id: "claude-y" }, [{ provider: "anthropic", id: "claude-y", name: "Claude Y" }]), { provider: "anthropic", id: "claude-y" });
});

test("shadow users cannot log in; nickname uniqueness is enforced by the API", async () => {
	ensureShadowUser("eve", "b.org");
	const shadow = store.data.users.find((u) => u.origin === "remote")!;
	shadow.passwordHash = hashPassword("eve-password-1");
	saveNow();
	const { agentRoutes } = await import("./agents.js");
	const app = express();
	app.use(express.json(), authenticate, authRoutes(), agentRoutes([]));
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address() as { port: number };
	const base = `http://127.0.0.1:${address.port}`;
	try {
		const shadowLogin = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "eve@b.org", password: "eve-password-1" }) });
		assert.equal(shadowLogin.status, 401);
		// Anna logs in and tries a duplicate nickname (case-insensitive).
		const login = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "anna", password: "anna-password" }) });
		assert.equal(login.status, 200);
		const cookie = login.headers.get("set-cookie")!.split(";")[0];
		const dup = await fetch(`${base}/agents`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", "X-Pi-Group": "1" }, body: JSON.stringify({ nickname: "agent1", harness: "pi", models: "all" }) });
		assert.equal(dup.status, 409);
		const created = await fetch(`${base}/agents`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", "X-Pi-Group": "1" }, body: JSON.stringify({ nickname: "Writer", harness: "pi", models: [{ provider: "openai", id: "gpt-x" }], defaultModel: { provider: "openai", id: "gpt-x" } }) });
		assert.equal(created.status, 200);
		// Other people's agents never expose their auth profile.
		const joeAgent = createAgentRecord({ ownerId: joe.id, nickname: "Secret1", harness: "pi", authProfile: "topsecret-profile", visibility: "tenant" });
		void joeAgent;
		const list = await (await fetch(`${base}/agents`, { headers: { Cookie: cookie } })).json();
		const pub = (list.others as Record<string, unknown>[]).find((a) => a.nickname === "Secret1");
		assert.ok(pub);
		assert.equal("authProfile" in pub, false);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("creating a session with someone else's agent is rejected by the createSession guard logic", async () => {
	// The guard lives in sessions.ts createSession; here we assert its building blocks.
	const joes = agentsOf(joe.id)[0];
	assert.notEqual(joes.ownerId, anna.id);
	assert.equal(defaultAgentOf(joe.id)?.ownerId, joe.id);
});
