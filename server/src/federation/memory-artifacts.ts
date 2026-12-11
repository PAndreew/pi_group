import { readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { HttpError, resolveSafe } from "../files.js";
import { newId } from "../ledger/ids.js";
import { putBlob } from "../ledger/blobs.js";
import { appendEvents, appendEvent, conversationByNativeKey, getConversation } from "../ledger/ledger.js";
import { allEvents } from "../ledger/projection.js";
import { readTopics, topicsDir, formatTopic, writeAtomic, overviewFile, readOverview } from "../memory-topics.js";
import type { Project } from "../projects.js";
import { store } from "../store.js";
import { peerByDomain } from "./peers.js";

/*
 * Shared memory + artifact library (P12): the host is the only writer of shared memory topics;
 * replicas keep read-only copies and can suggest changes. Artifacts are published blobs.
 */

/** Append a shared-topic event for a host project (called by consolidation writes). */
export function appendSharedTopic(project: Project, slug: string): void {
	const fed = project.federation;
	if (!fed || fed.role !== "host") return;
	const convId = fed.conversationId;
	const topic = readTopics(topicsDir(project.cwd)).find((t) => t.slug === slug);
	try {
		if (!topic) appendEvent(convId, { type: "memory.topic", author: "srv", body: { slug, title: slug, description: "", body: "", deleted: true } });
		else if (topic.shared) appendEvent(convId, { type: "memory.topic", author: "srv", body: { slug, title: topic.title, description: topic.description, body: topic.body } });
	} catch (error) { console.error("shared memory:", (error as Error).message); }
}

/** Append a shared overview event when the project shares its overview. */
export function appendSharedOverview(project: Project): void {
	const fed = project.federation;
	if (!fed?.settings.shareOverview) return;
	try { appendEvent(fed.conversationId, { type: "memory.overview", author: "srv", body: { body: readOverview(project.cwd) } }); } catch { /* best effort */ }
}

/** Apply replicated shared-memory events to a replica project's local read-only copy. */
export function applyReplicaMemory(project: Project): void {
	const fed = project.federation;
	if (!fed) return;
	const convId = fed.conversationId;
	for (const e of allEvents(convId)) {
		if (e.type === "memory.topic") {
			const b = e.body as { slug: string; title: string; description: string; body: string; deleted?: boolean };
			const file = path.join(topicsDir(project.cwd), `${b.slug}.md`);
			if (b.deleted) {
				try { rmSync(file, { force: true }); } catch { /* gone */ }
			} else {
				writeAtomic(file, formatTopic({ title: b.title, description: b.description, body: b.body, shared: true }));
			}
		} else if (e.type === "memory.overview") {
			writeAtomic(overviewFile(project.cwd), (e.body as { body: string }).body);
		}
	}
}

/** Whether a project is a memory replica (writes refused with the host named). */
export function replicaMemoryRefusal(project?: Project): string | undefined {
	if (project?.federation?.role === "replica") return `Memory of this project is kept by ${project.federation.host}`;
	return undefined;
}

/** Submit a memory suggestion to the host project conversation. */
export function suggestMemory(project: Project, slug: string, text: string, by: string): void {
	const fed = project.federation;
	if (!fed) throw new HttpError(400, "Project is not federated");
	if (fed.role === "host") {
		appendEvent(fed.conversationId, { type: "memory.suggest", author: by, body: { slug, text, by } });
		return;
	}
	// Replica: submit through the host. Caller (routes) uses the submit endpoint; here append locally
	// is rejected by the ledger, so enqueue a fed_call-shaped submit is handled by the caller.
	throw new HttpError(400, "Suggestions to the host are submitted through the federation endpoint");
}

/** Suggestions recorded on a host project conversation (consolidation input). */
export function memorySuggestions(project: Project): { slug: string; text: string; by?: string }[] {
	const fed = project.federation;
	if (!fed) return [];
	return allEvents(fed.conversationId).filter((e) => e.type === "memory.suggest").map((e) => e.body as { slug: string; text: string; by?: string });
}

/** One published artifact in the library projection. */
export interface ArtifactEntry { id: string; name: string; blob: { sha256: string; size: number; mime?: string }; publishedBy: string; publishedAt: string; replaces?: string; unpublished?: boolean }

/** Project the artifact library of a project conversation. */
export function listArtifacts(projectConversationId: string): ArtifactEntry[] {
	const entries = new Map<string, ArtifactEntry>();
	for (const e of allEvents(projectConversationId)) {
		if (e.type === "artifact.publish") {
			const b = e.body as { id: string; name: string; blob: { sha256?: string; blob?: string; size: number; mime?: string }; publishedBy: string; replaces?: string };
			entries.set(b.id, { id: b.id, name: b.name, blob: { sha256: b.blob.sha256 ?? b.blob.blob ?? "", size: b.blob.size, mime: b.blob.mime }, publishedBy: b.publishedBy, publishedAt: e.createdAt, replaces: b.replaces });
		} else if (e.type === "artifact.unpublish") {
			const id = (e.body as { id: string }).id;
			const entry = entries.get(id);
			if (entry) entries.set(id, { ...entry, unpublished: true });
		}
	}
	return [...entries.values()];
}

/** Publish a workspace file (or blob) to a project's artifact library. Returns the artifact id. */
export function publishArtifact(project: Project, input: { filePath?: string; blobSha?: string; name?: string; note?: string; publishedBy: string; maxBlobMb?: number }): ArtifactEntry {
	const fed = project.federation;
	if (!fed) throw new HttpError(400, "Project is not federated");
	let sha: string, size: number, name: string;
	if (input.filePath) {
		const full = resolveSafe(input.filePath);
		const stat = statSync(full, { throwIfNoEntry: false });
		if (!stat?.isFile()) throw new HttpError(400, "Not a readable file");
		const cap = input.maxBlobMb ?? 50;
		if (stat.size > cap * 1024 * 1024) throw new HttpError(400, `File exceeds the ${cap} MB publishing limit`);
		const stored = putBlob(readFileSync(full));
		sha = stored.sha256; size = stored.size;
		name = input.name ?? path.basename(full);
	} else if (input.blobSha) {
		sha = input.blobSha;
		name = input.name ?? "artifact";
		size = 0;
	} else throw new HttpError(400, "Publish a file path or a blob");
	const id = newId("art");
	const replaced = listArtifacts(fed.conversationId).filter((a) => a.name === name && !a.unpublished).at(-1);
	const entry: ArtifactEntry = { id, name, blob: { sha256: sha, size }, publishedBy: input.publishedBy, publishedAt: new Date().toISOString(), replaces: replaced?.id };
	appendEvent(fed.conversationId, { type: "artifact.publish", author: input.publishedBy, body: { id, name, blob: { name, sha256: sha, size }, publishedBy: input.publishedBy, note: input.note, replaces: replaced?.id } });
	return entry;
}

/** Unpublish an artifact. */
export function unpublishArtifact(project: Project, artifactId: string, by: string): void {
	const fed = project.federation;
	if (!fed) throw new HttpError(400, "Project is not federated");
	appendEvent(fed.conversationId, { type: "artifact.unpublish", author: by, body: { id: artifactId } });
}

/** Project conversation id of a project (host or replica). */
export function projectConversationOf(project: Project): string | undefined {
	return project.federation?.conversationId || conversationByNativeKey(`project:${project.id}`)?.id;
}

/** Whether a peer may publish within its size policy. */
export function peerBlobCapOk(serverDomain: string, sizeBytes: number): boolean {
	const peer = peerByDomain(serverDomain);
	const capMb = peer?.policy.maxBlobMb ?? 50;
	return sizeBytes <= capMb * 1024 * 1024;
}

export { store, getConversation, appendEvents };
