import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const streamMocks = vi.hoisted(() => ({
  handlers: [] as any[],
  fetchEventSource: vi.fn((_url: string, handlers: any) => {
    streamMocks.handlers.push(handlers);
    return Promise.resolve();
  }),
}));

vi.mock("@fortaine/fetch-event-source", () => ({
  EventStreamContentType: "text/event-stream",
  fetchEventSource: streamMocks.fetchEventSource,
}));

vi.mock("@/app/locales", () => ({
  default: { Error: { Unauthorized: "Unauthorized" } },
}));

vi.mock("@/app/utils/stream", () => ({ fetch: vi.fn() }));
vi.mock("@/app/store", () => ({ useAccessStore: { getState: () => ({}) } }));
vi.mock("@/app/client/provider-headers", () => ({ createProviderHeaders: () => ({}) }));
vi.mock("@/app/utils", () => ({
  getTimeoutMSByModel: () => 30_000,
  isVisionModel: () => false,
}));

import { ErnieApi } from "../app/client/platforms/baidu";
import { SparkApi } from "../app/client/platforms/iflytek";
import { HunyuanApi } from "../app/client/platforms/tencent";
import { stream } from "../app/utils/chat";

function createOptions() {
  return {
    onUpdate: vi.fn(),
    onFinish: vi.fn(),
    onError: vi.fn(),
    onBeforeTool: vi.fn(),
    onAfterTool: vi.fn(),
  };
}

function parseSSE(text: string, runTools: any[]) {
  const event = JSON.parse(text);
  if (event.tool) runTools.push(event.tool);
  return { reasoning: event.reasoning ?? "", content: event.content ?? "" };
}

