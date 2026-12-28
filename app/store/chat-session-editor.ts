import { produce } from "immer";
import { Conversation } from "../utils/conversation";
import { createCoverageDigest, fingerprintSummary } from "../utils/conversation/node";
export class ExcludedNodeEditError extends Error {
  constructor() {
    super("Cannot modify a generating reply");
    this.name = "ExcludedNodeEditError";
  }
}

export type ChatSessionEditorCommand =
  | { type: "set-topic"; topic: string }
  | { type: "set-node-text"; nodeId: string; text: string }
  | { type: "set-node-role"; nodeId: string; role: Conversation.Role }
  | { type: "user-edit-summary"; nodeId: string; kind: Conversation.SummaryKind; content?: string }
  | {
      type: "update-summary";
      nodeId: string;
      kind: Conversation.SummaryKind;
      summary: Conversation.Summary;
    }
  | { type: "swap-nodes"; firstId: string; secondId: string }
  | { type: "insert-node"; previousId?: string }
  | { type: "remove-node"; nodeId: string }
  | { type: "shift-node-level"; nodeId: string; delta: -1 | 1 };

export interface ChatSessionEditor {
  readonly state: {
    readonly topic: string;
    readonly conversation: Conversation.State;
  };
  levelOptions(nodeId: string): number[];
  apply(command: ChatSessionEditorCommand): ChatSessionEditor;
  prepareCommit(latest: ChatSessionEditor["state"], editedAt?: number): ChatSessionEditor["state"];
}

type State = ChatSessionEditor["state"];

function text(content: Conversation.Content) {
  return typeof content === "string"
    ? content
    : (content.find((part) => part.type === "text")?.text ?? "");
}

