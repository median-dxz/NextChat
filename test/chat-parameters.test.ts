import { afterEach, expect, test, vi } from "vitest";
import { ClientApi } from "../app/client/api";
import type { ChatParameters } from "../app/client/chat-parameters";
import { requestText } from "../app/client/request-text";
import * as stream from "../app/utils/chat";
import { TEST_MODEL_CONFIG } from "./fixtures/conversation";

afterEach(() => vi.restoreAllMocks());

const messages = [{ role: "user" as const, content: "question" }];
const sampling = { temperature: 0.4, top_p: 0.8, presence_penalty: 0.3, frequency_penalty: 0 };
const defaults = { temperature: 1, top_p: 1, presence_penalty: 0, frequency_penalty: 0 };

async function request(
  provider: ChatParameters["providerName"],
  model: string,
  chatParameters?: ChatParameters,
  providerId = provider.toLowerCase(),
) {
  const send = vi.spyOn(stream, "streamWithThink").mockImplementation(() => {});
  await new ClientApi(provider).llm.chat({
    messages,
    config: { ...TEST_MODEL_CONFIG, ...sampling, providerId, model, stream: true, chatParameters },
    onFinish() {},
  });
  return JSON.parse(JSON.stringify(send.mock.calls.at(-1)![1]));
}

test("legacy defaults, explicit none and active reasoning use distinct sampling", async () => {
  const model = "gpt-5.2";
  const providerName = "OpenAI";
  const run = (reasoningEffort: ChatParameters["reasoningEffort"]) =>
    request(providerName, model, { providerName, model, reasoningEffort });
  expect(await request(providerName, model)).toMatchObject({ ...sampling, temperature: 1 });
  expect(await request(providerName, "o4-mini")).toMatchObject(defaults);
  expect(await run("none")).toMatchObject({ ...sampling, reasoning_effort: "none" });
  expect(await run("high")).toMatchObject({ ...defaults, reasoning_effort: "high" });
});

test("a relay can override sampling, omit fields and send zero", async () => {
  const payload = await request("OpenAI", "gpt-5", {
    providerName: "OpenAI",
    model: "gpt-5",
    reasoningEffort: "high",
    sampling: {
      temperature: "send",
      top_p: "omit",
      presence_penalty: "omit",
      frequency_penalty: "send",
    },
  });
  expect(payload).toMatchObject({ temperature: 0.4, frequency_penalty: 0 });
  expect(payload).not.toHaveProperty("top_p");
  expect(payload).not.toHaveProperty("presence_penalty");
});

test("protocol follows the provider and overrides do not leak across switches", async () => {
  const model = "deepseek-custom";
  const params: ChatParameters = {
    providerName: "DeepSeek",
    model,
    reasoningEffort: "max",
    sampling: { temperature: "omit" },
  };
  const native = await request("DeepSeek", model, params);
  expect(native).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "max" });
  expect(native).not.toHaveProperty("temperature");
  const off = await request("DeepSeek", model, { ...params, reasoningEffort: "none" });
  expect(off.thinking).toEqual({ type: "disabled" });
  expect(off).not.toHaveProperty("reasoning_effort");
  const custom = { ...params, providerName: "OpenAI" as const, providerId: "custom:A" };
  const relay = await request("OpenAI", model, custom, "custom:A");
  const other = await request("OpenAI", model, custom, "custom:B");
  expect(other).not.toHaveProperty("reasoning_effort");
  expect(other.temperature).toBe(sampling.temperature);
  expect(relay.reasoning_effort).toBe("max");
  expect(relay).not.toHaveProperty("thinking");
  for (const payload of [
    await request("OpenAI", model, params),
    await request("DeepSeek", "other", params),
  ]) {
    expect(payload).toMatchObject(sampling);
    expect(payload).not.toHaveProperty("reasoning_effort");
    expect(payload).not.toHaveProperty("thinking");
  }
});

test("auxiliary requests do not inherit chat overrides", async () => {
  const api = new ClientApi("OpenAI");
  vi.spyOn(api.llm, "chat").mockImplementation(async ({ config, onFinish }) => {
    expect(config.chatParameters).toBeUndefined();
    onFinish("title", new Response());
  });
  await requestText(api, messages, {
    ...TEST_MODEL_CONFIG,
    chatParameters: {
      providerName: "OpenAI",
      model: TEST_MODEL_CONFIG.model,
      reasoningEffort: "high",
    },
  });
});
