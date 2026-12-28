import { describe, expect, test } from "vitest";

import { ChatSessionEditor } from "../app/store/chat-session-editor";
import { Conversation } from "../app/utils/conversation";
import { generatedSummary, linearConversation } from "./fixtures/conversation";

const image = { type: "image_url" as const, image_url: { url: "https://example.test/image.png" } };

function session() {
  return {
    conversation: linearConversation([
      { id: "u", role: "user", content: [{ type: "text", text: "question" }, image] },
      { id: "a", role: "assistant", content: "answer" },
      { id: "tail", role: "user", content: "tail" },
    ]),
    topic: "saved title",
  };
}

describe("session editor", () => {
  test("keeps all edits local and preserves images when committing text", () => {
    const saved = session();
    const before = structuredClone(saved);

    const edit = ChatSessionEditor.open(saved)
      .apply({ type: "set-topic", topic: "draft title" })
      .apply({ type: "set-node-text", nodeId: "u", text: "edited question" })
      .apply({ type: "set-node-role", nodeId: "tail", role: "assistant" })
      .apply({ type: "swap-nodes", firstId: "u", secondId: "a" })
      .apply({ type: "insert-node", previousId: "tail" });

    expect(saved).toEqual(before);

    const result = edit.prepareCommit(saved, 123);

    expect(edit.state.conversation.nodes.u.updatedAt).toBeUndefined();
    expect(result.conversation.nodes.u.updatedAt).toBe(123);
    expect(result.conversation.nodes.tail.updatedAt).toBe(123);
    expect(result.conversation.nodes.a.updatedAt).toBeUndefined();
    expect(result.topic).toBe("draft title");
    expect(result.conversation.nodes.u.content).toEqual([
      { type: "text", text: "edited question" },
      image,
    ]);
    expect(result.conversation.nodes.tail.role).toBe("assistant");
    expect(
      Conversation(result.conversation)
        .projectActive()
        .slice(0, 2)
        .map((node) => node.id),
    ).toEqual(["a", "u"]);
    expect(Object.keys(result.conversation.nodes)).toHaveLength(4);

    expect(saved).toEqual(before);
  });

  test("confirms a manual summary for a newly inserted node", () => {
    const saved = session();

    const inserted = ChatSessionEditor.open(saved).apply({
      type: "insert-node",
      previousId: "tail",
    });

    const nodeId = Conversation(inserted.state.conversation).projectActive().at(-1)!.id;

    const edit = inserted
      .apply({ type: "set-node-role", nodeId, role: "assistant" })
      .apply({ type: "set-node-text", nodeId, text: "new answer" })
      .apply({ type: "user-edit-summary", nodeId, kind: "segment", content: "manual" });

    const result = edit.prepareCommit(saved, 123);

    expect(result.conversation.nodes[nodeId].nodeSummaries?.segment?.content).toBe("manual");
  });

  test("preserves a new cursor and rejects incompatible insertions from concurrent snapshots", () => {
    const saved = session();
    const edit = ChatSessionEditor.open(saved);

    const latest = {
      topic: saved.topic,
      conversation: Conversation.mutate(saved.conversation, (tree) => {
        tree.insert(
          Conversation.createNode({ id: "remote", role: "assistant", content: "remote" }),
        );
      }),
    };

    const textOnly = edit.apply({ type: "set-node-text", nodeId: "a", text: "revision" });
    const result = textOnly.prepareCommit(latest, 123);

    expect(result.conversation.activeCursorId).toBe("remote");
    expect(result.conversation.nodes.remote).toBe(latest.conversation.nodes.remote);

    const conflicting = edit.apply({ type: "insert-node", previousId: "tail" });

    expect(() => conflicting.prepareCommit(latest, 123)).toThrow(/same-level/);
    expect(latest.conversation.nodes.remote.parentId).toBe("tail");
  });

  test("preserves automatic updates when draft fields are reverted", () => {
    const saved = session();

    saved.conversation.nodes.a.nodeSummaries = {
      segment: generatedSummary(
        [saved.conversation.nodes.u, saved.conversation.nodes.a],
        "original summary",
      ),
    };

    const automatic = generatedSummary(
      [saved.conversation.nodes.u, saved.conversation.nodes.a],
      "automatic summary",
    );

    const edit = ChatSessionEditor.open(saved)
      .apply({ type: "set-topic", topic: "draft" })
      .apply({ type: "set-topic", topic: saved.topic })
      .apply({ type: "user-edit-summary", nodeId: "a", kind: "segment", content: "draft summary" })
      .apply({
        type: "user-edit-summary",
        nodeId: "a",
        kind: "segment",
        content: "original summary",
      });

    const result = edit.prepareCommit({
      topic: "automatic title",
      conversation: Conversation.mutate(saved.conversation, (tree) =>
        tree.summaries.node("a").update("segment", automatic),
      ),
    });

    expect(result.topic).toBe("automatic title");
    expect(result.conversation.nodes.a.nodeSummaries?.segment).toEqual(automatic);
  });

  test("permits reordering earlier messages without changing the generating reply", () => {
    const saved = {
      conversation: linearConversation([
        { id: "u", role: "user", content: "first question" },
        { id: "a", role: "assistant", content: "first answer" },
        { id: "q", role: "user", content: "current question" },
        { id: "stream", role: "assistant", content: "partial", streaming: true },
      ]),
      topic: "saved title",
    };

    const edit = ChatSessionEditor.open(saved);
    const before = structuredClone(edit.state.conversation);

    const result = edit
      .apply({ type: "swap-nodes", firstId: "u", secondId: "a" })
      .prepareCommit(saved, 123);

    expect(
      Conversation(result.conversation)
        .projectActive()
        .map((node) => node.id),
    ).toEqual(["a", "u", "q", "stream"]);
    expect(result.conversation.nodes.stream).toEqual(saved.conversation.nodes.stream);
    expect(edit.state.conversation).toEqual(before);
  });

  test("preserves generated source snapshots when node text is edited after generation", () => {
    const saved = session();
    const snapshot = generatedSummary([saved.conversation.nodes.u, saved.conversation.nodes.a]);

    const edit = ChatSessionEditor.open(saved)
      .apply({ type: "update-summary", nodeId: "a", kind: "segment", summary: snapshot })
      .apply({ type: "set-node-text", nodeId: "a", text: "changed source" });

    const committed = edit.prepareCommit({
      topic: saved.topic,
      conversation: saved.conversation,
    }).conversation;

    expect(committed.nodes.a.nodeSummaries?.segment).toEqual(snapshot);
  });

  test("removes blank summaries on save, preserves other kinds and strips summaries after role change", () => {
    const saved = session();
    const snapshot = generatedSummary([saved.conversation.nodes.u, saved.conversation.nodes.a]);

    saved.conversation.nodes.a.nodeSummaries = { segment: snapshot, checkpoint: snapshot };

    const edit = ChatSessionEditor.open(saved).apply({
      type: "user-edit-summary",
      nodeId: "a",
      kind: "segment",
      content: " \n ",
    });

    const committed = edit.prepareCommit(saved, 123).conversation.nodes.a.nodeSummaries;

    expect(committed?.segment).toBeUndefined();
    expect(committed?.checkpoint).toEqual(snapshot);

    const afterRoleChange = ChatSessionEditor.open(saved)
      .apply({ type: "set-node-role", nodeId: "a", role: "user" })
      .prepareCommit(saved, 123).conversation.nodes.a.nodeSummaries;

    expect(afterRoleChange?.segment).toBeUndefined();
    expect(afterRoleChange?.checkpoint).toBeUndefined();
  });
});
