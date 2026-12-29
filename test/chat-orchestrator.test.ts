import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../app/locales", () => ({ getLang: () => "en" }));

vi.mock("../app/mcp/actions", () => ({
  getAllTools: vi.fn().mockResolvedValue([]),
  isMcpEnabled: vi.fn().mockResolvedValue(false),
}));

import { createChatOrchestrator } from "../app/store/chat-orchestrator";
import type { ChatSession } from "../app/store/chat-types";
import {
  chatSession,
  conversationNode,
  conversationState,
  generatedSummary,
  linearConversation,
} from "./fixtures/conversation";
import { createDeferredClientApi } from "./helpers/deferred-client-api";
import { createInMemorySessionStore } from "./helpers/session-repository";
import { ModelType } from "@/app/store";
import type { ChatOptions } from "../app/client/api";
import { chatRunKey, useChatControllerStore } from "../app/store/chat-controller";

function createHarness(session: ChatSession) {
  const repository = createInMemorySessionStore([session]);
  const provider = createDeferredClientApi();
  const dispatch = vi.fn();

  const tools = {
    definitions: [
      {
        type: "function",
        function: { name: "target-tool", parameters: {} },
      },
    ],
    handlers: { "target-tool": vi.fn() },
  };

  const orchestrator = createChatOrchestrator({
    withStructure: async (sessionId, action) => {
      const session = repository.getSession(sessionId);

      if (!session) {
        throw new Error("Chat session no longer exists");
      }

      return action(session);
    },
    getSession: repository.getSession,
    updateSession: repository.updateSession,
    updateNode: repository.updateNode,
    createClient: () => provider.api,
    resolveTools: (pluginIds) => (pluginIds.length > 0 ? tools : undefined),
    completionEffects: { dispatch },
  });

  return { orchestrator, provider, repository, dispatch };
}

afterEach(async () => {
  useChatControllerStore.getState().cancelAll();
  await Promise.resolve();
  vi.useRealTimers();
});

