import { lookup as dnsLookup } from "node:dns/promises";
import { z } from "zod";
import { config } from "../config.js";
import { HttpError } from "../files.js";
import { publicAddress } from "../link-preview.js";
import { signRequest } from "./signing.js";
import { fetchTailnet, tailnetPins } from "./tailnet.js";

const pins = tailnetPins(process.env.BEEZY_FEDERATION_TAILNET_PINS ?? "");

/** Well-known document of a peer (P7). */
export interface WellKnown {
	protocol: string;
	domain: string;
	name?: string;
	keys: { kid: string; alg: string; publicKey: string; createdAt?: string; retiredAt?: string | null }[];
	endpoints: { base: string };
	software?: { name: string; version: string };
}

const wellKnownSchema = z.object({
	protocol: z.string(), domain: z.string(), name: z.string().optional(),
	keys: z.array(z.object({ kid: z.string(), alg: z.string(), publicKey: z.string(), createdAt: z.string().optional(), retiredAt: z.string().nullable().optional() })),
	endpoints: z.object({ base: z.string() }),
	software: z.object({ name: z.string(), version: z.string() }).passthrough().optional(),
}).passthrough();

function isLoopbackDomain(domain: string): boolean {
	const host = domain.split(":")[0];
	return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Resolve a domain and refuse private addresses unless insecure dev mode allows loopback. */
async function assertPublic(domain: string): Promise<void> {
	if (!/^[a-z0-9.-]+(?::[1-9][0-9]{0,4})?$/i.test(domain) || Number(domain.split(":")[1] ?? 443) > 65535) throw new HttpError(400, "Invalid peer authority");
	if (pins.has(domain.toLowerCase())) return; // The transport connects to the configured IP only.
	if (config.federationInsecure && isLoopbackDomain(domain)) return;
	const host = domain.split(":")[0].replace(/^\[|\]$/g, "");
	const addresses = await dnsLookup(host, { all: true }).catch(() => [] as { address: string; family: number }[]);
	if (addresses.some((a) => !publicAddress(a.address))) {
		if (config.federationInsecure && addresses.every((a) => isLoopbackAddress(a.address))) return;
		throw new HttpError(400, `Refusing to contact a private address (${domain})`);
	}
}

function isLoopbackAddress(address: string): boolean {
	return address === "127.0.0.1" || address === "::1" || address.startsWith("127.");
}

function baseUrl(domain: string): string {
	const scheme = config.federationInsecure && isLoopbackDomain(domain) ? "http" : "https";
	return `${scheme}://${domain}`;
}

function peerFetch(url: string, domain: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
	const address = pins.get(domain.toLowerCase());
	return address ? fetchTailnet(new URL(url), address, init) : fetch(url, { ...init, redirect: "manual" });
}

async function readLimited(response: Response, maxBytes = 5 * 1024 * 1024): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.length;
		if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new HttpError(502, "Peer response too large"); }
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Signed fetch to a peer's /fed/v1 endpoints. */
export async function fedFetch(domain: string, path: string, init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number }): Promise<{ status: number; json: unknown; text: string }> {
	await assertPublic(domain);
	const url = `${baseUrl(domain)}/fed/v1${path}`;
	const body = init.body !== undefined ? JSON.stringify(init.body) : undefined;
	const headers = signRequest(init.method, url, body);
	let response: Response;
	try {
		response = await peerFetch(url, domain, { method: init.method, headers, body, signal: AbortSignal.timeout(init.timeoutMs ?? 10_000) });
	} catch (error) {
		throw new HttpError(502, `Peer ${domain} unreachable: ${(error as Error).message}`);
	}
	if (response.status >= 300 && response.status < 400) throw new HttpError(502, `Peer ${domain} redirected`);
	const text = await readLimited(response);
	let json: unknown;
	try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
	return { status: response.status, json, text };
}

/** Fetch and validate a peer's /.well-known/beezy document. */
export async function fetchWellKnown(domain: string): Promise<WellKnown> {
	await assertPublic(domain);
	const url = `${baseUrl(domain)}/.well-known/beezy`;
	let response: Response;
	try {
		response = await peerFetch(url, domain, { signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" } });
	} catch (error) {
		throw new HttpError(502, `Cannot reach ${domain}: ${(error as Error).message}`);
	}
	if (response.status >= 300) throw new HttpError(response.status === 404 ? 404 : 502, `No Beezy server at ${domain} (${response.status})`);
	const text = await readLimited(response);
	const parsed = wellKnownSchema.parse(JSON.parse(text));
	if (parsed.domain.toLowerCase() !== domain.toLowerCase()) throw new HttpError(502, `Well-known domain ${parsed.domain} does not match ${domain}`);
	return parsed as WellKnown;
}

/** Unsigned GET of a peer path used for blob downloads (signed via fedFetchBytes). */
export async function fedFetchBytes(domain: string, path: string, timeoutMs = 30_000): Promise<{ status: number; bytes: Uint8Array }> {
	await assertPublic(domain);
	const url = `${baseUrl(domain)}/fed/v1${path}`;
	const headers = signRequest("GET", url, undefined);
	let response: Response;
	try {
		response = await peerFetch(url, domain, { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) });
	} catch (error) {
		throw new HttpError(502, `Peer ${domain} unreachable: ${(error as Error).message}`);
	}
	if (response.status >= 300 && response.status < 400) throw new HttpError(502, `Peer ${domain} redirected`);
	const buf = new Uint8Array(await response.arrayBuffer());
	return { status: response.status, bytes: buf };
}
