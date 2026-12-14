import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-images-"));
process.env.DATA_DIR = dir;

const { imageInfo } = await import("./image-info.js");
const { resizeImage, slimImages, stopImageWorker, thumbnail } = await import("./images.js");
const { getBlob, closeLedger } = await import("./ledger/index.js");

after(async () => { await stopImageWorker(); closeLedger(); rmSync(dir, { recursive: true, force: true }); });

const photon: typeof import("@silvia-odwyer/photon-node") = createRequire(import.meta.url)("@silvia-odwyer/photon-node");

/** A noisy RGBA image (noise so PNG does not compress it to nothing). */
function pixels(w: number, h: number, alpha = 255) {
	const px = new Uint8Array(w * h * 4);
	let seed = 7;
	for (let i = 0; i < px.length; i += 4) {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		px[i] = seed & 255; px[i + 1] = (seed >> 8) & 255; px[i + 2] = (seed >> 16) & 255; px[i + 3] = alpha;
	}
	return new photon.PhotonImage(px, w, h);
}
const png = (w: number, h: number, alpha = 255) => pixels(w, h, alpha).get_bytes();
const jpeg = (w: number, h: number) => pixels(w, h).get_bytes_jpeg(80);

/** A JPEG with an EXIF APP1 segment carrying `orientation`. */
function withOrientation(bytes: Uint8Array, orientation: number) {
	const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0, 0, 0];
	const body = [..."Exif"].map((c) => c.charCodeAt(0)).concat([0, 0], tiff);
	const app1 = [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
	return new Uint8Array([...bytes.subarray(0, 2), ...app1, ...bytes.subarray(2)]);
}

test("imageInfo reads format, size and EXIF orientation from headers", () => {
	assert.deepEqual(imageInfo(png(30, 20)), { mimeType: "image/png", width: 30, height: 20, orientation: 1 });
	assert.deepEqual(imageInfo(jpeg(30, 20)), { mimeType: "image/jpeg", width: 30, height: 20, orientation: 1 });
	assert.equal(imageInfo(withOrientation(jpeg(30, 20), 6))?.orientation, 6);
	assert.equal(imageInfo(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), undefined);
	assert.equal(imageInfo(new Uint8Array([0xff, 0xd8])) === undefined, true);
	// Truncated or garbage input never throws.
	for (let n = 0; n < 64; n++) imageInfo(png(8, 8).subarray(0, n));
	for (let n = 0; n < 64; n++) imageInfo(withOrientation(jpeg(8, 8), 6).subarray(0, n));
});

test("resizeImage shrinks large images into the box, keeps small ones, and keeps transparency", async () => {
	const big = await resizeImage(png(1600, 1000), { maxWidth: 640, maxHeight: 400 });
	assert.ok(big && big !== "same");
	assert.equal(big.mimeType, "image/jpeg");
	assert.deepEqual([big.width, big.height], [640, 400]);
	assert.equal(await resizeImage(png(300, 200), { maxWidth: 640, maxHeight: 400 }), "same");
	const clear = await resizeImage(png(1600, 1000, 128), { maxWidth: 640, maxHeight: 400 });
	assert.ok(clear && clear !== "same");
	assert.equal(clear.mimeType, "image/png");
	assert.equal(await resizeImage(new TextEncoder().encode("not an image"), { maxWidth: 10, maxHeight: 10 }), undefined);
});

test("resizeImage turns EXIF-rotated photos upright", async () => {
	const turned = await resizeImage(withOrientation(jpeg(60, 20), 6), { maxWidth: 640, maxHeight: 640 });
	assert.ok(turned && turned !== "same");
	assert.deepEqual([turned.width, turned.height], [20, 60]);
});

test("thumbnail is made once and cached on disk", async () => {
	const key = "a".repeat(64);
	let reads = 0;
	const read = async () => { reads++; return png(1600, 1000); };
	const first = await thumbnail(key, "s", read);
	assert.ok(first && existsSync(first.file));
	assert.deepEqual(await thumbnail(key, "s", read), first);
	assert.equal(reads, 1);
	const small = "b".repeat(64);
	assert.equal(await thumbnail(small, "s", async () => png(100, 100)), undefined);
	assert.ok(readdirSync(path.join(dir, "thumbs", "bb")).some((f) => f.endsWith(".same")));
});

test("slimImages swaps inline images for stored references without touching the input", () => {
	const bytes = png(200, 100);
	const data = Buffer.from(bytes).toString("base64");
	const tiny = Buffer.from(png(1, 1)).toString("base64");
	const message = { role: "toolResult", content: [{ type: "text", text: "shot" }, { type: "image", data, mimeType: "image/png" }, { type: "image", data: tiny, mimeType: "image/png" }] };
	const event = { type: "state", state: { messages: [message], partial: null, running: false } };
	const slim = slimImages("s/1", event);
	assert.notEqual(slim, event);
	assert.equal(event.state.messages[0].content[1].data, data, "input untouched");
	const block = slim.state.messages[0].content[1] as Record<string, unknown>;
	assert.equal(block.data, undefined);
	assert.equal(block.mimeType, "image/png");
	assert.deepEqual([block.width, block.height], [200, 100]);
	assert.equal(block.url, `/api/sessions/s%2F1/images/${block.blob}`);
	assert.ok(Buffer.from(getBlob(String(block.blob))!).equals(Buffer.from(bytes)));
	assert.equal(slim.state.messages[0].content[2], message.content[2], "small images stay inline");
	assert.equal(slim.state.messages[0].content[0], message.content[0]);
	// Nothing to slim: the very same object.
	const plain = { type: "message", message: { role: "user", content: [{ type: "text", text: "hi" }] } };
	assert.equal(slimImages("s/1", plain), plain);
	// Ledger references get their URL.
	const ref = slimImages("k", { content: [{ type: "image", blob: "c".repeat(64), mimeType: "image/png" }] });
	assert.equal((ref.content[0] as Record<string, unknown>).url, `/api/sessions/k/images/${"c".repeat(64)}`);
});
