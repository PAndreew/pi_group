import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Changed files are listed relative to the shared root: make the temp folder that root.
const tmp = mkdtempSync(path.join(os.tmpdir(), "beezy-git-root-"));
process.env.FS_ROOT = tmp;
const { fileDiff, gitStatus, parseStatus, unquotePath } = await import("./git-status.js");

test("parses branch, upstream, ahead/behind and lists every changed file once", () => {
	const status = parseStatus(
		[
			"# branch.oid 1234567890abcdef",
			"# branch.head main",
			"# branch.upstream origin/main",
			"# branch.ab +2 -3",
			"1 .M N... 100644 100644 100644 a b src/a.ts",
			"2 R. N... 100644 100644 100644 a b R100 new.ts\told.ts",
			"u UU N... 100644 100644 100644 100644 a b c conflict.ts",
			"? notes.md",
			"",
		].join("\n"),
	);
	assert.deepEqual(status, {
		branch: "main",
		detached: false,
		files: 4,
		upstream: "origin/main",
		ahead: 2,
		behind: 3,
		changes: [
			{ path: "src/a.ts", status: "M" },
			{ path: "new.ts", status: "R", from: "old.ts" },
			{ path: "conflict.ts", status: "U" },
			{ path: "notes.md", status: "?" },
		],
	});
	assert.deepEqual(parseStatus("# branch.oid abcdef1234\n# branch.head (detached)\n"), { branch: "abcdef1", detached: true, files: 0, ahead: 0, behind: 0, changes: [] });
	assert.equal(parseStatus("1 .M N... 100644 100644 100644 a b with space.ts\n").changes?.[0].path, "with space.ts");
	assert.equal(unquotePath(String.raw`"caf\303\251 \"x\".txt"`), 'café "x".txt');
});

test("reads a real repository and returns null outside one; diffs a changed and an untracked file", async () => {
	const dir = mkdtempSync(path.join(tmp, "repo-"));
	const rel = path.basename(dir);
	try {
		assert.equal(await gitStatus(dir), null);
		const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
		run("init", "-q", "-b", "trunk");
		run("config", "core.autocrlf", "false");
		writeFileSync(path.join(dir, "a.txt"), "a\n");
		run("add", "a.txt");
		run("commit", "-qm", "init");
		assert.deepEqual(await gitStatus(dir), { branch: "trunk", detached: false, files: 0, ahead: 0, behind: 0, changes: [] });
		assert.equal(await fileDiff(path.join(dir, "a.txt")), null, "unchanged");
		writeFileSync(path.join(dir, "a.txt"), "changed\n");
		writeFileSync(path.join(dir, "b.txt"), "new\nlines\n");
		const status = await gitStatus(dir);
		assert.equal(status?.files, 2);
		assert.deepEqual(status?.changes, [{ path: `${rel}/a.txt`, status: "M" }, { path: `${rel}/b.txt`, status: "?" }]);
		const changed = await fileDiff(path.join(dir, "a.txt"));
		assert.equal(changed?.status, "M");
		assert.match(changed!.diff, /^-a$/m);
		assert.match(changed!.diff, /^\+changed$/m);
		assert.deepEqual(await fileDiff(path.join(dir, "b.txt")), { status: "?", diff: "--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1,2 @@\n+new\n+lines" });
		assert.equal(await fileDiff(path.join(tmp, "x.txt")), null, "outside a repository");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
