import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../app/locales", () => ({
  default: {
    UI: { Close: "Close", Maximize: "Maximize", Restore: "Restore" },
    Settings: {
      AutomaticModel: "Automatic",
      ModelSelector: {
        Title: "Choose a model",
        Search: "Search models",
        SearchPlaceholder: "Search model ID, display name, or Provider",
        NoResults: "No matching available models",
        Current: "Current",
        CurrentUnavailable: "Current configuration unavailable",
        ModelUnavailable: "Current model disabled",
        ProviderDisabled: "Provider disabled",
        ProviderMissing: "Provider no longer exists",
        ResultPosition: (current: number, total: number) =>
          `Result ${current} of ${total}`,
      },
    },
  },
}));
vi.mock("../app/store", () => ({
  useAccessStore: () => ({ customProviders: [] }),
}));
vi.mock("../app/icons/close.svg", () => ({ default: () => null }));
vi.mock("../app/icons/max.svg", () => ({ default: () => null }));
vi.mock("../app/icons/min.svg", () => ({ default: () => null }));

import type { LLMModel } from "../app/client/api";
import { ModelSelectorDialog } from "../app/components/model-selector";

const models: LLMModel[] = [
  {
    name: "openai-model",
    displayName: "OpenAI Model",
    available: true,
    sorted: 0,
    provider: {
      id: "openai",
      providerName: "OpenAI",
      providerType: "openai",
      sorted: 0,
    },
  },
  {
    name: "model@revision@2026",
    displayName: "Custom Model",
    available: true,
    sorted: 0,
    provider: {
      id: "custom:stable-id",
      providerName: "Custom Provider",
      providerType: "custom",
      sorted: 1,
    },
  },
];

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value() {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value() {
      this.removeAttribute("open");
    },
  });
});

afterEach(() => {
  cleanup();
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  vi.restoreAllMocks();
});

describe("ModelSelectorDialog", () => {
  test("searches model and Provider fields and returns an object reference", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const view = render(
      <ModelSelectorDialog
        models={models}
        value={{
          model: "openai-model",
          providerId: "openai",
          providerName: "OpenAI",
        }}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const search = view.getByRole("searchbox");

    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "custom provider" } });
    expect(view.queryByText("OpenAI Model")).toBeNull();

    const result = view.getByRole("button", {
      name: /Custom Model\s*Custom Provider/,
    });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(result);
    fireEvent.click(result);

    expect(onSelect).toHaveBeenCalledWith(
      {
        model: "model@revision@2026",
        providerId: "custom:stable-id",
        providerName: "Custom Provider",
      },
      models[1],
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("keeps Automatic and a missing current Provider visible with an empty search", () => {
    const view = render(
      <ModelSelectorDialog
        models={models}
        automatic
        value={{
          model: "missing-model",
          providerId: "custom:deleted-id",
          providerName: "Snapshot Provider",
        }}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const search = view.getByRole("searchbox");

    expect(view.getByRole("button", { name: "Automatic" })).toBeTruthy();
    expect(
      view.getByRole("button", {
        name: /missing-model\s*Snapshot Provider\s*Provider no longer exists\s*Current/,
      }),
    ).toBeTruthy();

    fireEvent.change(search, { target: { value: "no-such-model" } });
    expect(view.getByRole("button", { name: "Automatic" })).toBeTruthy();
    expect(view.getByText("No matching available models")).toBeTruthy();
  });
});
