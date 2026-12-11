import assert from "node:assert/strict";
import { test } from "node:test";
import { tailnetPins } from "./tailnet.js";

test("tailnet peers are opt-in pins for one exact HTTPS authority", () => {
	const name = "peer.tail-example.ts.net:8443";
	assert.equal(tailnetPins("").size, 0);
	const pins = tailnetPins(`${name}=100.64.10.11`);
	assert.equal(pins.get(name), "100.64.10.11");
	assert.equal(pins.has("peer.tail-example.ts.net"), false);
	assert.equal(pins.has("peer.tail-example.ts.net:9443"), false);
	assert.equal(pins.has("other.tail-example.ts.net:8443"), false);
	for (const value of [`${name}=127.0.0.1`, `${name}=192.168.1.1`, `${name}=100.128.1.1`, `other.example.com=100.64.10.11`, `https://${name}=100.64.10.11`, `${name}/path=100.64.10.11`]) {
		assert.throws(() => tailnetPins(value), /Invalid tailnet federation pin/);
	}
});
