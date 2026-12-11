import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { call, startServer } from "./fixtures/two-servers.js";

function ledgerEvents(dataDir: string, nativeKey: string): { seq: number; type: string; body: string }[] {
	const file = path.join(dataDir, "ledger.sqlite");
	if (!existsSync(file)) return [];
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		const conv = db.prepare("SELECT id FROM conversations WHERE native_key = ?").get(nativeKey) as { id: string } | undefined;
		if (!conv) return [];
		return db.prepare("SELECT seq, type, body FROM events WHERE conversation_id = ? ORDER BY seq").all(conv.id) as { seq: number; type: string; body: string }[];
	} finally { db.close(); }
}

async function waitFor(fn: () => boolean, timeoutMs = 25_000): Promise<void> {
	const started = Date.now();
	for (;;) {
		try { if (fn()) return; } catch { /* db locked mid-write */ }
		if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for replication");
		await new Promise((r) => setTimeout(r, 400));
	}
}

for (const history of ["all", "none"] as const) test(`share a project across servers with ${history} history`, async () => {
	const a = await startServer("pa");
	const b = await startServer("pb");
	try {
		const cookieA = await a.login("admin", "admin-password");
		const cookieB = await b.login("admin", "admin-password");

		// Pair the servers.
		assert.equal((await call(a, cookieA, "POST", "/api/federation/peers", { domain: b.domain, tenants: ["work"] })).status, 200);
		assert.equal((await call(b, cookieB, "POST", `/api/federation/peers/${encodeURIComponent(a.domain)}/accept`, { tenants: ["work"] })).status, 200);

		// Joe lives on B; admin on A creates a project with a chat in it.
		const joeRes = await call(b, cookieB, "POST", "/api/users", { username: "joe", password: "joe-password-1", role: "member" });
		assert.equal(joeRes.status, 200, JSON.stringify(joeRes.json));
		const cookieJoe = await b.login("joe", "joe-password-1");

		const proj = await call(a, cookieA, "POST", "/api/projects", { name: "Shared Proj" });
		assert.equal(proj.status, 200, JSON.stringify(proj.json));
		const projectId = (proj.json as { project: { id: string } }).project.id;

		const chatRes = await call(a, cookieA, "POST", "/api/chats", { text: "hello room", userIds: [], pi: false, projectId });
		// A solo chat needs @pi or people; use a two-person chat instead (admin + a second A user).
		let chatId = (chatRes.json as { chat?: string }).chat;
		if (!chatId) {
			await call(a, cookieA, "POST", "/api/users", { username: "amy", password: "amy-password-1", role: "member" });
			const amy = await a.login("amy", "amy-password-1");
			const amyId = ((await call(a, amy, "GET", "/api/auth/me")).json as { user: { id: string } }).user.id;
			const chat2 = await call(a, cookieA, "POST", "/api/chats", { text: "hello room", userIds: [amyId], projectId });
			chatId = (chat2.json as { chat: string }).chat;
			assert.ok(chatId);
		}

		// Invite joe@b with the selected history.
		const invite = await call(a, cookieA, "POST", `/api/projects/${projectId}/federation/invite`, { member: `joe@${b.domain}`, access: "write", history });
		assert.equal(invite.status, 200, JSON.stringify(invite.json));

		// Joe sees and accepts the invite on B.
		const invites = await call(b, cookieJoe, "GET", "/api/federation/invites");
		const list = (invites.json as { invites: { id: string }[] }).invites;
		assert.equal(list.length, 1);
		assert.deepEqual((await call(b, cookieB, "GET", "/api/federation/invites")).json, { invites: [] });
		assert.equal((await call(b, cookieB, "POST", `/api/federation/invites/${list[0].id}/accept`, {})).status, 404);
		assert.equal((await call(b, cookieB, "POST", `/api/federation/invites/${list[0].id}/decline`, {})).status, 404);
		assert.equal(ledgerEvents(b.dataDir, `chat:${chatId}`).length, 0, "an invitation does not replicate the room before acceptance");
		const accept = await call(b, cookieJoe, "POST", `/api/federation/invites/${list[0].id}/accept`, {});
		assert.equal(accept.status, 200, JSON.stringify(accept.json));

		// A new message on A follows to B.
		const post = await call(a, cookieA, "POST", `/api/chats/${chatId}/messages`, { text: "second message" });
		assert.equal(post.status, 200, JSON.stringify(post.json));
		await waitFor(() => ledgerEvents(b.dataDir, `chat:${chatId}`).some((e) => e.body.includes("second message")));
		assert.equal(ledgerEvents(b.dataDir, `chat:${chatId}`).some((e) => e.type === "message" && e.body.includes("hello room")), history === "all");
	} finally {
		await a.close().catch(() => {});
		await b.close().catch(() => {});
	}
});
