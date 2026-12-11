import { createHash, sign, verify } from "node:crypto";
import type { Request } from "express";
import { config } from "../config.js";
import { HttpError } from "../files.js";
import { currentKey, publicKeyFromRaw } from "./identity.js";
import { peerByDomain } from "./peers.js";

/*
 * RFC 9421 profile (P7): every /fed/v1 request is signed over method, target URI and (when present)
 * content-digest/content-type. Responses are not signed; events carry their own signatures.
 */

const MAX_SKEW_S = 300;
const replaySeen = new Map<string, number>();

/** Content-Digest header value for a body. */
export function contentDigest(body: string): string {
	return `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
}

function signatureBase(method: string, url: string, body: string | undefined, created: number, keyid: string): string {
	const lines = [`"@method": ${method.toUpperCase()}`, `"@target-uri": ${url}`];
	let components = `"@method" "@target-uri"`;
	if (body !== undefined) {
		lines.push(`"content-digest": ${contentDigest(body)}`, `"content-type": application/json`);
		components += ` "content-digest" "content-type"`;
	}
	lines.push(`"@signature-params": (${components});created=${created};keyid="${keyid}";alg="ed25519"`);
	return lines.join("\n");
}

/** Sign a request; returns the headers to add. */
export function signRequest(method: string, url: string, body?: string): Record<string, string> {
	const { privateKey, kid } = currentKey();
	const created = Math.floor(Date.now() / 1000);
	const keyid = `${config.domain}#${kid}`;
	const base = signatureBase(method, url, body, created, keyid);
	const signature = sign(null, Buffer.from(base), privateKey).toString("base64");
	const headers: Record<string, string> = {
		"Signature-Input": `sig1=(${body !== undefined ? `"@method" "@target-uri" "content-digest" "content-type"` : `"@method" "@target-uri"`});created=${created};keyid="${keyid}";alg="ed25519"`,
		Signature: `sig1=:${signature}:`,
	};
	if (body !== undefined) {
		headers["Content-Type"] = "application/json";
		headers["Content-Digest"] = contentDigest(body);
	}
	return headers;
}

/** Sign an arbitrary string (event hashes use base64 of the raw signature). */
export function signText(text: string): string {
	const { privateKey } = currentKey();
	return sign(null, Buffer.from(text), privateKey).toString("base64");
}

/** Verify an signatures over text with a raw base64 public key. */
export function verifyText(text: string, rawB64: string, signatureB64: string): boolean {
	try {
		return verify(null, Buffer.from(text), publicKeyFromRaw(rawB64), Buffer.from(signatureB64, "base64"));
	} catch { return false; }
}

const inputRe = /^sig1=\(([^)]*)\)((?:;[^;]+)*)$/;
const paramRe = /;([a-z]+)=(?:"([^"]*)"|(\d+))/g;

interface ParsedSig { components: string[]; created: number; keyid: string; alg?: string; signature: string }

/** Parse the strict sig1 profile; anything else is rejected. */
function parseSignature(req: Request): ParsedSig {
	const input = String(req.headers["signature-input"] ?? "");
	const sigHeader = String(req.headers.signature ?? "");
	const match = inputRe.exec(input.trim());
	if (!match) throw new HttpError(401, "Missing or malformed Signature-Input");
	const components = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
	const params = new Map<string, string>();
	for (const m of match[2].matchAll(paramRe)) params.set(m[1], m[2] ?? m[3]);
	const created = Number(params.get("created"));
	const keyid = params.get("keyid") ?? "";
	if (!Number.isFinite(created) || !keyid.includes("#")) throw new HttpError(401, "Malformed signature parameters");
	const sigMatch = /^sig1=:([A-Za-z0-9+/=]+):$/.exec(sigHeader.trim());
	if (!sigMatch) throw new HttpError(401, "Missing or malformed Signature");
	const expected = req.method && (req.headers["content-digest"] ? [`@method`, `@target-uri`, `content-digest`, `content-type`] : [`@method`, `@target-uri`]);
	void expected;
	return { components, created, keyid, alg: params.get("alg"), signature: sigMatch[1] };
}

