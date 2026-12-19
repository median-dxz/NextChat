import { afterEach, expect, test, vi } from "vitest";
import { fetchEventSource } from "@fortaine/fetch-event-source";
import { ClientApi } from "../app/client/api";
import { TEST_MODEL_CONFIG } from "./fixtures/conversation";

vi.mock("@fortaine/fetch-event-source", () => ({
  EventStreamContentType: "text/event-stream",
  fetchEventSource: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("DeepSeek replays only each tool round's own native reasoning and text", async () => {
  vi.useFakeTimers();
  const lookup = vi.fn().mockResolvedValue({ status: 200, data: "ok" });
  await new ClientApi("DeepSeek").llm.chat({
    config: { ...TEST_MODEL_CONFIG, model: "deepseek-flash", stream: true },
    tools: {
      definitions: [{ type: "function", function: { name: "lookup", parameters: {} } }],
      handlers: { lookup },
    },
    messages: [{ role: "user", content: "question" }],
    onFinish() {},
  });

  for (const [index, reasoning] of ["first", "second", ""].entries()) {
    const stream = vi.mocked(fetchEventSource).mock.calls[index][1];
    const send = (delta: object | "[DONE]") => {
      const data = delta === "[DONE]" ? delta : JSON.stringify({ choices: [{ delta }] });
      stream.onmessage!({ id: "", event: "", data });
    };
    if (reasoning) {
      send({ reasoning_content: reasoning });
      send({ reasoning_content: " step", content: "checking" });
    }
    send({
      tool_calls: [{ index: 0, id: String(index), function: { name: "lookup", arguments: "{}" } }],
    });
    send("[DONE]");
    await vi.advanceTimersByTimeAsync(60);
  }
  const { messages } = JSON.parse(String(vi.mocked(fetchEventSource).mock.calls[3][1].body));
  expect(messages[1]).toMatchObject({ reasoning_content: "first step", content: "checking" });
  expect(messages[3]).toMatchObject({ reasoning_content: "second step", content: "checking" });
  expect(messages[5]).not.toHaveProperty("reasoning_content");
  expect(messages[6]).toMatchObject({ role: "tool", content: "ok" });
});
