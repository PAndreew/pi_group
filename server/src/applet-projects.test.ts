import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import type { SessionMeta } from "./store.js";

// Before anything loads the config: no test may touch the real data directory.
const dir = mkdtempSync(path.join(os.tmpdir(), "pi-group-applet-projects-"));
process.env.DATA_DIR = dir;
process.env.FS_ROOT = dir;
for (const folder of ["p1", "q1"]) mkdirSync(path.join(dir, folder), { recursive: true });

const expenses = {
	slug: "expenses",
	title: "Expenses",
	description: "Track spending",
	fields: [
		{ type: "text", id: "category", label: "Category" },
		{ type: "number", id: "amount", label: "Amount" },
		{ type: "number", id: "record", label: "Record", optional: true },
	],
	actions: [
		{ id: "save", label: "Save", type: "data_write", write: "add", fields: { category: "category", amount: "amount" }, reset: true },
		{ id: "fix", label: "Fix", type: "data_write", write: "fix", section: "Edit", fields: { id: "record", category: "category", amount: "amount" } },
		{ id: "drop", label: "Delete", type: "data_write", write: "drop", section: "Edit", fields: { id: "record" } },
		{ id: "review", label: "Review", noInputs: true, prompt: "Use applet_data_read with applet expenses, read byCategory, and summarise." },
	],
	data: {
		collections: [{ id: "spend", columns: { category: "text", amount: "number", tax: "number" } }],
		writes: [
			{ id: "add", collection: "spend", type: "insert", columns: ["category", "amount"] },
			{ id: "fix", collection: "spend", type: "update", columns: ["category", "amount"] },
			{ id: "drop", collection: "spend", type: "delete", columns: [] },
		],
		reads: [
			{ id: "all", collection: "spend", type: "rows", columns: ["id", "category", "amount", "createdAt"] },
			{ id: "byCategory", collection: "spend", type: "summary", groupBy: "category", agent: true, metrics: [{ id: "total", op: "sum", column: "amount" }, { id: "n", op: "count" }] },
			{ id: "totals", collection: "spend", type: "summary", metrics: [{ id: "total", op: "sum", column: "amount" }, { id: "n", op: "count" }] },
		],
		views: [
			{ id: "glance", title: "At a glance", type: "stat", read: "totals", items: [{ key: "total", label: "Spent", unit: "€" }, { key: "n", label: "Entries" }] },
			{ id: "table", title: "All", type: "datatable", read: "all", search: ["category"], pageSize: 5, rowActions: ["fix", "drop"], columns: [{ key: "id", label: "ID" }, { key: "category", label: "Category" }, { key: "amount", label: "Amount" }] },
			{ id: "recent", title: "Recent", type: "list", read: "all", primary: "category", secondary: "createdAt", badge: "amount" },
			{ id: "chart", title: "By category", type: "chart", chart: "bar", read: "byCategory", x: "category", series: [{ key: "total", label: "Total" }, { key: "n", label: "Count" }], stacked: false },
		],
	},
};

test("view specs check their reads, series and row actions", async () => {
	const { appletSpec } = await import("./applets.js");
	assert.ok(appletSpec.safeParse(expenses).success, JSON.stringify(appletSpec.safeParse(expenses).error));
	const withViews = (views: unknown[]) => appletSpec.safeParse({ ...expenses, data: { ...expenses.data, views } }).success;
	assert.equal(withViews([{ id: "t", title: "T", type: "datatable", read: "byCategory", columns: [{ key: "category", label: "C" }] }]), false); // datatables page rows
	assert.equal(withViews([{ id: "t", title: "T", type: "datatable", read: "all", search: ["amount"], columns: [{ key: "id", label: "C" }] }]), false); // numbers are not searched
	assert.equal(withViews([{ id: "t", title: "T", type: "datatable", read: "all", rowActions: ["save"], columns: [{ key: "id", label: "C" }] }]), false); // inserts are not row actions
	assert.equal(withViews([{ id: "c", title: "C", type: "chart", chart: "bar", read: "byCategory", x: "category", y: "total", label: "T", series: [{ key: "n", label: "N" }] }]), false);
	assert.equal(withViews([{ id: "c", title: "C", type: "chart", chart: "line", read: "byCategory", x: "category", series: [{ key: "category", label: "N" }] }]), false); // y must be numeric
	assert.equal(withViews([{ id: "s", title: "S", type: "stat", read: "totals", items: [{ key: "nope", label: "N" }] }]), false);
	assert.equal(withViews([{ id: "l", title: "L", type: "list", read: "all", primary: "amount", details: [{ key: "tax", label: "Tax" }] }]), false); // tax is not in the read
	const badSummary = { ...expenses.data, reads: [...expenses.data.reads, { id: "x", collection: "spend", type: "summary", bucket: "month", metrics: [{ id: "n", op: "count" }] }] };
	assert.equal(appletSpec.safeParse({ ...expenses, data: badSummary }).success, false);
});

