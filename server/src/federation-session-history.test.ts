import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { call, startServer } from "./fixtures/two-servers.js";

const projectId = "history-fixture";
test("accepted replicas list and open seven-day session history past the first batch", async () => {
	const host = await startServer("history-host", ({ dataDir, fsRoot }) => {
		execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
			import { loadStore, store, saveNow } from './src/store.ts';
			import { createConversation, appendEvents } from './src/ledger/ledger.ts';
			import { mkdirSync } from 'node:fs';
			loadStore();
			const ownerId = store.data.users[0].id;
			const cwd = process.env.FS_ROOT + '/history';
			mkdirSync(cwd, { recursive: true });
			const now = Date.now(), at = new Date(now).toISOString();
			store.data.projects.push({ id: '${projectId}', tenantId: 'work', name: 'History fixture', cwd, createdBy: ownerId, createdAt: at, updatedAt: at });
			store.data.sessions['pi:history'] = { key: 'pi:history', id: 'history', harness: 'pi', name: 'Imported session', cwd, projectId: '${projectId}', tenantId: 'work', ownerId, createdAt: at, visibility: 'private', shares: [] };
			saveNow();
			const c = createConversation({ kind: 'session', nativeKey: 'pi:history', projectId: '${projectId}', tenantId: 'work', author: 'srv' });
			appendEvents(c.id, Array.from({ length: 225 }, (_, index) => {
				const timestamp = now - (index === 0 ? 8 * 86400_000 : 1000);
				return { type: 'message', author: 'srv', createdAt: new Date(timestamp).toISOString(), body: { message: { role: 'user', timestamp, content: [{ type: 'text', text: 'fixture message ' + index + '!' }] } } };
			}));
		`], { env: { ...process.env, DATA_DIR: dataDir, FS_ROOT: fsRoot, BEEZY_FEDERATION: "off" } });
	});
	const replica = await startServer("history-replica");
	try {
		const a = await host.login("admin", "admin-password");
		const b = await replica.login("admin", "admin-password");
		assert.equal((await call(host, a, "POST", "/api/federation/peers", { domain: replica.domain, tenants: ["work"] })).status, 200);
		assert.equal((await call(replica, b, "POST", `/api/federation/peers/${encodeURIComponent(host.domain)}/accept`, { tenants: ["work"] })).status, 200);
		const invitation = await call(host, a, "POST", `/api/projects/${projectId}/federation/invite`, { member: `admin@${replica.domain}`, history: { days: 7 }, access: "write" });
		assert.equal(invitation.status, 200, JSON.stringify(invitation.json));
		const inviteId = (invitation.json as { inviteId: string }).inviteId;
		assert.equal((await call(replica, b, "POST", `/api/federation/invites/${inviteId}/accept`, {})).status, 200);
		const list = await call(replica, b, "GET", `/api/chats?project=${projectId}`);
		const items = (list.json as { chats: { title: string; id: string }[] }).chats;
		assert.equal(items.length, 1, JSON.stringify(list.json));
		assert.equal(items[0].title, "Imported session");
		const key = encodeURIComponent(items[0].id);
		const summary = await call(replica, b, "GET", `/api/sessions/${key}`);
		assert.equal((summary.json as { session: { access: string } }).session.access, "read");
		await call(replica, b, "POST", "/api/users", { username: "outsider", password: "fixture-password", role: "member" });
		const outsider = await replica.login("outsider", "fixture-password");
		assert.equal((await call(replica, outsider, "GET", `/api/sessions/${key}`)).status, 404);
		const stream = await fetch(`${replica.base}/api/sessions/${key}/events`, { headers: { Cookie: b } });
		assert.equal(stream.status, 200);
		const reader = stream.body!.getReader();
		const decoder = new TextDecoder();
		let text = "";
		while (!text.includes("fixture message 224!")) {
			const next = await reader.read();
			if (next.done) break;
			text += decoder.decode(next.value, { stream: true });
			if (/data: .*\n\n/.test(text)) break;
		}
		await reader.cancel();
		assert.match(text, /fixture message 224!/);
		assert.match(text, /fixture message 1!/);
		assert.doesNotMatch(text, /fixture message 0!/);
	} finally {
		await host.close();
		await replica.close();
	}
});
