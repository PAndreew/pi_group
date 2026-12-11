import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { type Router } from "express";
import { config } from "./config.js";
import { HttpError } from "./files.js";
import { requireAuth } from "./auth.js";
import { conversationByNativeKey } from "./ledger/ledger.js";
import { allEvents } from "./ledger/projection.js";
import { appendEvent } from "./ledger/ledger.js";
import type { SessionMeta } from "./store.js";
import { tenantId } from "./tenant-context.js";

/*
 * Per-turn workspace snapshots in a shadow git repository (P4): each session folder is committed
 * (before/after a turn) into DATA_DIR/snapshots/<tenant>/<sha1(cwd)>.git, outside the project.
 * The user's own .git is never touched: commands run with --git-dir=<shadow> --work-tree=<cwd>.
 */

const gitEnv = (repo: string) => ({
	...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
	GIT_AUTHOR_NAME: "Beezy", GIT_AUTHOR_EMAIL: "beezy@localhost",
	GIT_COMMITTER_NAME: "Beezy", GIT_COMMITTER_EMAIL: "beezy@localhost",
	GIT_INDEX_FILE: path.join(repo, "index"),
});

let gitAvailable: boolean | undefined;
let gitProbed = false;

/** Whether git snapshots can run here (git on PATH and not disabled). */
export function snapshotsAvailable(): boolean {
	if (!config.snapshotsEnabled) return false;
	return gitAvailable ?? true;
}

async function probeGit(): Promise<boolean> {
	if (gitProbed) return gitAvailable ?? false;
	gitProbed = true;
	try {
		await exec(["--version"], "/tmp", path.join(os.tmpdir(), "beezy-nonexistent.git"));
		gitAvailable = true;
	} catch { gitAvailable = false; }
	return gitAvailable;
}

function exec(args: string[], cwd: string, repo: string, timeoutMs = 60_000): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("git", ["--git-dir=" + repo, "--work-tree=" + cwd, ...args], { cwd, env: gitEnv(repo), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
			if (error) reject(error as Error & { stdout?: string });
			else resolve(String(stdout));
		});
	});
}

/** Shadow repository path for a tenant + folder. */
export function shadowRepo(tenant: string, cwd: string): string {
	return path.join(config.dataDir, "snapshots", tenant, `${createHash("sha1").update(path.resolve(cwd)).digest("hex")}.git`);
}

const EXCLUDE = [".git/", "node_modules/", ".venv/", "__pycache__/", "dist/", "build/", "*.log"];

async function ensureRepo(repo: string): Promise<void> {
	if (existsSync(repo)) return;
	mkdirSync(repo, { recursive: true });
	await execFileAsync("git", ["init", "--bare", repo]);
	mkdirSync(path.join(repo, "info"), { recursive: true });
	writeFileSync(path.join(repo, "info", "exclude"), EXCLUDE.join("\n") + "\n");
}

function execFileAsync(command: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => execFile(command, args, { timeout: 60_000 }, (e, so) => (e ? reject(e) : resolve(String(so)))));
}

const mutexes = new Map<string, Promise<unknown>>();

function withMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const previous = mutexes.get(key) ?? Promise.resolve();
	const next = previous.catch(() => {}).then(fn);
	mutexes.set(key, next);
	void next.finally(() => { if (mutexes.get(key) === next) mutexes.delete(key); }).catch(() => {});
	return next;
}

/** Snapshot a folder now; returns the commit sha, or undefined when disabled/skipped. */
export async function snapshot(tenant: string, cwd: string): Promise<string | undefined> {
	if (!(await probeGit())) return undefined;
	const repo = shadowRepo(tenant, cwd);
	return withMutex(repo, async () => {
		await ensureRepo(repo);
		// Size guard: oversized changed/untracked files go to a temporary exclude file.
		const excludeFile = path.join(repo, "beezy-exclude");
		let excludes: string[] = [];
		try {
			const listing = await exec(["ls-files", "-o", "-m", "--exclude-standard", "-z"], cwd, repo).catch(() => "");
			let total = 0;
			for (const rel of listing.split("\0").filter(Boolean)) {
				try {
					const size = statSync(path.join(cwd, rel)).size;
					total += size;
					if (size > config.snapshotMaxFileMb * 1024 * 1024) excludes.push("/" + rel);
				} catch { /* deleted file: counts 0 */ }
			}
			if (total > config.snapshotMaxTotalMb * 1024 * 1024) return undefined;
		} catch { /* guard is best effort */ }
		writeFileSync(excludeFile, excludes.join("\n") + (excludes.length ? "\n" : ""));
		const base = process.env.PWD ?? cwd;
		void base;
		await exec(["-c", `core.excludesFile=${excludeFile}`, "add", "-A"], cwd, repo);
		const tree = (await exec(["write-tree"], cwd, repo)).trim();
		let parent = "";
		try { parent = (await exec(["rev-parse", "--verify", "-q", "refs/beezy/head"], cwd, repo)).trim(); } catch { /* first commit */ }
		if (parent) {
			const parentTree = (await exec(["rev-parse", `${parent}^{tree}`], cwd, repo)).trim();
			if (parentTree === tree) return parent;
		}
		const args = ["commit-tree", tree];
		if (parent) args.push("-p", parent);
		args.push("-m", "beezy snapshot");
		const commit = (await exec(args, cwd, repo)).trim();
		await exec(["update-ref", "refs/beezy/head", commit], cwd, repo);
		return commit;
	});
}

