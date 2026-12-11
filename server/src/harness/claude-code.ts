import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { claudeAccountEnv, claudeBinary, claudeConnected } from "../claude-login.js";
export { claudeEnv } from "../claude-login.js";
import { config } from "../config.js";
import { claudeEndpointEnv, claudeModels } from "../endpoints.js";
import { redactLive } from "../live-redaction.js";
import { HttpError } from "../paths.js";
import { contentText, LiveSessionBase } from "./live-base.js";
import type { AgentMessage, BackgroundTask, HarnessAdapter, ModelInfo, PermissionDecision, PermissionMode, PermissionState, PromptInput } from "./types.js";

export const CLAUDE_CODE = "claude-code";
/** Reading never asks; everything else follows the session's permission mode. */
const readOnly = ["Read", "Glob", "Grep"];
const tools = [...readOnly, "Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "TodoWrite"];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const RETRY = "I switched you to manual mode. Retry the step that was blocked; I will approve or deny it.";
/** After its result the CLI should exit by itself; past this it is waiting on background shells and is stopped. */
const EXIT_GRACE_MS = 3000;
const delay = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref(); });
const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/**
 * Stops the CLI and every process it started (background shells included), so none keeps the turn alive.
 * Off Windows the CLI leads its own process group; on Windows taskkill walks the tree while the CLI still runs.
 */
function killTree(child: ChildProcess, force = false) {
	if (!child.pid) return;
	if (process.platform === "win32") {
		if (!alive(child)) return;
		execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }, (error) => {
			if (error && alive(child)) child.kill();
		});
		return;
	}
	try { process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM"); } catch { if (alive(child)) child.kill(force ? "SIGKILL" : "SIGTERM"); }
}

/**
 * Auto: Claude Code's own classifier decides, and whatever would need a person is refused and reported as a
 * permission denial. Manual: every permission prompt comes to Beezy over stdin and waits for the user.
 */
export function claudeArgs(resume?: string, mode: PermissionMode = "auto", model?: string) {
	return ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
		"--strict-mcp-config", "--disable-slash-commands", "--tools", tools.join(","), "--allowedTools", readOnly.join(","),
		...(mode === "manual" ? ["--permission-mode", "default", "--permission-prompt-tool", "stdio"] : ["--permission-mode", "auto"]),
		...(model ? ["--model", model] : []),
		...(resume ? ["--resume", resume] : [])];
}

/** What a tool call works on, for approval cards and session rules: the command, file or URL. */
export function toolDetail(tool: string, input: Record<string, unknown>) {
	const value = tool === "Bash" ? input.command : input.file_path ?? input.notebook_path ?? input.url ?? input.path ?? input.pattern;
	return (typeof value === "string" ? value : JSON.stringify(input)).slice(0, 2000);
}

type RecordValue = Record<string, unknown>;
const obj = (value: unknown): RecordValue => value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const blocks = (value: unknown) => Array.isArray(value) ? value.map(obj) : [];
const textBlock = (text: string) => ({ type: "text", text });
const assistantBlock = (block: RecordValue) => {
	if (block.type === "text" && typeof block.text === "string") return textBlock(block.text);
	if (block.type === "thinking" && typeof block.thinking === "string") return { type: "thinking", thinking: block.thinking };
	if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
		return { type: "toolCall", id: block.id, name: block.name, arguments: obj(block.input) };
	}
};

interface Transcript {
	id: string;
	ownerId: string;
	cwd: string;
	resume?: string;
	name?: string;
	createdAt: string;
	updatedAt: string;
	messages: AgentMessage[];
	/** Auto when unset. */
	permissionMode?: PermissionMode;
	/** The last auto run's first refused tool call, until the next prompt or a mode change. */
	blocked?: { tool: string; detail: string };
	/** "Approve for this session": the exact command for Bash, the whole tool otherwise. */
	allow?: { tool: string; detail?: string }[];
	/** The model picked for the session; the login's or endpoint's default when unset. */
	claudeModel?: string;
}

class ClaudeSession extends LiveSessionBase {
	private stop?: () => void;
	private done?: Promise<void>;
	private decide?: { id: string; resolve: (decision: PermissionDecision) => void };
	/** Sends a control request to the running CLI; set only during a turn. */
	private control?: (request: RecordValue) => void;
	constructor(private data: Transcript, private file: string, private binary: string, private binaryArgs: string[] = []) {
		super(data.id, data.cwd);
		this.state.messages = data.messages;
		this.state.name = data.name;
		this.state.permission = { mode: data.permissionMode ?? "auto", blocked: data.blocked };
		this.state.model = data.claudeModel ? { provider: CLAUDE_CODE, id: data.claudeModel } : undefined;
		this.state.backgroundTasks = [];
	}

