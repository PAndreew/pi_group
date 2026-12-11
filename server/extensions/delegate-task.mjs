// Loaded only by beezy's pi RPC adapter. Asks the server to send a task to another person's agent (P6).
export default function (pi) {
	const base = process.env.BEEZY_TASK_URL;
	const token = process.env.BEEZY_TASK_TOKEN;
	if (!base || !token) return;
	const text = { type: "string", minLength: 1 };
	pi.registerTool({
		name: "delegate_task",
		label: "Ask another agent",
		description: "Send a task to another person's agent in this workspace. The agent's owner must approve it before it runs on their account; you will get the result back in this conversation. Parameters: agent (nickname or owner/nickname), model (display name or id, optional), instruction. Returns immediately.",
		parameters: {
			type: "object", additionalProperties: false,
			properties: {
				agent: { ...text, maxLength: 200 },
				model: { type: "string", maxLength: 200 },
				instruction: { ...text, maxLength: 20000 },
				inputs: { type: "array", items: { type: "string", maxLength: 2000 }, maxItems: 10 },
				wait: { type: "boolean" },
			},
			required: ["agent", "instruction"],
		},
		async execute(_toolCallId, params, signal) {
			const response = await fetch(base, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ agent: params.agent, model: params.model, instruction: params.instruction, inputs: params.inputs ?? [], wait: params.wait ?? false }),
				signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
			});
			const data = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(`delegate_task failed (${response.status}): ${data.error ?? "unknown error"}`);
			const textOut = data.text ?? (data.ok ? `Task ${data.taskId} sent.` : "The task was not sent.");
			return { content: [{ type: "text", text: textOut }], details: data };
		},
	});
}
