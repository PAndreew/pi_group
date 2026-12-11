import { randomBytes } from "node:crypto";

/** 26-char Crockford base32 ULID: 48-bit ms timestamp + 80 random bits. Lexicographically sortable by time. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Generate a ULID for the given time (default now). */
export function ulid(now = Date.now()): string {
	let time = "";
	let value = now;
	for (let i = 0; i < 10; i++) {
		time = ALPHABET[value % 32] + time;
		value = Math.floor(value / 32);
	}
	let random = "";
	for (const byte of randomBytes(10)) {
		random += ALPHABET[byte >> 3] + ALPHABET[(byte & 7) << 2];
	}
	return time + random.slice(0, 16);
}

/** Generate a prefixed id, e.g. newId("cnv") -> "cnv_01J9…". */
export function newId(prefix: "cnv" | "evt" | "agt" | "tsk" | "inv" | "grt" | "art" | "prp"): string {
	return `${prefix}_${ulid()}`;
}
