import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ModelManagerModal } from "../app/components/model-manager";
import Locale from "../app/locales";
import { useAccessStore, useAppConfig } from "../app/store";

const initialAccess = useAccessStore.getState();
const initialConfig = useAppConfig.getState();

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
  useAppConfig.setState({
    models: [
      {
        name: "builtin-model",
        available: true,
        sorted: 0,
        provider: { id: "openai", providerName: "OpenAI", providerType: "openai", sorted: 0 },
      },
    ],
    customModels: { defaultAvailable: true, models: [] },
  });
  useAccessStore.setState({
    customModels: "",
    defaultModel: "",
    customProviders: [
      {
        id: "custom:first",
        name: "First service",
        baseUrl: "https://first.test/v1",
        apiKey: "first-key",
        enabled: true,
        models: [
          { model: "manual-only", displayName: "Manual alias", enabled: false, source: "manual" },
        ],
      },
      {
        id: "custom:second",
        name: "Second service",
        baseUrl: "https://second.test/v1",
        apiKey: "second-key",
        enabled: true,
        models: [],
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  useAccessStore.setState(initialAccess);
  useAppConfig.setState(initialConfig);
});

describe("Provider and model management", () => {
  test.each(["cancel", "save"] as const)(
    "keeps Provider and model edits in a draft until %s",
    (action) => {
      const providersBefore = structuredClone(useAccessStore.getState().customProviders);
      const overridesBefore = structuredClone(useAppConfig.getState().customModels);
      const onClose = vi.fn();
      const view = render(<ModelManagerModal onClose={onClose} />);
      const labels = Locale.Settings.ProviderModelManager;

      fireEvent.change(view.getByLabelText(labels.Alias), { target: { value: "Preferred" } });
      fireEvent.click(view.getByRole("checkbox", { name: labels.Enabled }));
      fireEvent.click(view.getByRole("button", { name: /First service/ }));
      fireEvent.change(view.getByLabelText(labels.ProfileName), {
        target: { value: "Renamed first" },
      });
      fireEvent.change(view.getByLabelText(labels.BaseUrl), {
        target: { value: "https://draft.test/v1" },
      });
      fireEvent.change(view.getByLabelText(labels.ApiKey, { selector: "input" }), {
        target: { value: "draft-key" },
      });

      expect(useAccessStore.getState().customProviders).toEqual(providersBefore);
      expect(useAppConfig.getState().customModels).toEqual(overridesBefore);
      fireEvent.click(
        view.getByRole("button", { name: action === "save" ? labels.Save : labels.Cancel }),
      );
      expect(onClose).toHaveBeenCalledOnce();

      if (action === "cancel") {
        expect(useAccessStore.getState().customProviders).toEqual(providersBefore);
        expect(useAppConfig.getState().customModels).toEqual(overridesBefore);
      } else {
        expect(useAccessStore.getState().customProviders[0]).toMatchObject({
          id: "custom:first",
          name: "Renamed first",
          baseUrl: "https://draft.test/v1",
          apiKey: "draft-key",
        });
        expect(useAppConfig.getState().customModels.models).toMatchObject([
          {
            model: "builtin-model",
            providerId: "openai",
            displayName: "Preferred",
            available: false,
          },
        ]);
      }
    },
  );

  test("fetches with draft credentials and keeps late results on the originating Provider", async () => {
    const providersBefore = structuredClone(useAccessStore.getState().customProviders);
    let finish!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const request = vi.spyOn(window, "fetch").mockReturnValue(response);
    const view = render(<ModelManagerModal onClose={vi.fn()} />);
    const labels = Locale.Settings.ProviderModelManager;

    fireEvent.click(view.getByRole("button", { name: /First service/ }));
    fireEvent.change(view.getByLabelText(labels.BaseUrl), {
      target: { value: "https://draft.test/v1" },
    });
    fireEvent.change(view.getByLabelText(labels.ApiKey, { selector: "input" }), {
      target: { value: "draft-key" },
    });
    fireEvent.click(view.getByRole("button", { name: labels.FetchModels }));
    const modelRequest = request.mock.calls.find(([url]) => String(url) === "/api/proxy/models");
    expect(modelRequest).toBeDefined();
    const headers = new Headers(modelRequest![1]?.headers);
    expect(headers.get("X-Base-URL")).toBe("https://draft.test/v1");
    expect(headers.get("Authorization")).toBe("Bearer draft-key");

    fireEvent.click(view.getByRole("button", { name: /Second service/ }));
    await act(async () => {
      finish(new Response(JSON.stringify({ data: [{ id: "discovered-model" }] })));
    });
    expect(view.queryByText("discovered-model")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /First service/ }));
    expect(view.getByText("discovered-model")).toBeVisible();
    expect(useAccessStore.getState().customProviders).toEqual(providersBefore);

    fireEvent.click(view.getByRole("button", { name: labels.Save }));
    const saved = useAccessStore.getState().customProviders;
    expect(saved[0].models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: "manual-only",
          displayName: "Manual alias",
          enabled: false,
          source: "manual",
        }),
        expect.objectContaining({ model: "discovered-model", source: "remote" }),
      ]),
    );
    expect(saved[1].models).toEqual([]);
  });

  test("includes server-added models and locks server availability over local overrides", () => {
    useAppConfig.setState({
      customModels: {
        defaultAvailable: true,
        models: [{ model: "builtin-model", providerId: "openai", available: true }],
      },
    });
    useAccessStore.setState({ customModels: "-builtin-model@openai,+server-only@openai" });
    const view = render(<ModelManagerModal onClose={vi.fn()} />);
    expect(view.getByText("server-only")).toBeVisible();
    const toggles = view.getAllByRole("checkbox", {
      name: Locale.Settings.ProviderModelManager.Enabled,
    });
    expect(toggles).toHaveLength(2);
    expect(
      toggles.map((toggle) => ({
        checked: (toggle as HTMLInputElement).checked,
        disabled: (toggle as HTMLInputElement).disabled,
      })),
    ).toEqual(
      expect.arrayContaining([
        { checked: true, disabled: true },
        { checked: false, disabled: true },
      ]),
    );
  });
});
