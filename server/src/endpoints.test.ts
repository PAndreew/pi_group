import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogModel, piProviders, type Endpoint } from "./endpoints.js";

const databricks: Endpoint = {
	id: "databricks",
	name: "Databricks",
	anthropicUrl: "https://example.cloud.databricks.com/ai-gateway/anthropic",
	openaiUrl: "https://example.cloud.databricks.com/ai-gateway/openai/v1",
	token: "secret",
	headers: { "x-databricks-use-coding-agent-mode": "true" },
	models: [{ id: "databricks-claude-opus-5-5", api: "anthropic" }, { id: "model_service.models.1adp-gpt-5-5", api: "openai" }, { id: "in-house-model", api: "anthropic" }],
	pi: true,
	claudeModel: "claude-opus-5-5",
};

test("gateway model ids map to pi's catalog by their ending", () => {
	assert.equal(catalogModel("databricks-claude-opus-5-5", "anthropic")?.id, "claude-opus-5-5");
	assert.equal(catalogModel("model_service.models.1adp-gpt-5-5", "openai")?.id, "gpt-5.5");
	assert.equal(catalogModel("claude-opus-5-5[1m]", "anthropic")?.id, "claude-opus-5-5");
	assert.equal(catalogModel("notclaude-opus-5-5x", "anthropic"), undefined);
});

test("endpoints become one pi provider each, with OpenAI models routed per model", () => {
	const providers = piProviders([databricks, { ...databricks, id: "off", pi: false }]) as Record<string, any>;
	assert.deepEqual(Object.keys(providers), ["databricks"]);
	const provider = providers.databricks;
	assert.equal(provider.api, "anthropic-messages");
	assert.equal(provider.baseUrl, databricks.anthropicUrl);
	assert.equal(provider.apiKey, "secret");
	assert.equal(provider.authHeader, true);
	assert.deepEqual(provider.headers, databricks.headers);
	const [opus, gpt, unknown] = provider.models;
	assert.equal(opus.id, "databricks-claude-opus-5-5");
	assert.equal(opus.name, "Claude Opus 5.5");
	assert.equal(opus.contextWindow > 0, true);
	assert.equal(opus.compat.supportsMidConvoToolChanges, false, "gateways reject mid-conversation changes");
	assert.equal(opus.api, undefined);
	assert.deepEqual([gpt.api, gpt.baseUrl, gpt.compat], ["openai-responses", databricks.openaiUrl, { supportsStrictMode: true }]);
	assert.deepEqual([unknown.name, unknown.contextWindow], ["in-house-model", 200_000]);
});

test("an OpenAI-only endpoint is an OpenAI provider; models without their API's URL are left out", () => {
	const providers = piProviders([{ ...databricks, anthropicUrl: undefined }]) as Record<string, any>;
	assert.equal(providers.databricks.api, "openai-responses");
	assert.equal(providers.databricks.baseUrl, databricks.openaiUrl);
	assert.deepEqual(providers.databricks.models.map((m: any) => [m.id, m.api]), [["model_service.models.1adp-gpt-5-5", undefined]]);
});
