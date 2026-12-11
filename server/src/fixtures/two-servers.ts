import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/*
 * Two real Beezy server processes for federation tests (P7+): separate DATA_DIRs, federation on
 * in insecure dev mode (http://127.0.0.1:<port>), an admin account created via the CLI.
 */

const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverRoot = path.join(serverSrc, "..");

/** A free TCP port on loopback. */
export async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const address = srv.address();
			const port = typeof address === "object" && address ? address.port : 0;
			srv.close(() => (port ? resolve(port) : reject(new Error("no port"))));
		});
		srv.on("error", reject);
	});
}

export interface TestServer {
	base: string;
	domain: string;
	dataDir: string;
	root: string;
	tokenCookie?: string;
	/** Log in as the named user; returns the cookie header value. */
	login(username: string, password: string): Promise<string>;
	close(): Promise<void>;
}

async function waitReady(base: string, proc: ChildProcess, timeoutMs = 30_000): Promise<void> {
	const started = Date.now();
	for (;;) {
		if (proc.exitCode !== null) throw new Error(`server exited early with ${proc.exitCode}`);
		try {
			const res = await fetch(`${base}/healthz`);
			if (res.ok) return;
		} catch { /* not up yet */ }
		if (Date.now() - started > timeoutMs) throw new Error(`server at ${base} did not become ready`);
		await new Promise((r) => setTimeout(r, 200));
	}
}

async function runCli(dataDir: string, args: string[]): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const proc = spawn(process.execPath, ["--import", "tsx", path.join(serverSrc, "cli.ts"), ...args], {
			env: { ...process.env, DATA_DIR: dataDir }, cwd: serverRoot,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		proc.stdout.on("data", (c) => { out += c; });
		proc.stderr.on("data", (c) => { out += c; });
		proc.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`cli ${args.join(" ")} failed (${code}): ${out}`))));
	});
}

/** Start a Beezy server process and wait until it answers /healthz (ready). */
export async function startServer(name: string, seed?: (dirs: { dataDir: string; fsRoot: string }) => void): Promise<TestServer> {
	const root = mkdtempSync(path.join(os.tmpdir(), `beezy-two-${name}-`));
	const dataDir = path.join(root, "data");
	const fsRoot = path.join(root, "files");
	const port = await freePort();
	const domain = `127.0.0.1:${port}`;
	const base = `http://${domain}`;
	await runCli(dataDir, ["add", "admin", "admin-password", "--admin"]);
	seed?.({ dataDir, fsRoot });
	const env = {
		...process.env,
		DATA_DIR: dataDir, FS_ROOT: fsRoot, HOST: "127.0.0.1", PORT: String(port),
		BEEZY_FEDERATION: "on", BEEZY_FEDERATION_INSECURE: "on", BEEZY_PUBLIC_URL: base,
		BEEZY_LEDGER: "shadow", PI_SESSIONS_DIR: path.join(root, "pi-sessions"),
	};
	const proc = spawn(process.execPath, ["--import", "tsx", path.join(serverSrc, "index.ts")], { env, cwd: serverRoot, stdio: ["ignore", "pipe", "pipe"] });
	let log = "";
	proc.stdout.on("data", (c) => { log += c; });
	proc.stderr.on("data", (c) => { log += c; });
	try {
		await waitReady(base, proc);
	} catch (error) {
		proc.kill("SIGKILL");
		throw new Error(`${(error as Error).message}\n--- server log (${name}) ---\n${log.slice(-3000)}`);
	}
	return {
		base, domain, dataDir, root,
		async login(username, password) {
			const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
			if (!res.ok) throw new Error(`login as ${username} failed (${res.status})`);
			const cookie = res.headers.get("set-cookie")!.split(";")[0];
			return cookie;
		},
		async close() {
			proc.kill("SIGTERM");
			await new Promise((r) => setTimeout(r, 300));
			proc.kill("SIGKILL");
			rmSync(root, { recursive: true, force: true });
		},
	};
}

/** Authenticated JSON call against a test server. */
export async function call(server: TestServer, cookie: string, method: string, pathname: string, body?: unknown): Promise<{ status: number; json: never }> {
	const res = await fetch(`${server.base}${pathname}`, {
		method,
		headers: { Cookie: cookie, "Content-Type": "application/json", "X-Pi-Group": "1" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	try { return { status: res.status, json: JSON.parse(text) as never }; } catch { return { status: res.status, json: text as never }; }
}