test("applets belong to a project; owners share copies that start without data", async () => {
	const { authenticate, authRoutes, createUser } = await import("./auth.js");
	const { loadStore, store } = await import("./store.js");
	const { interactionEnvironment } = await import("./interactions.js");
	const { mountApplets } = await import("./applets.js");
	loadStore();
	const owner = createUser("ap-owner", "test-password", "member");
	const member = createUser("ap-member", "test-password", "member");
	const outsider = createUser("ap-outsider", "test-password", "member");
	const at = new Date().toISOString();
	store.data.projects.push(
		{ tenantId: "work", id: "p", name: "Plans", cwd: path.join(dir, "p1"), createdBy: owner.id, memberIds: [member.id], createdAt: at, updatedAt: at },
		{ tenantId: "work", id: "q", name: "Quarry", cwd: path.join(dir, "q1"), createdBy: owner.id, memberIds: [outsider.id], createdAt: at, updatedAt: at },
	);
	const session = (key: string, cwd: string, ownerId: string) => store.upsertSession({ key, harness: "fake", id: key.slice(5), cwd: path.join(dir, cwd), ownerId });
	session("fake:inp", "p1", owner.id);
	session("fake:inq", "q1", owner.id);
	session("fake:outq", "q1", outsider.id);

	// An applet from before projects, whose prompt reads data the way agents could then.
	const legacySpec = { ...expenses, slug: "legacy", data: { ...expenses.data, reads: expenses.data.reads.map(({ agent: _agent, ...r }) => r) } };
	store.data.applets.push({ tenantId: "work", id: "legacy", ownerId: owner.id, cwd: path.join(dir, "q1"), spec: legacySpec as never, version: 1, createdAt: at, updatedAt: at });

	const created: { cwd: string; projectId?: string }[] = [];
	let n = 0;
	const router = express.Router();
	mountApplets(router, {
		createSession: async (user, input) => (created.push(input), store.upsertSession({ key: `fake:run${++n}`, harness: "fake", id: `run${n}`, cwd: input.cwd, ownerId: user.id, projectId: input.projectId })),
		promptSession: async (_meta: SessionMeta) => {},
		harnessFor: async () => "fake",
		onRun: () => {},
		sendTo: () => {},
	});
	const legacy = store.data.applets.find((a) => a.id === "legacy")!;
	assert.equal(legacy.projectId, "q");
	assert.deepEqual(legacy.spec.data!.reads.map((r) => [r.id, r.agent]), [["all", undefined], ["byCategory", true], ["totals", undefined]]);
	store.data.applets = store.data.applets.filter((a) => a !== legacy);

	const app = express();
	app.use(express.json(), authenticate, authRoutes(), router);
	app.use((error: { status?: number; issues?: unknown }, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(error.issues ? 400 : (error.status ?? 500)).json({ error: String(error) }));
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}`;
	const login = async (username: string) => {
		const res = await fetch(`${url}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "test-password" }) });
		const cookie = res.headers.get("set-cookie")!.split(";")[0];
		return async (method: string, route: string, body?: unknown) => {
			const res = await fetch(`${url}${route}`, { method, headers: { Cookie: cookie, "X-Pi-Group": "1", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
			return { status: res.status, body: await res.json() };
		};
	};
	const bridge = async (key: string, method: string, body?: unknown) => {
		const res = await fetch(`${url}/applet-bridge/${encodeURIComponent(key)}`, { method, headers: { Authorization: `Bearer ${interactionEnvironment(key).BEEZY_INTERACTION_TOKEN}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
		return { status: res.status, body: await res.json() };
	};
	const agentRead = async (key: string, applet: string, read: string) => {
		const res = await fetch(`${url}/applet-data-bridge/${encodeURIComponent(key)}/read`, { method: "POST", headers: { Authorization: `Bearer ${interactionEnvironment(key).BEEZY_APPLET_DATA_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ applet, read }) });
		return { status: res.status, body: await res.json() };
	};
	try {
		const asOwner = await login(owner.username);
		const asMember = await login(member.username);
		const asOutsider = await login(outsider.username);

		// Proposed in a session of Plans, it belongs to Plans.
		assert.equal((await bridge("fake:inp", "POST", expenses)).status, 200);
		let applet = (await asOwner("GET", "/applets/expenses")).body.applet;
		assert.equal(applet.projectId, "p");
		assert.equal(applet.projectName, "Plans");
		await asOwner("POST", `/applets/${applet.id}/approve`, { version: 1 });

		// Only members of Plans see it; ?project= narrows the list.
		assert.equal((await asMember("GET", "/applets?project=p")).body.applets.length, 1);
		assert.equal((await asMember("GET", "/applets?project=q")).body.applets.length, 0);
		assert.deepEqual((await asOutsider("GET", "/applets")).body.applets, []);
		assert.equal((await asOutsider("GET", "/applets/expenses")).status, 404);

		// Runs start in the applet's project.
		assert.equal((await asMember("POST", "/applets/expenses/run", { action: "review", values: {} })).status, 200);
		assert.equal(created.at(-1)?.projectId, "p");

		// Datatables search, sort and count; stats total; lists page rows.
		for (const [category, amount] of [["rent", 900], ["food", 40], ["food", 25], ["fuel", 60], ["books", 12], ["food", 8]] as const) {
			assert.equal((await asOwner("POST", "/applets/expenses/data/write", { action: "save", values: { category, amount } })).status, 200);
		}
		const views = (await asOwner("GET", "/applets/expenses/data/views")).body.views;
		assert.deepEqual(views.glance.rows, [{ total: 1045, n: 6 }]);
		assert.equal(views.table.total, 6);
		assert.equal(views.table.rows.length, 5);
		assert.equal(views.table.nextOffset, 5);
		assert.equal(views.recent.rows.length, 6);
		const food = (await asOwner("GET", "/applets/expenses/data/views?view=table&q=FOO&sort=amount&dir=desc")).body.views.table;
		assert.equal(food.total, 3);
		assert.deepEqual(food.rows.map((r: { amount: number }) => r.amount), [40, 25, 8]);
		const unsortable = (await asOwner("GET", "/applets/expenses/data/views?view=table&sort=createdAt")).body.views.table; // not a column of the table: ignored
		assert.equal(unsortable.rows[0].id, 6);
		assert.equal((await asOwner("GET", "/applets/expenses/data/views?view=table&sort=bad%20key")).status, 400);
		assert.equal((await asOwner("POST", "/applets/expenses/data/write", { action: "drop", values: { record: 6 } })).status, 200);
		assert.equal((await asOwner("GET", "/applets/expenses/data/views?view=table")).body.views.table.total, 5);
		assert.deepEqual((await asMember("GET", "/applets/expenses/data/views?view=glance")).body.views.glance.rows, [{ total: null, n: 0 }]); // each person's own records

		// Agents read only reads marked agent: true, and only from a session in the applet's project.
		assert.equal((await agentRead("fake:inp", "expenses", "byCategory")).status, 200);
		assert.equal((await agentRead("fake:inp", "expenses", "all")).status, 404);
		assert.equal((await agentRead("fake:inq", "expenses", "byCategory")).status, 404);
		assert.deepEqual((await bridge("fake:inq", "GET")).body.applets, []);
		const elsewhere = await bridge("fake:inq", "POST", expenses);
		assert.equal(elsewhere.status, 409);
		assert.match(elsewhere.body.error, /another project/);

		// Sharing makes a copy in the other project: only the owner (or an admin) can, into a project they are in.
		assert.equal((await asMember("POST", `/applets/${applet.id}/copy`, { projectId: "q" })).status, 403);
		assert.equal((await asOwner("POST", `/applets/${applet.id}/copy`, { projectId: "nope" })).status, 400);
		const copy = (await asOwner("POST", `/applets/${applet.id}/copy`, { projectId: "q" })).body.applet;
		assert.equal(copy.slug, "expenses-quarry");
		assert.equal(copy.projectId, "q");
		assert.equal(copy.folder, "q1");
		assert.equal(copy.approved, false); // its prompt named the old slug, so it is reviewed again
		assert.match(copy.spec.actions[3].prompt, /applet expenses-quarry,/);
		assert.deepEqual(copy.copiedFrom, { title: "Expenses", version: 1, slug: "expenses", project: "Plans" });
		await asOwner("POST", `/applets/${copy.id}/approve`, { version: 1 });
		const seen = (await asOutsider("GET", "/applets/expenses-quarry")).body.applet;
		assert.deepEqual(seen.copiedFrom, { title: "Expenses", version: 1 }); // Plans stays hidden from them
		assert.equal((await asOwner("GET", "/applets/expenses-quarry/data/views?view=table")).body.views.table.total, 0); // no data travels
		assert.equal((await asOwner("POST", `/applets/${copy.id}/copy`, { projectId: "p", slug: "expenses" })).status, 409);

		// Members of the copy's project build on it: their changes wait for its owner; the original is untouched.
		const changed = { ...copy.spec, title: "Quarry expenses" };
		assert.equal((await bridge("fake:outq", "POST", changed)).status, 200);
		const draft = (await asOwner("GET", "/applets/expenses-quarry")).body.applet;
		assert.equal(draft.draftBy, outsider.username);
		assert.equal((await asOutsider("GET", "/applets/expenses-quarry")).body.applet.draft.title, "Quarry expenses");
		assert.equal((await bridge("fake:inq", "GET")).body.applets[0].spec.title, "Quarry expenses");
		assert.equal((await asOutsider("POST", `/applets/${copy.id}/approve`, { version: draft.version })).status, 403);
		assert.equal((await asOwner("POST", `/applets/${copy.id}/approve`, { version: draft.version })).status, 200);
		assert.equal((await asOutsider("GET", "/applets/expenses-quarry")).body.applet.title, "Quarry expenses");
		assert.equal((await asOwner("GET", "/applets/expenses")).body.applet.title, "Expenses");

		// A copy without slug-bound prompts stays approved.
		const noPrompt = { ...expenses, slug: "plain", actions: expenses.actions.slice(0, 3) };
		assert.equal((await bridge("fake:inp", "POST", noPrompt)).status, 200);
		const plain = (await asOwner("GET", "/applets/plain")).body.applet;
		await asOwner("POST", `/applets/${plain.id}/approve`, { version: 1 });
		assert.equal((await asOwner("POST", `/applets/${plain.id}/copy`, { projectId: "q", slug: "plain-q" })).body.applet.approved, true);

		// Templates go into the chosen project, once per project; the prompt names its own slug.
		assert.equal((await asOwner("POST", "/applets/templates/todo-dump", { projectId: "q" })).body.applet.slug, "todo-dump");
		assert.equal((await asOwner("POST", "/applets/templates/todo-dump", { projectId: "q" })).status, 409);
		const second = (await asOwner("POST", "/applets/templates/todo-dump", { projectId: "p" })).body.applet;
		assert.equal(second.slug, "todo-dump-2");
		assert.equal(second.projectId, "p");
		assert.match(second.spec.actions[1].prompt, /applet todo-dump-2,/);
		assert.equal((await asOutsider("POST", "/applets/templates/todo-dump", { projectId: "p" })).status, 400);
	} finally {
		server.close();
	}
});
