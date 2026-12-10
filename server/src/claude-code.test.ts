import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ClaudeCodeAdapter, claudeEnv } from "./harness/claude-code.js";
import type { LiveSession } from "./harness/types.js";

/** A stand-in for the claude CLI: stream-json in and out, permission prompts over stdin in manual mode. */
const FAKE_CLAUDE = `
const write = x => console.log(JSON.stringify(x));
const id = 'abcdef00-1234-4321-8888-0123456789ab';
if (process.argv[2] === 'auth') {
  const bad = require('node:fs').existsSync('no-login');
  write({ loggedIn: true, authMethod: bad ? 'api_key' : 'claude.ai', subscriptionType: 'pro' });
} else {
  require('node:fs').appendFileSync('argv.log', JSON.stringify(process.argv.slice(2)) + '\\n');
  const manual = process.argv.includes('--permission-prompt-tool');
  const answers = new Map();
  let started = false;
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const message = JSON.parse(line);
    if (message.type === 'control_response') return answers.get(message.response.request_id)?.(message.response.response);
    if (message.type === 'control_request') {
      write({type:'control_response', response:{subtype:'success', request_id: message.request_id}});
      return answers.get('stop:' + message.request.task_id)?.();
    }
    if (!started) { started = true; run(message.message.content); }
  });
  async function run(input) {
    write({type:'system', subtype:'init', session_id:id});
    if (input === 'hang') { setInterval(() => {}, 500); return; }
    if (input === 'stream') {
      write({type:'stream_event', event:{type:'content_block_start', index:0, content_block:{type:'text', text:''}}});
      write({type:'stream_event', event:{type:'content_block_delta', index:0, delta:{type:'text_delta', text:'half an answer'}}});
      setInterval(() => {}, 500); return;
    }
    if (input === 'linger' || input === 'linger stop') {
      // Like a background shell: a child holding our stdout, and the CLI not exiting after its result.
      const shell = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 500)'], { stdio: 'inherit' });
      require('node:fs').writeFileSync('shell.pid', String(shell.pid));
      write({type:'assistant', uuid:'l' + Math.random(), message:{content:[{type:'text', text:'the answer'}]}});
      if (input === 'linger') write({type:'result', subtype:'success', is_error:false});
      setInterval(() => {}, 500); return;
    }
    if (input === 'background' || input === 'background old') {
      const modern = input === 'background';
      write({type:'assistant', uuid:'g' + Math.random(), message:{content:[{type:'tool_use', id:'bg1', name:'Bash', input:{command:'npm run dev', run_in_background:true, description:'Start the dev server'}}]}});
      if (modern) {
        write({type:'system', subtype:'background_tasks_changed', tasks:[{task_id:'t1', task_type:'local_bash', description:'npm run dev'}, {task_id:'amb', task_type:'local_bash', description:'housekeeping', ambient:true}]});
        write({type:'system', subtype:'task_started', task_id:'t1', tool_use_id:'bg1', description:'npm run dev', task_type:'local_bash'});
      }
      write({type:'user', message:{content:[{type:'tool_result', tool_use_id:'bg1', content:'Command running in background with ID: t1. Output is being written to: /tmp/t1.output.'}]}});
      await new Promise(resolve => answers.set('stop:t1', resolve));
      if (modern) {
        write({type:'system', subtype:'task_notification', task_id:'t1', status:'stopped', output_file:'/tmp/t1.output', summary:'npm run dev'});
        write({type:'system', subtype:'background_tasks_changed', tasks:[]});
      } else {
        write({type:'user', message:{content:[{type:'text', text:'<task-notification>stopped</task-notification>'}]}});
      }
      write({type:'assistant', uuid:'h' + Math.random(), message:{content:[{type:'text', text:'stopped it'}]}});
      write({type:'result', subtype:'success', is_error:false});
      return;
    }
    if (/bash|Retry/.test(input)) {
      const call = {command: /new/.test(input) ? 'touch y' : 'touch x'};
      write({type:'assistant', uuid:'c' + Math.random(), message:{content:[{type:'tool_use', id:'bash1', name:'Bash', input:call}]}});
      const answer = manual
        ? await new Promise(resolve => { answers.set('req1', resolve); write({type:'control_request', request_id:'req1', request:{subtype:'can_use_tool', tool_name:'Bash', input:call, description:'Create x'}}); })
        : { behavior: 'deny', message: 'needs approval' };
      const allowed = answer.behavior === 'allow';
      write({type:'user', message:{content:[{type:'tool_result', tool_use_id:'bash1', is_error:!allowed, content:allowed ? 'done' : answer.message}]}});
      write({type:'assistant', uuid:'d' + Math.random(), message:{content:[{type:'text', text:allowed ? 'ran' : 'refused'}]}});
      write({type:'result', subtype:'success', is_error:false, permission_denials: allowed ? [] : [{tool_name:'Bash', tool_use_id:'bash1', tool_input:call}]});
      return;
    }
    const resumed = process.argv.includes('--resume') && process.argv.at(-1) === id;
    write({type:'stream_event', event:{type:'content_block_delta', index:0, delta:{type:'thinking_delta', thinking:'Inspect the file'}}});
    const call = {type:'assistant', uuid:'a', message:{content:[{type:'thinking', thinking:'Inspect the file'},{type:'tool_use', id:'read1', name:'Read', input:{file_path:'README.md'}}]}};
    write({...call, parent_tool_use_id:'nested', uuid:'nested'});
    write(call); write(call);
    write({type:'user', message:{content:[{type:'tool_result', tool_use_id:'read1', content:'file contents'}]}});
    write({type:'assistant', uuid:'b', message:{content:[{type:'text', text:resumed ? 'resumed' : input}]}});
    write({type:'result', subtype:'success', is_error:false});
  }
}
`;

