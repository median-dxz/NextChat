import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createStreamBuffer } from "../app/utils/stream-buffer";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("publishes the first mixed delta immediately and batches later deltas in a fixed window", () => {
  const onUpdate = vi.fn();
  const buffer = createStreamBuffer(onUpdate);

  buffer.push({ reasoning: "想", content: "开头" });

  expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
    content: "开头",
    reasoning: "想",
    reasoningDurationMs: 0,
  });

  buffer.push({ reasoning: "", content: "中间" });
  vi.advanceTimersByTime(119);
  buffer.push({ reasoning: "补充", content: "尾" });

  expect(onUpdate).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(1);

  expect(onUpdate).toHaveBeenCalledTimes(2);
  expect(onUpdate).toHaveBeenLastCalledWith({
    content: "开头中间尾",
    reasoning: "想补充",
    reasoningDurationMs: 0,
  });
});

test("measures reasoning from receipt and freezes the duration at the first answer", () => {
  const onUpdate = vi.fn();
  const buffer = createStreamBuffer(onUpdate);

  buffer.push({ reasoning: "r", content: "" });
  vi.advanceTimersByTime(50);
  buffer.push({ reasoning: "2", content: "" });
  vi.advanceTimersByTime(30);

  buffer.push({ reasoning: "", content: "first" });
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
    content: "first",
    reasoning: "r2",
    reasoningDurationMs: 80,
  });

  vi.advanceTimersByTime(300);
  buffer.push({ reasoning: "", content: "second" });
  buffer.finish();

  expect(onUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({ content: "firstsecond", reasoningDurationMs: 80 }),
  );
});
