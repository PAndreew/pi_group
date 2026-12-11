import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { registerEventSigner } from "../ledger/ledger.js";

/*
 * Server identity (P7): an Ed25519 key persisted in DATA_DIR/federation/server-key.json (0600),
 * published via /.well-known/beezy. Private keys are never served or logged.
 */

export interface ServerKey {
	kid: string;
	publicKeyPem: string;
	privateKeyPem: string;
	createdAt: string;
	retiredAt?: string | null;
}

interface KeyFile { keys: ServerKey[] }

const keyFilePath = () => path.join(config.dataDir, "federation", "server-key.json");

let cache: KeyFile | undefined;

/** Load (creating on first start) the server keys and register the event signer. */
export function loadServerKeys(): KeyFile {
	if (cache) return cache;
	let file: KeyFile | undefined;
	try { file = JSON.parse(readFileSync(keyFilePath(), "utf8")) as KeyFile; } catch { file = undefined; }
	if (!file?.keys?.length) {
		file = { keys: [makeKey()] };
		saveKeys(file);
	}
	cache = file;
	registerEventSigner((hash) => {
		const { privateKey, kid } = currentKey();
		return { sig: sign(null, Buffer.from(hash, "hex"), privateKey).toString("base64"), kid };
	});
	return cache;
}

/** Mint a fresh Ed25519 key record. */
export function makeKey(): ServerKey {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		kid: "k" + new Date().toISOString().slice(0, 10).replace(/-/g, ""),
		publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string,
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
		createdAt: new Date().toISOString(), retiredAt: null,
	};
}

function saveKeys(file: KeyFile): void {
	const target = keyFilePath();
	mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
	const tmp = `${target}.tmp`;
	writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
}

/** Add a new signing key and retire the current one (CLI: rotate-server-key). */
export function rotateServerKey(): ServerKey {
	const file = loadServerKeys();
	const now = new Date().toISOString();
	for (const key of file.keys) if (!key.retiredAt) key.retiredAt = now;
	const fresh = makeKey();
	file.keys.push(fresh);
	saveKeys(file);
	cache = file;
	return fresh;
}

/** The current signing key (newest non-retired). */
export function currentKey(): { privateKey: KeyObject; publicKey: KeyObject; kid: string } {
	const file = loadServerKeys();
	const record = [...file.keys].reverse().find((k) => !k.retiredAt) ?? file.keys[file.keys.length - 1];
	return { privateKey: createPrivateKey(record.privateKeyPem), publicKey: createPublicKey(record.publicKeyPem), kid: record.kid };
}

/** Raw 32-byte public key of a PEM, base64 (the /.well-known form). */
export function rawPublicKeyB64(pemOrKey: string | KeyObject): string {
	const key = typeof pemOrKey === "string" ? createPublicKey(pemOrKey) : pemOrKey;
	const der = key.export({ type: "spki", format: "der" }) as Buffer;
	return der.subarray(der.length - 32).toString("base64");
}

/** Rebuild an Ed25519 public KeyObject from the raw 32-byte base64 form. */
export function publicKeyFromRaw(b64: string): KeyObject {
	const raw = Buffer.from(b64, "base64");
	if (raw.length !== 32) throw new Error("Ed25519 public key must be 32 bytes");
	const header = Buffer.from("302a300506032b6570032100", "hex");
	return createPublicKey({ key: Buffer.concat([header, raw]), format: "der", type: "spki" });
}

/** Keys to publish: current plus any retired within the last 30 days. */
export function publicKeys(): { kid: string; publicKey: string; createdAt: string; retiredAt: string | null }[] {
	const file = loadServerKeys();
	const cutoff = Date.now() - 30 * 24 * 3600_000;
	return file.keys.filter((k) => !k.retiredAt || Date.parse(k.retiredAt) > cutoff).map((k) => ({
		kid: k.kid, publicKey: rawPublicKeyB64(k.publicKeyPem), createdAt: k.createdAt, retiredAt: k.retiredAt ?? null,
	}));
}

/** Short fingerprint of a raw public key, for out-of-band comparison. */
export function fingerprintOf(rawB64: string): string {
	const hex = createHash("sha256").update(Buffer.from(rawB64, "base64")).digest("hex").slice(0, 16);
	return (hex.match(/.{4}/g) ?? []).join(" ");
}

/** Whether server keys exist on disk already. */
export function hasServerKeys(): boolean {
	return existsSync(keyFilePath());
}
