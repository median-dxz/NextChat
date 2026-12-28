import type { Queries } from "./graph";
import { Analysis } from "./analysis";
import { type MessageInput, type Summary, type SummaryKind } from "./node";
import type { ConversationPlanningApi } from "./summary-planning";

export interface GenerationInput<K extends "raw" | SummaryKind> {
  kind: K;
  nodeId: string;
  message: MessageInput;
  tokens: number;
  snapshotDigest: string;
}

export type TargetExpectation = { state: "absent" } | { state: "present"; snapshotDigest: string };

export interface SummaryMaintenancePlan<
  K extends SummaryKind = SummaryKind,
  I extends "raw" | SummaryKind = "raw" | SummaryKind,
> {
  target: { kind: K; nodeId: string; expectation: TargetExpectation };
  // Coverage describes raw freshness; inputs may also contain background or previously summarized text.
  coverage: { nodeIds: string[]; sourceDigest: string };
  inputs: GenerationInput<I>[];
}

export type SegmentMaintenancePlan = SummaryMaintenancePlan<"segment", "raw" | "segment">;

export type CheckpointMaintenancePlan = SummaryMaintenancePlan<
  "checkpoint",
  "raw" | "segment" | "checkpoint"
>;

export interface SummaryReader {
  confirm(kind: SummaryKind, summary: Summary): Summary | undefined;
}

export interface SummaryEditor extends SummaryReader {
  remove(kind: SummaryKind): void;
  update(kind: SummaryKind, summary: Summary | undefined): void;
}

export interface SummaryQueries {
  node(id: string): SummaryReader;
  findNode(id: string): SummaryReader | undefined;
  planner(id: string): ConversationPlanningApi;
  generated(plan: SummaryMaintenancePlan, content: string): Summary | undefined;
}

export function ConversationSummary(
  queries: Queries,
  planner: (nodeId: string) => ConversationPlanningApi,
) {
  const nodes = queries.state.nodes;

  const bindNode = (id: string): SummaryEditor => {
    return {
      update(kind, summary) {
        if (!summary) {
          return this.remove(kind);
        }

        const node = nodes[id];

        if (node.role !== "assistant") {
          throw new Error("Only assistant nodes can own summaries");
        }

        node.nodeSummaries ??= {};
        node.nodeSummaries[kind] = summary;
      },

      confirm(kind, summary) {
        const node = nodes[id];
        const analysis = new Analysis(queries.projectTo(id), queries.draft);

        const chains = analysis.chains,
          summaryIndex = analysis.summaries;

        if (!summary.content.trim()) {
          return;
        }

        if (node.role !== "assistant") {
          throw new Error("Only assistant nodes can own summaries");
        }

        const chain = chains.find((candidate) =>
          candidate.nodes.some((candidateNode) => candidateNode.id === node.id),
        );

        if (!chain) {
          throw new Error(`Missing outline chain for ${node.id}`);
        }

        const sourceNodeIds = summary.sourceNodeIds;
        const sourceStart = chain.nodes.findIndex((source) => source.id === sourceNodeIds[0]);

        if (sourceStart < 0) {
          throw new Error(`Invalid ${kind} summary coverage for ${node.id}`);
        }

        const candidate: Summary = {
          ...summary,
          sourceDigest: chain.digest.range(sourceStart, sourceStart + sourceNodeIds.length),
          provenance: "user-edited",
        };

        if (!summaryIndex.evaluate(node, kind, candidate).eligible) {
          throw new Error(`Invalid ${kind} summary coverage for ${node.id}`);
        }

        return candidate;
      },

      remove(kind) {
        const node = nodes[id];

        if (!node.nodeSummaries) {
          return;
        }

        delete node.nodeSummaries[kind];

        if (!Object.keys(node.nodeSummaries).length) {
          delete node.nodeSummaries;
        }
      },
    };
  };

  const findNode = (id: string) => (Object.hasOwn(nodes, id) ? bindNode(id) : undefined);

  return {
    planner,

    node(nodeId: string) {
      const node = findNode(nodeId);

      if (!node) {
        throw new Error(`Missing conversation node ${nodeId}`);
      }

      return node;
    },

    findNode,

    generated(plan: SummaryMaintenancePlan, content: string) {
      // Generation crosses an await boundary. Resolve every reference from this latest snapshot
      // and reject the whole plan if its target, coverage, or any model input changed meanwhile.
      const currentProjection = queries.tryProjectTo(plan.target.nodeId);

      if (!currentProjection) {
        return;
      }

      const target = currentProjection.find((node) => node.id === plan.target.nodeId);

      if (!target || target.role !== "assistant") {
        return;
      }

      const analysis = new Analysis(currentProjection, queries.draft);
      const chains = analysis.chains;
      const summaryIndex = analysis.summaries;
      const currentPositions = analysis.positions;

      const sourceChain = chains.find((chain) =>
        chain.nodes.some((node) => node.id === plan.coverage.nodeIds[0]),
      );

      const sourceStart =
        sourceChain?.nodes.findIndex((node) => node.id === plan.coverage.nodeIds[0]) ?? -1;

      if (!sourceChain || sourceStart < 0) {
        return;
      }

      const sourceNodes = sourceChain.nodes.slice(
        sourceStart,
        sourceStart + plan.coverage.nodeIds.length,
      );

      if (
        sourceNodes.length !== plan.coverage.nodeIds.length ||
        sourceNodes.some((node, index) => node.id !== plan.coverage.nodeIds[index])
      ) {
        return;
      }

      const sourceDigest = sourceChain.digest.range(sourceStart, sourceStart + sourceNodes.length);

      if (sourceDigest !== plan.coverage.sourceDigest || sourceNodes.at(-1)?.id !== target.id) {
        return;
      }

      const currentSummary = target.nodeSummaries?.[plan.target.kind];

      if (plan.target.expectation.state === "absent") {
        if (currentSummary) {
          return;
        }
      } else if (
        !currentSummary ||
        analysis.snapshotInput(target.id, plan.target.kind, currentSummary) !==
          plan.target.expectation.snapshotDigest
      ) {
        return;
      }

      if (
        !plan.inputs.every((input) => {
          if (!currentPositions.has(input.nodeId)) {
            return false;
          }

          const inputNode = nodes[input.nodeId];

          if (!inputNode) {
            return false;
          }

          if (input.kind === "raw") {
            return analysis.snapshotInput(inputNode.id, "raw", inputNode) === input.snapshotDigest;
          }

          const inputSummary = inputNode.nodeSummaries?.[input.kind];

          if (!inputSummary) {
            return false;
          }

          const evaluation = summaryIndex.evaluate(inputNode, input.kind, inputSummary);

          return (
            analysis.snapshotInput(inputNode.id, input.kind, inputSummary) ===
              input.snapshotDigest &&
            evaluation.eligible &&
            evaluation.freshness === "fresh"
          );
        })
      ) {
        return;
      }

      const candidate: Summary = {
        content,
        sourceNodeIds: plan.coverage.nodeIds,
        sourceDigest,
        provenance: "generated",
      };

      if (!summaryIndex.evaluate(target, plan.target.kind, candidate).eligible) {
        return;
      }

      return candidate;
    },
  };
}
