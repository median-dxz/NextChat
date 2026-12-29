import { describe, expect, test } from "vitest";

import { Conversation } from "../app/utils/conversation";
import {
  conversationNode,
  conversationState,
  generatedSummary,
  linearConversation,
} from "./fixtures/conversation";

const segmentOptions = {
  tokenTarget: 0,
  itemTarget: 16,
  inputBudget: 10_000,
};

const checkpointOptions = {
  tokenTarget: 100_000,
  itemTarget: 1,
  inputBudget: 10_000,
};

describe("conversation summary", () => {
  test("plans the next uncovered Segment across normal and sparse coverage", () => {
    const graph = linearConversation([
      { id: "a", role: "user", content: "question" },
      { id: "b", role: "assistant", content: "answer" },
      { id: "c", role: "user" },
      { id: "d", role: "assistant" },
      { id: "e", role: "user" },
      { id: "f", role: "assistant" },
    ]);

    const first = Conversation(graph).summaries.planner("b").segment(segmentOptions)!;

    const afterFirst = Conversation.mutate(graph, (t) =>
      t.summaries
        .node(first.target.nodeId)
        .update(first.target.kind, t.summaries.generated(first, "first")),
    );

    const summary = Conversation(afterFirst).summaries.node("d");
    const manual = summary.confirm("segment", generatedSummary([graph.nodes.d], "manual"));

    const withSparseSegment = Conversation.mutate(afterFirst, (t) =>
      t.summaries.node("d").update("segment", manual),
    );

    const next = Conversation(withSparseSegment).summaries.planner("f").segment(segmentOptions)!;

    expect(first.coverage.nodeIds).toEqual(["a", "b"]);
    expect(next.coverage.nodeIds).toEqual(["e", "f"]);
  });

  test("splits an oversized uncovered tail at the oldest fitting assistant", () => {
    const graph = linearConversation([
      { id: "a", role: "user", content: "xxxxxxxx" },
      { id: "b", role: "assistant", content: "xxxxxxxx" },
      { id: "c", role: "user", content: "xxxxxxxx" },
      { id: "d", role: "assistant", content: "xxxxxxxx" },
      { id: "e", role: "user", content: "xxxxxxxx" },
      { id: "f", role: "assistant", content: "xxxxxxxx" },
    ]);

    const first = Conversation(graph)
      .summaries.planner("f")
      .segment({ ...segmentOptions, tokenTarget: 100_000, itemTarget: 6, inputBudget: 4 })!;

    const afterFirst = Conversation.mutate(graph, (t) =>
      t.summaries
        .node(first.target.nodeId)
        .update(first.target.kind, t.summaries.generated(first, "first chunk")),
    );

    const second = Conversation(afterFirst)
      .summaries.planner("f")
      .segment({ ...segmentOptions, tokenTarget: 100_000, itemTarget: 4, inputBudget: 4 })!;

    expect(first.coverage.nodeIds).toEqual(["a", "b"]);
    expect(first.target.nodeId).toBe("b");
    expect(second.coverage.nodeIds).toEqual(["c", "d"]);
    expect(second.target.nodeId).toBe("d");
  });

  test("waits for an assistant and refuses an oversized complete source", () => {
    const graph = linearConversation([
      { id: "a", role: "user", content: "x".repeat(10_000) },
      { id: "b", role: "assistant" },
    ]);

    expect(Conversation(graph).summaries.planner("a").segment(segmentOptions)).toBeUndefined();
    expect(
      Conversation(graph)
        .summaries.planner("b")
        .segment({
          ...segmentOptions,
          inputBudget: 1,
        }),
    ).toBeUndefined();
  });

  test("refreshes generated stale segments and protects user edits", () => {
    const graph = linearConversation([
      {
        id: "a",
        role: "user",
        content: [
          { type: "text", text: "old" },
          { type: "image_url", image_url: { url: "data:image/png;base64,old" } },
        ],
      },
      { id: "b", role: "assistant" },
    ]);

    graph.nodes.b.nodeSummaries = {
      segment: generatedSummary(Conversation(graph).projectActive(), "generated"),
    };

    const edited = Conversation.mutate(graph, (t) =>
      t.node("a").update((node) => {
        node.content = [
          { type: "text", text: "edited" },
          { type: "image_url", image_url: { url: "data:image/png;base64,edited" } },
        ];
      }),
    );

    expect(
      Conversation(edited)
        .summaries.planner("b")
        .segment({
          ...segmentOptions,
          tokenTarget: 100_000,
        }),
    ).toEqual(expect.objectContaining({ target: expect.objectContaining({ nodeId: "b" }) }));

    const userEdited = structuredClone(edited);

    userEdited.nodes.b.nodeSummaries!.segment!.provenance = "user-edited";

    expect(
      Conversation(userEdited)
        .summaries.planner("b")
        .segment({
          ...segmentOptions,
          tokenTarget: 100_000,
        }),
    ).toBeUndefined();
  });

  test("discards a generated summary when its target leaves the active projection", () => {
    const root = conversationNode({
      id: "root",
      role: "user",
      activeBranchRootId: "branch-a",
    });

    const branchA = conversationNode({
      id: "branch-a",
      role: "assistant",
      parentId: root.id,
      outlineLevel: 2,
    });

    const branchB = conversationNode({
      id: "branch-b",
      role: "assistant",
      parentId: root.id,
      outlineLevel: 2,
    });

    const graph = conversationState([root, branchA, branchB], {
      activeCursorId: branchA.id,
    });

    const plan = Conversation(graph).summaries.planner(branchA.id).segment(segmentOptions)!;

    const switched = Conversation(
      Conversation.mutate(graph, (t) => t.node(root.id).setBranch(branchB.id)),
    );

    expect(switched.summaries.generated(plan, "late summary")).toBeUndefined();
    expect(switched.node(branchA.id).value.nodeSummaries).toBeUndefined();

    const removed = Conversation(Conversation.mutate(graph, (t) => t.node(branchA.id).remove()));

    expect(removed.summaries.generated(plan, "late summary")).toBeUndefined();
    expect(removed.findNode(branchA.id)).toBeUndefined();
  });

  test("keeps Coverage inside one Outline Chain and uses only fresh background", () => {
    const root = conversationNode({ id: "1A", role: "user" });

    const branchUser = conversationNode({
      id: "2A",
      role: "user",
      parentId: root.id,
      outlineLevel: 2,
    });

    const branchAssistant = conversationNode({
      id: "2B",
      role: "assistant",
      parentId: branchUser.id,
      outlineLevel: 2,
    });

    root.activeBranchRootId = branchUser.id;

    const rootAssistant = conversationNode({
      id: "1B",
      role: "assistant",
      parentId: root.id,
    });

    const graph = conversationState([root, branchUser, branchAssistant, rootAssistant], {
      activeCursorId: rootAssistant.id,
    });

    const deep = Conversation(graph).summaries.planner(branchAssistant.id).segment(segmentOptions)!;
    const shallow = Conversation(graph)
      .summaries.planner(rootAssistant.id)
      .segment(segmentOptions)!;

    expect(deep.coverage.nodeIds).toEqual(["2A", "2B"]);
    expect(deep.inputs.slice(0, -deep.coverage.nodeIds.length).map((item) => item.nodeId)).toEqual([
      "1A",
    ]);
    expect(shallow.coverage.nodeIds).toEqual(["1A", "1B"]);
    expect(shallow.inputs.slice(0, -shallow.coverage.nodeIds.length)).toEqual([]);
  });

  test("creates and extends checkpoints from fresh Segment inputs", () => {
    const graph = linearConversation([
      { id: "a", role: "user" },
      { id: "b", role: "assistant" },
      { id: "c", role: "user" },
      { id: "d", role: "assistant" },
      { id: "e", role: "user" },
      { id: "f", role: "assistant" },
    ]);

    for (const [start, end] of [
      [0, 1],
      [2, 3],
      [4, 5],
    ]) {
      graph.nodes[Conversation(graph).projectActive()[end].id].nodeSummaries = {
        segment: generatedSummary(
          Conversation(graph)
            .projectActive()
            .slice(start, end + 1),
          `segment ${end}`,
        ),
      };
    }

    const first = Conversation(graph)
      .summaries.planner("d")
      .checkpoint({
        ...checkpointOptions,
        itemTarget: 2,
      })!;

    graph.nodes.d.nodeSummaries!.checkpoint = generatedSummary(
      Conversation(graph).projectActive().slice(0, 4),
      "checkpoint d",
    );

    const extended = Conversation(graph).summaries.planner("f").checkpoint(checkpointOptions)!;

    expect(first.coverage.nodeIds).toEqual(["a", "b", "c", "d"]);
    expect(first.inputs.map((input) => input.kind)).toEqual(["segment", "segment"]);
    expect(extended.coverage.nodeIds).toEqual(
      Conversation(graph)
        .projectActive()
        .map((message) => message.id),
    );
    expect(extended.inputs.map((input) => input.kind)).toEqual(["checkpoint", "segment"]);
  });

  test.each([
    { itemTarget: 1, tokenTarget: 100_000 },
    { itemTarget: 100, tokenTarget: 0 },
  ])("triggers checkpoints on either merge threshold", (thresholds) => {
    const graph = linearConversation([
      { id: "a", role: "user" },
      { id: "b", role: "assistant" },
    ]);

    graph.nodes.b.nodeSummaries = {
      segment: generatedSummary(Conversation(graph).projectActive()),
    };

    expect(
      Conversation(graph)
        .summaries.planner("b")
        .checkpoint({
          ...thresholds,
          inputBudget: 10_000,
        }),
    ).toEqual(expect.objectContaining({ target: expect.objectContaining({ nodeId: "b" }) }));
  });

  test("builds Checkpoint inputs from the best available representations", () => {
    const graph = linearConversation([
      { id: "a", role: "user" },
      { id: "b", role: "assistant" },
      { id: "c", role: "user" },
      { id: "d", role: "assistant" },
    ]);

    graph.nodes.d.nodeSummaries = {
      segment: generatedSummary(Conversation(graph).projectActive().slice(2)),
    };

    const inputs = () =>
      Conversation(graph)
        .summaries.planner("d")
        .checkpoint(checkpointOptions)!
        .inputs.map((input) => `${input.kind}:${input.nodeId}`);

    graph.nodes.b.nodeSummaries = {
      segment: {
        ...generatedSummary(Conversation(graph).projectActive().slice(0, 2)),
        sourceDigest: "stale",
      },
    };

    expect(inputs()).toEqual(["raw:a", "raw:b", "segment:d"]);

    graph.nodes.b.nodeSummaries.segment = generatedSummary([graph.nodes.a, graph.nodes.d]);

    expect(inputs()).toEqual(["raw:a", "raw:b", "segment:d"]);

    graph.nodes.b.nodeSummaries.segment = generatedSummary(
      [graph.nodes.b],
      "segment b",
      "user-edited",
    );

    expect(inputs()).toEqual(["raw:a", "segment:b", "segment:d"]);
  });

  test("rejects a Checkpoint whose selected inputs exceed the budget", () => {
    const graph = linearConversation([
      { id: "a", role: "user" },
      { id: "b", role: "assistant" },
    ]);

    graph.nodes.b.nodeSummaries = {
      segment: generatedSummary(Conversation(graph).projectActive()),
    };

    expect(
      Conversation(graph)
        .summaries.planner("b")
        .checkpoint({
          ...checkpointOptions,
          inputBudget: 1,
        }),
    ).toBeUndefined();
  });

  test("refreshes generated checkpoints without automatically replacing user edits", () => {
    const graph = linearConversation([
      { id: "a", role: "user", content: "source" },
      { id: "b", role: "assistant" },
    ]);

    graph.nodes.b.nodeSummaries = {
      segment: generatedSummary(Conversation(graph).projectActive()),
      checkpoint: {
        ...generatedSummary(Conversation(graph).projectActive()),
        sourceDigest: "stale",
      },
    };

    const plan = (force = false) =>
      Conversation(graph)
        .summaries.planner("b")
        .checkpoint({
          ...checkpointOptions,
          itemTarget: 100,
          force,
        });

    expect(plan()).toEqual(
      expect.objectContaining({
        target: expect.objectContaining({
          expectation: { state: "present", snapshotDigest: expect.any(String) },
        }),
      }),
    );

    graph.nodes.b.nodeSummaries.checkpoint!.provenance = "user-edited";

    expect(plan()).toBeUndefined();
    expect(plan(true)).toEqual(
      expect.objectContaining({
        target: expect.objectContaining({
          expectation: { state: "present", snapshotDigest: expect.any(String) },
        }),
      }),
    );
  });
});
