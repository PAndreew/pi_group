import { createHash } from "node:crypto";

/** Deterministic JSON serialization: keys sorted, no whitespace, undefined dropped in objects and null in arrays. */
export function canonicalJson(value: unknown): string {
	return canon(value, new Set());
}

function canon(v: unknown, seen: Set<object>): string {
	if (v === null) return "null";
	if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
	if (typeof v === "number") {
		if (!Number.isFinite(v)) throw new Error("Non-finite number");
		return JSON.stringify(v);
	}
	if (Array.isArray(v)) {
		if (seen.has(v)) throw new Error("Cycle in canonical JSON");
		seen.add(v);
		const out = "[" + v.map((x) => (x === undefined ? "null" : canon(x, seen))).join(",") + "]";
		seen.delete(v);
		return out;
	}
	if (typeof v === "object") {
		if (seen.has(v)) throw new Error("Cycle in canonical JSON");
		seen.add(v);
		const obj = v as Record<string, unknown>;
		const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
		const out = "{" + keys.map((k) => JSON.stringify(k) + ":" + canon(obj[k], seen)).join(",") + "}";
		seen.delete(v);
		return out;
	}
	throw new Error(`Cannot canonicalize ${typeof v}`);
}

/** SHA-256 hex digest of text or bytes. */
export function sha256Hex(text: string | Uint8Array): string {
	return createHash("sha256").update(text).digest("hex");
}
