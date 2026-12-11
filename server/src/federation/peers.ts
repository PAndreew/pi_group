import { save, saveNow, store } from "../store.js";

/** A federated peer server (P7). */
export interface Peer {
	domain: string;
	name?: string;
	keys: { kid: string; publicKey: string; retiredAt?: string | null }[];
	status: "pending-out" | "pending-in" | "active" | "suspended" | "blocked";
	/** Local tenants allowed to federate with this peer. */
	tenants: string[];
	policy: { inboundTasks: boolean; maxBlobMb: number; requestsPerMinute: number };
	note?: string;
	createdAt: string;
	updatedAt: string;
	lastSeenAt?: string;
	lastError?: string;
}

/** Default peer policy. */
export function defaultPolicy(): Peer["policy"] {
	return { inboundTasks: false, maxBlobMb: 50, requestsPerMinute: 600 };
}

/** Peer by domain. */
export function peerByDomain(domain: string): Peer | undefined {
	return store.data.peers.find((p) => p.domain === domain.toLowerCase());
}

/** Upsert a peer record and persist. */
export function upsertPeer(peer: Peer): Peer {
	store.data.peers ??= [];
	const index = store.data.peers.findIndex((p) => p.domain === peer.domain);
	if (index >= 0) store.data.peers[index] = peer;
	else store.data.peers.push(peer);
	saveNow();
	return peer;
}

/** Remove a peer record. */
export function removePeer(domain: string): void {
	store.data.peers = store.data.peers.filter((p) => p.domain !== domain.toLowerCase());
	saveNow();
}

/** Stamp a peer as seen/last-error (debounced save). */
export function touchPeer(peer: Peer, error?: string): void {
	peer.lastSeenAt = new Date().toISOString();
	peer.updatedAt = peer.lastSeenAt;
	if (error !== undefined) peer.lastError = error;
	save();
}

// Per-peer token bucket for /fed/v1 rate limiting.
const buckets = new Map<string, { tokens: number; at: number }>();

/** Whether a peer is within its requests-per-minute budget. */
export function peerRateOk(domain: string): boolean {
	const peer = peerByDomain(domain);
	const perMinute = peer?.policy.requestsPerMinute ?? 600;
	const now = Date.now();
	const bucket = buckets.get(domain) ?? { tokens: perMinute, at: now };
	bucket.tokens = Math.min(perMinute, bucket.tokens + ((now - bucket.at) / 60_000) * perMinute);
	bucket.at = now;
	if (bucket.tokens < 1) { buckets.set(domain, bucket); return false; }
	bucket.tokens -= 1;
	buckets.set(domain, bucket);
	return true;
}
