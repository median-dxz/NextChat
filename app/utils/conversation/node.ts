import { current, isDraft, type Immutable } from "immer";
import { nanoid } from "nanoid";

import type { ModelType } from "@/app/store/config";
import { hash } from "../hmac";

export const roles = ["system", "user", "assistant"] as const;

export type Role = (typeof roles)[number];

export type ContentPart =
  { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type Content = string | ContentPart[];

export interface MessageInput {
  role: Role;
  content: Content;
}

export function toMessageInput({ role, content }: MessageInput): MessageInput {
  if (typeof content === "string") {
    return { role, content };
  }

  // Summary planning can also read an active draft. Requests own their mutable parts.
  return { role, content: structuredClone(isDraft(content) ? current(content) : content) };
}

export interface MessageTool {
  id: string;
  index?: number;
  type?: string;
  function?: { name: string; arguments?: string };
  content?: string;
  isError?: boolean;
  errorMsg?: string;
}

export interface Message extends MessageInput {
  id: string;
  createdAt: number;
  updatedAt?: number;
  streaming: boolean;
  isError: boolean;
  reasoning: string;
  reasoningDurationMs?: number;
  tools: MessageTool[];
  model?: ModelType;
  audioUrl?: string;
}

export type SummaryKind = "segment" | "checkpoint";

export type SummaryProvenance = "generated" | "user-edited";

export type SummaryFreshness = "fresh" | "stale";

export interface Summary {
  content: string;
  sourceNodeIds: string[];
  sourceDigest: string;
  provenance: SummaryProvenance;
}

export interface Node extends Message {
  parentId?: string;
  outlineLevel: number;
  activeBranchRootId?: string;
  nodeSummaries?: Partial<Record<SummaryKind, Summary>>;
}

export type ReadonlyNode = Immutable<Node>;

export type ReadonlyMessage = Immutable<Message>;

export type ReadonlyContent = Immutable<Content>;

export type NodeDraft = Pick<
  Message,
  | "role"
  | "content"
  | "reasoning"
  | "reasoningDurationMs"
  | "streaming"
  | "isError"
  | "model"
  | "tools"
  | "audioUrl"
>;

export function createMessage(input: Partial<Message>): Message {
  return {
    id: input.id ?? nanoid(),
    role: input.role ?? "user",
    content: input.content ?? "",
    createdAt: input.createdAt ?? Date.now(),
    updatedAt: input.updatedAt,
    streaming: input.streaming ?? false,
    isError: input.isError ?? false,
    reasoning: input.reasoning ?? "",
    reasoningDurationMs: input.reasoningDurationMs,
    tools: input.tools ?? [],
    model: input.model,
    audioUrl: input.audioUrl,
  };
}

export function createNode(input: Partial<Node>): Node {
  return {
    ...createMessage(input),
    parentId: input.parentId,
    outlineLevel: input.outlineLevel ?? 1,
    activeBranchRootId: input.activeBranchRootId,
    nodeSummaries: input.nodeSummaries,
  };
}

export function replaceText(content: Content, text: string): Content {
  if (typeof content === "string") {
    return text;
  }

  const attachments = content.filter((part) => part.type !== "text");

  return attachments.length > 0 ? [{ type: "text", text }, ...attachments] : text;
}

function encodeField(value: string) {
  // Length prefixes keep adjacent fields unambiguous even when content contains separators.
  return `${value.length}:${value}`;
}

function encodeContent(content: ReadonlyContent) {
  if (typeof content === "string") {
    return `string:${encodeField(content)}`;
  }

  return `parts:${content
    .map((part) =>
      part.type === "text"
        ? `text:${encodeField(part.text)}`
        : `image_url:${encodeField(part.image_url.url)}`,
    )
    .join("|")}`;
}

export function fingerprintNode(node: ReadonlyNode) {
  return hash(`conversation-node-v2|${node.role}|${encodeContent(node.content)}`);
}

export function fingerprintSummary(summary: Summary) {
  return hash(
    [
      "conversation-summary-v2",
      encodeField(summary.content),
      summary.sourceNodeIds.map(encodeField).join(""),
      summary.sourceDigest,
      summary.provenance,
    ].join("|"),
  );
}

const DIGEST_BASE_A = 0x9e3779b1;
const DIGEST_BASE_B = 0x85ebca77;

function digestLabel(length: number, left: number, right: number) {
  return `coverage-v2:${length}:${left.toString(16).padStart(8, "0")}${right
    .toString(16)
    .padStart(8, "0")}`;
}

export class CoverageDigestIndex {
  readonly #prefixA: number[] = [0];
  readonly #prefixB: number[] = [0];
  readonly #powersA: number[] = [1];
  readonly #powersB: number[] = [1];

  constructor(
    readonly nodes: readonly ReadonlyNode[],
    getFingerprint: (node: ReadonlyNode) => string = fingerprintNode,
  ) {
    for (const node of nodes) {
      const value = hash(
        `conversation-coverage-node-v2|${encodeField(node.id)}|${getFingerprint(node)}`,
      );

      const wordA = Number.parseInt(value.slice(0, 8), 16) >>> 0;
      const wordB = Number.parseInt(value.slice(8, 16), 16) >>> 0;

      this.#prefixA.push((Math.imul(this.#prefixA.at(-1)!, DIGEST_BASE_A) + wordA) >>> 0);
      this.#prefixB.push((Math.imul(this.#prefixB.at(-1)!, DIGEST_BASE_B) + wordB) >>> 0);
      this.#powersA.push(Math.imul(this.#powersA.at(-1)!, DIGEST_BASE_A) >>> 0);
      this.#powersB.push(Math.imul(this.#powersB.at(-1)!, DIGEST_BASE_B) >>> 0);
    }
  }

  range(start: number, end: number) {
    const length = end - start;

    if (start < 0 || end < start || end > this.nodes.length) {
      throw new Error(`Invalid coverage range ${start}:${end}`);
    }

    // Prefix subtraction removes the preceding polynomial, so contiguous coverage is O(1).
    // Two independent 32-bit lanes reduce collision risk without relying on bigint arithmetic.
    const left =
      (this.#prefixA[end] - Math.imul(this.#prefixA[start], this.#powersA[length])) >>> 0;

    const right =
      (this.#prefixB[end] - Math.imul(this.#prefixB[start], this.#powersB[length])) >>> 0;

    return digestLabel(length, left, right);
  }
}

export function createCoverageDigest(nodes: readonly ReadonlyNode[]) {
  return new CoverageDigestIndex(nodes).range(0, nodes.length);
}
