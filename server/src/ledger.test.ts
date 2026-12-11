import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-ledger-"));
process.env.DATA_DIR = dir;

const {
	canonicalJson, ulid, closeLedger, createConversation, appendEvents, appendEvent,
	verifyChain, projectMessages, projectMeta, setCursor, getCursor, readEvents,
	externalizeBlobs, inlineBlobs, putBlob, blobPath, ledgerDb,
} = await import("./ledger/index.js");

after(() => { closeLedger(); rmSync(dir, { recursive: true, force: true }); });

const msg = (text: string, role = "user") => ({ role, content: [{ type: "text", text }], timestamp: 1000 });

function conv() {
	return createConversation({ kind: "session", tenantId: "work", nativeKey: `pi:t${ulid()}`, author: "usr:u1" });
}

test("canonicalJson sorts keys recursively, drops undefined, throws on NaN and cycles", () => {
	assert.equal(canonicalJson({ b: 1, a: { d: undefined, c: [2, undefined] } }), '{"a":{"c":[2,null]},"b":1}');
	assert.equal(canonicalJson({ x: 1, y: 2 }), canonicalJson({ y: 2, x: 1 }));
	assert.throws(() => canonicalJson(Number.NaN));
	const cyclic: Record<string, unknown> = {};
	cyclic.self = cyclic;
	assert.throws(() => canonicalJson(cyclic));
	assert.throws(() => canonicalJson(10n as unknown));
});

test("ulid is 26 chars of the Crockford alphabet and sorts by time", () => {
	const a = ulid(1000);
	const b = ulid(1002);
	assert.equal(a.length, 26);
	assert.match(a, /^[0-9A-Z]{26}$/);
	assert.ok(a < b);
});

test("createConversation appends conversation.created at seq 1 and is idempotent by nativeKey", () => {
	const c1 = createConversation({ kind: "session", tenantId: "work", nativeKey: "pi:same", author: "usr:u1" });
	const c2 = createConversation({ kind: "session", tenantId: "work", nativeKey: "pi:same", author: "usr:u1" });
	assert.equal(c1.id, c2.id);
	const events = readEvents(c1.id);
	assert.equal(events.length, 1);
	assert.equal(events[0].type, "conversation.created");
	assert.equal(events[0].seq, 1);
});

test("appendEvents assigns seq and hash chain; verifyChain passes", () => {
	const c = conv();
	const [e1, e2, e3] = appendEvents(c.id, [
		{ type: "message", author: "usr:u1", body: { message: msg("a") } },
		{ type: "message", author: "srv", body: { message: msg("b", "assistant") } },
		{ type: "message", author: "usr:u1", body: { message: msg("c") } },
	]);
	assert.deepEqual([e1.seq, e2.seq, e3.seq], [2, 3, 4]);
	assert.equal(e2.prevHash, e1.hash);
	assert.equal(e3.prevHash, e2.hash);
	assert.deepEqual(verifyChain(c.id), { ok: true });
});

test("tampering with a stored body breaks verifyChain at that seq", () => {
	const c = conv();
	appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("x") } });
	ledgerDb().prepare("UPDATE events SET body = ? WHERE conversation_id = ? AND seq = 2").run('{"message":{"role":"user","content":"hacked"}}', c.id);
	const result = verifyChain(c.id);
	assert.equal(result.ok, false);
	if (!result.ok) assert.equal(result.seq, 2);
});

test("dedupe makes appends idempotent", () => {
	const c = conv();
	const draft = { type: "message" as const, author: "usr:u1", body: { message: msg("once") }, dedupe: "d1" };
	const first = appendEvent(c.id, draft);
	const second = appendEvent(c.id, draft);
	assert.equal(first.id, second.id);
	assert.equal(readEvents(c.id).filter((e) => e.type === "message").length, 1);
});

test("invalid body throws and rolls back the whole batch", () => {
	const c = conv();
	assert.throws(() => appendEvents(c.id, [
		{ type: "message", author: "usr:u1", body: { message: msg("good") } },
		{ type: "message", author: "usr:u1", body: { message: { content: [] } as never } },
	]));
	assert.equal(readEvents(c.id).filter((e) => e.type === "message").length, 0);
});

