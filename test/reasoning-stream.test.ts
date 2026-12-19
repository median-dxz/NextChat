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

import { streamWithThink } from "../app/utils/chat";

function createOptions() {
  return {
    onUpdate: vi.fn(),
    onFinish: vi.fn(),
    onError: vi.fn(),
    onBeforeTool: vi.fn(),
    onAfterTool: vi.fn(),
  };
}

function createProcessToolMessageMock() {
  return vi.fn((_requestPayload: any, _toolCallMessage: any, _toolCallResult: any[]) => {});
}

function parseSSE(text: string, runTools: any[]) {
  const event = JSON.parse(text);
  if (event.tool) {
    runTools.push(event.tool);
    return { content: "" };
  }
  return event;
}

async function openStream(handler: any) {
  await handler.onopen(
    new Response(null, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  );
}

async function startStream(overrides?: {
  controller?: AbortController;
  funcs?: Record<string, Function>;
  processToolMessage?: ReturnType<typeof createProcessToolMessageMock>;
}) {
  const controller = overrides?.controller ?? new AbortController();
  const options = createOptions();
  const processToolMessage = overrides?.processToolMessage ?? createProcessToolMessageMock();

  streamWithThink(
    "/chat",
    { messages: [] },
    {},
    [],
    overrides?.funcs ?? {},
    controller,
    parseSSE,
    processToolMessage,
    options,
  );

  await vi.waitFor(() => expect(streamMocks.handlers.length).toBeGreaterThan(0));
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

describe("streamWithThink reasoning lifecycle", () => {
  test("preserves the original output when no reasoning is present", async () => {
    const { handler, options } = await startStream();

    handler.onmessage({
      data: JSON.stringify({ content: "plain answer" }),
    });
    handler.onmessage({ data: "[DONE]" });

    expect(options.onUpdate).toHaveBeenCalledExactlyOnceWith({
      content: "plain answer",
      reasoning: "",
    });
    expect(options.onFinish).toHaveBeenCalledWith("plain answer", expect.any(Response));
    expect(options.onError).not.toHaveBeenCalled();
  });

  test("publishes reasoning while waiting for the first answer", async () => {
    const { handler, options } = await startStream();
    vi.useFakeTimers();
    handler.onmessage({ data: JSON.stringify({ reasoning: "think" }) });
    vi.advanceTimersByTime(120);
    expect(options.onUpdate).toHaveBeenCalledExactlyOnceWith({ content: "", reasoning: "think" });
    handler.onmessage({ data: JSON.stringify({ content: "answer" }) });
    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "answer", reasoning: "think" });
    handler.onclose();
  });

  test("checkpoints a mixed delta immediately and batches bursts before DONE", async () => {
    const { handler, options } = await startStream();
    vi.useFakeTimers();
    const reasoning = "想".repeat(20000);
    handler.onmessage({ data: JSON.stringify({ reasoning, content: "开头" }) });
    expect(options.onUpdate).toHaveBeenCalledWith({ content: "开头", reasoning });

    const chunk = "文".repeat(100);
    for (let i = 0; i < 1000; i++) {
      handler.onmessage({ data: JSON.stringify({ content: chunk }) });
    }
    handler.onmessage({ data: JSON.stringify({ reasoning: "补充", content: "尾" }) });
    expect(options.onUpdate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120);
    const body = chunk.repeat(1000) + "尾";
    expect(options.onUpdate).toHaveBeenCalledTimes(2);
    expect(options.onUpdate).toHaveBeenLastCalledWith({
      content: "开头" + body,
      reasoning: reasoning + "补充",
    });
    handler.onclose();
    expect(options.onFinish).toHaveBeenCalledWith("开头" + body, expect.any(Response));
  });

  test("publishes a single snapshot per batch for the chat store", async () => {
    const { handler, options } = await startStream();
    vi.useFakeTimers();
    handler.onmessage({ data: JSON.stringify({ reasoning: "r" }) });
    handler.onmessage({ data: JSON.stringify({ reasoning: "2", content: "first" }) });
    expect(options.onUpdate).toHaveBeenCalledExactlyOnceWith({ content: "first", reasoning: "r2" });
    handler.onmessage({ data: JSON.stringify({ content: "second" }) });
    handler.onmessage({ data: "[DONE]" });
    vi.advanceTimersByTime(500);
    expect(options.onUpdate).toHaveBeenCalledTimes(2);
    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "firstsecond", reasoning: "r2" });
  });

  test("flushes buffered text on network error and stops publishing", async () => {
    const { handler, options } = await startStream();
    vi.useFakeTimers();
    handler.onmessage({ data: JSON.stringify({ content: "first" }) });
    handler.onmessage({ data: JSON.stringify({ content: "second" }) });
    const error = new Error("offline");
    expect(() => handler.onerror(error)).toThrow(error);
    vi.advanceTimersByTime(500);
    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "firstsecond", reasoning: "" });
    expect(options.onUpdate).toHaveBeenCalledTimes(2);
    expect(options.onError).toHaveBeenCalledWith(error);
    expect(options.onFinish).not.toHaveBeenCalled();
  });

  test("does not report a reasoning-only response as empty", async () => {
    const { handler, options } = await startStream();

    handler.onmessage({
      data: JSON.stringify({ reasoning: "reasoning only" }),
    });
    handler.onmessage({ data: "[DONE]" });

    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "", reasoning: "reasoning only" });
    expect(options.onFinish).toHaveBeenCalledWith("", expect.any(Response));
    expect(options.onError).not.toHaveBeenCalled();
  });

  test("separates think tags split across streamed chunks", async () => {
    const { handler, options } = await startStream();

    for (const content of ["<thi", "nk>step</thi", "nk>answer"]) {
      handler.onmessage({
        data: JSON.stringify({ content }),
      });
    }
    handler.onmessage({ data: "[DONE]" });

    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "answer", reasoning: "step" });
    expect(options.onFinish).toHaveBeenCalledWith("answer", expect.any(Response));
    expect(options.onError).not.toHaveBeenCalled();
  });

  test("finishes with partial content when aborted", async () => {
    const controller = new AbortController();
    const { handler, options } = await startStream({ controller });

    handler.onmessage({
      data: JSON.stringify({ content: "partial" }),
    });
    handler.onmessage({ data: JSON.stringify({ content: " tail" }) });
    controller.abort();
    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "partial tail", reasoning: "" });

    expect(options.onFinish).toHaveBeenCalledTimes(1);
    expect(options.onFinish).toHaveBeenCalledWith("partial tail", expect.any(Response));
    expect(options.onError).not.toHaveBeenCalled();
  });

  test("publishes the buffered tail before a tool can be cancelled", async () => {
    const lookup = vi.fn(() => new Promise(() => {}));
    const { handler, options, controller } = await startStream({ funcs: { lookup } });
    vi.useFakeTimers();
    const tool = { id: "id", function: { name: "lookup", arguments: "{}" } };
    handler.onmessage({ data: JSON.stringify({ content: "first" }) });
    handler.onmessage({ data: JSON.stringify({ content: " tail", reasoning: "why" }) });
    handler.onmessage({ data: JSON.stringify({ tool }) });
    handler.onmessage({ data: "[DONE]" });
    expect(lookup).toHaveBeenCalledOnce();
    controller.abort();
    expect(options.onUpdate).toHaveBeenLastCalledWith({ content: "first tail", reasoning: "why" });
  });

  test("restarts the stream after completing a tool call", async () => {
    const processToolMessage = createProcessToolMessageMock();
    const tool = {
      id: "tool-1",
      function: { name: "lookup", arguments: "{}" },
    };
    const lookup = vi.fn().mockResolvedValue({ status: 200, data: "result" });
    const { handler, options } = await startStream({
      funcs: { lookup },
      processToolMessage,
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
