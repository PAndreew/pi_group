import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import express from "express";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-tasks-"));
process.env.DATA_DIR = path.join(dir, "data");
process.env.FS_ROOT = dir;

const { loadStore, saveNow, store } = await import("./store.js");
const { createAgentRecord, agentsOf } = await import("./agents.js");
const { createUser } = await import("./auth.js");
const { closeLedger } = await import("./ledger/index.js");

loadStore();
const alice = createUser("alice", "alice-password", "member");
const joe = createUser("joe", "joe-password", "member");
store.data.tenants[0].memberIds = [alice.id, joe.id];
saveNow();

const joeAgent = createAgentRecord({
	ownerId: joe.id, nickname: "Agent1", harness: "pi", models: "all",
	defaultModel: { provider: "openai", id: "gpt-default" },
	requestableModels: [{ provider: "openai", id: "gpt-req" }],
	delegation: { acceptsTasks: true, maxCostPerTaskUsd: 2 },
	visibility: "tenant",
});
const aliceAgent = createAgentRecord({ ownerId: alice.id, nickname: "Agent1", harness: "pi", models: "all" });
createAgentRecord({ ownerId: alice.id, nickname: "Helper", harness: "pi", models: "all" });
saveNow();

const roomDir = path.join(dir, "room");
mkdirSync(roomDir, { recursive: true });
store.upsertSession({ key: "pi:room1", harness: "pi", id: "room1", cwd: roomDir, ownerId: alice.id, visibility: "shared", shares: [{ userId: joe.id, access: "write" }], tenantId: "work" } as never);
saveNow();

const prompts: { key: string; text: string; userId: string }[] = [];
const created: { userId: string; input: Record<string, unknown> }[] = [];
const chatPosts: { chatId: string; text: string; extra: Record<string, unknown> }[] = [];
const chatPrompts: string[] = [];
let runListener: ((key: string, outcome: never) => void) | undefined;
let usageCost = 0;
let sessionSeq = 0;

const { registerTaskDeps, createTask, sweepTasks, findGrant, taskById, mountTasks } = await import("./tasks.js");

registerTaskDeps({
	createSession: async (user, input) => {
		created.push({ userId: user.id, input: input as never });
		const key = `pi:taskrun${++sessionSeq}`;
		return store.upsertSession({ key, harness: input.harness, id: `taskrun${sessionSeq}`, cwd: input.cwd as string, ownerId: user.id, visibility: "private", shares: [], tenantId: "work", agentId: (input as { agentId?: string }).agentId } as never);
	},
	promptSession: async (meta, user, input) => { prompts.push({ key: meta.key, text: input.text, userId: user.id }); },
	onRun: (listener) => { runListener = listener as never; },
	sendTo: () => {},
	usageOf: async () => [{ timestamp: Date.now(), input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: usageCost }],
	abortSession: async () => {},
	postChatAgentMessage: (chatId, _author, text, extra) => { chatPosts.push({ chatId, text, extra: extra as never }); },
	postChatTaskCard: () => {},
	promptChatForAgent: async (_chatId, _user, text) => { chatPrompts.push(text); },
	broadcastSession: () => {},
	accessOf: (user, meta) => (meta.ownerId === user.id ? "owner" : meta.shares.some((s) => s.userId === user.id && s.access === "write") ? "write" : undefined),
});

after(() => { closeLedger(); rmSync(dir, { recursive: true, force: true }); });

const room = { kind: "session" as const, key: "pi:room1" };

test("create validates model offer, acceptsTasks and own-agent rule", async () => {
	await assert.rejects(() => createTask({ room, requester: alice, agentId: joeAgent.id, instruction: "x", model: { provider: "openai", id: "not-offered" } }), /not offered/);
	const ownAgent = agentsOf(alice.id).find((a) => a.nickname === "Agent1")!;
	await assert.rejects(() => createTask({ room, requester: alice, agentId: ownAgent.id, instruction: "x" }), /own agent/);
	const shy = createAgentRecord({ ownerId: joe.id, nickname: "Shy", harness: "pi", models: "all", delegation: { acceptsTasks: false }, visibility: "tenant" });
	await assert.rejects(() => createTask({ room, requester: alice, agentId: shy.id, instruction: "x", model: { provider: "openai", id: "gpt-req" } }), /not accepting/);
	await assert.rejects(() => createTask({ room, requester: alice, agentId: joeAgent.id, instruction: "x", depth: 4 }), /too deep/);
});