/** The fake CLI runs as a script under this Node, so the tests work on Windows too. */
const node = process.execPath;

const done = (live: LiveSession) => new Promise<void>(resolve => {
	const unsub = live.subscribe(event => {
		if (event.type === "status" && !event.status.running) { unsub(); resolve(); }
	});
});

test("Claude maps top-level tool and thinking events and resumes from disk", { timeout: 8000 }, async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "beezy-claude-"));
	const script = path.join(root, "claude.cjs");
	await fs.writeFile(script, FAKE_CLAUDE);
	const transcripts = path.join(root, "history");
	const adapter = new ClaudeCodeAdapter(transcripts, node, [script]);
	const reopened = new ClaudeCodeAdapter(transcripts, node, [script]);
	try {
		const live = await adapter.create(root, { name: "A chat", ownerId: "alice" });
		const finished = done(live);
		await live.prompt({ text: "-prompt is not an argument" });
		await finished;
		assert.equal(live.state.notice, undefined);
		assert.deepEqual(live.state.messages.map(m => m.role), ["user", "assistant", "toolResult", "assistant"]);
		assert.deepEqual(live.state.messages[1]?.content, [{ type: "thinking", thinking: "Inspect the file" }, { type: "toolCall", id: "read1", name: "Read", arguments: { file_path: "README.md" } }]);
		assert.equal(live.state.messages[2]?.toolCallId, "read1");
		assert.equal(live.state.partial, null);
		assert.deepEqual(live.state.runningTools, []);
		await live.close();
		const restored = await reopened.open(live.id, root);
		assert.equal(restored.state.messages.length, 4);
		const followup = done(restored);
		await restored.prompt({ text: "What did you read?" });
		await followup;
		assert.deepEqual(restored.state.messages.at(-1)?.content, [{ type: "text", text: "resumed" }]);
		await restored.prompt({ text: "hang" });
		await assert.rejects(restored.prompt({ text: "overlap" }), /finish or press Stop/);
		await restored.abort();
		assert.equal(restored.state.messages.at(-1)?.stopReason, "aborted");
		await fs.writeFile(path.join(root, "no-login"), "");
		const rejected = done(restored);
		await restored.prompt({ text: "Do not use API billing" });
		await rejected;
		assert.match(restored.state.notice?.text ?? "", /Pro or Max subscription/);
		await reopened.deleteSession(live.id, root);
		assert.deepEqual(await reopened.listSessions(root), []);
	} finally {
		await Promise.all([adapter.shutdown(), reopened.shutdown()]);
		await fs.rm(root, { recursive: true, force: true });
	}
});

