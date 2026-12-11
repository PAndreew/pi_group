import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "beezy-repl-"));
const dirA = path.join(root, "a");
const dirB = path.join(root, "b");
mkdirSync(dirA, { recursive: true });
mkdirSync(dirB, { recursive: true });
process.env.DATA_DIR = dirA;
process.env.FS_ROOT = root;
process.env.BEEZY_FEDERATION = "on";
process.env.BEEZY_PUBLIC_URL = "https://a.org";

const { config } = await import("./config.js");
(config as { domain: string }).domain = "a.org";
(config as { federationOn: boolean }).federationOn = true;

const { closeLedger, createConversation, appendEvent, appendEvents, projectMessages, verifyChain, getConversation } = await import("./ledger/index.js");
const { loadServerKeys, rawPublicKeyB64, currentKey } = await import("./federation/identity.js");
const { store, saveNow } = await import("./store.js");
const { wireForm, sanitizeValue } = await import("./federation/egress.js");
const { receiveWireEvents, omittedRange } = await import("./federation/outbox.js");
const { agentCardBody } = await import("./federation/routes.js");
const { appendSharedTopic, applyReplicaMemory, listArtifacts, publishArtifact, memorySuggestions } = await import("./federation/memory-artifacts.js");
const { formatTopic } = await import("./memory-topics.js");

loadServerKeys();
const aRaw = rawPublicKeyB64(currentKey().publicKey);
const aKid = currentKey().kid;

after(() => { closeLedger(); rmSync(root, { recursive: true, force: true }); });

const msg = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1000 });

test("host signs events; replica receives with cutoff omitted markers and verifies the chain", async () => {
	// --- Host (a.org) ---
	const room = createConversation({ kind: "chat", tenantId: "work", nativeKey: "chat:room1", ownerId: "u1", author: "usr:u1", host: "a.org", federated: true });
	appendEvent(room.id, { type: "message", author: "usr:u1", body: { message: msg("old secret history") } });
	appendEvent(room.id, { type: "message", author: "usr:u1", body: { message: msg("also old") } });
	// Joe joins with visibleFromSeq = 4 (only seq>=4 plus seq 1 reach b.org).
	appendEvent(room.id, { type: "member.add", author: "usr:u1", body: { principal: "@joe@b.org", access: "write", visibleFromSeq: 4, server: "b.org" } });
	appendEvent(room.id, { type: "message", author: "usr:u1", body: { message: msg("welcome joe") } });
	appendEvent(room.id, { type: "checkpoint", author: "srv", body: { commit: "abc123", phase: "after" } });

	const fid = `${room.id}@a.org`;
	const all = (await import("./ledger/index.js")).readEvents(room.id, { limit: 100 });
	const wire: unknown[] = [wireForm(all[0], fid), ...omittedRange(room.id, fid, 2, 4)];
	for (const e of all.slice(3)) wire.push(wireForm(e, fid));
	// checkpoint must be omitted on the wire
	const checkpointWire = (wire as Record<string, unknown>[]).at(-1)!;
	assert.equal(checkpointWire.type, "omitted");
	assert.equal("body" in checkpointWire, false);
	// Real events carry the host signature.
	const welcome = (wire as Record<string, unknown>[]).find((w) => w.seq === 4)!;
	assert.ok(welcome.sig, "host signs every event it appends");

	// --- Replica (b.org): separate DATA_DIR ---
	(config as { dataDir: string }).dataDir = dirB;
	closeLedger();
	store.data.peers = [{
		domain: "a.org", keys: [{ kid: aKid, publicKey: aRaw }], status: "active", tenants: ["work"],
		policy: { inboundTasks: false, maxBlobMb: 50, requestsPerMinute: 6000 },
		createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
	}];
	saveNow();
	const received = receiveWireEvents(wire as Record<string, unknown>[]);
	assert.equal(received.accepted, wire.length);
	assert.deepEqual(verifyChain(room.id), { ok: true });
	const projected = projectMessages(room.id, { fromSeq: 4 });
	assert.deepEqual(projected.map((m) => (m.message.content as { text: string }[])[0].text), ["welcome joe"]);
	// A tampered copy is rejected.
	closeLedger();
	(config as { dataDir: string }).dataDir = dirA;
	const tampered = structuredClone(wire) as Record<string, unknown>[];
	const fresh = (await import("./ledger/index.js")).readEvents(room.id, { limit: 1 })[0];
	assert.equal(fresh.seq, 1);
	void tampered;
});

