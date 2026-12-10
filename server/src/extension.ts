import type { Router } from "express";
import { z } from "zod";
import { requireAuth } from "./auth.js";
import type { ChatDeps } from "./chats.js";
import { HttpError, resolveSafe, toRel } from "./files.js";
import { checkProject } from "./projects.js";
import { accessOf } from "./sessions.js";
import { store } from "./store.js";

/**
 * The browser extension (extension/): someone picks elements on a page in their own browser and asks
 * about them. The agent never controls that tab; it answers, and changes things in its own
 * environment (the folder's source, its shared browser). The reply shows in a bubble on the page.
 */

/** Same first line as the web's picks in the shared browser (web/src/lib/element-refs.ts), so the session view shows them as cards. */
export const EXTENSION_REFS_HEADER = "Referenced page elements (picked in the user's own browser):";
export const EXTENSION_OPEN = "\n\n<browser-extension>\n";
export const EXTENSION_CLOSE = "\n</browser-extension>";

const short = (max: number) => z.string().max(max);
const elementSchema = z.object({
	selector: short(2000),
	tag: short(100),
	role: short(100).optional(),
	text: short(2000).default(""),
	html: short(4000).default(""),
	box: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite(), height: z.number().finite() }),
	component: short(300).optional(),
	source: short(1000).optional(),
});
const refSchema = z.object({
	elements: z.array(elementSchema).min(1).max(12),
	/** PNG of the picked area, base64 without the data: prefix. */
	image: z.string().max(8_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
});
export const askSchema = z.object({
	/** Continue this session; a new one is started when it is missing. */
	key: z.string().max(300).optional(),
	/** Folder for a new session, relative to the shared root. */
	path: z.string().max(1000).default(""),
	/** Project for a new session (the chat bar's project picker). */
	projectId: z.string().max(200).optional(),
	/** A new session is left untitled (named like any session started in Beezy) instead of "🧭 <page title>": the bar follows the session open in Beezy. */
	untitled: z.boolean().default(false),
	text: z.string().trim().min(1).max(20_000),
	page: z.object({ url: short(4000), title: short(500).default("") }),
	selection: short(10_000).optional(),
	refs: z.array(refSchema).max(10).default([]),
});
export type AskInput = z.infer<typeof askSchema>;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const inline = (text: string) => oneLine(text).replace(/`/g, "'");

/** The prompt the agent gets: the question, the picks (in the web's reference format) and a hidden note on where it was asked. */
export function extensionPrompt(input: AskInput): string {
	const parts = [input.text.trim()];
	if (input.selection?.trim()) parts.push(`Selected text on the page:\n> ${input.selection.trim().replace(/\r?\n/g, "\n> ")}`);
	if (input.refs.length) {
		const lines = [EXTENSION_REFS_HEADER];
		const title = inline(input.page.title).replace(/[()]/g, "");
		input.refs.forEach((ref, i) => {
			lines.push(`${i + 1}. On ${input.page.url.replace(/\s/g, "%20")}${title ? ` (${title})` : ""}:`);
			for (const el of ref.elements) {
				const origin = [el.component && `component ${inline(el.component)}`, el.source && `source ${inline(el.source)}`].filter(Boolean).join(", ");
				const text = inline(el.text).replace(/"/g, "'").slice(0, 120);
				const { x, y, width, height } = el.box;
				lines.push(`   - \`${inline(el.selector)}\`${text ? ` "${text}"` : ""}${origin ? ` (${origin})` : ""} at ${Math.round(x)},${Math.round(y)} ${Math.round(width)}×${Math.round(height)}`);
				lines.push(`     \`${inline(el.html).slice(0, ref.elements.length > 1 ? 300 : 1200)}\``);
			}
		});
		parts.push(lines.join("\n"));
	} else parts.push(`Asked about the page ${input.page.url}${input.page.title ? ` (${oneLine(input.page.title)})` : ""}.`);
	const note = [
		"Asked from the Beezy browser extension. The page is open in the user's own browser, which you cannot see or control; picked areas are attached as screenshots.",
		"To change something, edit the source in this folder (the picks may name the source file and component), or open the URL in your shared browser if it is reachable from this server, to check the result.",
		"Your reply shows in a small bubble over the page: keep it short and lead with the answer.",
		'To point at things on the page, end with a ```page-notes block holding a JSON array of {"selector": "<CSS selector>", "note": "<one or two sentences>"}; each note is pinned to its element.',
	].join("\n");
	return parts.join("\n\n") + EXTENSION_OPEN + note + EXTENSION_CLOSE;
}

export function mountExtension(router: Router, deps: Pick<ChatDeps, "createSession" | "promptSession" | "harnessFor" | "sessionSummary">) {
	router.post("/extension/ask", requireAuth, async (req, res) => {
		const input = askSchema.parse(req.body);
		const user = req.user!;
		let meta = input.key ? store.session(input.key) : undefined;
		if (meta && (meta.deleted || meta.archivedAt || !accessOf(user, meta))) meta = undefined;
		if (meta && !["admin", "owner", "write"].includes(accessOf(user, meta)!)) throw new HttpError(403, "You have read-only access to this session");
		if (!meta) {
			const cwd = resolveSafe(input.path);
			let host = "";
			try { host = new URL(input.page.url).host; } catch {}
			const name = input.untitled ? undefined : `🧭 ${oneLine(input.page.title) || host || "Web page"}`.slice(0, 120);
			meta = await deps.createSession(user, { harness: await deps.harnessFor(user), cwd, name, projectId: checkProject(input.projectId, user) });
		}
		const images = input.refs.flatMap((ref) => (ref.image ? [{ data: ref.image, mimeType: "image/png" }] : []));
		await deps.promptSession(meta, user, { text: extensionPrompt(input), images: images.length ? images : undefined });
		const session = deps.sessionSummary(store.session(meta.key)!, user);
		res.json({ key: meta.key, path: toRel(meta.cwd), session });
	});

	/** The bar's +: a new, empty and untitled session, which the extension then opens in Beezy. */
	router.post("/extension/session", requireAuth, async (req, res) => {
		const input = z.object({ path: z.string().max(1000).default(""), projectId: z.string().max(200).optional() }).parse(req.body);
		const user = req.user!;
		const meta = await deps.createSession(user, { harness: await deps.harnessFor(user), cwd: resolveSafe(input.path), projectId: checkProject(input.projectId, user) });
		res.json({ key: meta.key, path: toRel(meta.cwd), session: deps.sessionSummary(store.session(meta.key)!, user) });
	});
}
