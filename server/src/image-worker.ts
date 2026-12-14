/**
 * Image resizing off the main thread (images.ts starts it). Photon is WebAssembly, so decoding a
 * 12-megapixel photo takes a few hundred milliseconds of CPU that must not stall the event loop.
 */
import { createRequire } from "node:module";
import { parentPort } from "node:worker_threads";
import { imageInfo } from "./image-info.js";

type Photon = typeof import("@silvia-odwyer/photon-node");
type PhotonImage = InstanceType<Photon["PhotonImage"]>;

export interface ResizeRequest {
	id: number;
	bytes: Uint8Array;
	/** Fit inside this box (CSS-pixel box times the densest screen we serve). */
	maxWidth: number;
	maxHeight: number;
	/** JPEG quality for opaque results. */
	quality: number;
}

export type ResizeResult =
	| { ok: true; bytes: Uint8Array; mimeType: string; width: number; height: number }
	/** Already small enough and upright: serve the original. */
	| { ok: true; same: true }
	| { ok: false; error: string };

export type ResizeReply = ResizeResult & { id: number };

/** Refuse to decode more pixels than this (decompression bombs); such images are served as they are. */
export const MAX_PIXELS = 60_000_000;

const photon: Photon = createRequire(import.meta.url)("@silvia-odwyer/photon-node");

/** The image turned upright per its EXIF orientation (2–8); returns a new image or the same one. */
function upright(image: PhotonImage, orientation: number): PhotonImage {
	if (orientation === 2 || orientation === 3) photon.fliph(image);
	if (orientation === 3 || orientation === 4) photon.flipv(image);
	if (orientation < 5) return image;
	// 5–8 swap the axes: rotate 90° clockwise (6, 5) or counter-clockwise (8, 7), then mirror 5 and 7.
	const w = image.get_width();
	const h = image.get_height();
	const src = image.get_raw_pixels();
	const dst = new Uint8Array(src.length);
	const clockwise = orientation === 5 || orientation === 6;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const to = clockwise ? x * h + (h - 1 - y) : (w - 1 - x) * h + y;
			dst.set(src.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), to * 4);
		}
	}
	const rotated = new photon.PhotonImage(dst, h, w);
	if (orientation === 5 || orientation === 7) photon.fliph(rotated);
	return rotated;
}

function opaque(image: PhotonImage) {
	const px = image.get_raw_pixels();
	for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return false;
	return true;
}

export function resize(req: Omit<ResizeRequest, "id">): ResizeResult {
	const info = imageInfo(req.bytes);
	if (!info || info.mimeType === "image/avif" || info.mimeType === "image/gif") return { ok: false, error: "unsupported format" };
	if (info.width && info.height && info.width * info.height > MAX_PIXELS) return { ok: false, error: "too many pixels" };
	const decoded = photon.PhotonImage.new_from_byteslice(req.bytes);
	let image = decoded;
	try {
		const swap = info.orientation >= 5;
		const w = decoded.get_width();
		const h = decoded.get_height();
		const [ow, oh] = swap ? [h, w] : [w, h];
		const scale = Math.min(1, req.maxWidth / ow, req.maxHeight / oh);
		if (scale === 1 && info.orientation === 1) return { ok: true, same: true };
		if (scale < 1) image = photon.resize(decoded, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), photon.SamplingFilter.Triangle);
		const turned = upright(image, info.orientation);
		if (turned !== image) {
			if (image !== decoded) image.free();
			image = turned;
		}
		const png = !opaque(image);
		const bytes = png ? image.get_bytes() : image.get_bytes_jpeg(req.quality);
		return { ok: true, bytes, mimeType: png ? "image/png" : "image/jpeg", width: image.get_width(), height: image.get_height() };
	} finally {
		if (image !== decoded) image.free();
		decoded.free();
	}
}

parentPort?.on("message", (req: ResizeRequest) => {
	let reply: ResizeReply;
	try {
		reply = { id: req.id, ...resize(req) };
	} catch (error) {
		reply = { id: req.id, ok: false, error: (error as Error).message };
	}
	const transfer = reply.ok && "bytes" in reply ? [reply.bytes.buffer as ArrayBuffer] : [];
	parentPort!.postMessage(reply, transfer);
});
