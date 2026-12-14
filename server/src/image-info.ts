/**
 * What an image is from its first bytes: format and pixel size, without decoding it. Used to label
 * image blocks sent to viewers, to serve stored images with the right type, and to refuse
 * decompression bombs before the resize worker decodes anything.
 */
export interface ImageInfo {
	mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/avif";
	width?: number;
	height?: number;
	/** EXIF orientation (1–8) of JPEG and WebP images; 1 when absent. */
	orientation: number;
}

const ascii = (b: Uint8Array, at: number, text: string) => [...text].every((c, i) => b[at + i] === c.charCodeAt(0));
const u16be = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u24le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32be = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const u32le = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

/** The format and size of an image, or undefined for anything else (SVG, HEIC, not an image). */
export function imageInfo(b: Uint8Array): ImageInfo | undefined {
	if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, "PNG") && ascii(b, 12, "IHDR")) {
		return { mimeType: "image/png", width: u32be(b, 16), height: u32be(b, 20), orientation: 1 };
	}
	if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
	if (b.length >= 10 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) {
		return { mimeType: "image/gif", width: u16le(b, 6), height: u16le(b, 8), orientation: 1 };
	}
	if (b.length >= 30 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return webp(b);
	if (b.length >= 26 && ascii(b, 0, "BM")) {
		return { mimeType: "image/bmp", width: Math.abs(u32le(b, 18) | 0), height: Math.abs(u32le(b, 22) | 0), orientation: 1 };
	}
	if (b.length >= 12 && ascii(b, 4, "ftypavi")) return { mimeType: "image/avif", orientation: 1 };
	return undefined;
}

function jpeg(b: Uint8Array): ImageInfo {
	const info: ImageInfo = { mimeType: "image/jpeg", orientation: 1 };
	let at = 2;
	while (at + 4 <= b.length) {
		if (b[at] !== 0xff) break;
		const marker = b[at + 1];
		if (marker === 0xff) { at++; continue; }
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
		const length = u16be(b, at + 2);
		if (marker === 0xe1 && ascii(b, at + 4, "Exif\0\0")) info.orientation = tiffOrientation(b, at + 10);
		// Start of frame (not DHT, JPG or DAC, which share the range).
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && at + 9 <= b.length) {
			info.height = u16be(b, at + 5);
			info.width = u16be(b, at + 7);
			break;
		}
		if (marker === 0xda) break;
		at += 2 + length;
	}
	return info;
}

function webp(b: Uint8Array): ImageInfo {
	const info: ImageInfo = { mimeType: "image/webp", orientation: 1 };
	let at = 12;
	while (at + 8 <= b.length) {
		const size = u32le(b, at + 4);
		const data = at + 8;
		if (ascii(b, at, "VP8X") && data + 10 <= b.length) {
			info.width = u24le(b, data + 4) + 1;
			info.height = u24le(b, data + 7) + 1;
		} else if (ascii(b, at, "VP8 ") && data + 10 <= b.length && info.width === undefined) {
			info.width = u16le(b, data + 6) & 0x3fff;
			info.height = u16le(b, data + 8) & 0x3fff;
		} else if (ascii(b, at, "VP8L") && data + 5 <= b.length && info.width === undefined) {
			const bits = u32le(b, data + 1);
			info.width = (bits & 0x3fff) + 1;
			info.height = ((bits >> 14) & 0x3fff) + 1;
		} else if (ascii(b, at, "EXIF") && data + size <= b.length) {
			info.orientation = tiffOrientation(b, ascii(b, data, "Exif\0\0") ? data + 6 : data);
		}
		at = data + size + (size % 2);
	}
	return info;
}

function tiffOrientation(b: Uint8Array, start: number): number {
	if (start + 8 > b.length) return 1;
	const le = b[start] === 0x49;
	const r16 = (at: number) => (le ? u16le(b, at) : u16be(b, at));
	const r32 = (at: number) => (le ? u32le(b, at) : u32be(b, at));
	const ifd = start + r32(start + 4);
	if (ifd + 2 > b.length) return 1;
	const count = r16(ifd);
	for (let i = 0; i < count; i++) {
		const entry = ifd + 2 + i * 12;
		if (entry + 12 > b.length) return 1;
		if (r16(entry) === 0x0112) {
			const value = r16(entry + 8);
			return value >= 1 && value <= 8 ? value : 1;
		}
	}
	return 1;
}
