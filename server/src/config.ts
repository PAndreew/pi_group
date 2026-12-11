import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentTenant } from "./tenant-context.js";

/** Load KEY=VALUE pairs from a .env file next to the working directory, without overriding real env vars. */
function loadDotEnv(file: string) {
	if (!existsSync(file)) return;
	for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
		const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
		if (!match || line.trim().startsWith("#")) continue;
		const [, key, raw] = match;
		if (process.env[key] !== undefined) continue;
		process.env[key] = raw.replace(/^(['"])(.*)\1$/, "$2");
	}
}

loadDotEnv(path.resolve(process.cwd(), ".env"));
loadDotEnv(path.resolve(process.cwd(), "..", ".env"));

const expandHome = (p: string) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
const env = (key: string, fallback: string) => expandHome(process.env[key] ?? fallback);
const num = (key: string, fallback: number) => {
	const value = Number(process.env[key]);
	return Number.isFinite(value) && process.env[key] !== "" ? value : fallback;
};
const bool = (key: string, fallback: boolean) => {
	const value = process.env[key];
	if (value === undefined || value === "") return fallback;
	return ["1", "true", "yes", "on"].includes(value.toLowerCase());
};

const piAgentDir = env("PI_CODING_AGENT_DIR", path.join(os.homedir(), ".pi", "agent"));

export const config = {
	host: env("HOST", "0.0.0.0"),
	port: num("PORT", 8787),
	/** App state: users, login sessions, session ACLs, durable storages. */
	dataDir: path.resolve(env("DATA_DIR", path.join(os.homedir(), ".pi-group"))),
	/** Everything the file browser can see. Users cannot leave this directory. */
	get fsRoot() { return currentTenant()?.root ?? path.resolve(env("FS_ROOT", os.homedir())); },
	/** pi executable. A path ending in .js is run with the current node binary. */
	piBin: env("PI_BIN", "pi"),
	piEnabled: bool("BEEZY_PI_ENABLED", true),
	piAgentDir,
	piSessionsDir: path.resolve(env("PI_SESSIONS_DIR", path.join(piAgentDir, "sessions"))),
	/** Idle pi processes (not running, no viewers, not pinned) are stopped after this many minutes. */
	idleTimeoutMin: num("IDLE_TIMEOUT_MIN", 30),
	maxUploadMb: num("MAX_UPLOAD_MB", 200),
	/** Set when serving over HTTPS (e.g. behind a reverse proxy) so cookies get the Secure flag. */
	cookieSecure: bool("COOKIE_SECURE", false),
	loginTtlDays: num("LOGIN_TTL_DAYS", 30),
	enableDurable: bool("ENABLE_DURABLE", true),
	/** Shared folder for chats started without a #folder; also holds the consolidated memory. Inside FS_ROOT. */
	get chatFolder() { return currentTenant()?.chatFolder ?? path.resolve(env("CHAT_FOLDER", path.join(path.resolve(env("FS_ROOT", os.homedir())), "pi-chat"))); },
	/** Contact for push services (mailto: or https:). Keys are generated into DATA_DIR/vapid.json unless set. */
	vapidSubject: env("VAPID_SUBJECT", "https://github.com/PAndreew/pi_group"),
	vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? "",
	vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? "",
	/** Separately deployed secret vault (vault/); both must be set for the vault UI and agent tools. */
	vaultUrl: process.env.VAULT_URL ?? (process.env.VAULT_TOKEN ? "http://127.0.0.1:8790" : ""),
	vaultToken: process.env.VAULT_TOKEN ?? "",
	/**
	 * Browser extension pages that may show the app in a frame (the extension's side panel). The
	 * extension in extension/ has a fixed ID through the key in its manifest; add others, e.g. a store
	 * build, comma-separated in EXTENSION_ORIGINS.
	 */
	extensionOrigins: ["chrome-extension://kjfklifldbgokchceodboicinnfelnmk", ...(process.env.EXTENSION_ORIGINS ?? "").split(",").map((o) => o.trim()).filter((o) => /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(o))],
	webDist: path.resolve(env("WEB_DIST", path.join(import.meta.dirname, "..", "..", "web", "dist"))),
	/** Ledger mode: off, shadow (dual-write), or primary (read from the ledger). */
	ledgerMode: (env("BEEZY_LEDGER", "shadow") as "off" | "shadow" | "primary"),
	/** Per-turn workspace snapshots in a shadow git repo (P4); off with SNAPSHOTS=off. */
	snapshotsEnabled: process.env.SNAPSHOTS !== "off" && process.env.BEEZY_SNAPSHOTS !== "off",
	snapshotMaxFileMb: num("SNAPSHOT_MAX_FILE_MB", 10),
	snapshotMaxTotalMb: num("SNAPSHOT_MAX_TOTAL_MB", 500),
};

// Kept outside the common config surface; never inherited by agent/terminal children.
export const lipreadConfig = {
	serviceUrl: process.env.LIPREAD_SERVICE_URL ?? '',
	serviceToken: process.env.LIPREAD_SERVICE_TOKEN ?? '',
	llmApiKey: process.env.LIPREAD_LLM_API_KEY ?? '',
	llmModel: process.env.LIPREAD_LLM_MODEL ?? '',
	llmUrl: process.env.LIPREAD_LLM_URL ?? 'https://api.openai.com/v1/chat/completions',
};

// Agent processes, terminals and job scripts inherit process.env; keep server credentials out.
delete process.env.LIPREAD_SERVICE_TOKEN;
delete process.env.LIPREAD_LLM_API_KEY;
delete process.env.VAULT_TOKEN;
delete process.env.VAULT_MASTER_KEY;
