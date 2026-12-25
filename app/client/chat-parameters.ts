import type { LLMConfig } from "./api";

const openAI = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof openAI)[number];
const deepSeek: readonly Effort[] = ["none", "low", "high", "max"];
type SamplingKey = "temperature" | "top_p" | "presence_penalty" | "frequency_penalty";

export interface ChatParameters {
  providerName: "OpenAI" | "DeepSeek";
  model: string;
  reasoningEffort?: Effort;
  // Missing keys preserve legacy sampling. Explicit "send" also preserves zero.
  sampling?: Partial<Record<SamplingKey, "send" | "omit">>;
}

export function chatParameters(
  provider: ChatParameters["providerName"] | "Azure",
  config: LLMConfig,
  { isO1OrO3 = false, isGpt5 = false } = {},
) {
  const params = config.chatParameters;
  const selected =
    params?.providerName === provider && params.model === config.model ? params : undefined;
  const requested = selected?.reasoningEffort;
  const allowed = provider === "DeepSeek" ? deepSeek : openAI;
  const effort = requested && allowed.includes(requested) ? requested : undefined;
  const thinking = provider === "DeepSeek" && effort;
  const defaults = isO1OrO3 || (isGpt5 && !!effort && effort !== "none");

  function sample(key: SamplingKey, fallback?: number) {
    const mode = selected?.sampling?.[key];
    if (mode === "omit") return undefined;
    return mode === "send" ? config[key] : (fallback ?? config[key]);
  }

  return {
    thinking: thinking ? { type: effort === "none" ? "disabled" : "enabled" } : undefined,
    reasoning_effort: thinking && effort === "none" ? undefined : effort,
    temperature: sample("temperature", defaults || (isGpt5 && !effort) ? 1 : undefined),
    top_p: sample("top_p", defaults ? 1 : undefined),
    presence_penalty: sample("presence_penalty", defaults ? 0 : undefined),
    frequency_penalty: sample("frequency_penalty", defaults ? 0 : undefined),
  };
}