/** Files that differ between two commits: { path, status }. */
export async function checkpointDiff(tenant: string, cwd: string, commit: string, against?: string): Promise<{ path: string; status: string }[]> {
	const repo = shadowRepo(tenant, cwd);
	const refA = against ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
	const out = await exec(["diff", "--name-status", "-z", refA, commit], cwd, repo).catch(() => "");
	const parts = out.split("\0").filter(Boolean);
	const files: { path: string; status: string }[] = [];
	for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], path: parts[i + 1] });
	return files;
}

/** Unified diff of one file between two commits (capped at 1 MB). */
export async function checkpointFileDiff(tenant: string, cwd: string, commit: string, against: string | undefined, file: string): Promise<string> {
	const repo = shadowRepo(tenant, cwd);
	const refA = against ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
	const out = await exec(["diff", "-U3", refA, commit, "--", file], cwd, repo);
	return out.slice(0, 1024 * 1024);
}

/** Revert a folder's files to a commit; returns the changed file list. Internal paths are refused. */
export async function revertTo(tenant: string, cwd: string, commit: string): Promise<string[]> {
	if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new HttpError(400, "Bad commit");
	const repo = shadowRepo(tenant, cwd);
	const current = await snapshot(tenant, cwd);
	const changed: string[] = [];
	if (current && current !== commit) {
		const added = await exec(["diff", "--name-only", "--diff-filter=A", "-z", commit, current], cwd, repo).catch(() => "");
		for (const rel of added.split("\0").filter(Boolean)) {
			if (rel.includes("..") || path.isAbsolute(rel)) throw new HttpError(400, `Refusing path ${rel}`);
			const full = path.resolve(cwd, rel);
			if (!full.startsWith(path.resolve(cwd) + path.sep)) throw new HttpError(400, `Refusing path ${rel}`);
			const { rmSync } = await import("node:fs");
			rmSync(full, { force: true });
			changed.push(rel);
		}
	}
	await exec(["read-tree", commit], cwd, repo);
	await exec(["checkout-index", "-a", "-f"], cwd, repo);
	const after = await snapshot(tenant, cwd);
	void after;
	return changed;
}

/** Whether a snapshot is worthwhile for a session folder (skip home/root-size trees). */
export function snapshotWorthy(cwd: string): boolean {
	if (!config.snapshotsEnabled) return false;
	const resolved = path.resolve(cwd);
	if (resolved === path.resolve(os.homedir()) || resolved === path.parse(resolved).root) return false;
	return true;
}

/** Append a checkpoint event for a session (best effort, never throws into the caller in shadow flows). */
export function appendCheckpoint(meta: SessionMeta, commit: string, phase: "before" | "after", turnOf?: string): void {
	if (config.ledgerMode === "off") return;
	try {
		const conv = conversationByNativeKey(meta.key);
		if (!conv) return;
		appendEvent(conv.id, { type: "checkpoint", author: meta.agentId ?? "srv", body: { commit, phase, turnOf } });
	} catch (error) { console.error("snapshot checkpoint:", (error as Error).message); }
}

/** Snapshot routes for a session (mounted inside the sessions router). */
export function mountSnapshots(router: Router, load: (key: string, userId: string) => { meta: SessionMeta; access: string }): void {
	router.get("/sessions/:key/checkpoints", requireAuth, (req, res) => {
		const { meta } = load(String(req.params.key), req.user!.id);
		const conv = conversationByNativeKey(meta.key);
		const checkpoints = conv ? allEvents(conv.id).filter((e) => e.type === "checkpoint").map((e) => ({ seq: e.seq, ...(e.body as object), createdAt: e.createdAt })) : [];
		res.json({ checkpoints, snapshots: snapshotsAvailable() });
	});
	router.get("/sessions/:key/checkpoints/:commit/diff", requireAuth, async (req, res) => {
		const { meta } = load(String(req.params.key), req.user!.id);
		const commit = String(req.params.commit);
		const against = typeof req.query.against === "string" ? req.query.against : undefined;
		const file = typeof req.query.path === "string" ? req.query.path : undefined;
		if (file) return void res.type("text/plain").send(await checkpointFileDiff(meta.tenantId ?? tenantId(), meta.cwd, commit, against, file));
		res.json({ files: await checkpointDiff(meta.tenantId ?? tenantId(), meta.cwd, commit, against) });
	});
	router.post("/sessions/:key/revert", requireAuth, async (req, res) => {
		const { meta, access } = load(String(req.params.key), req.user!.id);
		if (!["owner", "admin", "write"].includes(access)) throw new HttpError(403, "Write access required");
		const commit = String((req.body as { commit?: string })?.commit ?? "");
		const changed = await revertTo(meta.tenantId ?? tenantId(), meta.cwd, commit).catch((e) => { throw e; });
		try {
			const conv = conversationByNativeKey(meta.key);
			if (conv) appendEvent(conv.id, { type: "note", author: req.user!.id ? `usr:${req.user!.id}` : "srv", body: { text: `reverted files to ${commit.slice(0, 7)}` } });
		} catch { /* note is best effort */ }
		res.json({ changed, commit });
	});
}

