import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../app/store/chat", () => ({ DEFAULT_TOPIC: "New Chat" }));

vi.mock("@/app/utils", () => ({
  safeLocalStorage: () => window.localStorage,
}));

import { DEFAULT_MASK_STATE, useMaskStore } from "../app/store/mask";
import { indexedDBStorage } from "../app/utils/indexedDB-storage";

afterEach(() => {
  vi.restoreAllMocks();
  useMaskStore.setState({
    ...structuredClone(DEFAULT_MASK_STATE),
    _hasHydrated: true,
  });
});

describe("mask store persistence", () => {
  test.each([3.1, 3.2])("migrates v%s user masks to stable provider ids", async (version) => {
    const mask = {
      id: "legacy-mask",
      modelConfig: {
        model: "gpt-4o-mini",
        providerName: "Azure",
        compressModel: "compress-model",
        compressProviderName: "Google",
        memoryModel: "memory-model",
        memoryProviderName: "Legacy Provider",
        titleModel: "",
        titleProviderName: "OpenAI",
      },
    };

    vi.spyOn(indexedDBStorage, "getItem").mockResolvedValue(
      JSON.stringify({
        state: {
          masks: { [mask.id]: mask },
          _hasHydrated: true,
        },
        version,
      }),
    );

    await useMaskStore.persist.rehydrate();

    expect(useMaskStore.getState().masks[mask.id].modelConfig).toMatchObject({
      providerId: "azure",
      compressProviderId: "google",
      memoryProviderId: "openai",
      titleModel: "",
      titleProviderId: "",
      titleProviderName: "",
    });
  });
});
