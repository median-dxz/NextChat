import { describe, expect, test } from "vitest";
import { Conversation } from "../app/utils/conversation";
import { createCoverageDigest } from "../app/utils/conversation/node";

function dictionary(nodes: Conversation.Node[]) {
  return Object.fromEntries(nodes.map((node) => [node.id, node]));
}

function node(id: string, outlineLevel: number, parentId?: string): Conversation.Node {
  return Conversation.createNode({
    id,
    createdAt: 0,
    role: "user",
    content: id,
    outlineLevel,
    parentId,
  });
}

describe("conversation graph storage", () => {
  test.each([
    { streaming: true, content: "", reasoning: "", error: true },
    { streaming: true, content: "", reasoning: "partial", error: false },
    { streaming: true, content: "partial", reasoning: "", error: false },
    { streaming: false, content: "", reasoning: "", error: false },
  ])(
    "records an error only for an empty interrupted reply %o",
    ({ streaming, content, reasoning, error }) => {
      const reply = Conversation.createNode({
        role: "assistant",
        createdAt: 1,
        streaming,
        content,
        reasoning,
      });

      const row = Conversation.persistNode(reply);

      const expected = { streaming: false, content, reasoning, isError: error };

      expect(Conversation.restoreNode(row)).toMatchObject(expected);
      expect(Conversation.deserializeNode(Conversation.serializeNode(reply))).toMatchObject(
        expected,
      );
    },
  );

  test("reads edited parents in the draft while preserving the previous snapshot", () => {
    const original = {
      nodes: dictionary([node("child", 1, "root"), node("root", 1)]),
      rootNodeId: "root",
      activeCursorId: "child",
    };

    const before = Conversation(original);

    const next = Conversation.mutate(original, (tree) => {
      const child = tree.node("child");

      tree.node("root").update((parent) => {
        parent.content = "edited";
      });

      expect(child.parent?.value.content).toBe("edited");
    });

    expect(next.nodes.child).toBe(original.nodes.child);
    expect(before.node("child").parent?.value.content).toBe("root");
    expect(Conversation(next).node("child").parent?.value.content).toBe("edited");
    expect(
      Conversation(next)
        .projectActive()
        .map((n) => n.content),
    ).toEqual(["edited", "child"]);
  });

  test("preserves identity and creation time when replacing a reply", () => {
    const initial = Conversation.createNode({
      id: "bot",
      role: "assistant",
      createdAt: 5,
      content: "text",
      reasoning: "old",
      tools: [{ id: "tool" }],
      nodeSummaries: {
        segment: {
          content: "old",
          sourceNodeIds: ["bot"],
          sourceDigest: "stale",
          provenance: "generated",
        },
      },
    });

    const graph = { nodes: { bot: initial }, rootNodeId: "bot", activeCursorId: "bot" };

    const retry = Conversation.mutate(graph, (t) =>
      t.node("bot").replace({ role: "assistant", content: "", streaming: true }, 12),
    );

    expect(retry.nodes.bot).toMatchObject({
      id: "bot",
      createdAt: 5,
      updatedAt: 12,
      reasoning: "",
      tools: [],
      streaming: true,
    });
    expect(retry.nodes.bot.nodeSummaries).toBeUndefined();
  });

  test("accepts one same-level continuation plus multiple deeper branches", () => {
    const nodes = [
      { ...node("2A", 1), activeBranchRootId: "3A" },
      node("2B", 1, "2A"),
      node("3A", 2, "2A"),
      node("3X", 2, "2A"),
      node("3B", 2, "3A"),
    ];

    const conversation = Conversation({
      nodes: dictionary(nodes),
      rootNodeId: "2A",
      activeCursorId: "2B",
    });

    conversation.validate();

    expect(conversation.node("2A").sameLevelSuccessor?.value.id).toBe("2B");
    expect(conversation.node("2A").branches.map((item) => item.value.id)).toEqual(["3A", "3X"]);
  });

  test("changes a node level by shifting its whole subtree", () => {
    const messages = [
      { ...node("1A", 1), activeBranchRootId: "2A" },
      node("1B", 1, "1A"),
      { ...node("2A", 2, "1A"), activeBranchRootId: "3A" },
      node("3A", 3, "2A"),
    ];

    const changed = Conversation.mutate(
      {
        nodes: dictionary(messages),
        rootNodeId: "1A",
        activeCursorId: "3A",
      },
      (t) => t.node("2A").shiftLevel(-1),
    );

    expect(Object.values(changed.nodes).map((item) => [item.id, item.outlineLevel])).toEqual([
      ["1A", 1],
      ["1B", 1],
      ["2A", 1],
      ["3A", 2],
    ]);
    expect(Conversation(changed).node("1B").parent?.value.id).toBe("2A");
    expect(Conversation(changed).node("1A").value.activeBranchRootId).toBeUndefined();
    expect(() => Conversation.mutate(changed, (t) => t.node("1A").shiftLevel(1))).toThrow(
      "root node",
    );
  });

  test("moves a cursor hidden by indenting a new selected branch to that branch tail", () => {
    const messages = [
      { ...node("root", 1), activeBranchRootId: "old" },
      node("later", 1, "root"),
      node("later-tail", 1, "later"),
      node("old", 2, "root"),
    ];

    const changed = Conversation.mutate(
      {
        nodes: dictionary(messages),
        rootNodeId: "root",
        activeCursorId: "old",
      },
      (t) => t.node("later").shiftLevel(1),
    );

    expect(Conversation(changed).node("root").value.activeBranchRootId).toBe("later");
    expect(changed.activeCursorId).toBe("later-tail");
  });

  test("projects the active deeper branch before the same-level continuation", () => {
    const nodes = [
      { ...node("1", 1), activeBranchRootId: "2A" },
      { ...node("2A", 2, "1"), activeBranchRootId: "3A" },
      node("2B", 2, "2A"),
      node("3A", 3, "2A"),
      node("3B", 3, "3A"),
      node("3C", 3, "3B"),
    ];

    const graph = {
      nodes: dictionary(nodes),
      rootNodeId: "1",
      activeCursorId: "2B",
    };

    expect(
      Conversation(graph)
        .projectActive()
        .map((item) => item.id),
    ).toEqual(["1", "2A", "3A", "3B", "3C", "2B"]);
    expect(
      Conversation(graph)
        .projectToCursor()
        .map((item) => item.id),
    ).toEqual(["1", "2A", "3A", "3B", "3C", "2B"]);

    graph.activeCursorId = "3B";

    expect(
      Conversation(graph)
        .projectToCursor()
        .map((item) => item.id),
    ).toEqual(["1", "2A", "3A", "3B"]);
  });

  test("rejects missing and inactive cursors in a non-empty graph", () => {
    const nodes = [
      { ...node("root", 1), activeBranchRootId: "active" },
      node("active", 2, "root"),
      node("inactive", 2, "root"),
    ];

    expect(() =>
      Conversation({
        nodes: dictionary(nodes),
        rootNodeId: "root",
        activeCursorId: "inactive",
      }).validate(),
    ).toThrow("active projection");
    expect(() =>
      Conversation({
        nodes: dictionary(nodes),
        rootNodeId: "root",
        activeCursorId: undefined,
      }).validate(),
    ).toThrow("cursor must reference");
    expect(() =>
      Conversation({
        nodes: dictionary([node("root", 2)]),
        rootNodeId: "root",
        activeCursorId: "root",
      }).validate(),
    ).toThrow("outline level 1");
  });

  test("rejects multiple same-level continuations and invalid active branches", () => {
    expect(() =>
      Conversation({
        nodes: dictionary([node("a", 1), node("b", 1, "a"), node("c", 1, "a")]),
        rootNodeId: "a",
        activeCursorId: "c",
      }).validate(),
    ).toThrow("Multiple same-level children");

    expect(() =>
      Conversation({
        nodes: dictionary([{ ...node("a", 1), activeBranchRootId: "b" }, node("b", 1, "a")]),
        rootNodeId: "a",
        activeCursorId: "b",
      }).validate(),
    ).toThrow("Invalid active branch");
  });

  test("aborting an insertion leaves nested input data untouched", () => {
    const input = node("b", 1);

    expect(() =>
      Conversation.mutate({ nodes: {} }, (tree) => {
        tree.insert(input);

        tree.node("b").update((draft) => {
          draft.tools.push({ id: "tool" });
        });

        throw new Error("abort");
      }),
    ).toThrow("abort");

    expect(input.tools).toEqual([]);
  });

  test.each(["fresh", "stale"])(
    "remaps references and keeps a %s summary when forking",
    (status) => {
      let nextId = 0;

      const nodes: Conversation.Node[] = [
        { ...node("a", 1), activeBranchRootId: "branch" },
        {
          ...node("branch", 2, "a"),
          role: "assistant",
          streaming: true,
          content: "partial",
          nodeSummaries: {
            segment: {
              content: "summary",
              sourceNodeIds: ["a", "branch"],
              sourceDigest: "digest",
              provenance: "generated",
            },
          },
        },
      ];

      const segment = nodes[1].nodeSummaries!.segment!;

      segment.sourceDigest = createCoverageDigest(nodes);

      if (status === "stale") {
        nodes[0].content = "edited";
      }

      const graph = Conversation({
        nodes: dictionary(nodes),
        rootNodeId: "a",
        activeCursorId: "branch",
      }).clone(() => `new-${nextId++}`);

      const remapped = Conversation(graph).projectActive();

      expect(remapped[1]).toMatchObject({ content: "partial", streaming: false });
      expect(nodes[1].streaming).toBe(true);

      expect(graph.rootNodeId).toBe("new-0");
      expect(graph.activeCursorId).toBe("new-1");
      expect(remapped[0].activeBranchRootId).toBe("new-1");
      expect(remapped[1].parentId).toBe("new-0");
      expect(remapped[1].nodeSummaries?.segment?.sourceNodeIds).toEqual(["new-0", "new-1"]);

      const digest = remapped[1].nodeSummaries!.segment!.sourceDigest;

      expect(digest === createCoverageDigest(remapped)).toBe(status === "fresh");
    },
  );

  test("drops a cloned summary after one of its sources was deleted", () => {
    const source = node("source", 1);

    const owner = {
      ...node("owner", 1, source.id),
      nodeSummaries: {
        segment: {
          content: "summary",
          sourceNodeIds: [source.id, "owner"],
          sourceDigest: "digest",
          provenance: "generated" as const,
        },
      },
    };

    const afterDeletion = Conversation(
      Conversation.mutate(
        {
          nodes: dictionary([source, owner]),
          rootNodeId: source.id,
          activeCursorId: owner.id,
        },
        (t) => t.node(source.id).remove(),
      ),
    );

    expect(afterDeletion.node(owner.id).value.nodeSummaries?.segment).toBeDefined();

    const conversation = afterDeletion.clone(() => "cloned-owner");

    expect(conversation.nodes["cloned-owner"].nodeSummaries?.segment).toBeUndefined();
  });

  test("inserts a same-level node into the continuation chain", () => {
    const graph = {
      nodes: dictionary([node("a", 1), node("b", 1, "a")]),
      rootNodeId: "a",
      activeCursorId: "a",
    };

    const inserted = Conversation.mutate(graph, (t) => t.insert(node("x", 99)));

    expect(
      Conversation(inserted)
        .projectActive()
        .map((item) => item.id),
    ).toEqual(["a", "x", "b"]);
    expect(inserted.nodes.x).toMatchObject({
      parentId: "a",
      outlineLevel: 1,
    });
    expect(inserted.nodes.b?.parentId).toBe("x");
    expect(inserted.activeCursorId).toBe("x");
  });

  test("reparents a deeper projected neighbor when inserting before it", () => {
    const graph = {
      nodes: dictionary([
        { ...node("a", 1), activeBranchRootId: "branch" },
        node("branch", 2, "a"),
      ]),
      rootNodeId: "a",
      activeCursorId: "branch",
    };

    const inserted = Conversation.mutate(graph, (t) => t.insertProjected(node("x", 99), "a"));

    expect(
      Conversation(inserted)
        .projectActive()
        .map((item) => item.id),
    ).toEqual(["a", "x", "branch"]);
    expect(inserted.nodes.x).toMatchObject({
      parentId: "a",
      outlineLevel: 1,
      activeBranchRootId: "branch",
    });
    expect(inserted.nodes.branch?.parentId).toBe("x");
  });

  test("swaps only nodes in the same outline chain and carries branches", () => {
    const graph = {
      nodes: dictionary([
        { ...node("a", 1), activeBranchRootId: "b" },
        node("d", 1, "a"),
        { ...node("e", 1, "d"), activeBranchRootId: "f" },
        node("h", 1, "e"),
        node("b", 2, "a"),
        node("c", 2, "b"),
        node("f", 2, "e"),
        node("g", 2, "f"),
      ]),
      rootNodeId: "a",
      activeCursorId: "h",
    };

    const swapped = Conversation.mutate(graph, (t) => t.swap("a", "e"));

    expect(
      Conversation(swapped)
        .projectActive()
        .map((item) => item.id),
    ).toEqual(["e", "f", "g", "d", "a", "b", "c", "h"]);
    expect(swapped.nodes.b?.parentId).toBe("a");
    expect(() => Conversation.mutate(graph, (t) => t.swap("b", "f"))).toThrow("same outline chain");
  });

  test("deletes a same-level node but cascades its deeper branches", () => {
    const graph = {
      nodes: dictionary([
        { ...node("a", 1), activeBranchRootId: "branch" },
        node("b", 1, "a"),
        node("branch", 2, "a"),
        node("deep", 2, "branch"),
      ]),
      rootNodeId: "a",
      activeCursorId: "b",
    };

    const deleted = Conversation.mutate(graph, (t) => t.node("a").remove());

    expect(Object.keys(deleted.nodes).sort()).toEqual(["b"]);
    expect(deleted.nodes.b.parentId).toBeUndefined();
    expect(deleted.rootNodeId).toBe("b");
    expect(deleted.activeCursorId).toBe("b");
  });

  test("deleting a selected branch head promotes its same-level successor", () => {
    const graph = {
      nodes: dictionary([
        { ...node("root", 1), activeBranchRootId: "branch" },
        node("after", 1, "root"),
        node("branch", 2, "root"),
        node("deep", 2, "branch"),
      ]),
      rootNodeId: "root",
      activeCursorId: "deep",
    };

    const deleted = Conversation.mutate(graph, (t) => t.node("branch").remove());

    expect(Object.keys(deleted.nodes).sort()).toEqual(["after", "deep", "root"]);
    expect(deleted.nodes.deep).toMatchObject({
      parentId: "root",
      outlineLevel: 2,
    });
    expect(deleted.nodes.root.activeBranchRootId).toBe("deep");
    expect(deleted.activeCursorId).toBe("deep");
  });

  test("deleting a node returns a cursor from its removed child branch to the node parent", () => {
    const graph = {
      nodes: dictionary([
        { ...node("root", 1), activeBranchRootId: "branch" },
        { ...node("branch", 2, "root"), activeBranchRootId: "nested" },
        node("nested", 3, "branch"),
      ]),
      rootNodeId: "root",
      activeCursorId: "nested",
    };

    const deleted = Conversation.mutate(graph, (t) => t.node("branch").remove());

    expect(Object.keys(deleted.nodes).sort()).toEqual(["root"]);
    expect(Conversation(deleted).node("root").value.activeBranchRootId).toBeUndefined();
    expect(deleted.activeCursorId).toBe("root");
  });

  test("branch selection preserves a main-chain cursor and moves an old branch cursor to the new branch tail", () => {
    const messages = [
      { ...node("root", 1), activeBranchRootId: "old" },
      node("after", 1, "root"),
      node("old", 2, "root"),
      node("next", 2, "root"),
      { ...node("next-tail", 2, "next"), activeBranchRootId: "nested" },
      node("nested", 3, "next-tail"),
    ];

    expect(
      Conversation.mutate(
        {
          nodes: dictionary(messages),
          rootNodeId: "root",
          activeCursorId: "after",
        },
        (t) => t.node("root").setBranch("next"),
      ).activeCursorId,
    ).toBe("after");
    expect(
      Conversation.mutate(
        {
          nodes: dictionary(messages),
          rootNodeId: "root",
          activeCursorId: "old",
        },
        (t) => t.node("root").setBranch("next"),
      ).activeCursorId,
    ).toBe("next-tail");
  });

  test("deactivating a branch preserves a main-chain cursor and returns a hidden cursor to the parent", () => {
    const messages = [
      { ...node("root", 1), activeBranchRootId: "branch" },
      node("after", 1, "root"),
      node("branch", 2, "root"),
    ];

    expect(
      Conversation.mutate(
        {
          nodes: dictionary(messages),
          rootNodeId: "root",
          activeCursorId: "after",
        },
        (t) => t.node("root").setBranch(undefined),
      ).activeCursorId,
    ).toBe("after");
    expect(
      Conversation.mutate(
        {
          nodes: dictionary(messages),
          rootNodeId: "root",
          activeCursorId: "branch",
        },
        (t) => t.node("root").setBranch(undefined),
      ).activeCursorId,
    ).toBe("root");
  });
});
