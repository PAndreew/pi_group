import { Bot } from "lucide-react"
import type { ModelInfo } from "@/lib/api"
import { cn } from "@/lib/utils"

/**
 * Who made a model, recognised from its id and name first (routers like OpenRouter or Copilot serve
 * many makers), then from the provider. Logos are monochrome (public/providers, from LobeHub icons, MIT).
 */
const MAKERS: [logo: string, label: string, pattern: RegExp][] = [
  ["anthropic", "Anthropic", /claude|anthropic|opus|sonnet|haiku|fable/],
  ["openai", "OpenAI", /gpt|openai|codex|\bo[1-9]\b|davinci/],
  ["gemini", "Google", /gemini|gemma|google|vertex/],
  ["xai", "xAI", /grok|\bxai\b|x-ai/],
  ["mistral", "Mistral", /mistral|mixtral|codestral|devstral|magistral|pixtral|ministral/],
  ["deepseek", "DeepSeek", /deepseek/],
  ["qwen", "Qwen", /qwen|qwq|alibaba|dashscope/],
  ["meta", "Meta", /\bllama|\bmeta\b/],
  ["kimi", "Moonshot", /kimi|moonshot/],
  ["zhipu", "Zhipu", /glm|zhipu|\bzai\b|z-ai/],
  ["minimax", "MiniMax", /minimax/],
  ["cohere", "Cohere", /cohere|command-?r|\bcommand\b/],
  ["perplexity", "Perplexity", /perplexity|sonar/],
  ["nvidia", "NVIDIA", /nvidia|nemotron/],
]

/** Providers that only ever serve one maker's models, whatever the model id says. */
const PROVIDER_MAKER: Record<string, string> = { "claude-code": "anthropic" }

function maker(model: Pick<ModelInfo, "provider" | "id" | "name">) {
  const fixed = PROVIDER_MAKER[model.provider]
  if (fixed) return MAKERS.find(([logo]) => logo === fixed)
  const own = `${model.id} ${model.name}`.toLowerCase()
  return MAKERS.find(([, , pattern]) => pattern.test(own)) ?? MAKERS.find(([, , pattern]) => pattern.test(model.provider.toLowerCase()))
}

/** The model maker's logo in the text colour, or a robot head when the maker is unknown. */
export function ProviderLogo({ model, className }: { model: Pick<ModelInfo, "provider" | "id" | "name">; className?: string }) {
  const found = maker(model)
  if (!found) return <Bot aria-hidden className={cn("size-3.5 shrink-0", className)} />
  const url = `url(${import.meta.env.BASE_URL}providers/${found[0]}.svg)`
  return <span role="img" aria-label={found[1]} title={found[1]} className={cn("inline-block size-3.5 shrink-0 bg-current", className)} style={{ maskImage: url, WebkitMaskImage: url, maskSize: "contain", WebkitMaskSize: "contain", maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat", maskPosition: "center", WebkitMaskPosition: "center" }} />
}
