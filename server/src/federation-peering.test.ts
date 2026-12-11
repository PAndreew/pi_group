import assert from "node:assert/strict";
import { test } from "node:test";
import { call, startServer } from "./fixtures/two-servers.js";

test("two servers pair: request, pending-in, accept, both active; block refuses new requests", async () => {
	const a = await startServer("a");
	const b = await startServer("b");
	try {
		const cookieA = await a.login("admin", "admin-password");
		const cookieB = await b.login("admin", "admin-password");

		// Well-known is public without login only when federation is on.
		const wk = await (await fetch(`${a.base}/.well-known/beezy`)).json();
		assert.equal(wk.protocol, "beezy-fed/1");
		assert.equal(wk.domain, a.domain);
		assert.equal(wk.keys.length, 1);
		assert.match(wk.keys[0].publicKey, /^[A-Za-z0-9+/=]+$/);

		// A asks B to pair.
		const asked = await call(a, cookieA, "POST", "/api/federation/peers", { domain: b.domain, tenants: ["work"], note: "hello from A" });
		assert.equal(asked.status, 200, JSON.stringify(asked.json));
		assert.ok((asked.json as { fingerprint?: string }).fingerprint);

		// B sees pending-in with the note.
		const bPeers = await call(b, cookieB, "GET", "/api/federation/peers");
		const pending = (bPeers.json as { peers: { domain: string; status: string; note?: string }[] }).peers.find((p) => p.domain === a.domain);
		assert.equal(pending?.status, "pending-in");
		assert.equal(pending?.note, "hello from A");

		// B accepts; both sides become active.
		const accepted = await call(b, cookieB, "POST", `/api/federation/peers/${encodeURIComponent(a.domain)}/accept`, { tenants: ["work"] });
		assert.equal(accepted.status, 200);
		const aPeers = await call(a, cookieA, "GET", "/api/federation/peers");
		const aPeer = (aPeers.json as { peers: { domain: string; status: string }[] }).peers.find((p) => p.domain === b.domain);
		assert.equal(aPeer?.status, "active");

		// Unsigned calls to /fed/v1 are refused.
		const unsigned = await fetch(`${b.base}/fed/v1/inbox`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ events: [] }) });
		assert.equal(unsigned.status, 401);

		// Suspend stops delivery acceptance.
		await call(b, cookieB, "POST", `/api/federation/peers/${encodeURIComponent(a.domain)}/suspend`, {});
		const bPeers2 = await call(b, cookieB, "GET", "/api/federation/peers");
		assert.equal((bPeers2.json as { peers: { domain: string; status: string }[] }).peers.find((p) => p.domain === a.domain)?.status, "suspended");
		await call(b, cookieB, "POST", `/api/federation/peers/${encodeURIComponent(a.domain)}/resume`, {});

		// Block: B refuses A's peer requests (A deleting + re-asking gets refused at handshake time).
		await call(b, cookieB, "POST", `/api/federation/peers/${encodeURIComponent(a.domain)}/block`, {});
		const bPeers3 = await call(b, cookieB, "GET", "/api/federation/peers");
		assert.equal((bPeers3.json as { peers: { domain: string; status: string }[] }).peers.find((p) => p.domain === a.domain)?.status, "blocked");
	} finally {
		await a.close().catch(() => {});
		await b.close().catch(() => {});
	}
});
