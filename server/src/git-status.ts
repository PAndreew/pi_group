import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { toRel, within } from "./paths.js";

/** How a file changed: modified, added, deleted, renamed, copied, type changed, untracked, conflicted. */
export type ChangeKind = "M" | "A" | "D" | "R" | "C" | "T" | "?" | "U";
export interface GitChange {
	/** Repository-relative in parseStatus; relative to the shared root from gitStatus. */
	path: string;
	status: ChangeKind;
	/** Renames and copies: where it came from. */
	from?: string;
}

/** A session folder's git state, as shown under the session title. */
export interface GitStatus {
	/** Branch name, or a short commit id when the HEAD is detached. */
	branch: string;
	detached: boolean;
	/** Changed, staged, untracked and conflicted files together. */
	files: number;
	/** Remote tracking branch (e.g. origin/main), if any. */
	upstream?: string;
	ahead: number;
	behind: number;
	/** When the remote was last fetched successfully by us, if ever (behind is only as fresh as that). */
	fetchedAt?: number;
	/** The last background fetch failed (no network, no credentials); `behind` may be out of date. */
	fetchFailed?: boolean;
	/** The changed files (at most MAX_CHANGES; `files` counts them all). */
	changes?: GitChange[];
}

const MAX_CHANGES = 300;

/** A path as git prints it: C-quoted ("a\303\251.txt") when it has unusual characters. */
export function unquotePath(text: string): string {
	if (!text.startsWith('"') || !text.endsWith('"')) return text;
	const bytes: number[] = [];
	const body = text.slice(1, -1);
	const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
	for (let i = 0; i < body.length; i++) {
		const c = body[i];
		if (c !== "\\") {
			bytes.push(...Buffer.from(c, "utf8"));
			continue;
		}
		const next = body[i + 1];
		if (/[0-7]/.test(next ?? "")) {
			bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
			i += 3;
		} else {
			bytes.push(simple[next] ?? next.charCodeAt(0));
			i += 1;
		}
	}
	return Buffer.from(bytes).toString("utf8");
}

const kindOf = (xy: string): ChangeKind => {
	const code = xy[0] !== "." ? xy[0] : xy[1];
	return (["M", "A", "D", "R", "C", "T"].includes(code) ? code : "M") as ChangeKind;
};

/** git never prompts here: a fetch that needs credentials fails instead of hanging. */
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=10", LC_ALL: "C" };

function git(cwd: string, args: string[], timeout = 5000): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("git", args, { cwd, env, timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
	});
}

/** Parses `git status --porcelain=v2 --branch` output. */
export function parseStatus(out: string): GitStatus {
	const status: GitStatus = { branch: "", detached: false, files: 0, ahead: 0, behind: 0, changes: [] };
	const add = (change: GitChange) => void (status.changes!.length < MAX_CHANGES && status.changes!.push(change));
	let oid = "";
	for (const line of out.split("\n")) {
		if (!line) continue;
		if (line.startsWith("# branch.oid ")) oid = line.slice(13);
		else if (line.startsWith("# branch.head ")) status.branch = line.slice(14);
		else if (line.startsWith("# branch.upstream ")) status.upstream = line.slice(18);
		else if (line.startsWith("# branch.ab ")) {
			const [, ahead, behind] = /\+(\d+) -(\d+)/.exec(line) ?? [];
			status.ahead = Number(ahead) || 0;
			status.behind = Number(behind) || 0;
		} else if (!line.startsWith("#")) {
			status.files++;
			const fields = line.split(" ");
			if (line.startsWith("? ")) add({ path: unquotePath(line.slice(2)), status: "?" });
			else if (line.startsWith("1 ")) add({ path: unquotePath(fields.slice(8).join(" ")), status: kindOf(fields[1]) });
			else if (line.startsWith("2 ")) {
				const [to, from] = fields.slice(9).join(" ").split("\t");
				add({ path: unquotePath(to), status: kindOf(fields[1]), from: from === undefined ? undefined : unquotePath(from) });
			} else if (line.startsWith("u ")) add({ path: unquotePath(fields.slice(10).join(" ")), status: "U" });
		}
	}
	if (status.branch === "(detached)") {
		status.detached = true;
		status.branch = oid && oid !== "(initial)" ? oid.slice(0, 7) : "detached";
	}
	return status;
}

