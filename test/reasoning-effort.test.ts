import { afterEach, expect, test, vi } from "vitest";
import { ClientApi } from "../app/client/api";
import { reasoningEfforts, type ReasoningEffort } from "../app/client/reasoning";
import { requestText } from "../app/client/request-text";
import { ServiceProvider } from "../app/constant";
import * as stream from "../app/utils/chat";
import { TEST_MODEL_CONFIG } from "./fixtures/conversation";

afterEach(() => vi.restoreAllMocks());

const messages = [{ role: "user" as const, content: "question" }];
const enabled = { type: "enabled" };
const disabled = { type: "disabled" };

test.each([
  ["OpenAI", "gpt-5", undefined, undefined, undefined],
  ["OpenAI", "gpt-5-mini", "minimal", "minimal", undefined],
  ["OpenAI", "o3-2025-04-16", "medium", "medium", undefined],
  ["OpenAI", "o4-mini", "none", undefined, undefined],
  ["OpenAI", "gpt-5.2", "none", "none", undefined],
  ["OpenAI", "gpt-5.4", "xhigh", "xhigh", undefined],
  ["OpenAI", "gpt-5-chat", "high", undefined, undefined],
  ["OpenAI", "gpt-4o-mini", "high", undefined, undefined],
  ["OpenAI", "custom-model", "high", "high", undefined],
  ["OpenAI", "custom-model", "invalid", undefined, undefined],
  ["OpenAI", "deepseek-v4-pro", "max", "max", enabled],
  ["DeepSeek", "deepseek-v4-pro", undefined, undefined, undefined],
  ["DeepSeek", "deepseek-v4-pro", "medium", undefined, undefined],
  ["DeepSeek", "deepseek-flash", "low", "low", enabled],
  ["DeepSeek", "deepseek-v4-flash", "none", undefined, disabled],
  ["DeepSeek", "deepseek-reasoner", "high", undefined, undefined],
] as const)("%s / %s with %s", async (provider, model, effort, expected, thinking) => {
  const send = vi.spyOn(stream, "streamWithThink").mockImplementation(() => {});
  await new ClientApi(provider).llm.chat({
    messages,
    config: {
      ...TEST_MODEL_CONFIG,
      model,
      stream: true,
      reasoningEffort: effort as ReasoningEffort,
    },
    onFinish() {},
  });
  const payload = send.mock.calls[0][1];
  expect(payload.reasoning_effort).toEqual(expected);
  expect(payload.thinking).toEqual(thinking);
});

test("DeepSeek tools cannot opt into thinking without reasoning history", () => {
  expect(reasoningEfforts("DeepSeek", "deepseek-v4-pro", true)).toEqual(["none"]);
  expect(reasoningEfforts("OpenAI", "deepseek-v4-pro", true)).toEqual(["none"]);
  expect(reasoningEfforts("Azure", "gpt-5")).toEqual([]);
});

test("auxiliary requests do not inherit the chat effort", async () => {
  const api = new ClientApi(ServiceProvider.OpenAI);
  vi.spyOn(api.llm, "chat").mockImplementation(async ({ config, onFinish }) => {
    expect(config.reasoningEffort).toBeUndefined();
    onFinish("title", new Response());
  });
  await requestText(api, messages, {
    ...TEST_MODEL_CONFIG,
    model: "gpt-5",
    reasoningEffort: "high",
  });
});
