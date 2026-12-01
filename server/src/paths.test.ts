import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { within } from "./paths.js";

test("within: a root ending in a separator contains its children; siblings and parents stay outside", () => {
	const root = path.parse(process.cwd()).root; // "/" or "D:\"
	assert.ok(within(root, root));
	assert.ok(within(root, path.join(root, "work", "app")));
	const base = path.join(root, "srv", "files");
	assert.ok(within(base, path.join(base, "a")));
	assert.equal(within(base, path.join(root, "srv", "files-other")), false);
	assert.equal(within(base, path.join(root, "srv")), false);
	assert.ok(within(base, path.join(base, "..hidden")), "a name starting with two dots is still inside");
});