test("Claude auto mode reports blocks; manual mode asks, retries the block and remembers session approvals", { timeout: 10000 }, async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "beezy-claude-modes-"));
	const script = path.join(root, "claude.cjs");
	await fs.writeFile(script, FAKE_CLAUDE);
	const adapter = new ClaudeCodeAdapter(path.join(root, "history"), node, [script]);
	const pending = (live: LiveSession) => new Promise<string>(resolve => {
		const unsub = live.subscribe(event => {
			const id = event.type === "status" ? event.status.permission?.pending?.id : undefined;
			if (id) { unsub(); resolve(id); }
		});
	});
	try {
		const live = await adapter.create(root, { ownerId: "alice" });
		assert.deepEqual(live.state.permission, { mode: "auto", blocked: undefined });
		// Without an endpoint the models are the CLI's aliases; a new session takes the first.
		assert.deepEqual((await adapter.listModels(undefined, "alice")).map(m => m.id), ["opus", "sonnet", "haiku"]);
		assert.deepEqual(live.state.model, { provider: "claude-code", id: "opus" });
		await assert.rejects(live.setModel("claude-code", "gpt-5"), /not available/);
		await live.setModel("claude-code", "sonnet");
		assert.equal((await adapter.readSession(live.id, root))?.model?.id, "sonnet", "the model is saved");
		let finished = done(live);
		await live.prompt({ text: "run bash" });
		await finished;
		assert.deepEqual(live.state.permission?.blocked, { tool: "Bash", detail: "touch x" });
		assert.equal((await adapter.readSession(live.id, root))?.permission?.blocked?.detail, "touch x", "the block survives a reload");

		// Manual mode: the blocked step is retried on its own, and the approval waits for the user.
		const asked = pending(live);
		await live.setPermissionMode!("manual");
		finished = done(live);
		assert.match(String(live.state.messages.at(-1)?.content && JSON.stringify(live.state.messages.at(-1)?.content)), /switched you to manual mode/);
		const id = await asked;
		assert.deepEqual(live.state.permission?.pending, { id, tool: "Bash", detail: "touch x", description: "Create x" });
		live.answerPermission!(id, "allow-session");
		await finished;
		assert.deepEqual(live.state.permission, { mode: "manual", blocked: undefined, pending: undefined });
		assert.deepEqual(live.state.messages.at(-1)?.content, [{ type: "text", text: "ran" }]);

		// The same command is now allowed for the rest of the session without asking.
		finished = done(live);
		await live.prompt({ text: "run bash again" });
		await finished;
		assert.deepEqual(live.state.messages.at(-1)?.content, [{ type: "text", text: "ran" }]);
		const argv = (await fs.readFile(path.join(root, "argv.log"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]);
		assert.deepEqual(argv.map(args => args[args.indexOf("--permission-mode") + 1]), ["auto", "default", "default"]);
		assert.ok(argv.every(args => args.includes("--input-format") && !args.includes("--restricted")));
		assert.ok(argv.every(args => args[args.indexOf("--model") + 1] === "sonnet"), "every run uses the picked model");
		assert.ok(argv.slice(1).every(args => args.includes("--permission-prompt-tool")));

		// Stopping while an approval waits denies it and ends the run.
		const waiting = pending(live);
		await live.setPermissionMode!("manual");
		finished = done(live);
		const reopened = new ClaudeCodeAdapter(path.join(root, "history"), node, [script]);
		assert.equal((await reopened.readSession(live.id, root))?.permission?.mode, "manual", "the mode is saved");
		await live.prompt({ text: "Retry something new" });
		const stale = await waiting;
		await live.abort();
		await finished;
		assert.throws(() => live.answerPermission!(stale, "allow"), /no longer pending/);
	} finally {
		await adapter.shutdown();
		await fs.rm(root, { recursive: true, force: true });
	}
});