	stopBackgroundTask(id: string) {
		if (!this.control || !this.state.backgroundTasks?.some((task) => task.id === id)) throw new HttpError(409, "This background task is no longer running");
		this.control({ subtype: "stop_task", task_id: id });
	}

	private get mode(): PermissionMode {
		return this.data.permissionMode ?? "auto";
	}

	private setBlocked(blocked: Transcript["blocked"]) {
		this.data.blocked = blocked;
		this.state.permission = { ...this.state.permission!, blocked };
	}

	/** Waits for the user's answer to one permission prompt, unless a session rule already allows it. */
	private async approval(id: string, tool: string, detail: string, description?: string): Promise<PermissionDecision> {
		if (this.data.allow?.some((rule) => rule.tool === tool && (rule.detail === undefined || rule.detail === detail))) return "allow";
		this.state.permission = { ...this.state.permission!, pending: { id, tool, detail, description } };
		this.emitStatus();
		const decision = await new Promise<PermissionDecision>((resolve) => { this.decide = { id, resolve }; });
		this.decide = undefined;
		this.state.permission = { ...this.state.permission!, pending: undefined };
		if (decision === "allow-session") {
			(this.data.allow ??= []).push(tool === "Bash" ? { tool, detail } : { tool });
			await this.persist().catch(() => {});
		}
		this.emitStatus();
		return decision;
	}

	answerPermission(id: string, decision: PermissionDecision) {
		if (this.decide?.id !== id) throw new HttpError(409, "This approval is no longer pending");
		this.decide.resolve(decision);
	}

	async setPermissionMode(mode: PermissionMode) {
		if (this.state.running) throw new HttpError(409, "Wait for Claude Code to finish or press Stop");
		const retry = mode === "manual" && this.mode === "auto" && Boolean(this.data.blocked);
		this.data.permissionMode = mode;
		this.setBlocked(undefined);
		this.state.permission = { mode };
		await this.persist();
		this.emitStatus();
		if (retry) await this.prompt({ text: RETRY });
	}

	private async persist() {
		this.data.updatedAt = new Date().toISOString();
		const temp = `${this.file}.${randomUUID()}.tmp`;
		try {
			await fs.writeFile(temp, JSON.stringify(this.data), { mode: 0o600, flag: "wx" });
			await fs.rename(temp, this.file);
		} finally {
			await fs.rm(temp, { force: true });
		}
	}

	async prompt(input: PromptInput) {
		if (this.state.running) throw new HttpError(409, "Wait for Claude Code to finish or press Stop");
		if (input.images?.length) throw new HttpError(400, "Claude Code sessions accept text only");
		this.state.running = true;
		this.state.notice = undefined;
		this.setBlocked(undefined);
		this.emitStatus();
		this.pushMessage({ role: "user", content: [textBlock(input.text)], timestamp: Date.now() });
		this.done = this.run(input.text);
	}

