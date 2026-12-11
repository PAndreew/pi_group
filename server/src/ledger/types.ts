import { z } from "zod";
import type { AgentMessage, UsageRecord } from "../harness/types.js";

export type ConversationKind = "session" | "chat" | "task" | "project";

/** A ledger conversation row. */
export interface Conversation {
	id: string;
	tenantId: string;
	projectId?: string;
	kind: ConversationKind;
	harness?: string;
	nativeKey?: string;
	ownerId?: string;
	host: string;
	createdAt: string;
	headSeq: number;
	headHash: string;
	federated?: boolean;
}

/** Principals, as strings: "usr:<id>", "agt_<ulid>", "srv", or federated "@name@domain" / "agt_…@domain". */
export type Principal = string;

/** Model reference recorded on assistant messages. */
export interface ModelRefShape { provider: string; id: string }

/** Body of a `message` event. */
export interface MessageBody {
	message: AgentMessage;
	agentId?: string;
	model?: ModelRefShape;
	initiator?: Principal;
	requestedBy?: Principal;
	fingerprint?: string;
}

/** Blob reference shape used by tasks/artifacts. */
export interface BlobRefShape { name: string; sha256?: string; blob?: string; size: number; mime?: string }

/** Event bodies by type. */
export interface EventBodies {
	"conversation.created": { kind: ConversationKind; harness?: string; nativeKey?: string; title?: string; cwd?: string };
	"message": MessageBody;
	"edit": { target: string; message: AgentMessage };
	"redact": { target: string; reason?: string };
	"leaf": { eventId: string };
	"meta": { title?: string; model?: ModelRefShape; thinkingLevel?: string; projectId?: string | null };
	"usage": { records: UsageRecord[] };
	"checkpoint": { commit: string; phase: "before" | "after"; turnOf?: string };
	"member.add": { principal: Principal; access: "read" | "write"; visibleFromSeq: number; server?: string; history?: unknown };
	"member.remove": { principal: Principal };
	"note": { text: string };
	"task.state": { status: string; reason?: string; by: Principal; approvedModel?: ModelRefShape; approvedBudget?: Record<string, unknown>; approvedCapabilities?: string[]; grant?: string };
	"task.result": { text: string; artifacts: BlobRefShape[]; usage?: { cost: number; input: number; output: number } };
	"task.card": { taskId: string; status: string; reason?: string; model?: ModelRefShape; cost?: number };
	"project.room": { conversationId: string; kind: "session" | "chat"; title?: string; removed?: boolean };
	"reaction": { target: string; emoji: string; on: boolean; principal?: Principal };
	"agent.card": { agentId: string; owner: Principal; nickname: string; avatar?: string; harness: string; provider: string; requestableModels: { provider: string; id: string; name: string; cost?: { input: number; output: number } }[]; acceptsTasks: boolean; left?: boolean };
	"memory.topic": { slug: string; title: string; description: string; body: string; deleted?: boolean };
	"memory.overview": { body: string };
	"memory.suggest": { slug: string; text: string; by?: Principal };
	"artifact.publish": { id: string; name: string; path?: string; blob: BlobRefShape; publishedBy: Principal; note?: string; replaces?: string };
	"artifact.unpublish": { id: string };
	"omitted": Record<string, never>;
}
export type EventType = keyof EventBodies;

/** One stored ledger event. */
export interface LedgerEvent<T extends EventType = EventType> {
	conversationId: string;
	seq: number;
	id: string;
	parentId?: string;
	origin: string;
	author: Principal;
	type: T;
	body: EventBodies[T];
	createdAt: string;
	prevHash: string;
	hash: string;
	sig?: string;
	kid?: string;
	dedupe?: string;
}

/** What callers pass to append; the ledger fills in seq, id, createdAt, hashes. */
export interface EventDraft<T extends EventType = EventType> {
	type: T;
	author: Principal;
	body: EventBodies[T];
	parentId?: string;
	dedupe?: string;
	id?: string;
	createdAt?: string;
	origin?: string;
}

const modelRef = z.object({ provider: z.string().min(1), id: z.string().min(1) }).passthrough();
const agentMessage = z.object({ role: z.string().min(1) }).passthrough();
const blobRef = z.object({ name: z.string(), sha256: z.string().optional(), blob: z.string().optional(), size: z.number() }).passthrough();

/** Zod schemas validating every event body on append. */
export const eventBodySchemas: { [K in EventType]: z.ZodType<EventBodies[K]> } = {
	"conversation.created": z.object({ kind: z.enum(["session", "chat", "task", "project"]), harness: z.string().optional(), nativeKey: z.string().optional(), title: z.string().optional(), cwd: z.string().optional() }).passthrough() as never,
	"message": z.object({ message: agentMessage, agentId: z.string().optional(), model: modelRef.optional(), initiator: z.string().optional(), requestedBy: z.string().optional(), fingerprint: z.string().optional() }).passthrough() as never,
	"edit": z.object({ target: z.string().min(1), message: agentMessage }).passthrough() as never,
	"redact": z.object({ target: z.string().min(1), reason: z.string().optional() }).passthrough() as never,
	"leaf": z.object({ eventId: z.string().min(1) }).passthrough() as never,
	"meta": z.object({ title: z.string().optional(), model: modelRef.optional(), thinkingLevel: z.string().optional(), projectId: z.string().nullable().optional() }).passthrough() as never,
	"usage": z.object({ records: z.array(z.record(z.string(), z.unknown())) }).passthrough() as never,
	"checkpoint": z.object({ commit: z.string().min(1), phase: z.enum(["before", "after"]), turnOf: z.string().optional() }).passthrough() as never,
	"member.add": z.object({ principal: z.string().min(1), access: z.enum(["read", "write"]), visibleFromSeq: z.number().int().min(0) }).passthrough() as never,
	"member.remove": z.object({ principal: z.string().min(1) }).passthrough() as never,
	"note": z.object({ text: z.string() }).passthrough() as never,
	"task.state": z.object({ status: z.string().min(1), by: z.string().min(1) }).passthrough() as never,
	"task.result": z.object({ text: z.string(), artifacts: z.array(blobRef) }).passthrough() as never,
	"task.card": z.object({ taskId: z.string().min(1), status: z.string().min(1) }).passthrough() as never,
	"project.room": z.object({ conversationId: z.string().min(1), kind: z.enum(["session", "chat"]) }).passthrough() as never,
	"reaction": z.object({ target: z.string().min(1), emoji: z.string().min(1), on: z.boolean() }).passthrough() as never,
	"agent.card": z.object({ agentId: z.string().min(1), nickname: z.string().min(1), harness: z.string() }).passthrough() as never,
	"memory.topic": z.object({ slug: z.string().min(1), title: z.string(), description: z.string().optional(), body: z.string() }).passthrough() as never,
	"memory.overview": z.object({ body: z.string() }).passthrough() as never,
	"memory.suggest": z.object({ slug: z.string().min(1), text: z.string() }).passthrough() as never,
	"artifact.publish": z.object({ id: z.string().min(1), name: z.string().min(1), blob: blobRef }).passthrough() as never,
	"artifact.unpublish": z.object({ id: z.string().min(1) }).passthrough() as never,
	"omitted": z.record(z.string(), z.unknown()) as never,
};