function open(session: State): ChatSessionEditor {
  const base = { topic: session.topic, conversation: session.conversation };
  const excludedNodes = Object.values(base.conversation.nodes).filter((node) => node.streaming);

  function bind(draft: State): ChatSessionEditor {
    const graph = Conversation(draft.conversation);

    return {
      state: draft,

      levelOptions(nodeId) {
        const parent = graph.node(nodeId).parent?.value;

        if (!parent) {
          return [1];
        }

        return [parent.outlineLevel, parent.outlineLevel + 1];
      },

      apply(command) {
        if ("nodeId" in command && excludedNodes.some((node) => node.id === command.nodeId)) {
          throw new ExcludedNodeEditError();
        }

        if (command.type === "set-topic") {
          return bind({ ...draft, topic: command.topic });
        }

        const next = Conversation.mutate(draft.conversation, (conversation) => {
          switch (command.type) {
            case "insert-node":
              conversation.insertProjected(
                Conversation.createNode({ role: "user", content: "" }),
                command.previousId,
              );
              break;

            case "set-node-text":
              conversation.node(command.nodeId).update((node) => {
                node.content = Conversation.replaceText(node.content, command.text);
              });
              break;

            case "set-node-role":
              conversation.node(command.nodeId).update((node) => {
                node.role = command.role;
              });
              break;

            case "user-edit-summary": {
              const content = command.content ?? "";
              const original =
                base.conversation.nodes[command.nodeId]?.nodeSummaries?.[command.kind];

              if (content === (original?.content ?? "")) {
                conversation.summaries.node(command.nodeId).update(command.kind, original);
              } else {
                const node = graph.node(command.nodeId).value;
                const snapshot = node.nodeSummaries?.[command.kind];
                const sources = [node];

                if (!snapshot && command.kind === "checkpoint") {
                  let parent = graph.node(node.id).parent?.value;

                  while (parent && parent.outlineLevel === node.outlineLevel) {
                    sources.unshift(parent);
                    parent = graph.node(parent.id).parent?.value;
                  }
                }

                conversation.summaries.node(node.id).update(command.kind, {
                  content,
                  sourceNodeIds:
                    snapshot?.sourceNodeIds.slice() ?? sources.map((source) => source.id),
                  sourceDigest: snapshot?.sourceDigest ?? createCoverageDigest(sources),
                  provenance: "user-edited",
                });
              }

              break;
            }

            case "update-summary":
              conversation.summaries.node(command.nodeId).update(command.kind, command.summary);
              break;

            case "swap-nodes":
              conversation.swap(command.firstId, command.secondId);
              break;

            case "remove-node":
              conversation.node(command.nodeId).remove();
              break;

            case "shift-node-level":
              conversation.node(command.nodeId).shiftLevel(command.delta);
              break;
          }

          if (
            command.type === "insert-node" ||
            command.type === "swap-nodes" ||
            command.type === "remove-node" ||
            command.type === "shift-node-level"
          ) {
            // Only the excluded node's own connections are fixed for this editing window.
            if (
              !excludedNodes.every((node) => {
                const candidate = conversation.findNode(node.id)?.value;

                return (
                  candidate &&
                  candidate.parentId === node.parentId &&
                  candidate.outlineLevel === node.outlineLevel &&
                  candidate.activeBranchRootId === node.activeBranchRootId
                );
              })
            ) {
              throw new ExcludedNodeEditError();
            }
          }
        });

        return bind({ topic: draft.topic, conversation: next });
      },

      prepareCommit(latest, editedAt) {
        const merged = produce(latest.conversation, (tree) => {
          let structureChanged = false;

          if (base.conversation.rootNodeId !== draft.conversation.rootNodeId) {
            tree.rootNodeId = draft.conversation.rootNodeId;
          }

          if (base.conversation.activeCursorId !== draft.conversation.activeCursorId) {
            tree.activeCursorId = draft.conversation.activeCursorId;
          }

          for (const id of Object.keys(base.conversation.nodes)) {
            if (!draft.conversation.nodes[id]) {
              delete tree.nodes[id];
              structureChanged = true;
            }
          }

          for (const node of Object.values(draft.conversation.nodes)) {
            const original = base.conversation.nodes[node.id];

            if (!original) {
              if (Object.hasOwn(tree.nodes, node.id)) {
                throw new Error("Conversation already contains the inserted node");
              }

              structureChanged = true;

              tree.nodes[node.id] = {
                ...node,
                nodeSummaries: node.nodeSummaries && { ...node.nodeSummaries },
              };
              continue;
            }

            if (original.streaming || node === original) {
              continue;
            }

            const current = tree.nodes[node.id];

            if (!current) {
              throw new Error("Edited node was removed while editing");
            }

            for (const field of ["parentId", "activeBranchRootId"] as const) {
              if (node[field] !== original[field]) {
                current[field] = node[field];
                structureChanged = true;
              }
            }

            if (node.outlineLevel !== original.outlineLevel) {
              current.outlineLevel = node.outlineLevel;
              structureChanged = true;
            }

            const roleChanged = node.role !== original.role && node.role !== current.role;

            const textChanged =
              text(node.content) !== text(original.content) &&
              text(node.content) !== text(current.content);

            if (roleChanged) {
              current.role = node.role;
            }

            if (textChanged) {
              current.content = Conversation.replaceText(current.content, text(node.content));
            }

            if ((roleChanged || textChanged) && editedAt !== undefined) {
              current.updatedAt = editedAt;
            }
          }

          const conversation = Conversation.bind(tree);

          if (structureChanged && latest.conversation !== base.conversation) {
            conversation.validate();
          }

          for (const node of Object.values(draft.conversation.nodes)) {
            const original = base.conversation.nodes[node.id];

            if (original?.streaming || original === node) {
              continue;
            }

            const current = conversation.node(node.id).value;

            if (current.role !== "assistant") {
              if (current.nodeSummaries) {
                conversation.summaries.node(node.id).remove("segment");
                conversation.summaries.node(node.id).remove("checkpoint");
              }

              continue;
            }

            for (const kind of ["segment", "checkpoint"] as const) {
              const snapshot = node.nodeSummaries?.[kind];
              const originalSummary = original?.nodeSummaries?.[kind];

              if (
                snapshot === originalSummary ||
                (snapshot &&
                  originalSummary &&
                  fingerprintSummary(snapshot) === fingerprintSummary(originalSummary))
              ) {
                continue;
              }

              const summary = conversation.summaries.node(node.id);

              // User confirmation binds to the merged source; generated snapshots keep their source.
              const confirmed =
                snapshot?.provenance === "user-edited" ? summary.confirm(kind, snapshot) : snapshot;

              summary.update(kind, confirmed);
            }
          }
        });

        return {
          topic: draft.topic === base.topic ? latest.topic : draft.topic,
          conversation: merged,
        };
      },
    };
  }

  return bind(base);
}

export const ChatSessionEditor = { open };