/** Fetch the remote at most this often per repository, in the background. */
const FETCH_EVERY_MS = 5 * 60_000;
const fetches = new Map<string, { at: number; ok?: number; failed?: boolean; running?: Promise<void> }>();

function fetchInBackground(root: string) {
	const entry = fetches.get(root) ?? { at: 0 };
	fetches.set(root, entry);
	if (entry.running || Date.now() - entry.at < FETCH_EVERY_MS) return;
	entry.at = Date.now();
	entry.running = git(root, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules"], 30_000)
		.then(() => { entry.ok = Date.now(); entry.failed = false; })
		.catch(() => { entry.failed = true; })
		.finally(() => { entry.running = undefined; });
}

/**
 * The git state of `cwd`, or null when it is not inside a work tree (or git is missing).
 * Reading never waits for the network; a throttled fetch keeps `behind` reasonably fresh.
 */
export async function gitStatus(cwd: string, options: { fetch?: boolean } = {}): Promise<GitStatus | null> {
	let root: string;
	try {
		root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
	} catch {
		return null;
	}
	let status: GitStatus;
	try {
		status = parseStatus(await git(root, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=normal"], 10_000));
	} catch {
		return null;
	}
	if (status.upstream && options.fetch !== false) fetchInBackground(root);
	const fetched = fetches.get(root);
	if (fetched?.ok) status.fetchedAt = fetched.ok;
	if (fetched?.failed) status.fetchFailed = true;
	// Paths the app can open: relative to the shared root (files outside it are counted, not listed).
	const rel = (p: string) => {
		const abs = path.join(root, p);
		return within(config.fsRoot, abs) ? toRel(abs) : undefined;
	};
	status.changes = (status.changes ?? []).flatMap((c) => {
		const p = rel(c.path);
		return p === undefined ? [] : [{ ...c, path: p, from: c.from === undefined ? undefined : rel(c.from) }];
	}).map((c) => (c.from === undefined ? { path: c.path, status: c.status } : c));
	return status;
}

/** The most of a diff sent to the viewer. */
const MAX_DIFF = 1024 * 1024;

/**
 * A file's changes against the last commit, as a unified diff (staged and unstaged together).
 * Untracked files show as wholly added. Null when the file is not in a repository or unchanged.
 */
export async function fileDiff(file: string): Promise<{ diff: string; status: ChangeKind; truncated?: boolean } | null> {
	let dir = path.dirname(file);
	while (!(await fs.stat(dir).then((s) => s.isDirectory(), () => false))) {
		const up = path.dirname(dir);
		if (up === dir) return null;
		dir = up;
	}
	let root: string;
	try {
		root = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
	} catch {
		return null;
	}
	const rel = path.relative(root, file).split(path.sep).join("/");
	if (rel.startsWith("../")) return null;
	const status = parseStatus(await git(root, ["--no-optional-locks", "status", "--porcelain=v2", "--untracked-files=all", "--", rel], 10_000).catch(() => ""));
	const change = status.changes?.[0];
	if (!change) return null;
	let diff: string;
	if (change.status === "?") {
		const buffer = await fs.readFile(file);
		if (buffer.subarray(0, 8000).includes(0)) return { diff: "", status: "?" };
		const lines = buffer.subarray(0, MAX_DIFF).toString("utf8").replace(/\r?\n$/, "").split(/\r?\n/);
		diff = [`--- /dev/null`, `+++ b/${rel}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
	} else {
		const hasHead = await git(root, ["rev-parse", "--verify", "-q", "HEAD"]).then(() => true, () => false);
		const args = ["--no-optional-locks", "diff", "--no-color", "--no-ext-diff", "-M", ...(hasHead ? ["HEAD"] : ["--cached"]), "--", rel];
		diff = await git(root, args, 10_000).catch(() => "");
	}
	return diff.length > MAX_DIFF ? { diff: diff.slice(0, MAX_DIFF), status: change.status, truncated: true } : { diff, status: change.status };
}
