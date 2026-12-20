import type { LLMConfig } from "./api";
import { sameModel, type ModelKey } from "../utils/model-list";

const openAI = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof openAI)[number];
const deepSeek: readonly Effort[] = ["none", "low", "high", "max"];
type SamplingKey = "temperature" | "top_p" | "presence_penalty" | "frequency_penalty";

export interface ChatParameters {
  providerId?: string;
  providerName: "OpenAI" | "DeepSeek";
  model: string;
  reasoningEffort?: Effort;
  // Missing keys preserve legacy sampling. Explicit "send" also preserves zero.
  sampling?: Partial<Record<SamplingKey, "send" | "omit">>;
}

// Protocol capabilities for relays are explicit overrides, not inferred from a model prefix.
export function capabilities([id, model]: ModelKey) {
  if (id === "deepseek") return { protocol: "DeepSeek" as const, efforts: deepSeek };
  if (id.startsWith("custom:"))
    return { protocol: "OpenAI" as const, efforts: openAI as readonly Effort[] };
  if (id !== "openai" || /^(dall-e|gpt-image)/.test(model)) return;
  let efforts: readonly Effort[] = [];
  if (/^o[134](-|$)/.test(model)) efforts = ["low", "medium", "high"];
  else if (/^gpt-5-pro/.test(model)) efforts = ["high"];
  else if (/^gpt-5\.1(-|$)/.test(model)) efforts = ["none", "low", "medium", "high"];
  else if (/^gpt-5\./.test(model)) efforts = ["none", "low", "medium", "high", "xhigh"];
  else if (/^gpt-5(-|$)/.test(model)) efforts = ["minimal", "low", "medium", "high"];
  return { protocol: "OpenAI" as const, efforts };
}

export function selectedParameters(key: ModelKey, params?: ChatParameters) {
  if (
    params &&
    sameModel(key, [params.providerId ?? params.providerName.toLowerCase(), params.model])
  )
    return params;
}

export function chatParameters(
  provider: ChatParameters["providerName"] | "Azure",
  config: LLMConfig,
  { isO1OrO3 = false, isGpt5 = false } = {},
) {
  const key: ModelKey = [config.providerId, config.model];
  const caps = capabilities(key);
  const params = selectedParameters(key, config.chatParameters);
  const selected =
    caps?.protocol === provider && params?.providerName === provider ? params : undefined;
  const requested = selected?.reasoningEffort;
  const allowed: readonly Effort[] = caps?.efforts ?? [];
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
