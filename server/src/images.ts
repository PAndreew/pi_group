/**
 * Images in sessions, kept out of the event stream and served small.
 *
 * Agent messages carry images as inline base64 (pasted images, screenshots, `read` on a PNG). Sent
 * as they are, every viewer receives every image of the whole history in its first state event and
 * keeps it in memory as a string, a data: URL and a decoded bitmap. `slimImages` stores each image
 * once in the content-addressed blob store (ledger/blobs.ts) and sends a reference with its URL
 * instead; the browser fetches it lazily, cached forever (the URL names the content).
 *
 * `?size=s|m` on an image URL (here and on /fs/raw) serves a thumbnail made in a worker thread and
 * cached on disk, so the chat shows previews of a few dozen KB instead of multi-megabyte originals.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { Request, Response } from "express";
import { config } from "./config.js";
import { imageInfo } from "./image-info.js";
import type { ResizeReply, ResizeRequest } from "./image-worker.js";
import { getBlob, putBlob } from "./ledger/blobs.js";

/** Inline images up to this size stay in the message (not worth a request). */
const INLINE_LIMIT = 4 * 1024;

/** Thumbnail boxes: `s` for chat previews (max 16rem × 10rem at up to 2.5× density), `m` for larger panels. */
export const THUMB_SIZES = { s: { maxWidth: 640, maxHeight: 400 }, m: { maxWidth: 1280, maxHeight: 800 } } as const;
export type ThumbSize = keyof typeof THUMB_SIZES;
const JPEG_QUALITY = 78;
/** Thumbnail requests waiting for the worker beyond this get the original instead. */
const MAX_QUEUE = 64;
const WORKER_IDLE_MS = 60_000;

export const thumbSize = (value: unknown): ThumbSize | undefined => (value === "s" || value === "m" ? value : undefined);

// ---------------------------------------------------------------------------------------------
// Resize worker: one thread, started on demand, stopped when idle so its WebAssembly memory goes.

type Pending = { resolve: (reply: ResizeReply) => void };
let worker: Worker | undefined;
let idleTimer: NodeJS.Timeout | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function workerUrl() {
	// Under tsx (dev, tests) this module is the .ts source; built, it is dist/images.js.
	return new URL(import.meta.url.endsWith(".ts") ? "./image-worker.ts" : "./image-worker.js", import.meta.url);
}

function startWorker() {
	const w = new Worker(workerUrl());
	w.unref();
	w.on("message", (reply: ResizeReply) => {
		const job = pending.get(reply.id);
		pending.delete(reply.id);
		job?.resolve(reply);
		scheduleIdle();
	});
	const fail = (error: string) => {
		if (worker === w) worker = undefined;
		for (const [id, job] of pending) job.resolve({ id, ok: false, error });
		pending.clear();
	};
	w.on("error", (error) => fail(error.message));
	w.on("exit", (code) => fail(`resize worker exited (${code})`));
	return w;
}

function scheduleIdle() {
	clearTimeout(idleTimer);
	if (pending.size) return;
	idleTimer = setTimeout(() => {
		if (pending.size || !worker) return;
		const w = worker;
		worker = undefined;
		void w.terminate();
	}, WORKER_IDLE_MS);
	idleTimer.unref();
}

/** Stop the worker now (tests, shutdown); the next resize starts a new one. */
export async function stopImageWorker() {
	clearTimeout(idleTimer);
	const w = worker;
	worker = undefined;
	await w?.terminate();
}

/** Fit an image into a box in the worker: the smaller image, "same" when it already fits, or undefined when it cannot be decoded. */
export async function resizeImage(bytes: Uint8Array, box: { maxWidth: number; maxHeight: number }, quality = JPEG_QUALITY): Promise<{ bytes: Uint8Array; mimeType: string; width: number; height: number } | "same" | undefined> {
	if (pending.size >= MAX_QUEUE) return undefined;
	clearTimeout(idleTimer);
	worker ??= startWorker();
	const id = nextId++;
	const reply = await new Promise<ResizeReply>((resolve) => {
		pending.set(id, { resolve });
		// A copy: the caller may keep using its bytes (a blob it also serves).
		worker!.postMessage({ id, bytes: new Uint8Array(bytes), ...box, quality } satisfies ResizeRequest);
	});
	if (!reply.ok) return undefined;
	if ("same" in reply) return "same";
	return { bytes: reply.bytes, mimeType: reply.mimeType, width: reply.width, height: reply.height };
}

// ---------------------------------------------------------------------------------------------
// Thumbnail cache: DATA_DIR/thumbs/<2 hex>/<key>-<size>.(jpg|png|same).

const thumbDir = () => path.join(config.dataDir, "thumbs");
const making = new Map<string, Promise<{ file: string; mimeType: string } | undefined>>();

/**
 * A cached thumbnail of an image, made once per source and size. `key` identifies the source
 * content (a blob hash, or a hash of a file's path, size and mtime). Undefined: serve the original
 * (it is small enough already, or cannot be decoded).
 */