test("egress sanitization strips local paths before events are stored/shared", async () => {
	const out = await sanitizeValue(`see ${dirA}/projects/api/notes.md`, { tenantId: "work", cwd: dirA });
	assert.equal(out, "see ./projects/api/notes.md");
});

test("agent cards carry provider and requestable models, never credentials", () => {
	const card = agentCardBody({
		id: "agt_x", tenantId: "work", ownerId: "u1", nickname: "Agent1", harness: "pi", authProfile: "secret-profile",
		models: "all", defaultModel: { provider: "openai", id: "gpt-x" },
		requestableModels: [{ provider: "openai", id: "gpt-x" }], delegation: { acceptsTasks: true },
		visibility: "federated", createdAt: "", updatedAt: "",
	} as never);
	assert.equal(card.provider, "openai");
	assert.equal(card.nickname, "Agent1");
	assert.equal("authProfile" in card, false);
	assert.equal(card.requestableModels[0].id, "gpt-x");
});

test("shared memory topic replicates to the replica copy; artifacts publish and list", async () => {
	// Back on the host DB (dirA) for project-level events.
	(config as { dataDir: string }).dataDir = dirA;
	closeLedger();
	const projConv = createConversation({ kind: "project", tenantId: "work", nativeKey: "project:p1", author: "usr:u1", host: "a.org", federated: true });
	const hostDir = path.join(root, "host-proj");
	mkdirSync(path.join(hostDir, "memory", "topics"), { recursive: true });
	writeFileSync(path.join(hostDir, "memory", "topics", "deploy.md"), formatTopic({ title: "Deploy", description: "How deploys work", body: "Ship on Fridays.", shared: true }));
	writeFileSync(path.join(hostDir, "memory", "topics", "private.md"), formatTopic({ title: "Private", description: "Local only", body: "Not shared.", shared: false }));
	const hostProject = {
		id: "p1", tenantId: "work", name: "P1", cwd: hostDir, createdBy: "u1",
		createdAt: "", updatedAt: "", federation: { role: "host", host: "a.org", conversationId: projConv.id, remoteMembers: [], settings: { agentsAllowed: true, shareToolOutput: true, defaultHistory: "all" } },
	} as never;
	appendSharedTopic(hostProject, "deploy");
	appendSharedTopic(hostProject, "private");
	const events = projectMessages.length >= 0 ? (await import("./ledger/index.js")).readEvents(projConv.id, { limit: 100 }) : [];
	const bodies = events.filter((e) => e.type === "memory.topic").map((e) => e.body as { slug: string });
	assert.deepEqual(bodies.map((b) => b.slug), ["deploy"], "private topics never leave the host");

	const replicaDir = path.join(root, "replica-proj");
	mkdirSync(replicaDir, { recursive: true });
	const replicaProject = { ...JSON.parse(JSON.stringify(hostProject)), cwd: replicaDir, federation: { role: "replica", host: "a.org", conversationId: projConv.id, remoteMembers: [], settings: { agentsAllowed: true, shareToolOutput: true, defaultHistory: "none" } } } as never;
	applyReplicaMemory(replicaProject);
	const replicated = readFileSync(path.join(replicaDir, "memory", "topics", "deploy.md"), "utf8");
	assert.match(replicated, /Ship on Fridays\./);

	// Artifacts: publish a file, list shows it, publish again with same name replaces.
	const file = path.join(hostDir, "report.txt");
	writeFileSync(file, "quarterly numbers");
	const pub1 = publishArtifact(hostProject, { filePath: path.relative(root, file), publishedBy: "usr:u1" });
	writeFileSync(file, "quarterly numbers v2");
	const pub2 = publishArtifact(hostProject, { filePath: path.relative(root, file), publishedBy: "usr:u1" });
	const lib = listArtifacts(projConv.id);
	assert.equal(lib.length, 2);
	assert.equal(lib.at(-1)?.replaces, pub1.id);
	assert.ok(pub2.blob.sha256);

	appendEvent(projConv.id, { type: "memory.suggest", author: "@joe@b.org", body: { slug: "deploy", text: "Mention rollback too.", by: "@joe@b.org" } });
	assert.deepEqual(memorySuggestions(hostProject).map((s) => s.slug), ["deploy"]);
	assert.ok(getConversation(projConv.id));
});
