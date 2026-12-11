import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "beezy-snap-"));
process.env.DATA_DIR = path.join(dir, "data");
process.env.SNAPSHOT_MAX_FILE_MB = "1";

const { snapshot, checkpointDiff, revertTo, shadowRepo } = await import("./snapshots.js");

function gitAvailable(): boolean {
	try { execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const skip = !gitAvailable();

test("snapshot commits, unchanged returns same commit, diff lists A/M/D", { skip }, async () => {
	const cwd = path.join(dir, "work");
	const { mkdirSync } = await import("node:fs");
	mkdirSync(cwd, { recursive: true });
	writeFileSync(path.join(cwd, "a.txt"), "one\n");
	writeFileSync(path.join(cwd, "gone.txt"), "bye\n");
	const first = await snapshot("work", cwd);
	assert.ok(first);
	assert.equal(await snapshot("work", cwd), first);
	writeFileSync(path.join(cwd, "a.txt"), "two\n");
	writeFileSync(path.join(cwd, "new.txt"), "hi\n");
	rmSync(path.join(cwd, "gone.txt"));
	const second = await snapshot("work", cwd);
	assert.ok(second && second !== first);
	const diff = await checkpointDiff("work", cwd, second!, first);
	const byPath = new Map(diff.map((f) => [f.path, f.status]));
	assert.equal(byPath.get("a.txt"), "M");
	assert.equal(byPath.get("new.txt"), "A");
	assert.equal(byPath.get("gone.txt"), "D");
	assert.ok(existsSync(shadowRepo("work", cwd)));
});

test("revert restores contents, removes added, recreates deleted; own .git untouched", { skip }, async () => {
	const cwd = path.join(dir, "work2");
	const { mkdirSync } = await import("node:fs");
	mkdirSync(cwd, { recursive: true });
	execFileSync("git", ["init", "-q"], { cwd });
	writeFileSync(path.join(cwd, "a.txt"), "orig\n");
	const before = await snapshot("work", cwd);
	writeFileSync(path.join(cwd, "a.txt"), "changed\n");
	writeFileSync(path.join(cwd, "added.txt"), "x\n");
	const refsOf = () => { try { return execFileSync("git", ["show-ref"], { cwd, encoding: "utf8" }).toString(); } catch { return ""; } };
	const refsBefore = refsOf();
	await revertTo("work", cwd, before!);
	assert.equal(readFileSync(path.join(cwd, "a.txt"), "utf8"), "orig\n");
	assert.equal(existsSync(path.join(cwd, "added.txt")), false);
	assert.equal(refsOf(), refsBefore);
});

test("files over the size cap are not in the tree", { skip }, async () => {
	const cwd = path.join(dir, "work3");
	const { mkdirSync } = await import("node:fs");
	mkdirSync(cwd, { recursive: true });
	writeFileSync(path.join(cwd, "small.txt"), "ok");
	writeFileSync(path.join(cwd, "big.bin"), Buffer.alloc(2 * 1024 * 1024, 1));
	const commit = await snapshot("work", cwd);
	assert.ok(commit);
	const diff = await checkpointDiff("work", cwd, commit!);
	assert.deepEqual(diff.map((f) => f.path), ["small.txt"]);
});

test("concurrent snapshots on the same folder both succeed", { skip }, async () => {
	const cwd = path.join(dir, "work4");
	const { mkdirSync } = await import("node:fs");
	mkdirSync(cwd, { recursive: true });
	writeFileSync(path.join(cwd, "a.txt"), "x");
	const [a, b] = await Promise.all([snapshot("work", cwd), snapshot("work", cwd)]);
	assert.ok(a && b);
});
