import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ActionButton } from "../app/components/action-button";

afterEach(cleanup);

test("forwards focus events to the caller", () => {
  const onFocus = vi.fn();

  render(<ActionButton icon={<span />} text="Edit" onFocus={onFocus} />);

  fireEvent.focus(screen.getByRole("button"));

  expect(onFocus).toHaveBeenCalledOnce();
});
