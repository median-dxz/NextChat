import { describe, expect, test, vi } from "vitest";

import { ServiceProvider } from "../app/constant";
import {
  createSummaryMaintenance,
  type SummaryMaintenanceSession,
} from "../app/store/summary-maintenance";
import { Conversation } from "../app/utils/conversation";
import { ChatSessionEditor } from "../app/store/chat-session-editor";
import { chatSession, generatedSummary, linearConversation } from "./fixtures/conversation";
import { createDeferredClientApi } from "./helpers/deferred-client-api";
import { createInMemorySessionStore } from "./helpers/session-repository";

function createHarness(session: SummaryMaintenanceSession) {
  const repository = createInMemorySessionStore([session]);
  const provider = createDeferredClientApi();
  const getClientApi = vi.fn(() => provider.api);
  const maintenance = createSummaryMaintenance({
    getSession: repository.getSession,
    updateConversation: repository.updateConversation,
    getClientApi,
    resolveDefaultModel: () => ["summary-model", "openai", ServiceProvider.OpenAI],
    summaryPrompt: "Summarize the conversation",
  });
  return { maintenance, provider, repository, getClientApi };
}

function summarySession(id: string, pairs = 1) {
  const messages = Array.from({ length: pairs }, (_, index) => [
    {
      id: `${id}-user-${index}`,
      role: "user" as const,
      content: `question ${index}`,
    },
    {
      id: `${id}-assistant-${index}`,
      role: "assistant" as const,
      content: `answer ${index}`,
    },
  ]).flat();
  return chatSession(linearConversation(messages), {
    id,
    pluginIds: [`${id}-plugin`],
    modelConfig: {
      segmentTargetSourceTokens: 0,
      checkpointTargetSegments: 1,
    },
  });
}

describe("summary maintenance", () => {
  test("delivers a complete draft snapshot bound to the request source", async () => {
    const session = summarySession("draft-source");
    const targetNodeId = session.messages.at(-1)!.id;
    const { maintenance, provider } = createHarness(session);
    let editor = ChatSessionEditor.open({ ...session, topic: "draft" }).apply({
      type: "set-node-text",
      nodeId: targetNodeId,
      text: "draft answer",
    });
    const source = editor.state.conversation;

    const pending = maintenance.generate(
      session,
      { targetNodeId, force: true, onlyKind: "segment" },
      () => editor.state.conversation,
      (nodeId, kind, summary) => {
        editor = editor.apply({ type: "update-summary", nodeId, kind, summary });
      },
    );
    expect(provider.requests[0].messages[1].content).toBe("draft answer");
    provider.finish(0, "generated result");
    await pending;
    editor = editor.apply({
      type: "set-node-text",
      nodeId: targetNodeId,
      text: "changed after generating",
    });

    const result = editor.prepareCommit({ topic: "draft", conversation: source }).conversation;

    expect(result.node(targetNodeId).value.nodeSummaries?.segment).toEqual(
      generatedSummary(source.state.messages, "generated result"),
    );
    expect(result.node(targetNodeId).value.content).toBe("changed after generating");
  });

  test("rejects background results after their raw source changes", async () => {
    const session = summarySession("changed-source");
    const { maintenance, provider, repository } = createHarness(session);

    const pending = maintenance.maintain({
      sessionId: session.id,
      targetNodeId: session.messages.at(-1)!.id,
      force: true,
      onlyKind: "segment",
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

    repository.mutateSession(session.id, (draft) => {
      draft.messages = Conversation(draft).updateNodeData(draft.messages[0].id, (node) => {
        node.content = "new source";
      }).state.messages;
    });

    provider.finish(0, "obsolete result");
    await pending;

    expect(repository.getSession(session.id)!.messages.at(-1)?.nodeSummaries).toBeUndefined();
  });

  test("coalesces one target and commits Segment before Checkpoint", async () => {
    const session = summarySession("coalesce");
    Object.assign(session.mask.modelConfig, {
      model: "shared-model",
      providerId: "custom:main",
      providerName: "Main Provider",
      compressModel: "shared-model",
      compressProviderId: "custom:summary",
      compressProviderName: "Azure",
    });
    const targetNodeId = session.messages.at(-1)!.id;
    const { maintenance, provider, repository, getClientApi } = createHarness(session);

    const command = { sessionId: session.id, targetNodeId, force: true };
    const first = maintenance.maintain(command);
    const second = maintenance.maintain(command);
    expect(first).toBe(second);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect(provider.requests[0]).not.toHaveProperty("pluginIds");
    expect(provider.requests[0]).not.toHaveProperty("tools");
    expect(provider.requests[0].config).toMatchObject({
      model: "shared-model",
      providerId: "custom:summary",
      providerName: "Azure",
    });
    provider.finish(0, "segment result");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    expect(provider.requests[1].config).toMatchObject({
      model: "shared-model",
      providerId: "custom:summary",
      providerName: "Azure",
    });
    provider.finish(1, "checkpoint result");
    await first;

    const target = repository
      .getSession(session.id)!
      .messages.find((message) => message.id === targetNodeId)!;
    expect(target.nodeSummaries?.segment?.content).toBe("segment result");
    expect(target.nodeSummaries?.checkpoint?.content).toBe("checkpoint result");
    expect(getClientApi.mock.calls).toEqual([
      [{ id: "custom:summary", name: "Azure" }],
      [{ id: "custom:summary", name: "Azure" }],
    ]);
  });

  test("does not overwrite a Segment edited during generation", async () => {
    const session = summarySession("segment-edit");
    const targetNodeId = session.messages.at(-1)!.id;
    const { maintenance, provider, repository } = createHarness(session);

    const pending = maintenance.maintain({
      sessionId: session.id,
      targetNodeId,
      force: true,
      onlyKind: "segment",
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    repository.mutateSession(session.id, (draft) => {
      const conversation = Conversation(draft);
      const summary = conversation.summaries.node(targetNodeId);
      const manual = summary.confirm(
        "segment",
        generatedSummary([conversation.node(targetNodeId).value], "manual segment"),
      );

      draft.messages = summary.update("segment", manual).state.messages;
    });
    provider.finish(0, "late generated segment");
    await pending;

    const summaries = repository
      .getSession(session.id)!
      .messages.find((message) => message.id === targetNodeId)?.nodeSummaries;
    expect(summaries?.segment).toMatchObject({
      content: "manual segment",
      provenance: "user-edited",
    });
    expect(summaries?.checkpoint).toBeUndefined();
    expect(provider.requests).toHaveLength(1);
  });

  test("serializes one Outline Chain and continues after failure", async () => {
    const session = summarySession("serial", 2);
    const firstTargetId = session.messages[1].id;
    const secondTargetId = session.messages[3].id;
    const { maintenance, provider, repository } = createHarness(session);

    const first = maintenance.maintain({
      sessionId: session.id,
      targetNodeId: firstTargetId,
      onlyKind: "segment",
    });
    const firstResult = first.catch((error) => error);
    const second = maintenance.maintain({
      sessionId: session.id,
      targetNodeId: secondTargetId,
      onlyKind: "segment",
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    provider.fail(0, new Error("provider failed"));
    await expect(firstResult).resolves.toMatchObject({
      message: "provider failed",
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    provider.finish(1, "second segment");
    await second;

    expect(
      repository.getSession(session.id)!.messages.find((message) => message.id === secondTargetId)
        ?.nodeSummaries?.segment?.content,
    ).toBe("second segment");
  });
});
