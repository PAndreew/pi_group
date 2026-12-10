import type { AgentMessage, ModelInfo } from "./api"

/** A call reports the whole context it used, so never add usage across calls. */
export function lastContextTokens(messages: AgentMessage[], model: Pick<ModelInfo, "provider" | "id">): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    // Older counts describe the context before it was compacted.
    if (message.role === "compactionSummary" || message.role === "branchSummary") return
    if (message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") continue
    if ((message.provider && message.provider !== model.provider) || (message.model && message.model !== model.id)) return
    const usage = message.usage
    if (!usage) return
    const parts = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
    const tokens = Number.isFinite(usage.totalTokens) && usage.totalTokens > 0
      ? usage.totalTokens
      : parts.every(n => n === undefined || (Number.isFinite(n) && n >= 0))
        ? parts.reduce((sum, n) => sum + (n ?? 0), 0)
        : 0
    if (Number.isFinite(tokens) && tokens > 0) return tokens
  }
}
