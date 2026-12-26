import type { ChatOptions } from "../client/api";
import { ThinkingContentParser, type StreamingContentSegment } from "./thinking";

export type StreamDelta = string | { reasoning: string; content: string };

export function createStreamBuffer(onUpdate: ChatOptions["onUpdate"]) {
  const parser = new ThinkingContentParser();
  let content = "";
  let reasoning = "";
  let reasoningStartedAt: number | undefined;
  let reasoningDurationMs: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    onUpdate?.({ content, reasoning, reasoningDurationMs });
  }

  function append(segments: StreamingContentSegment[], receivedAt: number) {
    for (const segment of segments) {
      if (segment.kind === "reasoning") {
        if (!content) reasoningStartedAt ??= receivedAt;
        reasoning += segment.content;
      } else {
        if (reasoningStartedAt !== undefined) {
          reasoningDurationMs ??= receivedAt - reasoningStartedAt;
        }
        content += segment.content;
      }
    }
  }

  return {
    push(delta: StreamDelta) {
      const hadAnswer = !!content;
      if (typeof delta === "string") {
        content += delta;
      } else {
        const receivedAt = performance.now();
        const segments = parser.push(delta);
        if (!segments.length) return;
        append(segments, receivedAt);
      }
      if (!hadAnswer && content) flush();
      else timer ??= setTimeout(flush, 120);
    },

    finish() {
      const now = performance.now();
      const tail = parser.flushPending();
      append(tail, now);
      // A reasoning-only stream ends its timing interval at the terminal event.
      if (reasoningStartedAt !== undefined && reasoningDurationMs === undefined) {
        reasoningDurationMs = now - reasoningStartedAt;
        flush();
      } else if (timer !== undefined || tail.length) {
        flush();
      }
      return { content, reasoning };
    },
  };
}
