import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import type { AgentMessage } from "../harness/types.js";
import { ledgerDb, transaction } from "./db.js";
import { sha256Hex } from "./canonical.js";

const INLINE_LIMIT = 16 * 1024;

/** Filesystem path of a blob: DATA_DIR/blobs/<first 2 hex>/<rest>. */
export function blobPath(sha256: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid blob hash");
	return path.join(config.dataDir, "blobs", sha256.slice(0, 2), sha256.slice(2));
}

/** Store bytes content-addressed; returns the hash and size. */
export function putBlob(data: Uint8Array, mime?: string): { sha256: string; size: number } {
	const sha256 = sha256Hex(data);
	const file = blobPath(sha256);
	if (!existsSync(file)) {
		mkdirSync(path.dirname(file), { recursive: true });
		const tmp = `${file}.${process.pid}.tmp`;
		writeFileSync(tmp, data);
		renameSync(tmp, file);
	}
	ledgerDb().prepare("INSERT OR IGNORE INTO blobs (sha256, size, mime, created_at) VALUES (?, ?, ?, ?)").run(sha256, data.length, mime ?? null, new Date().toISOString());
	return { sha256, size: data.length };
}

/** Read a blob's bytes, or undefined when unknown/invalid. */
export function getBlob(sha256: string): Uint8Array | undefined {
	if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined;
	try { return readFileSync(blobPath(sha256)); } catch { return undefined; }
}

/** Whether a blob exists. */
export function hasBlob(sha256: string): boolean {
	return /^[0-9a-f]{64}$/.test(sha256) && existsSync(blobPath(sha256));
}

/** Record that a conversation event references a blob (for federated blob access checks). */
export function recordBlobRefs(conversationId: string, seq: number, shas: string[]): void {
	for (const sha of shas) {
		ledgerDb().prepare("INSERT OR IGNORE INTO blob_refs (conversation_id, seq, sha256) VALUES (?, ?, ?)").run(conversationId, seq, sha);
	}
}

/** Collect blob hashes referenced anywhere in a value. */
export function collectBlobShas(value: unknown, out = new Set<string>()): string[] {
	if (Array.isArray(value)) for (const v of value) collectBlobShas(v, out);
	else if (value && typeof value === "object") {
		const o = value as Record<string, unknown>;
		if (typeof o.blob === "string" && /^[0-9a-f]{64}$/.test(o.blob)) out.add(o.blob);
		if (typeof o.sha256 === "string" && /^[0-9a-f]{64}$/.test(o.sha256)) out.add(o.sha256);
		for (const v of Object.values(o)) collectBlobShas(v, out);
	}
	return [...out];
}

function mapBlocks(message: AgentMessage, fn: (block: Record<string, unknown>) => Record<string, unknown>): AgentMessage {
	if (!Array.isArray(message.content)) return message;
	return { ...message, content: message.content.map((b) => (b && typeof b === "object" ? fn(b as Record<string, unknown>) : b)) };
}

/** Replace inline base64 images over 16 KiB with blob references; never mutates the input. */
export function externalizeBlobs(message: AgentMessage): AgentMessage {
	return mapBlocks(message, (block) => {
		if (block.type !== "image" || typeof block.data !== "string") return block;
		const bytes = Buffer.from(block.data, "base64");
		if (bytes.length <= INLINE_LIMIT) return block;
		const { sha256, size } = putBlob(bytes, typeof block.mimeType === "string" ? block.mimeType : undefined);
		const { data: _drop, ...rest } = block;
		return { ...rest, blob: sha256, size };
	});
}

/** The reverse of externalizeBlobs; unknown blobs stay as references. */
export function inlineBlobs(message: AgentMessage): AgentMessage {
	return mapBlocks(message, (block) => {
		if (block.type !== "image" || typeof block.blob !== "string" || typeof block.data === "string") return block;
		const bytes = getBlob(block.blob);
		if (!bytes) return block;
		const { blob: _drop, ...rest } = block;
		return { ...rest, data: Buffer.from(bytes).toString("base64") };
	});
}

/** Whether the ledger is enabled (not "off"). */
export function ledgerEnabled(): boolean {
	return config.ledgerMode !== "off";
}

/** Wrap a ledger call so shadow-mode failures never break the caller. */
export function ledgerSafe<T>(fn: () => T, fallback: T): T {
	if (!ledgerEnabled()) return fallback;
	try { return fn(); } catch (error) { console.error("ledger:", (error as Error).message); return fallback; }
}

/** Record refs for a stored body inside the current transaction (best effort helper). */
export function noteBlobRefs(conversationId: string, seq: number, body: unknown): void {
	try { transaction(() => recordBlobRefs(conversationId, seq, collectBlobShas(body))); } catch { /* table may not be needed */ }
}