	private async run(text: string) {
		let stopped = false;
		let timer: NodeJS.Timeout | undefined;
		let failure: string | undefined;
		let gotResult = false;
		let child: ChildProcess | undefined;
		const partial: RecordValue[] = [];
		const seen = new Set<string>();
		const toolNames = new Map<string, string>();
		/** Background tasks the CLI reports as live, in the order they appeared. */
		const tasks = new Map<string, BackgroundTask>();
		/** Our own control requests (stop_task), to report a refusal. */
		const requests = new Set<string>();
		const tasksChanged = () => {
			this.state.backgroundTasks = [...tasks.values()];
			this.emitStatus();
		};
		const addTask = (id: string, description: string, extra: Partial<BackgroundTask> = {}) => {
			const known = tasks.get(id);
			tasks.set(id, { ...known, ...extra, id, description: description || known?.description || "Background task", startedAt: known?.startedAt ?? new Date().toISOString() });
		};
		const mode = this.mode;
		const safeText = (value: string) => redactLive(`${CLAUDE_CODE}:${this.id}`, value);
		const safeBlock = async (block: RecordValue): Promise<RecordValue> => {
			if (typeof block.text === "string") return { ...block, text: await safeText(block.text) };
			if (typeof block.thinking === "string") return { ...block, thinking: await safeText(block.thinking) };
			if (block.type === "toolCall") {
				const args = await safeText(JSON.stringify(block.arguments ?? {}));
				try { return { ...block, arguments: JSON.parse(args) }; } catch { return { ...block, arguments: {} }; }
			}
			return block;
		};
		try {
			this.stop = () => { stopped = true; };
			const endpoint = await claudeEndpointEnv(this.data.ownerId).catch(() => undefined);
			const env = { ...claudeAccountEnv(this.data.ownerId), ...endpoint };
			// Without a chosen endpoint, fail closed rather than accidentally running on a console/API-key login.
			const connected = endpoint !== undefined || await claudeConnected(this.binary, env, this.cwd, this.binaryArgs);
			if (stopped) return;
			if (!connected) {
				failure = "Claude Code needs a Pro or Max subscription login or a custom endpoint. Open your avatar menu → Harness login.";
				return;
			}
			// Its own process group (off Windows), so a stop reaches the shells it starts too.
			const proc = child = spawn(this.binary, [...this.binaryArgs, ...claudeArgs(this.data.resume, mode, this.data.claudeModel)],
				{ cwd: this.cwd, env, stdio: "pipe", detached: process.platform !== "win32", windowsHide: true });
			// "exit", not "close": a background process that inherited the pipes would hold "close" off indefinitely.
			const exit = new Promise<number | null>(resolve => {
				proc.once("error", () => { failure = "Could not start Claude Code."; resolve(null); });
				proc.once("exit", resolve);
			});
			const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
			const end = async (grace: number) => {
				proc.stdin.end();
				if (alive(proc)) await Promise.race([exit, delay(grace)]);
				if (alive(proc)) {
					killTree(proc);
					timer = setTimeout(() => { if (alive(proc)) killTree(proc, true); }, 2000);
					timer.unref();
				}
				const code = await Promise.race([exit, delay(5000).then(() => null)]);
				proc.stdout.destroy();
				proc.stderr.destroy();
				return code;
			};
			this.stop = () => {
				if (stopped) return;
				stopped = true;
				this.decide?.resolve("deny");
				lines.close(); // Ends the read loop even if a stray process keeps the pipe open.
			};
			proc.stderr.resume(); // Never echo raw diagnostics or credentials to chat.
			proc.stdin.on("error", () => {});
			// stdin stays open for the turn: permission answers go back on it. The result closes it.
			const send = (message: object) => { if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(message)}\n`); };
			this.control = (request) => {
				const id = `beezy-${randomUUID()}`;
				requests.add(id);
				send({ type: "control_request", request_id: id, request });
			};
			send({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" });
			try {
				for await (const line of lines) {
					if (stopped) continue;
					let event: RecordValue;
					try { event = obj(JSON.parse(line)); } catch { continue; }
					if (event.type === "control_request") {
						const request = obj(event.request);
						const requestId = String(event.request_id);
						if (request.subtype !== "can_use_tool") {
							send({ type: "control_response", response: { subtype: "error", request_id: requestId, error: "Not supported by Beezy" } });
							continue;
						}
						const tool = String(request.tool_name);
						const input = obj(request.input);
						const description = typeof request.description === "string" ? await safeText(request.description.slice(0, 300)) : undefined;
						const decision = await this.approval(requestId, tool, await safeText(toolDetail(tool, input)), description);
						send({ type: "control_response", response: { subtype: "success", request_id: requestId, response: decision === "deny"
							? { behavior: "deny", message: "The user denied this in Beezy." }
							: { behavior: "allow", updatedInput: input } } });
						continue;
					}
					if (event.type === "control_response") {
						const response = obj(event.response);
						if (requests.delete(String(response.request_id)) && response.subtype === "error") {
							const reason = typeof response.error === "string" ? `: ${await safeText(response.error.slice(0, 300))}` : ".";
							this.notice("warn", `Claude Code could not stop the background task${reason}`);
						}
						continue;
					}
					// Background shells. The level event (every live task) replaces the set; the bookends add details and catch a missed level.
					if (event.type === "system" && typeof event.subtype === "string" && /^(background_tasks_changed|task_started|task_updated|task_notification)$/.test(event.subtype)) {
						const taskId = typeof event.task_id === "string" ? event.task_id : undefined;
						if (event.subtype === "background_tasks_changed" && Array.isArray(event.tasks)) {
							const live = new Set<string>();
							for (const task of event.tasks.map(obj)) {
								if (typeof task.task_id !== "string" || task.ambient === true || task.parent_task_id) continue;
								live.add(task.task_id);
								addTask(task.task_id, await safeText(String(task.description ?? "").slice(0, 500)), typeof task.task_type === "string" ? { type: task.task_type } : {});
							}
							for (const id of tasks.keys()) if (!live.has(id)) tasks.delete(id);
							tasksChanged();
						} else if (event.subtype === "task_started" && taskId && tasks.has(taskId) && typeof event.tool_use_id === "string") {
							addTask(taskId, "", { toolCallId: event.tool_use_id });
							tasksChanged();
						} else if (taskId && (event.subtype === "task_notification" || ["completed", "failed", "killed"].includes(String(obj(event.patch).status)))) {
							if (tasks.delete(taskId)) tasksChanged();
						}
						continue;
					}
					if (event.parent_tool_use_id) continue;
					if (event.type === "system" && event.subtype === "init" && typeof event.session_id === "string" && uuid.test(event.session_id)) {
						this.data.resume = event.session_id;
					} else if (event.type === "stream_event") {
						const detail = obj(event.event);
						if (detail.type === "message_start") partial.length = 0;
						const i = Number(detail.index);
						if (!Number.isInteger(i) || i < 0 || i > 1024) continue;
						if (detail.type === "content_block_start") {
							const block = assistantBlock(obj(detail.content_block));
							if (block) partial[i] = block;
						} else if (detail.type === "content_block_delta") {
							const delta = obj(detail.delta);
							if (delta.type === "text_delta" && typeof delta.text === "string") partial[i] = textBlock(String(partial[i]?.text ?? "") + delta.text);
							if (delta.type === "thinking_delta" && typeof delta.thinking === "string") partial[i] = { type: "thinking", thinking: String(partial[i]?.thinking ?? "") + delta.thinking };
						}
						this.state.partial = { role: "assistant", content: await Promise.all(partial.filter(Boolean).map(safeBlock)) };
						this.partialChanged();
					} else if (event.type === "assistant") {
						if (event.error && event.error !== "max_output_tokens") {
							failure = await safeText(contentText(obj(event.message).content).slice(0, 1000)) || "Claude Code reported a provider error.";
							continue;
						}
						if (typeof event.uuid === "string") {
							if (seen.has(event.uuid)) continue;
							seen.add(event.uuid);
						}
						const content = await Promise.all(blocks(obj(event.message).content).map(assistantBlock).filter(block => block !== undefined).map(safeBlock));
						for (const block of content) if (block.type === "toolCall") toolNames.set(String(block.id), String(block.name));
						this.state.runningTools = [...toolNames.keys()];
						this.state.partial = null;
						this.partialChanged(true);
						if (content.length) this.pushMessage({ role: "assistant", content, timestamp: Date.now() });
						this.emitStatus();
					} else if (event.type === "user" && !event.isReplay) {
						for (const block of blocks(obj(event.message).content)) {
							const id = String(block.tool_use_id);
							const name = toolNames.get(id);
							if (block.type !== "tool_result" || !name) continue;
							toolNames.delete(id);
							// A CLI without task events still names the background shell in the result.
							const started = name === "Bash" ? /running in background with ID: ([\w-]+)|moved to the background \(ID: ([\w-]+)\)/.exec(contentText(block.content)) : null;
							const taskId = started?.[1] ?? started?.[2];
							if (taskId && !tasks.has(taskId)) {
								const call = this.state.messages.flatMap((m) => m.role === "assistant" && Array.isArray(m.content) ? m.content as RecordValue[] : [])
									.find((b) => b.type === "toolCall" && b.id === id);
								const args = obj(call?.arguments);
								const description = typeof args.description === "string" ? args.description : typeof args.command === "string" ? args.command : "";
								addTask(taskId, description.slice(0, 500), { type: "local_bash", toolCallId: id });
								tasksChanged();
							}
							this.pushMessage({ role: "toolResult", toolCallId: id, toolName: name, isError: block.is_error === true,
								content: [textBlock(await safeText(contentText(block.content)))], timestamp: Date.now() });
						}
						this.state.runningTools = [...toolNames.keys()];
						this.emitStatus();
					} else if (event.type === "result") {
						gotResult = true;
						const denied = Array.isArray(event.permission_denials) ? obj(event.permission_denials[0]) : undefined;
						if (mode === "auto" && denied?.tool_name) {
							const tool = String(denied.tool_name);
							this.setBlocked({ tool, detail: await safeText(toolDetail(tool, obj(denied.tool_input))) });
						}
						if (event.is_error || event.subtype !== "success") {
							const errors = Array.isArray(event.errors) ? event.errors.filter(e => typeof e === "string").join("\n") : "";
							const detail = errors || (typeof event.result === "string" ? event.result : "");
							failure = detail ? await safeText(detail.slice(0, 1000)) : failure ?? "Claude Code could not finish the turn.";
						} else {
							failure = undefined;
						}
						// The result ends the turn. The CLI may linger on background shells it started; it must not hold the turn.
						break;
					}
				}
			} finally {
				await end(gotResult ? EXIT_GRACE_MS : 0);
				// After a result, a CLI stopped for lingering is not a failure.
				if (!gotResult && !stopped) failure ??= "Claude Code exited without completing the turn. Check the CLI version and login on the Beezy host.";
			}
		} catch {
			failure ??= "Beezy could not process the Claude Code response.";
		} finally {
			clearTimeout(timer);
			if (child && alive(child)) killTree(child, true);
			this.stop = undefined;
			this.control = undefined;
			// The CLI ends its background shells with the turn (Beezy stops any that linger), so none outlives it.
			this.state.backgroundTasks = [];
			// Whatever was still streaming when Stop was pressed is kept, as pi keeps a stopped answer.
			const streamed = (this.state.partial?.content as RecordValue[] | undefined ?? []).filter(block => block.type === "text" || block.type === "thinking");
			this.state.partial = null;
			this.partialChanged(true);
			for (const [id, name] of toolNames) this.pushMessage({ role: "toolResult", toolCallId: id, toolName: name, isError: true,
				content: [textBlock(stopped ? "Stopped" : "No tool result received")], timestamp: Date.now() });
			// A stop after the result (the CLI lingering) leaves a finished turn, not an interrupted one.
			if (stopped && !gotResult) this.pushMessage({ role: "assistant", content: streamed, stopReason: "aborted", timestamp: Date.now() });
			try { await this.persist(); } catch { failure = "Beezy could not save the Claude Code transcript."; }
			this.state.runningTools = [];
			if (failure && !stopped) this.notice("error", failure);
			this.state.running = false;
			this.emitStatus();
		}
	}

	async abort() { this.stop?.(); await this.done; }
	async close() { await this.abort(); this.markClosed(); }
	async setName(name: string) { this.state.name = this.data.name = name; this.emitStatus(); }
	async setModel(provider: string, id: string) {
		if (this.state.running) throw new HttpError(409, "Wait for Claude Code to finish or press Stop");
		if (provider !== CLAUDE_CODE || !(await claudeModels(this.data.ownerId)).some((m) => m.id === id)) throw new HttpError(400, "This model is not available to your account");
		this.data.claudeModel = id;
		this.state.model = { provider, id };
		await this.persist();
		this.emitStatus();
	}
	async setThinkingLevel() { throw new HttpError(400, "Claude Code uses the CLI's default effort"); }
	answerDialog() {}
}

export class ClaudeCodeAdapter implements HarnessAdapter {
	readonly id = CLAUDE_CODE;
	readonly label = "Claude Code";
	readonly description = "Private Claude Code sessions on your subscription or your own endpoint, in auto or manual permission mode.";
	readonly durable = false;
	private sessions = new Map<string, ClaudeSession>();
	/** `binaryArgs` go before the CLI's own arguments, e.g. a script when `binary` is an interpreter. */
	constructor(private root = path.join(config.dataDir, "claude-code"), private binary = claudeBinary, private binaryArgs: string[] = []) {}
	async init() {}
	async available(): Promise<{ ok: boolean; reason?: string }> {
		if (!path.isAbsolute(this.binary)) return { ok: false, reason: "Set BEEZY_CLAUDE_BINARY to the absolute CLI path" };
		return fs.access(this.binary, constants.X_OK).then(() => ({ ok: true }), () => ({ ok: false, reason: "Claude binary is not executable" }));
	}
	async listModels(_profile?: string, userId?: string): Promise<ModelInfo[]> {
		if (!userId) return [];
		return (await claudeModels(userId)).map((m) => ({ provider: CLAUDE_CODE, id: m.id, name: m.name, thinkingLevels: ["off"] }));
	}
	private dir(cwd: string) { return path.join(this.root, createHash("sha256").update(cwd).digest("hex")); }
	private file(id: string, cwd: string) {
		if (!uuid.test(id)) throw new HttpError(404, "Session not found");
		return path.join(this.dir(cwd), `${id}.json`);
	}
	async listSessions(cwd: string) {
		const files = await fs.readdir(this.dir(cwd)).catch(() => []);
		return (await Promise.all(files.filter(file => file.endsWith(".json")).map(file => this.transcript(file.slice(0, -5), cwd))))
			.filter(data => data !== undefined).map(({ messages, allow: _allow, ...data }) => ({ ...data, messageCount: messages.length }));
	}
	private async transcript(id: string, cwd: string): Promise<Transcript | undefined> {
		try { return JSON.parse(await fs.readFile(this.file(id, cwd), "utf8")) as Transcript; } catch { return undefined; }
	}
	async readSession(id: string, cwd: string) {
		const data = await this.transcript(id, cwd);
		if (!data) return;
		const permission: PermissionState = { mode: data.permissionMode ?? "auto", blocked: data.blocked };
		return { ...data, permission, model: data.claudeModel ? { provider: CLAUDE_CODE, id: data.claudeModel } : undefined };
	}
	/** Write Beezy's JSON transcript for `messages` (ledger materialize, P3), preserving the session's owner. */
	async materialize(id: string, cwd: string, messages: AgentMessage[], meta: { name?: string; model?: { provider: string; id: string }; thinkingLevel?: string }) {
		if (this.live(id)) throw new HttpError(409, "Stop the session before materializing it");
		const existing = await this.transcript(id, cwd);
		const now = new Date().toISOString();
		const data: Transcript = {
			...(existing ?? { id, ownerId: "", cwd, createdAt: now }),
			id, cwd, messages, updatedAt: now,
			name: meta.name ?? existing?.name,
			claudeModel: meta.model?.id ?? existing?.claudeModel,
		};
		await fs.mkdir(this.dir(cwd), { recursive: true, mode: 0o700 });
		const file = this.file(id, cwd);
		const tmp = `${file}.${randomUUID()}.tmp`;
		await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
		await fs.rename(tmp, file);
	}
	live(id: string) { return this.sessions.get(id); }
	liveSessions() { return [...this.sessions.values()]; }
	private attach(data: Transcript) {
		const live = new ClaudeSession(data, this.file(data.id, data.cwd), this.binary, this.binaryArgs);
		this.sessions.set(data.id, live);
		live.onClosed = () => { this.sessions.delete(data.id); };
		return live;
	}
	async open(id: string, cwd: string) {
		const current = this.live(id);
		if (current) return current;
		const data = await this.transcript(id, cwd);
		if (!data?.ownerId) throw new HttpError(404, "This Claude session has no personal login. Create a new session.");
		return this.live(id) ?? this.attach(data);
	}
	async create(cwd: string, options: { name?: string; ownerId?: string; model?: { provider: string; id: string } }) {
		if (!options.ownerId) throw new HttpError(403, "Claude Code requires a session owner");
		const available = await this.available();
		if (!available.ok) throw new HttpError(503, available.reason ?? "Claude Code unavailable");
		if (!await claudeEndpointEnv(options.ownerId) && !await claudeConnected(this.binary, claudeAccountEnv(options.ownerId), cwd, this.binaryArgs)) throw new HttpError(409, "Connect Claude Code or choose a custom endpoint in your avatar menu → Harness login first");
		const now = new Date().toISOString();
		const models = await claudeModels(options.ownerId);
		const picked = options.model?.provider === CLAUDE_CODE ? options.model.id : undefined;
		if (picked && !models.some((m) => m.id === picked)) throw new HttpError(400, "This model is not available to your account");
		const data: Transcript = { id: randomUUID(), ownerId: options.ownerId, cwd, name: options.name, createdAt: now, updatedAt: now, messages: [], claudeModel: picked ?? models[0]?.id };
		await fs.mkdir(this.dir(cwd), { recursive: true, mode: 0o700 });
		await fs.writeFile(this.file(data.id, cwd), JSON.stringify(data), { mode: 0o600, flag: "wx" });
		return this.attach(data);
	}
	async deleteSession(id: string, cwd: string) {
		await this.live(id)?.close();
		await fs.rm(this.file(id, cwd), { force: true });
		return true; // Claude's own CLI history is separate from Beezy's transcript.
	}
	async inventory() { return { tools: tools.map(name => ({ name, origin: "Claude Code" })), commands: [] }; }
	async usage() { return {}; }
	async shutdown() { await Promise.all(this.liveSessions().map(live => live.close())); }
}
