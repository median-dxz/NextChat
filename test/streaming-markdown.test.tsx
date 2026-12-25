import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Markdown } from "../app/components/markdown";

vi.mock("../app/store/prompt", () => ({ usePromptStore: vi.fn() }));
vi.mock("../app/components/artifacts", () => ({
  ArtifactsShareButton: vi.fn(),
  HTMLPreview: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("animates the first answer after loading and finishes the tail", () => {
  const answer = "a".repeat(100);
  const view = render(<Markdown content="" streaming loading />);

  view.rerender(<Markdown content={answer} streaming />);
  act(() => vi.advanceTimersByTime(48));

  const length = view.container.textContent.length;
  expect(length).toBeGreaterThan(0);
  expect(length).toBeLessThan(answer.length);

  view.rerender(<Markdown content={answer} streaming={false} />);
  act(() => vi.advanceTimersByTime(500));

  expect(view.container.textContent).toBe(answer);
});
