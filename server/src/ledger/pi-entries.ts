import type { AgentMessage, HarnessAdapter } from "../harness/types.js";

/** One pi message entry with its pi ids. */
export interface PiEntry { piId: string; parentPiId?: string; message: AgentMessage; timestamp?: string }

/** All message entries of a pi session file (every branch), when the adapter exposes them. */
export async function allEntriesOfPi(adapter: HarnessAdapter, id: string, cwd: string): Promise<PiEntry[]> {
	const fn = (adapter as unknown as { allMessageEntries?: (id: string, cwd: string) => Promise<PiEntry[]> }).allMessageEntries;
	if (typeof fn !== "function") return [];
	return fn.call(adapter, id, cwd);
}

/** Pi ids on the active branch (leaf = last entry in file order, walking parents). */
export function activeBranchPiIds(entries: PiEntry[]): string[] {
	const byId = new Map(entries.map((e) => [e.piId, e]));
	const leaf = entries[entries.length - 1];
	const chain: string[] = [];
	for (let cur: PiEntry | undefined = leaf; cur; cur = cur.parentPiId ? byId.get(cur.parentPiId) : undefined) {
		chain.push(cur.piId);
		if (chain.length > byId.size) break;
	}
	return chain.reverse();
}
