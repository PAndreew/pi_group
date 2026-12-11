import type { HarnessAdapter } from "../harness/types.js";
import type { SessionMeta } from "../store.js";
import { config } from "../config.js";
import { conversationByNativeKey } from "./ledger.js";
import { projectMessages, projectMeta } from "./projection.js";
import { fingerprints } from "./sync.js";

/** In primary mode, regenerate the harness transcript from the ledger when they differ. */
export async function materializeIfNeeded(meta: SessionMeta, adapter: HarnessAdapter): Promise<boolean> {
	if (config.ledgerMode !== "primary" || !adapter.materialize) return false;
	const conv = conversationByNativeKey(meta.key);
	if (!conv) return false;
	const projected = projectMessages(conv.id, { inlineBlobs: true });
	if (!projected.length) return false;
	const stored = await adapter.readSession(meta.id, meta.cwd).catch(() => undefined);
	const storedFps = stored ? fingerprints(stored.messages) : [];
	const projFps = projected.some((p) => p.edited) ? fingerprints(projected.map((p) => p.message)) : projected.map((p) => p.fingerprint);
	if (storedFps.length === projFps.length && storedFps.every((f, i) => f === projFps[i])) return false;
	const metaP = projectMeta(conv.id);
	await adapter.materialize(meta.id, meta.cwd, projected.map((p) => p.message), {
		name: metaP.title ?? meta.name, model: metaP.model ?? stored?.model, thinkingLevel: metaP.thinkingLevel ?? stored?.thinkingLevel,
	});
	return true;
}
