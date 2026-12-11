import type { Applet, AppletRun } from "./applets.js";
import { config } from "./config.js";
import type { SessionDefaults } from "./preferences.js";
import type { Authorship } from "./authorship.js";
import type { Interaction } from "./interactions.js";
import type { Job } from "./jobs.js";
import type { Watch } from "./watches.js";
import type { MoveRequest, Project } from "./projects.js";
import { platform } from "./ports/index.js";
import { tenantId, type Tenant } from "./tenant-context.js";

export type Role = "admin" | "member";
export type Access = "read" | "write";

export interface User {
	id: string;
	username: string;
	passwordHash: string;
	/** Shadow users stand for people on another server (P7); they can never log in. */
	origin?: "local" | "remote";
	homeServer?: string;
	remoteName?: string;
	/** Let this person's agents send task requests to other people's agents without asking first (P6). */
	agentsMayProposeTasks?: boolean;
	sessionDefaults?: SessionDefaults;
	/** Reserved before dispatch; failed/unknown calls remain conservatively charged. */
	avatar?: string;
	role: Role;
	createdAt: string;
}

export interface LoginSession {
	tenantId?: string;
	/** sha256 of the cookie token; the token itself is never stored. */
	tokenHash: string;
	userId: string;
	expiresAt: number;
}

export interface Share {
	userId: string;
	access: Access;
}

/** App-side metadata of one harness session: who owns it and who may see it. */
export interface SessionMeta {
	tenantId?: string;
	key: string;
	harness: string;
	id: string;
	cwd: string;
	/** Absent for sessions created outside the app (e.g. with the pi CLI); only admins see those until claimed. */
	ownerId?: string;
	visibility: "private" | "shared";
	shares: Share[];
	name?: string;
	firstMessage?: string;
	createdAt: string;
	updatedAt?: string;
	/** Keep the harness process alive even when idle, so background work is never reaped. */
	pinned?: boolean;
	authorship?: Authorship;
	/** Tombstone for sessions the harness cannot erase (pi-durable); hidden everywhere. */
	deleted?: boolean;
	/** When the memory consolidator last folded this session into memory. */
	consolidatedAt?: string;
	/** Explicit opt-out from shared project memory (independent of conversation sharing). */
	memoryPrivate?: boolean;
	keepLive?: boolean;
	archivedAt?: string;
	archiveFile?: string;
	/** The master session that keeps the consolidated memory. */
	memory?: boolean;
	/** The project it was put in; without one it belongs to the project holding its folder (see projects.ts). */
	projectId?: string;
	/** The applet whose run started this session; it is listed under the applet, not with the chats. */
	applet?: string;
	/** The named agent (P5) this session belongs to. */
	agentId?: string;
	/** The delegation task (P6) whose run this session is, when it is one. */
	taskId?: string;
	/** Messages to remove once the agent stops running; see sessions.ts. */
	pendingDeletes?: PendingDelete[];
}

/**
 * A deletion waiting for the run to end. A prompt is found by index/timestamp and its text; a chat
 * message by the `needle` ("author: text") inside pi's transcript prompts, at its `nth` occurrence.
 */
export interface PendingDelete {
	id: string;
	userId: string;
	index?: number;
	timestamp?: number;
	expect?: string;
	needle?: string;
	nth?: number;
}

/** A browser push subscription (one per device), delivering run notifications while the app is closed. */
export interface PushSubscriptionRecord {
	userId: string;
	endpoint: string;
	keys: { p256dh: string; auth: string };
	createdAt: string;
}

interface Data {
	/** SSH machines per tenant; see remote-machines.ts. */
	remoteMachines?: Record<string, import("./remote-machines.js").RemoteMachine[]>;
	sharedPiFallbacks?: Record<string, { provider: string; id: string }>;
	/** Model id memory syncs use per provider (admin setting); unset providers use their cheapest model. */
	memoryModels?: Record<string, string>;
	tenants: Tenant[];
	users: User[];
	logins: LoginSession[];
	sessions: Record<string, SessionMeta>;
	/** Folders that have a pi-durable storage, so they are reopened (and resumed) at startup. */
	durableFolders: string[];
	pushSubscriptions: PushSubscriptionRecord[];
	interactions: Interaction[];
	jobs: Job[];
	watches: Watch[];
	applets: Applet[];
	appletRuns: AppletRun[];
	projects: Project[];
	moveRequests: MoveRequest[];
	/** Named agents per person (P5); type-only import avoids a cycle. */
	agents: import("./agents.js").Agent[];
	/** Delegation tasks (P6/P11). */
	tasks: import("./tasks.js").Task[];
	/** Federated peers (P7). */
	peers: import("./federation/peers.js").Peer[];
	federationInbox?: import("./federation/routes.js").PendingInvite[];
	/** Standing grants (P12). */
	grants: import("./tasks.js").Grant[];
}

let data: Data = { tenants: [], users: [], logins: [], sessions: {}, durableFolders: [], pushSubscriptions: [], interactions: [], jobs: [], watches: [], applets: [], appletRuns: [], projects: [], moveRequests: [], agents: [], tasks: [], peers: [], grants: [] };
let saveTimer: NodeJS.Timeout | undefined;

export function loadStore() {
	data = { ...data, ...(platform().documents.load("db") as Partial<Data> | undefined) };
	data.logins = data.logins.filter((login) => login.expiresAt > Date.now());
	// Idempotent migration: legacy app data belongs to Work, never to a new tenant.
	if (!data.tenants.length) {
		data.tenants = [{ id: "work", name: "Work", root: config.fsRoot, chatFolder: config.chatFolder, memberIds: data.users.map(u => u.id) }];
	}
	for (const meta of Object.values(data.sessions)) meta.tenantId ??= "work";
	for (const job of data.jobs) job.tenantId ??= "work";
	for (const applet of data.applets) applet.tenantId ??= "work";
	data.agents ??= [];
	data.tasks ??= [];
	data.peers ??= [];
	data.grants ??= [];
}

function flush() {
	saveTimer = undefined;
	platform().documents.save("db", data);
}

/** Persist soon; many small changes in a burst produce one write. */
export function save() {
	saveTimer ??= setTimeout(flush, 200);
}

export function saveNow() {
	if (saveTimer) clearTimeout(saveTimer);
	flush();
}

export const store = {
	get data() {
		return data;
	},
	userById: (id: string) => data.users.find((u) => u.id === id),
	userByName: (name: string) => data.users.find((u) => u.username.toLowerCase() === name.toLowerCase()),
	session: (key: string) => data.sessions[key] as SessionMeta | undefined,
	upsertSession(meta: Omit<SessionMeta, "visibility" | "shares" | "createdAt"> & Partial<SessionMeta>) {
		const existing = data.sessions[meta.key];
		const defaults = { tenantId: tenantId(), visibility: "private", shares: [], createdAt: new Date().toISOString() };
		const next = {
			...defaults,
			...existing,
			...Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)),
		} as SessionMeta;
		data.sessions[meta.key] = next;
		save();
		return next;
	},
	removeSession(key: string) {
		delete data.sessions[key];
		save();
	},
};
