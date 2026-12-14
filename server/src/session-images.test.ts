import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import type { HarnessAdapter } from "./harness/types.js";

test("viewers get session images as references, served with access checks and as thumbnails", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-session-images-"));
	process.env.DATA_DIR = dir;
	process.env.FS_ROOT = dir;
	const { authenticate, authRoutes, createUser } = await import("./auth.js");
	const { loadStore, store } = await import("./store.js");
	const { sessionRoutes } = await import("./sessions.js");
	const { stopImageWorker } = await import("./images.js");
	loadStore();
	const owner = createUser("img-owner", "test-password", "member");
	const stranger = createUser("img-stranger", "test-password", "member");

	const photon: typeof import("@silvia-odwyer/photon-node") = createRequire(import.meta.url)("@silvia-odwyer/photon-node");
	const px = new Uint8Array(1600 * 1000 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 2654435761) >>> 24));
	const png = new photon.PhotonImage(px, 1600, 1000).get_bytes();
	const data = Buffer.from(png).toString("base64");
	const messages = [
		{ role: "user", content: [{ type: "text", text: "look" }], timestamp: 1 },
		{ role: "toolResult", toolCallId: "t1", toolName: "browser_screenshot", content: [{ type: "image", data, mimeType: "image/png" }], timestamp: 2 },
	];
	const adapter = {
		id: "fake",
		live: () => undefined,
		readSession: async () => ({ messages }),
		liveSessions: () => [],
	} as unknown as HarnessAdapter;
	store.upsertSession({ harness: "fake", cwd: dir, key: "fake:shots", id: "shots", ownerId: owner.id });

	const app = express();
	app.use(express.json(), authenticate, authRoutes(), sessionRoutes([adapter]));
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}`;
	const login = async (username: string) => {
		const res = await fetch(`${url}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "test-password" }) });
		return res.headers.get("set-cookie")!.split(";")[0];
	};
	const get = (cookie: string, route: string, signal?: AbortSignal) => fetch(`${url}${route}`, { signal, headers: { Cookie: cookie, "X-Pi-Group": "1" } });
	const stream = new AbortController();
	try {
		const cookie = await login(owner.username);
		const events = await get(cookie, "/sessions/fake%3Ashots/events", stream.signal);
		const reader = events.body!.getReader();
		let text = "";
		while (!text.includes('"type":"state"') || !text.slice(text.indexOf('"type":"state"')).includes("\n\n")) {
			const { value, done } = await reader.read();
			if (done) break;
			text += new TextDecoder().decode(value);
		}
		assert.ok(!text.includes(data.slice(0, 200)), "no inline base64 on the wire");
		const line = text.split("\n").find((l) => l.startsWith("data: ") && l.includes('"type":"state"'))!;
		const state = JSON.parse(line.slice(6)).state;
		const block = state.messages[1].content[0];
		assert.equal(block.data, undefined);
		assert.equal(block.mimeType, "image/png");
		assert.deepEqual([block.width, block.height], [1600, 1000]);
		assert.match(block.url, /^\/api\/sessions\/fake%3Ashots\/images\/[0-9a-f]{64}$/);
		const route = block.url.replace(/^\/api/, "");

		const full = await get(cookie, route);
		assert.equal(full.status, 200);
		assert.equal(full.headers.get("content-type"), "image/png");
		assert.match(full.headers.get("cache-control") ?? "", /immutable/);
		assert.ok(Buffer.from(await full.arrayBuffer()).equals(Buffer.from(png)));

		const thumb = await get(cookie, `${route}?size=s`);
		assert.equal(thumb.status, 200);
		assert.equal(thumb.headers.get("content-type"), "image/jpeg");
		const thumbBytes = new Uint8Array(await thumb.arrayBuffer());
		assert.ok(thumbBytes.length < png.length / 4, `thumbnail ${thumbBytes.length} B vs ${png.length} B`);

		assert.equal((await get(cookie, route.replace(/[0-9a-f]{64}$/, "0".repeat(64)))).status, 404);
		const other = await login(stranger.username);
		assert.notEqual((await get(other, route)).status, 200, "no access without access to the session");
	} finally {
		stream.abort();
		server.closeAllConnections();
		server.close();
		await stopImageWorker();
		try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the ledger open */ }
	}
});
