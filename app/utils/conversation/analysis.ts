import { estimateRequestMessageTokens } from "../context-budget";
import { hash } from "../hmac";
import { estimateTokenLength } from "../token";
import {
  CoverageDigestIndex,
  fingerprintNode,
  fingerprintSummary,
  type Node,
  type ReadonlyNode,
  type Summary,
  type SummaryKind,
} from "./node";

export interface OutlineChain {
  outlineLevel: number;
  nodes: Node[];
  digest: CoverageDigestIndex;
}

export type SummaryEvaluation =
  | {
      eligible: true;
      freshness: "fresh" | "stale";
      coverage: { chainIndex: number; start: number; end: number };
    }
  | {
      eligible: false;
      reason: "owner" | "missing-source" | "non-contiguous";
    };

interface ChainLocation {
  chainIndex: number;
  nodeIndex: number;
  node: Node;
}

export class SummaryIndex {
  readonly #locations = new Map<string, ChainLocation>();
  readonly #evaluations = new WeakMap<Summary, Map<string, SummaryEvaluation>>();

  constructor(readonly chains: OutlineChain[]) {
    chains.forEach((chain, chainIndex) =>
      chain.nodes.forEach((node, nodeIndex) =>
        this.#locations.set(node.id, { chainIndex, nodeIndex, node }),
      ),
    );
  }

  evaluate(owner: Node, kind: SummaryKind, summary: Summary): SummaryEvaluation {
    // Summary objects are immutable in this analysis, so eligibility and freshness share a cache.
    const key = `${owner.id}:${kind}`;
    const cached = this.#evaluations.get(summary)?.get(key);

    if (cached) {
      return cached;
    }

    const result = this.#evaluate(owner, kind, summary);
    const byOwner = this.#evaluations.get(summary) ?? new Map<string, SummaryEvaluation>();

    byOwner.set(key, result);
    this.#evaluations.set(summary, byOwner);

    return result;
  }

  #evaluate(owner: Node, kind: SummaryKind, summary: Summary): SummaryEvaluation {
    if (owner.role !== "assistant" || summary.sourceNodeIds.length === 0) {
      return { eligible: false, reason: "owner" };
    }

    const resolved = summary.sourceNodeIds.map((id) => this.#locations.get(id));

    if (resolved.some((location) => !location)) {
      return { eligible: false, reason: "missing-source" };
    }

    const locations = resolved as ChainLocation[];
    const first = locations[0];

    const continuous = locations.every(
      (location, index) =>
        location.chainIndex === first.chainIndex && location.nodeIndex === first.nodeIndex + index,
    );

    const ownerIsEndpoint = locations.at(-1)?.node.id === owner.id;
    const checkpointStartsAtRoot = kind !== "checkpoint" || first.nodeIndex === 0;

    if (!continuous || !ownerIsEndpoint || !checkpointStartsAtRoot) {
      return { eligible: false, reason: "non-contiguous" };
    }

    const end = first.nodeIndex + locations.length;

    return {
      eligible: true,
      freshness:
        summary.sourceDigest === this.chains[first.chainIndex].digest.range(first.nodeIndex, end)
          ? "fresh"
          : "stale",
      coverage: { chainIndex: first.chainIndex, start: first.nodeIndex, end: end - 1 },
    };
  }
}

const fingerprints = new WeakMap<ReadonlyNode, string>();
const summaryFingerprints = new WeakMap<Summary, string>();
const tokensByNode = new WeakMap<Node, number>();

export class Analysis {
  readonly #summaryTokens = new Map<string, number>();
  #chains?: OutlineChain[];
  #summaryIndex?: SummaryIndex;
  #positions?: Map<string, number>;

  constructor(
    readonly projection: readonly Node[],
    private readonly draft: boolean,
  ) {}

  fingerprintRaw(node: ReadonlyNode) {
    if (this.draft) {
      return fingerprintNode(node);
    }

    const cached = fingerprints.get(node);

    if (cached) {
      return cached;
    }

    const value = fingerprintNode(node);

    fingerprints.set(node, value);

    return value;
  }

  fingerprintSummary(summary: Summary) {
    if (this.draft) {
      return fingerprintSummary(summary);
    }

    const cached = summaryFingerprints.get(summary);

    if (cached) {
      return cached;
    }

    const value = fingerprintSummary(summary);

    summaryFingerprints.set(summary, value);

    return value;
  }

  snapshotInput(nodeId: string, kind: "raw", value: Node): string;

  snapshotInput(nodeId: string, kind: SummaryKind, value: Summary): string;

  snapshotInput(nodeId: string, kind: "raw" | SummaryKind, value: Node | Summary) {
    const fingerprint =
      kind === "raw"
        ? this.fingerprintRaw(value as Node)
        : this.fingerprintSummary(value as Summary);

    return hash(`conversation-input-v2|${kind}|${nodeId.length}:${nodeId}|${fingerprint}`);
  }

  nodeTokens(node: Node) {
    if (this.draft) {
      return estimateRequestMessageTokens(node);
    }

    const cached = tokensByNode.get(node);

    if (cached !== undefined) {
      return cached;
    }

    const tokens = estimateRequestMessageTokens(node);

    tokensByNode.set(node, tokens);

    return tokens;
  }

  summaryTokens(content: string) {
    const cached = this.#summaryTokens.get(content);

    if (cached !== undefined) {
      return cached;
    }

    const tokens = estimateTokenLength(content);

    this.#summaryTokens.set(content, tokens);

    return tokens;
  }

  get chains() {
    if (this.#chains) {
      return this.#chains;
    }

    const projection = this.projection;
    const locations = new Map<string, { level: number; chainIndex: number }>();
    const chains: Array<{ outlineLevel: number; nodes: Node[] }> = [];

    // Same-level parent edges continue a chain; outline transitions start a new one.
    for (const node of projection) {
      const parent = node.parentId ? locations.get(node.parentId) : undefined;

      const chainIndex =
        parent && parent.level === node.outlineLevel
          ? parent.chainIndex
          : chains.push({ outlineLevel: node.outlineLevel, nodes: [] }) - 1;

      chains[chainIndex].nodes.push(node);
      locations.set(node.id, { level: node.outlineLevel, chainIndex });
    }

    const result = chains.map((chain) => ({
      ...chain,
      digest: new CoverageDigestIndex(chain.nodes, (node) => this.fingerprintRaw(node)),
    }));

    return (this.#chains = result);
  }

  get summaries() {
    return (this.#summaryIndex ??= new SummaryIndex(this.chains));
  }

  get positions() {
    return (this.#positions ??= new Map(this.projection.map((node, index) => [node.id, index])));
  }
}
