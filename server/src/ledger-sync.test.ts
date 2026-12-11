import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-sync-"));
process.env.DATA_DIR = path.join(dir, "data");
process.env.FS_ROOT = dir;

const { closeLedger, projectMessages, conversationByNativeKey, ledgerDb } = await import("./ledger/index.js");
const { syncSession, syncSessionEdit, syncChatMessage, syncChatEdit, fingerprints } = await import("./ledger/sync.js");
const { config } = await import("./config.js");

after(() => { closeLedger(); rmSync(dir, { recursive: true, force: true }); });

const meta = (key: string) => ({
	tenantId: "work", key, harness: "pi", id: key.split(":")[1], cwd: dir, ownerId: "u1",
	visibility: "private" as const, shares: [], createdAt: new Date().toISOString(),
	agentId: "agt_test1",
});

const turn = (u: string, a: string, ts: number) => ([
	{ role: "user", content: [{ type: "text", text: u }], timestamp: ts },
	{ role: "assistant", content: [{ type: "text", text: a }], timestamp: ts + 1, provider: "openai", model: "gpt-x" },
]);

const texts = (key: string) => projectMessages(conversationByNativeKey(key)!.id).map((m) => (m.message.content as { text: string }[]).map((b) => b.text ?? "").join(""));

test("ledgerMode off writes nothing and creates no database file", () => {
	const previous = config.ledgerMode;
	(config as { ledgerMode: string }).ledgerMode = "off";
	try {
		const m = meta("pi:off1");
		assert.deepEqual(syncSession(m as never, turn("a", "b", 1) as never), { appended: 0, branched: false });
		syncChatMessage("coff", "work", "u1", undefined, 1, { role: "user", content: [] } as never, { id: "u1" });
	} finally {
		(config as { ledgerMode: string }).ledgerMode = previous;
	}
	assert.equal(existsSync(path.join(dir, "data", "ledger.sqlite")), false, "off mode must not create the ledger database");
	assert.equal(conversationByNativeKey("pi:off1"), undefined);
});

test("syncSession appends new turns once; a second sync appends nothing", () => {
	const m = meta("pi:s1");
	const messages = [...turn("hi", "hello", 100), ...turn("again", "sure", 200)];
	assert.deepEqual(syncSession(m as never, messages as never), { appended: 4, branched: false });
	assert.deepEqual(texts("pi:s1"), ["hi", "hello", "again", "sure"]);
	assert.deepEqual(syncSession(m as never, messages as never), { appended: 0, branched: false });
	const projected = projectMessages(conversationByNativeKey("pi:s1")!.id);
	assert.equal(projected[1].agentId, "agt_test1");
	assert.deepEqual(projected[1].model, { provider: "openai", id: "gpt-x" });
});

test("diverged harness history branches; truncated history leaves", () => {
	const m = meta("pi:s2");
	syncSession(m as never, turn("a", "b", 100) as never);
	const branched = [...turn("a", "b", 100), ...turn("a2", "b2", 300)];
	// Replace the tail with a different branch (timestamps differ -> fingerprints differ).
	const diverged = [turn("a", "b", 100)[0], ...turn("x", "y", 400)];
	const result = syncSession(m as never, diverged as never);
	assert.equal(result.branched, true);
	assert.deepEqual(texts("pi:s2"), ["a", "x", "y"]);
	void branched;
	// Truncate: harness is now a strict prefix.
	const truncated = syncSession(m as never, [turn("a", "b", 100)[0]] as never);
	assert.equal(truncated.branched, true);
	assert.deepEqual(texts("pi:s2"), ["a"]);
});

test("Beezy edit arrives as an edit event; the next sync appends nothing", () => {
	const m = meta("pi:s3");
	syncSession(m as never, turn("hello", "world", 100) as never);
	const edited = { role: "user", content: [{ type: "text", text: "hello edited" }], timestamp: 100 };
	syncSessionEdit(m as never, 0, edited as never, "u1");
	assert.deepEqual(texts("pi:s3"), ["hello edited", "world"]);
	const now = [edited, turn("hello", "world", 100)[1]];
	assert.deepEqual(syncSession(m as never, now as never).appended, 0);
	// Delete (redact) then sync with the shorter harness list appends nothing.
	syncSessionEdit(m as never, 1, undefined, "u1");
	assert.deepEqual(texts("pi:s3"), ["hello edited"]);
	assert.equal(syncSession(m as never, [edited] as never).appended, 0);
});

test("chat sync: human + finished pi reply = 2 events; edit and redact apply", () => {
	syncChatMessage("c1", "work", "u1", undefined, 1, { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1, author: { id: "u1", username: "anna" } } as never, { id: "u1" });
	syncChatMessage("c1", "work", "u1", undefined, 2, { role: "assistant", content: [{ type: "text", text: "yo" }], timestamp: 2 } as never, undefined);
	syncChatMessage("c1", "work", "u1", undefined, 2, { role: "assistant", content: [{ type: "text", text: "yo" }], timestamp: 2 } as never, undefined);
	assert.deepEqual(texts("chat:c1"), ["hi", "yo"]);
	syncChatEdit("c1", 1, { role: "user", content: [{ type: "text", text: "hi!" }], timestamp: 1 } as never, "u1");
	assert.deepEqual(texts("chat:c1"), ["hi!", "yo"]);
	syncChatEdit("c1", 2, undefined, "u1");
	assert.deepEqual(texts("chat:c1"), ["hi!"]);
});


test("fingerprints are stable for identical histories and differ after edits", () => {
	const a = turn("x", "y", 5);
	assert.deepEqual(fingerprints(a as never), fingerprints(structuredClone(a) as never));
	const b = structuredClone(a);
	(b[0].content as { text: string }[])[0].text = "z";
	assert.notDeepEqual(fingerprints(a as never), fingerprints(b as never));
});

test("parity-style check: corrupting the ledger body is detectable", () => {
	const m = meta("pi:s4");
	syncSession(m as never, turn("keep", "this", 100) as never);
	const conv = conversationByNativeKey("pi:s4")!;
	const projected = projectMessages(conv.id);
	assert.deepEqual(projected.map((p) => p.fingerprint), fingerprints(turn("keep", "this", 100) as never));
	ledgerDb().prepare("UPDATE events SET body = ? WHERE conversation_id = ? AND type = 'message' AND seq = 2").run('{"message":{"role":"user","content":[{"type":"text","text":"tampered"}]}}', conv.id);
	const afterTamper = projectMessages(conv.id);
	assert.equal((afterTamper[0].message.content as { text: string }[])[0].text, "tampered");
});
