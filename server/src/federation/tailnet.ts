import { request } from "node:https";
import { isIPv4 } from "node:net";
import { Readable } from "node:stream";

/** A pin is an exact HTTPS authority and a Tailscale IPv4 address, never a subnet or wildcard. */
export function tailnetPins(value: string): ReadonlyMap<string, string> {
	const pins = new Map<string, string>();
	for (const entry of value.split(",").map((part) => part.trim()).filter(Boolean)) {
		const [domain, address, extra] = entry.toLowerCase().split("=");
		const valid = /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::[1-9][0-9]{0,4})?$/.test(domain)
			&& Number(domain.split(":")[1] ?? 443) <= 65535 && !domain.endsWith(":443")
			&& address && isIPv4(address) && /^100\./.test(address)
			&& (Number(address.split(".")[1]) & 192) === 64;
		if (!valid || extra !== undefined || pins.has(domain)) throw new Error("Invalid tailnet federation pin (expected host.tailnet.ts.net[:port]=100.x.y.z)");
		pins.set(domain, address);
	}
	return pins;
}

/** Connect only to the configured IP, without a second DNS lookup. TLS still verifies the URL hostname. */
export function fetchTailnet(url: URL, address: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
	return new Promise((resolve, reject) => {
		const req = request(url, {
			method: init.method, headers: init.headers, signal: init.signal,
			agent: false, family: 4,
			lookup: (_host, _options, callback) => callback(null, address, 4),
		}, (res) => {
			const headers = new Headers();
			for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
			const status = res.statusCode ?? 502;
			const hasBody = init.method !== "HEAD" && ![204, 205, 304].includes(status) && !(status >= 300 && status < 400);
			if (!hasBody) res.resume();
			resolve(new Response(hasBody ? Readable.toWeb(res) as ReadableStream<Uint8Array> : null, { status, headers }));
		});
		req.once("error", reject);
		req.end(init.body);
	});
}