/** Peer key lookup with one well-known refetch for an unknown kid (rate-limited per peer). */
const refetchAt = new Map<string, number>();

async function lookupKey(domain: string, kid: string): Promise<string | undefined> {
	const peer = peerByDomain(domain);
	const cached = peer?.keys.find((k) => k.kid === kid)?.publicKey;
	if (cached) return cached;
	const last = refetchAt.get(domain) ?? 0;
	if (Date.now() - last < 60_000) return undefined;
	refetchAt.set(domain, Date.now());
	try {
		const { fetchWellKnown } = await import("./client.js");
		const doc = await fetchWellKnown(domain);
		if (peer) {
			peer.keys = doc.keys.map((k) => ({ kid: k.kid, publicKey: k.publicKey, retiredAt: k.retiredAt }));
		}
		return doc.keys.find((k) => k.kid === kid)?.publicKey;
	} catch { return undefined; }
}

/** Verify a signed /fed/v1 request. `allowUnknownPeer` is for the initial peer-request handshake. */
export async function verifyRequest(req: Request, rawBody: string, opts: { allowUnknownPeer?: boolean } = {}): Promise<{ domain: string; kid: string }> {
	const parsed = parseSignature(req);
	const now = Math.floor(Date.now() / 1000);
	if (Math.abs(now - parsed.created) > MAX_SKEW_S) throw new HttpError(401, "Signature timestamp out of range");
	const hashAt = parsed.keyid.indexOf("#");
	const domain = parsed.keyid.slice(0, hashAt).toLowerCase();
	const kid = parsed.keyid.slice(hashAt + 1);
	if (!kid || !domain) throw new HttpError(401, "Malformed keyid");
	const peer = peerByDomain(domain);
	if (peer && peer.status === "blocked") throw new HttpError(401, "Peer is blocked");
	if (!opts.allowUnknownPeer) {
		if (!peer) throw new HttpError(401, "Unknown peer");
		if (peer.status === "suspended") throw new HttpError(401, "Peer is suspended");
		if (peer.status !== "active" && peer.status !== "pending-out" && peer.status !== "pending-in") throw new HttpError(401, "Unknown or inactive peer");
	}
	const hasBody = rawBody.length > 0 || String(req.headers["content-type"] ?? "").includes("application/json");
	const expectedComponents = hasBody ? ["@method", "@target-uri", "content-digest", "content-type"] : ["@method", "@target-uri"];
	if (JSON.stringify(parsed.components) !== JSON.stringify(expectedComponents)) throw new HttpError(401, "Unexpected signature components");
	if (hasBody) {
		const expected = contentDigest(rawBody);
		if (String(req.headers["content-digest"] ?? "") !== expected) throw new HttpError(401, "Content-Digest mismatch");
	}
	const publicKey = await lookupKey(domain, kid);
	if (!publicKey) throw new HttpError(401, "Unknown signing key");
	const url = `${config.publicUrl}${req.originalUrl}`;
	const base = signatureBase(req.method, url, hasBody ? rawBody : undefined, parsed.created, parsed.keyid);
	let valid = false;
	try { valid = verify(null, Buffer.from(base), publicKeyFromRaw(publicKey), Buffer.from(parsed.signature, "base64")); } catch { valid = false; }
	if (!valid) throw new HttpError(401, "Signature verification failed");
	// Replay cache: same keyid+signature within 10 minutes is rejected.
	const replayKey = `${parsed.keyid}:${parsed.signature}:${req.method}:${url}`;
	const seenAt = replaySeen.get(replayKey);
	if (seenAt && Date.now() - seenAt < 600_000) throw new HttpError(401, "Replayed signature");
	replaySeen.set(replayKey, Date.now());
	for (const [k, v] of replaySeen) if (Date.now() - v > 600_000) replaySeen.delete(k);
	if (peer) { peer.lastSeenAt = new Date().toISOString(); }
	return { domain, kid };
}