test("Claude turns end at the result even when background shells linger, and a stop keeps the answer", { timeout: 20000 }, async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "beezy-claude-linger-"));
	const script = path.join(root, "claude.cjs");
	await fs.writeFile(script, FAKE_CLAUDE);
	const adapter = new ClaudeCodeAdapter(path.join(root, "history"), node, [script]);
	const running = async (pid: number) => {
		for (let i = 0; i < 20; i++) {
			try { process.kill(pid, 0); } catch { return false; }
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		return true;
	};
	try {
		const live = await adapter.create(root, { ownerId: "alice" });

		// The CLI keeps running after its result, with a child holding its stdout: the turn still ends, as finished.
		let finished = done(live);
		const started = Date.now();
		await live.prompt({ text: "linger" });
		await finished;
		assert.ok(Date.now() - started < 10_000, "the turn ends soon after the result");
		assert.equal(live.state.notice, undefined);
		assert.deepEqual(live.state.messages.at(-1), { role: "assistant", content: [{ type: "text", text: "the answer" }], timestamp: live.state.messages.at(-1)?.timestamp });
		assert.equal(await running(Number(await fs.readFile(path.join(root, "shell.pid"), "utf8"))), false, "the background shell is stopped with the CLI");

		// Stop before any result: the answer stays, then the interruption, and the shell is stopped too.
		await live.prompt({ text: "linger stop" });
		while (live.state.messages.filter(m => JSON.stringify(m.content).includes("the answer")).length < 2) await new Promise(resolve => setTimeout(resolve, 50));
		await live.abort();
		assert.equal(live.state.running, false);
		assert.deepEqual(live.state.messages.slice(-2).map(m => [m.role, m.stopReason]), [["assistant", undefined], ["assistant", "aborted"]]);
		assert.equal(await running(Number(await fs.readFile(path.join(root, "shell.pid"), "utf8"))), false);

		// Stop while the answer streams: the streamed text is kept in the stopped message, and saved.
		await live.prompt({ text: "stream" });
		while (!JSON.stringify(live.state.partial?.content ?? []).includes("half an answer")) await new Promise(resolve => setTimeout(resolve, 50));
		await live.abort();
		assert.deepEqual(live.state.messages.at(-1)?.content, [{ type: "text", text: "half an answer" }]);
		assert.equal(live.state.messages.at(-1)?.stopReason, "aborted");
		assert.deepEqual((await adapter.readSession(live.id, root))?.messages.at(-1)?.content, [{ type: "text", text: "half an answer" }]);
	} finally {
		await adapter.shutdown();
		await fs.rm(root, { recursive: true, force: true });
	}
});

test("Claude background shells show while they run and can be stopped one by one", { timeout: 10000 }, async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "beezy-claude-bg-"));
	const script = path.join(root, "claude.cjs");
	await fs.writeFile(script, FAKE_CLAUDE);
	const adapter = new ClaudeCodeAdapter(path.join(root, "history"), node, [script]);
	const until = async (check: () => boolean) => { while (!check()) await new Promise(resolve => setTimeout(resolve, 20)); };
	try {
		const live = await adapter.create(root, { ownerId: "alice" });
		/** A call, so the checks below do not narrow the type. */
		const tasks = () => live.state.backgroundTasks ?? [];
		assert.deepEqual(live.state.backgroundTasks, []);
		assert.throws(() => live.stopBackgroundTask!("t1"), /no longer running/);

		// Task events: the level lists it (ambient tasks hidden), task_started links the tool call.
		let finished = done(live);
		await live.prompt({ text: "background" });
		await until(() => Boolean(live.state.backgroundTasks?.[0]?.toolCallId));
		assert.deepEqual(live.state.backgroundTasks?.map(({ id, description, type, toolCallId }) => ({ id, description, type, toolCallId })), [{ id: "t1", description: "npm run dev", type: "local_bash", toolCallId: "bg1" }]);
		assert.ok(!Number.isNaN(Date.parse(tasks()[0]?.startedAt ?? "")));
		live.stopBackgroundTask!("t1");
		await finished;
		assert.deepEqual(live.state.backgroundTasks, []);
		assert.deepEqual(live.state.messages.at(-1)?.content, [{ type: "text", text: "stopped it" }]);

		// A CLI without task events: the Bash result names the task; the turn's end clears it.
		finished = done(live);
		await live.prompt({ text: "background old" });
		await until(() => Boolean(live.state.backgroundTasks?.length));
		assert.deepEqual(live.state.backgroundTasks?.map(({ id, description, toolCallId }) => ({ id, description, toolCallId })), [{ id: "t1", description: "Start the dev server", toolCallId: "bg1" }]);
		live.stopBackgroundTask!("t1");
		await finished;
		assert.deepEqual(live.state.backgroundTasks, []);
	} finally {
		await adapter.shutdown();
		await fs.rm(root, { recursive: true, force: true });
	}
});

test("Claude child gets host login and proxy environment but not Beezy credentials", () => {
	assert.deepEqual(claudeEnv({ HOME: "/home/beezy", HTTPS_PROXY: "http://proxy:8080", CLAUDE_CODE_SHELL: "/opt/bash", ANTHROPIC_API_KEY: "key", CLAUDE_CODE_OAUTH_TOKEN: "token", ANTHROPIC_BASE_URL: "proxy" }), { HOME: "/home/beezy", HTTPS_PROXY: "http://proxy:8080", CLAUDE_CODE_SHELL: "/opt/bash" });
});