test("branching: parentId branches and leaf events retarget the active branch", () => {
	const c = conv();
	const A = appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("A") } });
	const B = appendEvent(c.id, { type: "message", author: "srv", body: { message: msg("B", "assistant") } });
	const C = appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("C") } });
	const texts = () => projectMessages(c.id).map((m) => (m.message.content as { text: string }[])[0].text);
	assert.deepEqual(texts(), ["A", "B", "C"]);
	const D = appendEvent(c.id, { type: "message", author: "srv", parentId: B.id, body: { message: msg("D", "assistant") } });
	assert.deepEqual(texts(), ["A", "B", "D"]);
	appendEvent(c.id, { type: "leaf", author: "srv", body: { eventId: C.id } });
	assert.deepEqual(texts(), ["A", "B", "C"]);
	appendEvent(c.id, { type: "message", author: "srv", body: { message: msg("E", "assistant") } });
	assert.deepEqual(texts(), ["A", "B", "C", "E"]);
	void D;
});

test("edits and redactions project correctly, including redacting an edit", () => {
	const c = conv();
	const A = appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("A") } });
	const B = appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("B") } });
	const edit1 = appendEvent(c.id, { type: "edit", author: "usr:u1", body: { target: B.id, message: msg("B1") } });
	appendEvent(c.id, { type: "edit", author: "usr:u1", body: { target: B.id, message: msg("B2") } });
	const texts = () => projectMessages(c.id).map((m) => (m.message.content as { text: string }[])[0].text);
	assert.deepEqual(texts(), ["A", "B2"]);
	assert.equal(projectMessages(c.id)[1].edited, true);
	appendEvent(c.id, { type: "redact", author: "usr:u1", body: { target: edit1.id } });
	// Redacting the FIRST edit leaves the second edit in force.
	assert.deepEqual(texts(), ["A", "B2"]);
	appendEvent(c.id, { type: "redact", author: "usr:u1", body: { target: B.id } });
	assert.deepEqual(texts(), ["A"]);
	void A;
});

test("fromSeq cutoff drops earlier messages", () => {
	const c = conv();
	appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("one") } });
	const second = appendEvent(c.id, { type: "message", author: "usr:u1", body: { message: msg("two") } });
	const texts = projectMessages(c.id, { fromSeq: second.seq }).map((m) => (m.message.content as { text: string }[])[0].text);
	assert.deepEqual(texts, ["two"]);
});

test("blobs: large images externalize and inline round-trip; small stay inline", () => {
	const big = Buffer.alloc(20 * 1024, 7).toString("base64");
	const small = Buffer.alloc(1024, 3).toString("base64");
	const message = { role: "user", content: [{ type: "image", data: big, mimeType: "image/png" }, { type: "image", data: small, mimeType: "image/png" }] };
	const external = externalizeBlobs(message as never) as unknown as { content: Record<string, unknown>[] };
	assert.equal(typeof external.content[0].blob, "string");
	assert.equal(external.content[0].data, undefined);
	assert.equal(external.content[1].data, small);
	assert.ok(existsSync(blobPath(external.content[0].blob as string)));
	const restored = inlineBlobs(external as never) as unknown as { content: Record<string, unknown>[] };
	assert.equal(restored.content[0].data, big);
	const stored = putBlob(new Uint8Array([1, 2, 3]), "text/plain");
	assert.equal(stored.size, 3);
	assert.ok(existsSync(blobPath(stored.sha256)));
});

test("projectMeta merges fields and null clears projectId", () => {
	const c = conv();
	appendEvent(c.id, { type: "meta", author: "srv", body: { title: "One", projectId: "p1" } });
	appendEvent(c.id, { type: "meta", author: "srv", body: { title: "Two", projectId: null, thinkingLevel: "high" } });
	const meta = projectMeta(c.id);
	assert.equal(meta.title, "Two");
	assert.equal(meta.projectId, null);
	assert.equal(meta.thinkingLevel, "high");
});

test("cursors round-trip and default to 0", () => {
	const c = conv();
	assert.equal(getCursor(c.id, "usr:u1"), 0);
	setCursor(c.id, "usr:u1", 7);
	assert.equal(getCursor(c.id, "usr:u1"), 7);
	setCursor(c.id, "usr:u1", 9);
	assert.equal(getCursor(c.id, "usr:u1"), 9);
});