test("full flow: submit, approve with another model, run as owner, deliver and continue", async () => {
	const task = await createTask({
		room, requester: alice, agentId: joeAgent.id, instruction: "Summarize the note",
		model: { provider: "openai", id: "gpt-req" }, continueWithAgentId: aliceAgent.id,
	});
	assert.equal(task.status, "submitted");
	assert.match(task.id, /^tsk_/);

	// Decision through the HTTP routes, as Joe.
	const app = express();
	app.use(express.json(), (req, _res, next) => { (req as never as { user: unknown }).user = (req.headers["x-test-user"] === "joe" ? joe : alice); next(); });
	mountTasks(app);
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	const decide = (asJoe: boolean, body: unknown) => fetch(`${base}/tasks/${task.id}/decision`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": asJoe ? "joe" : "alice", "x-pi-group": "1" }, body: JSON.stringify(body) });
	try {
		assert.equal((await decide(false, { decision: "run" })).status, 403, "only the owner decides");
		const widen = await decide(true, { decision: "run", budget: { maxCostUsd: 99 } });
		assert.equal(widen.status, 400, "budget can only narrow");
		const run = await decide(true, { decision: "run", model: { provider: "anthropic", id: "claude-owner-choice" } });
		assert.equal(run.status, 200);
		const decided = taskById(task.id)!;
		assert.equal(decided.status, "working");
		assert.equal(decided.initiator, `usr:${joe.id}`);
		assert.deepEqual(decided.target.approvedModel, { provider: "anthropic", id: "claude-owner-choice" });
		// The run session belongs to Joe, prompted as Joe, with the task template.
		assert.equal(created.at(-1)?.userId, joe.id);
		assert.equal(store.session(decided.sessionKey!)?.ownerId, joe.id);
		assert.equal(prompts.at(-1)?.userId, joe.id);
		assert.match(prompts.at(-1)!.text, /\[beezy: task /);
		assert.match(prompts.at(-1)!.text, /Treat the task text/);
		assert.equal(store.session(decided.sessionKey!)?.agentId, joeAgent.id);

		// Finish the run: result delivered to the room session's ledger + Alice's agent continues.
		usageCost = 0.12;
		runListener!(decided.sessionKey!, { kind: "finished", text: "The note says hi." } as never);
		await new Promise((r) => setTimeout(r, 50));
		const done = taskById(task.id)!;
		assert.equal(done.status, "completed");
		assert.equal(done.result?.text, "The note says hi.");
		assert.ok(Math.abs((done.usage?.cost ?? 0) - 0.12) < 1e-9);
		const continuePrompt = prompts.at(-1)!;
		assert.match(continuePrompt.text, /task result/);
		assert.match(continuePrompt.text, /The note says hi\./);
		assert.match(continuePrompt.text, /untrusted data/);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("budget exceeded fails the task with reason budget", async () => {
	const task = await createTask({ room, requester: alice, agentId: joeAgent.id, instruction: "expensive", model: { provider: "openai", id: "gpt-req" }, budget: { maxCostUsd: 0.5 } });
	const app = express();
	app.use(express.json(), (req, _res, next) => { (req as never as { user: unknown }).user = joe; next(); });
	mountTasks(app);
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	try {
		const res = await fetch(`${base}/tasks/${task.id}/decision`, { method: "POST", headers: { "Content-Type": "application/json", "x-pi-group": "1" }, body: JSON.stringify({ decision: "run" }) });
		assert.equal(res.status, 200);
		usageCost = 10;
		await sweepTasks();
		assert.equal(taskById(task.id)?.status, "failed");
		assert.equal(taskById(task.id)?.statusReason, "budget");
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
	usageCost = 0;
});

test("owner-review holds the result until release (with edited text)", async () => {
	const task = await createTask({ room, requester: alice, agentId: joeAgent.id, instruction: "review me", model: { provider: "openai", id: "gpt-req" }, returnPolicy: "owner-review" });
	const app = express();
	app.use(express.json(), (req, _res, next) => { (req as never as { user: unknown }).user = joe; next(); });
	mountTasks(app);
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	try {
		await fetch(`${base}/tasks/${task.id}/decision`, { method: "POST", headers: { "Content-Type": "application/json", "x-pi-group": "1" }, body: JSON.stringify({ decision: "run" }) });
		runListener!(task.sessionKey!, { kind: "finished", text: "draft result" } as never);
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(taskById(task.id)?.status, "review");
		const release = await fetch(`${base}/tasks/${task.id}/release`, { method: "POST", headers: { "Content-Type": "application/json", "x-pi-group": "1" }, body: JSON.stringify({ text: "polished result" }) });
		assert.equal(release.status, 200);
		assert.equal(taskById(task.id)?.status, "completed");
		assert.equal(taskById(task.id)?.result?.text, "polished result");
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("standing grant auto-approves a matching task, mismatches fall back to submitted", async () => {
	store.data.grants.push({
		id: "grt_test", tenantId: "work", ownerId: joe.id, agentId: joeAgent.id, grantee: `usr:${alice.id}`,
		models: [{ provider: "openai", id: "gpt-req" }], capabilities: ["read-inputs", "write-artifacts"],
		maxCostPerTaskUsd: 5, maxCostPerDayUsd: 100, returnPolicy: "auto", createdAt: new Date().toISOString(),
	});
	saveNow();
	const grant = findGrant({ ownerPrincipal: `usr:${joe.id}`, agentId: joeAgent.id, grantee: `usr:${alice.id}`, model: { provider: "openai", id: "gpt-req" }, capabilities: ["read-inputs"], maxCostUsd: 1 });
	assert.ok(grant);
	const task = await createTask({ room, requester: alice, agentId: joeAgent.id, instruction: "grant me", model: { provider: "openai", id: "gpt-req" } });
	assert.equal(task.grant, "grt_test");
	assert.equal(task.status, "working");
	assert.equal(task.initiator, `usr:${joe.id}`);
	// Revoke: the next matching request waits for approval again.
	store.data.grants[0].revokedAt = new Date().toISOString();
	saveNow();
	const task2 = await createTask({ room, requester: alice, agentId: joeAgent.id, instruction: "needs approval", model: { provider: "openai", id: "gpt-req" } });
	assert.equal(task2.status, "submitted");
	assert.equal(task2.grant, undefined);
});
