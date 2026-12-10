import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";

const dir = mkdtempSync(path.join(os.tmpdir(), "pi-group-extension-"));
process.env.DATA_DIR = path.join(dir, "data");
process.env.FS_ROOT = dir;
const { authenticate, authRoutes, createUser } = await import("./auth.js");
const { loadStore, store } = await import("./store.js");
const { extensionPrompt, askSchema, mountExtension, EXTENSION_REFS_HEADER } = await import("./extension.js");
loadStore();

const button = { selector: "#save", tag: "button", text: "Save `now`", html: '<button id="save">Save</button>', box: { x: 10.4, y: 20, width: 80, height: 30 }, component: "Toolbar", source: "src/Toolbar.tsx:12" };

test("the prompt carries the question, the picks in the web's reference format and a hidden note", () => {
	const text = extensionPrompt(askSchema.parse({ text: " Make it blue ", page: { url: "http://localhost:5173/a b", title: "Shop (dev)" }, refs: [{ elements: [button] }] }));
	const [visible, note] = text.split("\n\n<browser-extension>\n");
	assert.equal(visible, [
		"Make it blue",
		"",
		EXTENSION_REFS_HEADER,
		"1. On http://localhost:5173/a%20b (Shop dev):",
		"   - `#save` \"Save 'now'\" (component Toolbar, source src/Toolbar.tsx:12) at 10,20 80×30",
		"     `<button id=\"save\">Save</button>`",
	].join("\n"));
	assert.match(note, /cannot see or control/);
	assert.match(note, /```page-notes/);
	assert.ok(note.endsWith("\n</browser-extension>"));
	// Without picks the page is named, and selected text is quoted.
	const page = extensionPrompt(askSchema.parse({ text: "What is this?", page: { url: "https://example.com/", title: "" }, selection: "a\nb" }));
	assert.ok(page.startsWith("What is this?\n\nSelected text on the page:\n> a\n> b\n\nAsked about the page https://example.com/."));
});

test("asking starts a session in the site's folder, then continues it; read-only sessions are refused", async () => {
	const owner = createUser("ext-owner", "test-password", "member");
	const other = createUser("ext-other", "test-password", "member");
	mkdirSync(path.join(dir, "shop"));
	const created: { cwd: string; name?: string }[] = [];
	const prompts: { key: string; text: string; images?: unknown[] }[] = [];
	let next = 0;
	const router = express.Router();
	mountExtension(router, {
		harnessFor: async () => "fake",
		createSession: async (user, input) => {
			created.push(input);
			return store.upsertSession({ key: `fake:${++next}`, harness: "fake", id: String(next), cwd: input.cwd, ownerId: user.id, name: input.name });
		},
		promptSession: async (meta, _user, input) => void prompts.push({ key: meta.key, text: input.text, images: input.images }),
		sessionSummary: (meta) => ({ key: meta.key }) as never,
	});
	const app = express();
	app.use(express.json({ limit: "20mb" }), authenticate, authRoutes(), router);
	app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(error.status ?? 400).json({ error: error.message }));
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}`;
	const login = async (username: string) => (await fetch(`${url}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "test-password" }) })).headers.get("set-cookie")!.split(";")[0];
	const ask = (cookie: string, body: unknown, headers: Record<string, string> = { "X-Pi-Group": "1" }) =>
		fetch(`${url}/extension/ask`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
	try {
		const cookie = await login(owner.username);
		const page = { url: "http://localhost:5173/", title: "Shop" };
		assert.equal((await ask("", { text: "hi", page })).status, 401);
		assert.equal((await ask(cookie, { text: "hi", page }, {})).status, 403, "the CSRF header is required");

		const first = await ask(cookie, { text: "Why is this red?", path: "shop", page, refs: [{ elements: [button], image: "iVBORw0KGgo=" }] });
		assert.equal(first.status, 200);
		assert.deepEqual(await first.json(), { key: "fake:1", path: "shop", session: { key: "fake:1" } });
		assert.deepEqual(created, [{ harness: "fake", cwd: path.join(dir, "shop"), name: "🧭 Shop", projectId: undefined }]);
		assert.deepEqual(prompts[0].images, [{ data: "iVBORw0KGgo=", mimeType: "image/png" }]);
		assert.ok(prompts[0].text.startsWith("Why is this red?\n\n" + EXTENSION_REFS_HEADER));

		const again = await (await ask(cookie, { key: "fake:1", text: "Make it green", path: "elsewhere", page })).json();
		assert.equal(again.key, "fake:1");
		assert.equal(created.length, 1);
		assert.equal(prompts[1].images, undefined);

		assert.equal((await ask(cookie, { text: "x", path: "../outside", page })).status >= 400, true, "folders stay inside the shared root");
		assert.equal((await ask(cookie, { text: "x", projectId: "nope", page })).status, 400, "only the user's projects");

		// Someone else's private session is not theirs to continue: a fresh one starts instead.
		const otherCookie = await login(other.username);
		assert.equal((await (await ask(otherCookie, { key: "fake:1", text: "Mine?", page })).json()).key, "fake:2");
		store.upsertSession({ ...store.session("fake:1")!, visibility: "shared", shares: [{ userId: other.id, access: "read" }] });
		assert.equal((await ask(otherCookie, { key: "fake:1", text: "Mine?", page })).status, 403);

		// Beezy shows its home page: the new session is untitled, like one started in Beezy.
		await ask(cookie, { text: "New one", path: "shop", page, untitled: true });
		assert.equal(created.at(-1)!.name, undefined);
		// The bar's +: an empty, untitled session, nothing prompted.
		const before = prompts.length;
		const empty = await fetch(`${url}/extension/session`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", "X-Pi-Group": "1" }, body: JSON.stringify({ path: "shop" }) });
		assert.equal(empty.status, 200);
		const made = await empty.json();
		assert.equal(made.path, "shop");
		assert.deepEqual(created.at(-1), { harness: "fake", cwd: path.join(dir, "shop"), projectId: undefined });
		assert.equal(prompts.length, before);
	} finally {
		server.close();
	}
});
