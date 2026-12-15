import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import type { HarnessAdapter } from "./harness/types.js";

test("an agent session can select a model from the caller's Lithos vault profile", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-lithos-test-"));
	process.env.DATA_DIR = process.env.FS_ROOT = dir;
	const { authenticate, authRoutes, createUser } = await import("./auth.js");
	const { createAgentRecord } = await import("./agents.js");
	const { platform, setPlatform } = await import("./ports/index.js");
	const { loadStore, saveNow, store } = await import("./store.js");
	const { sessionRoutes } = await import("./sessions.js");
	loadStore();
	const user = createUser("test-owner", "test-password", "member");
	const model = { provider: "lithosai", id: "deepseek-ai/DeepSeek-V4.1-Flash-ultra" };
	const agent = createAgentRecord({ ownerId: user.id, harness: "pi", nickname: "Agent1", models: [model] });
	const basePlatform = platform();
	let hasKey = true;
	setPlatform({ ...basePlatform, secrets: { ...basePlatform.secrets, configured: () => true,
		list: async namespace => hasKey && namespace === `work.${user.id}`
			? [{ key: "LITHOS_KEY", description: "", createdAt: "", updatedAt: "" }] : [],
	} });
	const selections: unknown[] = [];
	const live = { state: { running: false, messages: [] }, subscribe: () => () => {},
		setModel: async (provider: string, id: string) => { selections.push({ provider, id }); },
	};
	const adapter = {
		id: "pi", live: () => live, liveSessions: () => [],
		listModels: async (profile?: string) => profile && JSON.parse(readFileSync(path.join(profile, "models.json"), "utf8"))
			.providers.lithosai.models.some((m: { id: string }) => m.id === model.id) ? [{ ...model, name: "Flash Ultra" }] : [],
		open: async (_id: string, _cwd: string, profile?: string) => { assert.ok(profile); return live; },
	} as unknown as HarnessAdapter;
	store.upsertSession({ key: "pi:test", id: "test", harness: "pi", cwd: dir, ownerId: user.id, agentId: agent.id });
	const app = express();
	app.use(express.json(), authenticate, authRoutes(), sessionRoutes([adapter]));
	app.use((error: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
		res.status(error.status ?? 500).json({ error: error.message });
	});
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	try {
		const login = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user.username, password: "test-password" }) });
		assert.equal(login.status, 200);
		const headers = { Cookie: login.headers.get("set-cookie")!.split(";")[0], "Content-Type": "application/json", "X-Pi-Group": "1" };
		const select = () => fetch(`${base}/sessions/pi%3Atest/model`, { method: "POST", headers, body: JSON.stringify(model) });
		const success = await select();
		assert.equal(success.status, 200, await success.text());
		agent.models = [];
		const denied = await select();
		assert.equal(denied.status, 400);
		assert.match(await denied.text(), /not one of/);
		agent.models = [model];
		hasKey = false;
		const noKey = await select();
		assert.equal(noKey.status, 400);
		assert.match(await noKey.text(), /Personal vault/);
		assert.deepEqual(selections, [model]);
	} finally {
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
		setPlatform(basePlatform);
		saveNow();
		rmSync(dir, { recursive: true, force: true });
	}
});