export function thumbnail(key: string, size: ThumbSize, read: () => Promise<Uint8Array | undefined>) {
	if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid thumbnail key");
	const base = path.join(thumbDir(), key.slice(0, 2), `${key}-${size}`);
	const id = `${key}-${size}`;
	const running = making.get(id);
	if (running) return running;
	const job = (async () => {
		if (existsSync(`${base}.jpg`)) return { file: `${base}.jpg`, mimeType: "image/jpeg" };
		if (existsSync(`${base}.png`)) return { file: `${base}.png`, mimeType: "image/png" };
		if (existsSync(`${base}.same`)) return undefined;
		const bytes = await read();
		if (!bytes) return undefined;
		const result = await resizeImage(bytes, THUMB_SIZES[size]);
		if (!result) return undefined;
		await fs.mkdir(path.dirname(base), { recursive: true });
		const file = result === "same" ? `${base}.same` : `${base}.${result.mimeType === "image/png" ? "png" : "jpg"}`;
		const tmp = `${file}.${process.pid}.tmp`;
		await fs.writeFile(tmp, result === "same" ? new Uint8Array() : result.bytes);
		await fs.rename(tmp, file);
		return result === "same" ? undefined : { file, mimeType: result.mimeType };
	})().finally(() => making.delete(id));
	making.set(id, job);
	return job;
}

/** The thumbnail key of a file on disk: changes when the file does. */
export const fileThumbKey = (file: string, stat: { size: number; mtimeMs: number }) => createHash("sha256").update(`${file}\0${stat.size}\0${stat.mtimeMs}`).digest("hex");

const RASTER = /^image\/(png|jpeg|webp|bmp)$/;
/** Whether a thumbnail can be made of a file of this type (not SVG, GIF animations or HEIC). */
export const thumbnailable = (mimeType: string) => RASTER.test(mimeType);

function imageHeaders(res: Response) {
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
}

/** GET a stored image (by blob hash), or its thumbnail with ?size=s|m. The URL names the content, so it is cached for good. */
export async function sendBlobImage(req: Request, res: Response, sha: string) {
	const bytes = /^[0-9a-f]{64}$/.test(sha) ? getBlob(sha) : undefined;
	const info = bytes && imageInfo(bytes);
	// Only images: the blob store also holds other files (task inputs).
	if (!bytes || !info) return void res.status(404).json({ error: "Image not found" });
	imageHeaders(res);
	res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
	const size = thumbSize(req.query.size);
	const thumb = size && thumbnailable(info.mimeType) ? await thumbnail(sha, size, async () => bytes).catch(() => undefined) : undefined;
	if (thumb) return void res.sendFile(thumb.file, { headers: { "Content-Type": thumb.mimeType } });
	res.setHeader("Content-Type", info.mimeType);
	res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

// ---------------------------------------------------------------------------------------------
// Slimming outgoing events.

type Stored = { blob: string; size: number; mimeType: string; width?: number; height?: number };
/** Image blocks already stored, by identity: live sessions resend the same message objects. */
const stored = new WeakMap<object, Stored>();

const imageUrl = (key: string, sha: string) => `/api/sessions/${encodeURIComponent(key)}/images/${sha}`;

function store(block: Record<string, unknown>): Stored | undefined {
	const known = stored.get(block);
	if (known) return known;
	const bytes = Buffer.from(block.data as string, "base64");
	const info = imageInfo(bytes);
	const mimeType = info?.mimeType ?? (typeof block.mimeType === "string" ? block.mimeType : "application/octet-stream");
	try {
		const { sha256, size } = putBlob(bytes, mimeType);
		const entry: Stored = { blob: sha256, size, mimeType, width: info?.width, height: info?.height };
		stored.set(block, entry);
		return entry;
	} catch (error) {
		console.error("image store:", (error as Error).message);
		return undefined;
	}
}

function slimBlock(key: string, block: Record<string, unknown>): Record<string, unknown> | undefined {
	if (block.type !== "image") return undefined;
	if (typeof block.data === "string") {
		if (block.data.length <= INLINE_LIMIT) return undefined;
		const entry = store(block);
		if (!entry) return undefined;
		const { data: _data, ...rest } = block;
		return { ...rest, ...entry, url: imageUrl(key, entry.blob) };
	}
	// Ledger references (projected without inlining).
	if (typeof block.blob === "string" && /^[0-9a-f]{64}$/.test(block.blob) && block.url === undefined) return { ...block, url: imageUrl(key, block.blob) };
	return undefined;
}

function walk(key: string, value: unknown, depth: number): unknown {
	if (depth > 40 || !value || typeof value !== "object") return value;
	if (Array.isArray(value)) {
		let out: unknown[] | undefined;
		for (let i = 0; i < value.length; i++) {
			const next = walk(key, value[i], depth + 1);
			if (next !== value[i]) (out ??= value.slice())[i] = next;
		}
		return out ?? value;
	}
	const object = value as Record<string, unknown>;
	const slim = slimBlock(key, object);
	if (slim) return slim;
	let out: Record<string, unknown> | undefined;
	for (const k in object) {
		const v = object[k];
		if (!v || typeof v !== "object") continue;
		const next = walk(key, v, depth + 1);
		if (next !== v) (out ??= { ...object })[k] = next;
	}
	return out ?? value;
}

/**
 * A session event with its inline images replaced by stored references
 * (`{ type: "image", blob, size, mimeType, width, height, url }`). Never mutates the input;
 * returns it unchanged when it carries no images.
 */
export function slimImages<T>(key: string, event: T): T {
	return walk(key, event, 0) as T;
}
