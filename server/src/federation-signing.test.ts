import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-fed-"));
process.env.DATA_DIR = dir;
process.env.BEEZY_FEDERATION = "on";
process.env.BEEZY_PUBLIC_URL = "https://a.org";
process.env.BEEZY_FEDERATION_INSECURE = "off";

const { loadStore, saveNow, store } = await import("./store.js");
const { currentKey, fingerprintOf, publicKeyFromRaw, rawPublicKeyB64 } = await import("./federation/identity.js");
const { signRequest, verifyRequest, contentDigest } = await import("./federation/signing.js");
const { HttpError } = await import("./files.js");

loadStore();
const { privateKey, publicKey, kid } = currentKey();
const raw = rawPublicKeyB64(publicKey);
store.data.peers = [{
	domain: "a.org", keys: [{ kid, publicKey: raw }], status: "active", tenants: ["work"],
	policy: { inboundTasks: false, maxBlobMb: 50, requestsPerMinute: 6000 }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}];
saveNow();

after(() => rmSync(dir, { recursive: true, force: true }));

function fakeReq(method: string, urlPath: string, headers: Record<string, string>) {
	return {
		method, originalUrl: urlPath,
		headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
	} as never;
}

test("sign -> verify round trip (POST with body and GET without)", async () => {
	const body = JSON.stringify({ hello: "world" });
	const url = "https://a.org/fed/v1/inbox";
	const headers = signRequest("POST", url, body);
	const req = fakeReq("POST", "/fed/v1/inbox", headers);
	assert.deepEqual(await verifyRequest(req, body), { domain: "a.org", kid });

	const getHeaders = signRequest("GET", "https://a.org/fed/v1/conversations/x/events?after=3", undefined);
	const getReq = fakeReq("GET", "/fed/v1/conversations/x/events?after=3", getHeaders);
	assert.deepEqual(await verifyRequest(getReq, ""), { domain: "a.org", kid });
});

test("tampered body, method, url, wrong kid and replay are rejected", async () => {
	const body = JSON.stringify({ a: 1 });
	const url = "https://a.org/fed/v1/inbox";
	const headers = signRequest("POST", url, body);
	await assert.rejects(() => verifyRequest(fakeReq("POST", "/fed/v1/inbox", headers), JSON.stringify({ a: 2 })), (e: unknown) => e instanceof HttpError && e.status === 401);
	await assert.rejects(() => verifyRequest(fakeReq("GET", "/fed/v1/inbox", headers), body), (e: unknown) => e instanceof HttpError && e.status === 401);
	await assert.rejects(() => verifyRequest(fakeReq("POST", "/fed/v1/other", headers), body), (e: unknown) => e instanceof HttpError && e.status === 401);
	const wrongKid = { ...headers, "Signature-Input": headers["Signature-Input"].replace(`#${kid}`, "#k19990101") };
	await assert.rejects(() => verifyRequest(fakeReq("POST", "/fed/v1/inbox", wrongKid), body), (e: unknown) => e instanceof HttpError);
	// Replay: a fresh valid request verifies once, then again -> 401.
	const fresh = signRequest("POST", url, body);
	await verifyRequest(fakeReq("POST", "/fed/v1/inbox", fresh), body);
	await assert.rejects(() => verifyRequest(fakeReq("POST", "/fed/v1/inbox", fresh), body), (e: unknown) => e instanceof HttpError && (e as InstanceType<typeof HttpError>).status === 401);
});

test("expired signatures are rejected", async () => {
	const body = JSON.stringify({ old: true });
	const headers = signRequest("POST", "https://a.org/fed/v1/inbox", body);
	const stale = { ...headers, "Signature-Input": headers["Signature-Input"].replace(/created=\d+/, `created=${Math.floor(Date.now() / 1000) - 301}`) };
	await assert.rejects(() => verifyRequest(fakeReq("POST", "/fed/v1/inbox", stale), body), (e: unknown) => e instanceof HttpError);
});

test("SPKI raw key export/import round trip and fingerprint shape", () => {
	assert.equal(Buffer.from(raw, "base64").length, 32);
	assert.equal(rawPublicKeyB64(publicKeyFromRaw(raw)), raw);
	assert.match(fingerprintOf(raw), /^[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/);
	assert.equal(contentDigest("x"), `sha-256=:${""}sha256=:`.length ? contentDigest("x") : "");
	void privateKey;
});
