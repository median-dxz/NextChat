import { describe, expect, test, vi } from "vitest";

import { ServiceProvider } from "../app/constant";
import { createSummaryMaintenance } from "../app/store/summary-maintenance";
import type { ChatSession } from "../app/store/chat-types";
import { Conversation } from "../app/utils/conversation";
import { ChatSessionEditor } from "../app/store/chat-session-editor";
import { chatSession, generatedSummary, linearConversation } from "./fixtures/conversation";
import { createDeferredClientApi } from "./helpers/deferred-client-api";
import { createInMemorySessionStore } from "./helpers/session-repository";

function createHarness(session: ChatSession) {
  const repository = createInMemorySessionStore([session]);
  const provider = createDeferredClientApi();

  const maintenance = createSummaryMaintenance({
    getSession: repository.getSession,
    updateConversation: repository.updateConversation,
    createClient: () => provider.api,
    resolveDefaultModel: () => ["summary-model", ServiceProvider.OpenAI],
    summaryPrompt: "Summarize the conversation",
  });

  return { maintenance, provider, repository };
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
    const targetNodeId = session.conversation.activeCursorId!;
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
      () => Conversation(editor.state.conversation),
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

    expect(result.nodes[targetNodeId].nodeSummaries?.segment).toEqual(
      generatedSummary(Object.values(source.nodes), "generated result"),
    );
    expect(result.nodes[targetNodeId].content).toBe("changed after generating");
  });

  test("rejects background results after their raw source changes", async () => {
    const session = summarySession("changed-source");
    const { maintenance, provider, repository } = createHarness(session);

    const pending = maintenance.maintain({
      sessionId: session.id,
      targetNodeId: session.conversation.activeCursorId!,
      force: true,
      onlyKind: "segment",
    });

    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

    repository.updateNode(session.id, session.conversation.rootNodeId!, (node) => {
      node.content = "new source";
    });

    provider.finish(0, "obsolete result");
    await pending;

    expect(
      repository.getSession(session.id)!.conversation.nodes[session.conversation.activeCursorId!]
        ?.nodeSummaries,
    ).toBeUndefined();
  });

  test("coalesces one target and commits Segment before Checkpoint", async () => {
    const session = summarySession("coalesce");
    const targetNodeId = session.conversation.activeCursorId!;
    const { maintenance, provider, repository } = createHarness(session);

    const command = { sessionId: session.id, targetNodeId, force: true };
    const first = maintenance.maintain(command);
    const second = maintenance.maintain(command);

    expect(first).toBe(second);

    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

    expect(provider.requests[0]).not.toHaveProperty("pluginIds");
    expect(provider.requests[0]).not.toHaveProperty("tools");
    expect(provider.requests[0].config).not.toHaveProperty("providerName");

    provider.finish(0, "segment result");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    provider.finish(1, "checkpoint result");
    await first;

    const target = repository.getSession(session.id)!.conversation.nodes[targetNodeId]!;

    expect(target.nodeSummaries?.segment?.content).toBe("segment result");
    expect(target.nodeSummaries?.checkpoint?.content).toBe("checkpoint result");
  });

  test("does not overwrite a Segment edited during generation", async () => {
    const session = summarySession("segment-edit");
    const targetNodeId = session.conversation.activeCursorId!;
    const { maintenance, provider, repository } = createHarness(session);

    const pending = maintenance.maintain({
      sessionId: session.id,
      targetNodeId,
      force: true,
      onlyKind: "segment",
    });

    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

    repository.updateConversation(session.id, (conversation) => {
      const summary = conversation.summaries.node(targetNodeId);

      const manual = summary.confirm(
        "segment",
        generatedSummary([session.conversation.nodes[targetNodeId]], "manual segment"),
      );

      summary.update("segment", manual);
    });

    provider.finish(0, "late generated segment");
    await pending;

    const summaries = repository.getSession(session.id)!.conversation.nodes[targetNodeId]
      ?.nodeSummaries;

    expect(summaries?.segment).toMatchObject({
      content: "manual segment",
      provenance: "user-edited",
    });
    expect(summaries?.checkpoint).toBeUndefined();
    expect(provider.requests).toHaveLength(1);
  });

  test("serializes one Outline Chain and continues after failure", async () => {
    const session = summarySession("serial", 2);
    const firstTargetId = `${session.id}-assistant-0`;
    const secondTargetId = `${session.id}-assistant-1`;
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
      repository.getSession(session.id)!.conversation.nodes[secondTargetId]?.nodeSummaries?.segment
        ?.content,
    ).toBe("second segment");
  });
});