describe("chat orchestrator", () => {
  test("cancels before the Provider supplies a controller and rejects a late finish", async () => {
    const session = chatSession(undefined, { id: "delayed-controller" });
    const { orchestrator, provider, repository, dispatch } = createHarness(session);
    let request!: ChatOptions;

    provider.api.llm.chat = async (options) => {
      request = options;
    };

    const handle = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "question",
    });

    useChatControllerStore.getState().cancel(handle.sessionId, handle.assistantNodeId);
    await expect(handle.completion).resolves.toMatchObject({ status: "cancelled" });

    const controller = new AbortController();

    request.onController?.(controller);
    request.onFinish("late answer", new Response());

    expect(controller.signal.aborted).toBe(true);
    expect(
      repository.getSession(session.id)!.conversation.nodes[handle.assistantNodeId],
    ).toMatchObject({
      content: "",
      streaming: false,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("single-message cancellation leaves another session running, then global stop cancels it", async () => {
    const graph = linearConversation([
      { id: "question", role: "user" },
      { id: "same-reply", role: "assistant" },
    ]);

    const firstSession = chatSession(graph, { id: "first" });
    const secondSession = chatSession(graph, { id: "second" });
    const first = createHarness(firstSession);
    const second = createHarness(secondSession);

    const a = await first.orchestrator.start({
      kind: "retry",
      sessionId: firstSession.id,
      sourceNodeId: "question",
    });

    const b = await second.orchestrator.start({
      kind: "retry",
      sessionId: secondSession.id,
      sourceNodeId: "question",
    });

    expect(a.assistantNodeId).toBe(b.assistantNodeId);
    expect(useChatControllerStore.getState().runs.size).toBe(2);

    useChatControllerStore.getState().cancel(a.sessionId, a.assistantNodeId);
    await expect(a.completion).resolves.toMatchObject({ status: "cancelled" });

    expect(second.provider.controllers[0].signal.aborted).toBe(false);

    second.provider.update(0, { content: "still answering", reasoning: "" });
    useChatControllerStore.getState().cancelAll();
    await expect(b.completion).resolves.toMatchObject({ status: "cancelled" });

    expect(second.provider.controllers[0].signal.aborted).toBe(true);
    expect(
      second.repository.getSession(secondSession.id)!.conversation.nodes[b.assistantNodeId],
    ).toMatchObject({
      content: "still answering",
      streaming: false,
    });
    expect(first.dispatch).not.toHaveBeenCalled();
    expect(second.dispatch).not.toHaveBeenCalled();
  });

  test("separates start from completion and records reasoning duration", async () => {
    const session = chatSession(undefined, {
      id: "reasoning",
      modelConfig: { model: "target-model" as ModelType },
      pluginIds: ["target-plugin"],
    });

    const { orchestrator, provider, repository, dispatch } = createHarness(session);

    const handle = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "question",
    });

    expect(provider.requests[0]).toMatchObject({
      config: { model: "target-model" },
      tools: { definitions: [{ function: { name: "target-tool" } }] },
    });
    expect(provider.requests[0]).not.toHaveProperty("pluginIds");
    expect(provider.requests[0].config).not.toHaveProperty("providerName");

    let completed = false;

    void handle.completion.then(() => {
      completed = true;
    });

    provider.update(0, {
      content: "",
      reasoning: "partial reasoning",
      reasoningDurationMs: 65_000,
    });

    expect(completed).toBe(false);

    provider.finish(0, "");

    await expect(handle.completion).resolves.toMatchObject({
      status: "completed",
      assistantNodeId: handle.assistantNodeId,
    });

    expect(
      repository.getSession(session.id)!.conversation.nodes[handle.assistantNodeId],
    ).toMatchObject({
      reasoning: "partial reasoning",
      reasoningDurationMs: 65_000,
      streaming: false,
    });
    expect(dispatch).toHaveBeenCalledOnce();
  });

  test("settles Provider errors without completion effects", async () => {
    const session = chatSession(undefined, { id: "failed" });
    const { orchestrator, provider, repository, dispatch } = createHarness(session);

    const handle = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "question",
    });

    provider.fail(0, new Error("provider failed"));

    await expect(handle.completion).resolves.toMatchObject({
      status: "failed",
      error: expect.objectContaining({ message: "provider failed" }),
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(repository.getSession(session.id)!.conversation.nodes[handle.userNodeId]).toMatchObject({
      isError: false,
      content: "question",
    });
    expect(
      repository.getSession(session.id)!.conversation.nodes[handle.assistantNodeId],
    ).toMatchObject({ streaming: false, isError: true });
  });

  test.each([401, 503])(
    "treats HTTP %i as a failed run even when the Provider calls onFinish",
    async (status) => {
      const session = chatSession();
      const { orchestrator, provider, repository, dispatch } = createHarness(session);

      const run = await orchestrator.start({
        kind: "input",
        sessionId: session.id,
        content: "question",
      });

      provider.finish(0, "provider HTTP error", status);

      await expect(run.completion).resolves.toMatchObject({
        status: "failed",
        error: expect.objectContaining({ message: "provider HTTP error" }),
      });

      const failed = repository.getSession(session.id)!;

      expect(failed.conversation.nodes[run.userNodeId]?.isError).toBe(false);
      expect(failed.conversation.nodes[run.assistantNodeId]).toMatchObject({
        isError: true,
        streaming: false,
      });
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  test("retries a failed run using the same valid input", async () => {
    const session = chatSession();
    const { orchestrator, provider, repository } = createHarness(session);

    const first = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "question",
    });

    provider.fail(0, new Error("provider failed"));
    await first.completion;

    const retry = await orchestrator.start({
      kind: "retry",
      sessionId: session.id,
      sourceNodeId: first.assistantNodeId,
    });

    expect(
      repository.getSession(session.id)!.conversation.nodes[retry.assistantNodeId].updatedAt,
    ).toEqual(expect.any(Number));
    expect(retry.userNodeId).toBe(first.userNodeId);
    expect(retry.assistantNodeId).toBe(first.assistantNodeId);
    expect(provider.requests[1].messages).toEqual([{ role: "user", content: "question" }]);

    provider.finish(1, "answer");

    await expect(retry.completion).resolves.toMatchObject({
      status: "completed",
      userNodeId: first.userNodeId,
      assistantNodeId: first.assistantNodeId,
    });

    expect(
      repository.getSession(session.id)!.conversation.nodes[first.assistantNodeId],
    ).toMatchObject({ content: "answer", isError: false, streaming: false });
    expect(repository.getSession(session.id)!.conversation.nodes[first.userNodeId]?.isError).toBe(
      false,
    );
  });

  test("retries a legacy failed input without a response and preserves its later chain", async () => {
    const session = chatSession(
      linearConversation([
        { id: "user", role: "user", content: "question", isError: true },
        { id: "later", role: "user", content: "later question" },
      ]),
    );

    const { orchestrator, provider, repository } = createHarness(session);

    const retry = await orchestrator.start({
      kind: "retry",
      sessionId: session.id,
      sourceNodeId: "user",
    });

    const retried = repository.getSession(session.id)!;

    expect(retry.userNodeId).toBe("user");
    expect(retried.conversation.nodes[retry.assistantNodeId].updatedAt).toBeUndefined();
    expect(retried.conversation.nodes["user"]?.isError).toBe(false);
    expect(retried.conversation.nodes["later"]?.parentId).toBe(retry.assistantNodeId);
    expect(provider.requests[0].messages).toEqual([{ role: "user", content: "question" }]);
  });

  test("resets reply data and its summaries while preserving all reply branches", async () => {
    const user = conversationNode({ id: "user", role: "user", content: "question" });

    const assistant = conversationNode({
      id: "assistant",
      role: "assistant",
      parentId: user.id,
      content: "old answer",
      reasoning: "old reasoning",
      reasoningDurationMs: 1200,
      tools: [{ id: "old-tool" }],
      audioUrl: "old-audio",
      isError: true,
      activeBranchRootId: "active",
    });

    assistant.nodeSummaries = {
      segment: generatedSummary([user, assistant]),
      checkpoint: generatedSummary([user, assistant]),
    };

    const later = conversationNode({ id: "later", role: "user", parentId: assistant.id });

    const active = conversationNode({
      id: "active",
      role: "user",
      parentId: assistant.id,
      outlineLevel: 2,
    });

    const inactive = conversationNode({
      id: "inactive",
      role: "user",
      parentId: assistant.id,
      outlineLevel: 2,
    });

    const session = chatSession({
      ...conversationState([user, assistant, later, active, inactive]),
      rootNodeId: user.id,
      activeCursorId: later.id,
    });

    const { orchestrator, repository, provider } = createHarness(session);

    const retry = await orchestrator.start({
      kind: "retry",
      sessionId: session.id,
      sourceNodeId: assistant.id,
    });

    const retried = repository.getSession(session.id)!;
    const reply = retried.conversation.nodes[assistant.id]!;

    expect(retry.assistantNodeId).toBe(assistant.id);
    expect(reply).toMatchObject({
      content: "",
      reasoning: "",
      tools: [],
      streaming: true,
      isError: false,
      createdAt: assistant.createdAt,
      updatedAt: expect.any(Number),
      activeBranchRootId: active.id,
      parentId: user.id,
    });
    expect(reply.reasoningDurationMs).toBeUndefined();
    expect(reply.audioUrl).toBeUndefined();
    expect(reply).not.toHaveProperty("isMcpResponse");
    expect(reply).not.toHaveProperty("nodeSummaries");
    expect([later, active, inactive].map((node) => retried.conversation.nodes[node.id])).toEqual([
      later,
      active,
      inactive,
    ]);
    expect(provider.requests[0].messages).toEqual([{ role: "user", content: "question" }]);
    expect(retried.conversation.activeCursorId).toBe(assistant.id);
  });

  test("cancels the previous run before reuse and ignores all of its late callbacks", async () => {
    const session = chatSession();
    const { orchestrator, provider, repository, dispatch } = createHarness(session);

    const first = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "question",
    });

    provider.update(0, { content: "old partial", reasoning: "" });

    const retry = await orchestrator.start({
      kind: "retry",
      sessionId: session.id,
      sourceNodeId: first.userNodeId,
    });

    expect(retry.assistantNodeId).toBe(first.assistantNodeId);
    expect(provider.controllers[0].signal.aborted).toBe(true);

    await expect(first.completion).resolves.toMatchObject({ status: "cancelled" });

    expect(
      useChatControllerStore
        .getState()
        .runs.has(chatRunKey(retry.sessionId, retry.assistantNodeId)),
    ).toBe(true);

    provider.update(1, { content: "new partial", reasoning: "new reasoning" });
    provider.requests[1].onBeforeTool?.({ id: "tool", content: "new tool" });
    provider.requests[1].onAfterTool?.({ id: "tool", content: "new tool result" });

    expect(
      repository.getSession(session.id)!.conversation.nodes[retry.assistantNodeId],
    ).toMatchObject({
      content: "new partial",
      reasoning: "new reasoning",
      tools: [{ id: "tool", content: "new tool result" }],
    });

    const snapshot = structuredClone(repository.getSession(session.id));

    provider.update(0, { content: "late old partial", reasoning: "late old reasoning" });
    provider.requests[0].onBeforeTool?.({ id: "late-tool" });
    provider.requests[0].onAfterTool?.({ id: "tool", content: "late old tool" });
    provider.finish(0, "late old answer");
    provider.fail(0, new Error("late old error"));
    await Promise.resolve();

    expect(repository.getSession(session.id)).toEqual(snapshot);
    expect(dispatch).not.toHaveBeenCalled();

    provider.finish(1, "new answer");
    await expect(retry.completion).resolves.toMatchObject({ status: "completed" });
    provider.update(0, { content: "late after completion", reasoning: "" });
    provider.update(1, { content: "late new partial", reasoning: "" });

    expect(
      repository.getSession(session.id)!.conversation.nodes[retry.assistantNodeId],
    ).toMatchObject({ content: "new answer", streaming: false, isError: false });
    expect(dispatch).toHaveBeenCalledOnce();
  });

  test("a new reply adopts selected and unselected branches even before an outdent", async () => {
    const root = conversationNode({ id: "root", role: "user", activeBranchRootId: "user" });

    const user = conversationNode({
      id: "user",
      role: "user",
      content: "question",
      parentId: root.id,
      outlineLevel: 2,
      activeBranchRootId: "active",
    });

    const active = conversationNode({
      id: "active",
      role: "user",
      parentId: user.id,
      outlineLevel: 3,
    });

    const inactive = conversationNode({
      id: "inactive",
      role: "user",
      parentId: user.id,
      outlineLevel: 3,
    });

    const later = conversationNode({ id: "later", role: "user", parentId: root.id });

    const session = chatSession({
      ...conversationState([root, user, active, inactive, later]),
      rootNodeId: root.id,
      activeCursorId: later.id,
    });

    const { orchestrator, provider, repository } = createHarness(session);

    const retry = await orchestrator.start({
      kind: "retry",
      sessionId: session.id,
      sourceNodeId: user.id,
    });

    const retried = repository.getSession(session.id)!;

    expect(retried.conversation.nodes[retry.assistantNodeId]).toMatchObject({
      parentId: user.id,
      outlineLevel: 2,
      activeBranchRootId: active.id,
    });
    expect(retried.conversation.nodes[user.id]?.activeBranchRootId).toBeUndefined();

    for (const branch of [active, inactive]) {
      expect(retried.conversation.nodes[branch.id]).toEqual({
        ...branch,
        parentId: retry.assistantNodeId,
      });
    }

    expect(retried.conversation.nodes[later.id]).toEqual(later);
    expect(provider.requests[0].messages.map((node) => node.content)).toEqual(["root", "question"]);
  });

  test("creates a selected deeper branch for one-shot outline input", async () => {
    const graph = linearConversation([{ id: "root", role: "user", content: "root" }]);

    const session = chatSession(graph, {
      id: "branch-input",
      pendingOutlineDelta: 1,
    });

    const { orchestrator, provider, repository } = createHarness(session);

    const handle = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "branch question",
    });

    const updated = repository.getSession(session.id)!;
    const root = updated.conversation.nodes["root"]!;
    const user = updated.conversation.nodes[handle.userNodeId]!;
    const assistant = updated.conversation.nodes[handle.assistantNodeId]!;

    expect(root.activeBranchRootId).toBe(user.id);
    expect(user).toMatchObject({ parentId: root.id, outlineLevel: 2 });
    expect(assistant).toMatchObject({ parentId: user.id, outlineLevel: 2 });
    expect(updated.conversation.activeCursorId).toBe(assistant.id);
    expect(updated.pendingOutlineDelta).toBeUndefined();
    expect(provider.requests[0].messages.map((message) => message.content)).toEqual([
      "root",
      "branch question",
    ]);
  });

  test("moves to the lower-level ancestor before one-shot outline input", async () => {
    const root = conversationNode({
      id: "root",
      role: "user",
      activeBranchRootId: "branch",
    });

    const branch = conversationNode({
      id: "branch",
      role: "assistant",
      parentId: root.id,
      outlineLevel: 2,
    });

    const session = chatSession(
      {
        ...conversationState([root, branch]),
        rootNodeId: root.id,
        activeCursorId: branch.id,
      },
      { id: "outdent-input", pendingOutlineDelta: -1 },
    );

    const { orchestrator, provider, repository } = createHarness(session);

    const handle = await orchestrator.start({
      kind: "input",
      sessionId: session.id,
      content: "main question",
    });

    const updated = repository.getSession(session.id)!;
    const user = updated.conversation.nodes[handle.userNodeId]!;
    const assistant = updated.conversation.nodes[handle.assistantNodeId]!;

    expect(user).toMatchObject({ parentId: root.id, outlineLevel: 1 });
    expect(assistant).toMatchObject({ parentId: user.id, outlineLevel: 1 });
    expect(updated.pendingOutlineDelta).toBeUndefined();
    expect(provider.requests[0].messages.map((message) => message.content)).toEqual([
      "root",
      "branch",
      "main question",
    ]);
  });

  test("keeps the previous answer when a retry exceeds the context budget", async () => {
    const graph = linearConversation([
      { id: "user", role: "user", content: "question" },
      { id: "assistant", role: "assistant", content: "old answer" },
    ]);
    const session = chatSession(graph, {
      modelConfig: { contextWindowTokens: 128, max_tokens: 128 },
    });
    const { orchestrator, provider, repository } = createHarness(session);

    await expect(
      orchestrator.start({ kind: "retry", sessionId: session.id, sourceNodeId: "user" }),
    ).rejects.toThrow("exceed the context window");

    expect(repository.getSession(session.id)!.conversation).toEqual(graph);
    expect(provider.requests).toHaveLength(0);
  });
});
