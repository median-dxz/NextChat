import { DEFAULT_MODELS, type ServiceProviderName } from "../constant";
import type { ChatOptions } from "./api";

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof efforts)[number];

// The default is always omission. These are the explicit choices for Chat Completions.
export function reasoningEfforts(
  provider: ServiceProviderName,
  model: string,
  hasTools = false,
): readonly ReasoningEffort[] {
  if (provider !== "OpenAI" && provider !== "DeepSeek") return [];
  const id = model.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (/^deepseek-(flash|v4-flash|v4-flash-vision-exp|v4-pro)$/.test(id)) {
    // Tool continuations require reasoning_content, which our history deliberately omits.
    return hasTools ? ["none"] : ["none", "low", "high", "max"];
  }
  if (provider === "DeepSeek") return [];
  if (/^(o1|o3|o3-mini|o4-mini)$/.test(id)) return ["low", "medium", "high"];
  if (/^gpt-5(-mini|-nano)?$/.test(id)) return ["minimal", "low", "medium", "high"];
  if (id === "gpt-5.1") return ["none", "low", "medium", "high"];
  if (/^gpt-5\.(2|4(-mini|-nano)?|5)$/.test(id)) return ["none", "low", "medium", "high", "xhigh"];
  if (/^(gpt-|chatgpt-|o\d|deepseek-)/.test(id) || DEFAULT_MODELS.some((m) => m.name === model)) {
    return [];
  }
  // A custom OpenAI-compatible endpoint may expose a model under an arbitrary alias.
  return efforts;
}

export function reasoningParams(provider: ServiceProviderName, { config, tools }: ChatOptions) {
  const { model, reasoningEffort: effort } = config;
  if (!effort || !reasoningEfforts(provider, model, !!tools?.definitions.length).includes(effort)) {
    return {};
  }
  if (provider === "DeepSeek" || model.toLowerCase().startsWith("deepseek-")) {
    return effort === "none"
      ? { thinking: { type: "disabled" } }
      : { thinking: { type: "enabled" }, reasoning_effort: effort };
  }
  return { reasoning_effort: effort };
}