async function openStream(handler: any) {
  await handler.onopen(
    new Response(null, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  );
}

async function startStream(funcs: Record<string, Function> = {}) {
  const controller = new AbortController();
  const options = createOptions();
  const processToolMessage = vi.fn();

  stream(
    "/chat",
    { messages: [] },
    {},
    [],
    funcs,
    controller,
    parseSSE,
    processToolMessage,
    options,
  );

  const handler = streamMocks.handlers.at(-1);
  await openStream(handler);

  return { controller, handler, options, processToolMessage };
}

beforeEach(() => {
  streamMocks.handlers.length = 0;
  streamMocks.fetchEventSource.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("plain text provider streams", () => {
  test.each([
    { name: "stream", api: null, data: (text: string) => text },
    { name: "Baidu", api: new ErnieApi(), data: (result: string) => JSON.stringify({ result }) },
    {
      name: "Tencent",
      api: new HunyuanApi(),
      data: (Content: string) => JSON.stringify({ Choices: [{ Delta: { Content } }] }),
    },
    {
      name: "iFlytek",
      api: new SparkApi(),
      data: (content: string) => JSON.stringify({ choices: [{ delta: { content } }] }),
    },
  ])(
    "$name delivers the buffered tail on close without animation frames",
    async ({ api, data }) => {
      vi.useFakeTimers();
      const frames = vi.spyOn(window, "requestAnimationFrame");
      const options = createOptions();

      if (api) {
        await api.chat({
          ...options,
          messages: [],
          config: {
            model: "test",
            stream: true,
            temperature: 1,
            top_p: 1,
            max_tokens: 100,
            presence_penalty: 0,
            frequency_penalty: 0,
          },
        });
      } else {
        stream("/chat", {}, {}, [], {}, new AbortController(), (text) => text, vi.fn(), options);
      }

      const handler = streamMocks.handlers[0];
      await openStream(handler);

      handler.onmessage({ data: data("A") });
      handler.onmessage({ data: data("B") });

      expect(options.onUpdate).toHaveBeenCalledExactlyOnceWith({ content: "A", reasoning: "" });

      handler.onclose();

      expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "AB", reasoning: "" });
      expect(options.onFinish).toHaveBeenCalledExactlyOnceWith("AB", expect.any(Response));
      expect(frames).not.toHaveBeenCalled();
    },
  );
});

describe("stream lifecycle", () => {
  test.each(["done", "abort", "error"])("ends reasoning on %s without an answer", async (end) => {
    const { controller, handler, options } = await startStream();
    vi.useFakeTimers();

    handler.onmessage({ data: JSON.stringify({ reasoning: "thinking" }) });
    vi.advanceTimersByTime(150);

    expect(options.onUpdate).toHaveBeenCalledExactlyOnceWith({
      content: "",
      reasoning: "thinking",
      reasoningDurationMs: undefined,
    });

    if (end === "abort") controller.abort();
    if (end === "error") expect(() => handler.onerror(new Error("offline"))).toThrow("offline");
    if (end === "done") handler.onmessage({ data: "[DONE]" });

    expect(options.onUpdate).toHaveBeenLastCalledWith({
      content: "",
      reasoning: "thinking",
      reasoningDurationMs: 150,
    });

    if (end === "done") {
      expect(options.onFinish).toHaveBeenCalledWith("", expect.any(Response));
      expect(options.onError).not.toHaveBeenCalled();
    }
  });

  test.each(["abort", "error"])("flushes pending text on %s and stops publishing", async (end) => {
    const { controller, handler, options } = await startStream();
    vi.useFakeTimers();

    handler.onmessage({ data: JSON.stringify({ content: "partial" }) });
    handler.onmessage({ data: JSON.stringify({ content: " tail" }) });

    if (end === "abort") {
      controller.abort();

      expect(options.onFinish).toHaveBeenCalledExactlyOnceWith(
        "partial tail",
        expect.any(Response),
      );
      expect(options.onError).not.toHaveBeenCalled();
    } else {
      const error = new Error("offline");
      expect(() => handler.onerror(error)).toThrow(error);

      expect(options.onError).toHaveBeenCalledExactlyOnceWith(error);
      expect(options.onFinish).not.toHaveBeenCalled();
    }

    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "partial tail", reasoning: "" });

    vi.advanceTimersByTime(500);
    expect(options.onUpdate).toHaveBeenCalledTimes(2);
  });

  test("publishes the final reasoning time when cancelled during a tool call", async () => {
    const { handler, controller, options } = await startStream({
      lookup: async () => ({ status: 200, data: "result" }),
    });
    vi.useFakeTimers();
    const tool = { id: "tool-1", function: { name: "lookup", arguments: "{}" } };

    handler.onmessage({ data: JSON.stringify({ reasoning: "thinking", tool }) });
    handler.onmessage({ data: "[DONE]" });
    vi.advanceTimersByTime(40);

    controller.abort();

    expect(options.onUpdate).toHaveBeenLastCalledWith({
      content: "",
      reasoning: "thinking",
      reasoningDurationMs: 40,
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(streamMocks.handlers).toHaveLength(1);
  });

  test("restarts the stream after completing a tool call", async () => {
    const tool = {
      id: "tool-1",
      function: { name: "lookup", arguments: "{}" },
    };
    const { handler, options, processToolMessage } = await startStream({
      lookup: async () => ({ status: 200, data: "result" }),
    });

    handler.onmessage({ data: JSON.stringify({ tool }) });
    handler.onmessage({ data: "[DONE]" });

    await vi.waitFor(() => expect(processToolMessage).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(streamMocks.handlers).toHaveLength(2), {
      timeout: 1000,
    });

    const restartedHandler = streamMocks.handlers[1];
    await openStream(restartedHandler);
    restartedHandler.onmessage({
      data: JSON.stringify({ content: "after tool" }),
    });
    restartedHandler.onmessage({ data: "[DONE]" });

    expect(options.onBeforeTool).toHaveBeenCalledWith(tool);
    expect(options.onAfterTool).toHaveBeenCalledWith({
      ...tool,
      content: "result",
      isError: false,
    });
    expect(options.onFinish).toHaveBeenCalledWith("after tool", expect.any(Response));
  });
});
