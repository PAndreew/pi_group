import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-primary-"));
process.env.DATA_DIR = path.join(dir, "data");
process.env.PI_SESSIONS_DIR = path.join(dir, "pi-sessions");
process.env.FS_ROOT = dir;

const { PiRpcAdapter, sessionDirFor } = await import("./harness/pi-rpc.js");
const { ClaudeCodeAdapter } = await import("./harness/claude-code.js");
const { fingerprints } = await import("./ledger/sync.js");
const { closeLedger, projectMessages, conversationByNativeKey } = await import("./ledger/index.js");
const { importAll } = await import("./ledger/import.js");
const { loadStore, store } = await import("./store.js");

after(() => { closeLedger(); rmSync(dir, { recursive: true, force: true }); });

const text = (t: string) => [{ type: "text", text: t }];

test("pi: materialize round-trips the active branch of a branched session file", async () => {
	const cwd = path.join(dir, "work");
	mkdirSync(sessionDirFor(cwd), { recursive: true });
	const records = [
		{ type: "session", id: "s1", cwd, timestamp: "2026-10-19T10:00:00Z" },
		{ type: "message", id: "a", parentId: null, timestamp: "2026-10-19T10:00:01Z", message: { role: "user", content: text("first"), timestamp: 1 } },
		{ type: "message", id: "b", parentId: "a", timestamp: "2026-10-19T10:00:02Z", message: { role: "assistant", content: text("one"), timestamp: 2 } },
		{ type: "message", id: "c", parentId: "b", timestamp: "2026-10-19T10:00:03Z", message: { role: "user", content: text("branch-off"), timestamp: 3 } },
		{ type: "message", id: "d", parentId: "a", timestamp: "2026-10-19T10:00:04Z", message: { role: "assistant", content: text("active"), timestamp: 4 } },
	];
	writeFileSync(path.join(sessionDirFor(cwd), "s.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
	const adapter = new PiRpcAdapter();
	const stored = await adapter.readSession("s1", cwd);
	assert.ok(stored);
	const fpsBefore = fingerprints(stored.messages);
	await adapter.materialize!("s1", cwd, stored.messages, {});
	const reread = await adapter.readSession("s1", cwd);
	assert.ok(reread);
	assert.deepEqual(fingerprints(reread.messages), fpsBefore);
});

test("claude code: materialize round-trips the transcript", async () => {
	const cwd = path.join(dir, "work2");
	mkdirSync(cwd, { recursive: true });
	const adapter = new ClaudeCodeAdapter(path.join(dir, "claude-root"));
	const id = randomUUID();
	const messages = [
		{ role: "user", content: text("hello"), timestamp: 1000 },
		{ role: "assistant", content: text("hi there"), timestamp: 1001 },
	];
	await adapter.materialize!(id, cwd, messages as never, { model: { provider: "claude-code", id: "claude-test" } });
	const stored = await adapter.readSession(id, cwd);
	assert.ok(stored);
	assert.deepEqual(fingerprints(stored.messages), fingerprints(messages as never));
});

test("importer is idempotent and dry-run writes nothing", async () => {
	loadStore();
	store.data.tenants = [{ id: "work", name: "Work", root: dir, chatFolder: path.join(dir, "chat"), memberIds: ["u1"] }];
	store.data.users = [{ id: "u1", username: "anna", passwordHash: "x", role: "member", createdAt: new Date().toISOString() }];
	const cwd = path.join(dir, "work3");
	mkdirSync(sessionDirFor(cwd), { recursive: true });
	const records = [
		{ type: "session", id: "s9", cwd, timestamp: "2026-10-19T10:00:00Z" },
		{ type: "message", id: "a", parentId: null, timestamp: "2026-10-19T10:00:01Z", message: { role: "user", content: text("import me"), timestamp: 1 } },
		{ type: "message", id: "b", parentId: "a", timestamp: "2026-10-19T10:00:02Z", message: { role: "assistant", content: text("imported"), timestamp: 2 } },
		{ type: "message", id: "c", parentId: "b", timestamp: "2026-10-19T10:00:03Z", message: { role: "user", content: text("side branch"), timestamp: 3 } },
		{ type: "message", id: "d", parentId: "a", timestamp: "2026-10-19T10:00:04Z", message: { role: "assistant", content: text("main line"), timestamp: 4 } },
	];
	writeFileSync(path.join(sessionDirFor(cwd), "s.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
	store.data.sessions["pi:s9"] = { tenantId: "work", key: "pi:s9", harness: "pi", id: "s9", cwd, ownerId: "u1", visibility: "private", shares: [], createdAt: new Date().toISOString() };
	const adapter = new PiRpcAdapter();
	const dry = await importAll([adapter], { dryRun: true, log: () => {} });
	assert.equal(dry.sessions, 1);
	assert.equal(conversationByNativeKey("pi:s9"), undefined, "dry run writes nothing");
	const first = await importAll([adapter], { dryRun: false, log: () => {} });
	assert.equal(first.sessions, 1);
	const conv = conversationByNativeKey("pi:s9")!;
	assert.ok(conv);
	const projected = projectMessages(conv.id).map((m) => (m.message.content as { text: string }[])[0].text);
	// pi's active leaf is the last entry (d, hanging off a): the projection is a -> d, while
	// the side branch (b -> c) still exists as events.
	assert.deepEqual(projected, ["import me", "main line"]);
	const second = await importAll([adapter], { dryRun: false, log: () => {} });
	assert.equal(second.sessions, 0);
});
