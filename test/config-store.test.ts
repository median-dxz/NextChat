import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@/app/utils", () => ({
  safeLocalStorage: () => window.localStorage,
}));

import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import { indexedDBStorage } from "../app/utils/indexedDB-storage";

afterEach(() => {
  vi.restoreAllMocks();
  useAppConfig.setState({
    ...structuredClone(DEFAULT_CONFIG),
    _hasHydrated: true,
  });
});

describe("config store persistence", () => {
  test("preserves saved custom IDs during current-version hydration", async () => {
    const references = {
      model: "shared-model",
      providerId: "custom:saved-main",
      providerName: "Azure",
      compressModel: "shared-model",
      compressProviderId: "custom:saved-summary",
      compressProviderName: "Google",
      memoryModel: "shared-model",
      memoryProviderId: "custom:saved-memory",
      memoryProviderName: "OpenAI",
      titleModel: "shared-model",
      titleProviderId: "custom:saved-title",
      titleProviderName: "DeepSeek",
    };
    vi.spyOn(indexedDBStorage, "getItem").mockResolvedValue(
      JSON.stringify({
        state: { modelConfig: references, customModels: { defaultAvailable: true, models: [] } },
        version: 4.3,
      }),
    );
    await useAppConfig.persist.rehydrate();
    expect(useAppConfig.getState().modelConfig).toMatchObject(references);
  });

  test("chains the formal v4.1 baseline through v4.3", async () => {
    const legacyState = {
      customModels: "",
      modelConfig: {
        model: "gpt-4o-mini",
        providerName: "OpenAI",
        compressModel: "",
        compressProviderName: "",
        sendMemory: false,
        historyMessageCount: 7,
        compressMessageLengthThreshold: 1800,
      },
    };

    vi.spyOn(indexedDBStorage, "getItem").mockResolvedValue(
      JSON.stringify({
        state: {
          ...legacyState,
          _hasHydrated: true,
        },
        version: 4.1,
      }),
    );

    await useAppConfig.persist.rehydrate();

    const migrated = useAppConfig.getState().modelConfig;
    expect(migrated).toMatchObject({
      contextWindowTokens: DEFAULT_CONFIG.modelConfig.contextWindowTokens,
      enableConversationSummaries: false,
      recentRawNodeCount: 7,
      segmentTargetSourceTokens: 1800,
      segmentMaxSourceNodes: DEFAULT_CONFIG.modelConfig.segmentMaxSourceNodes,
      checkpointTargetSegments:
        DEFAULT_CONFIG.modelConfig.checkpointTargetSegments,
      checkpointMergeTargetTokens: 1800,
      titleModel: DEFAULT_CONFIG.modelConfig.titleModel,
      titleProviderName: DEFAULT_CONFIG.modelConfig.titleProviderName,
      titleProviderId: DEFAULT_CONFIG.modelConfig.titleProviderId,
      memoryModel: DEFAULT_CONFIG.modelConfig.memoryModel,
      memoryProviderName: DEFAULT_CONFIG.modelConfig.memoryProviderName,
      memoryProviderId: DEFAULT_CONFIG.modelConfig.memoryProviderId,
      providerId: "openai",
    });
    expect(migrated).not.toHaveProperty("historyMessageCount");
    expect(migrated).not.toHaveProperty("compressMessageLengthThreshold");
    expect(migrated).not.toHaveProperty("sendMemory");
  });

  test("migrates v4.2 provider names and local custom model rules", async () => {
    const legacyState = {
      customModels: "-all,+org/model@2026@Local Service=Local Alias",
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
        state: { ...legacyState, _hasHydrated: true },
        version: 4.2,
      }),
    );

    await useAppConfig.persist.rehydrate();

    const state = useAppConfig.getState();
    expect(state.modelConfig).toMatchObject({
      providerId: "azure",
      compressProviderId: "google",
      memoryProviderId: "openai",
      titleModel: "",
      titleProviderId: "",
      titleProviderName: "",
    });
    expect(state.customModels).toEqual({
      defaultAvailable: false,
      models: [
        {
          model: "org/model@2026",
          providerId: "local service",
          providerName: "Local Service",
          available: true,
          displayName: "Local Alias",
        },
      ],
    });
  });
});
