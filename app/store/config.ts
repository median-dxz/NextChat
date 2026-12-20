import type { LLMConfig, LLMModel } from "../client/api";
import { DalleQuality, DalleStyle, ModelSize } from "../typing";
import { getClientConfig } from "../config/client";
import {
  DEFAULT_INPUT_TEMPLATE,
  DEFAULT_MODELS,
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TTS_ENGINE,
  DEFAULT_TTS_ENGINES,
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_MODELS,
  DEFAULT_TTS_VOICE,
  DEFAULT_TTS_VOICES,
  StoreKey,
  ServiceProvider,
  type ServiceProviderName,
} from "../constant";
import { createPersistStore } from "../utils/store";
import { mergeModelLists } from "../utils/model-list";
import {
  normalizeModelConfigReferences,
  parseCustomModelConfig,
} from "../utils/model";
import type { ModelOverrideConfig } from "../types/model";
import type { Voice } from "rt-client";

export type BuiltInModelType = (typeof DEFAULT_MODELS)[number]["name"];

export type ModelType = BuiltInModelType | (string & {});
export type TTSModelType = (typeof DEFAULT_TTS_MODELS)[number];
export type TTSVoiceType = (typeof DEFAULT_TTS_VOICES)[number];
export type TTSEngineType = (typeof DEFAULT_TTS_ENGINES)[number];

export enum SubmitKey {
  Enter = "Enter",
  CtrlEnter = "Ctrl + Enter",
  ShiftEnter = "Shift + Enter",
  AltEnter = "Alt + Enter",
  MetaEnter = "Meta + Enter",
}

export enum Theme {
  Auto = "auto",
  Dark = "dark",
  Light = "light",
}

const config = getClientConfig();

export const DEFAULT_CONFIG = {
  lastUpdate: Date.now(), // timestamp, to merge state

  submitKey: SubmitKey.Enter,
  avatar: "1f603",
  fontSize: 14,
  fontFamily: "",
  theme: Theme.Auto as Theme,
  tightBorder: !!config?.isApp,
  sendPreviewBubble: true,
  enableAutoGenerateTitle: true,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,

  enableArtifacts: true, // show artifacts config

  enableCodeFold: true, // code fold config

  disablePromptHint: false,

  dontShowMaskSplashScreen: false, // dont show splash screen when create chat
  hideBuiltinMasks: false, // dont add builtin masks

  customModels: {
    defaultAvailable: true,
    models: [],
  } as ModelOverrideConfig,
  models: DEFAULT_MODELS as any as LLMModel[],

  modelConfig: {
    model: "gpt-4o-mini" as ModelType,
    providerId: "openai",
    providerName: "OpenAI" as ServiceProvider,
    temperature: 0.5,
    top_p: 1,
    max_tokens: 4000,
    contextWindowTokens: 32000,
    presence_penalty: 0,
    frequency_penalty: 0,
    enableConversationSummaries: true,
    recentRawNodeCount: 4,
    segmentTargetSourceTokens: 1000,
    segmentMaxSourceNodes: 16,
    checkpointTargetSegments: 4,
    checkpointMergeTargetTokens: 1000,
    compressModel: "",
    compressProviderId: "",
    compressProviderName: "",
    memoryModel: "",
    memoryProviderId: "",
    memoryProviderName: "",
    titleModel: "",
    titleProviderId: "",
    titleProviderName: "",
    enableInjectSystemPrompts: true,
    template: config?.template ?? DEFAULT_INPUT_TEMPLATE,
    size: "1024x1024" as ModelSize,
    quality: "standard" as DalleQuality,
    style: "vivid" as DalleStyle,
  },

  ttsConfig: {
    enable: false,
    autoplay: false,
    engine: DEFAULT_TTS_ENGINE,
    model: DEFAULT_TTS_MODEL,
    voice: DEFAULT_TTS_VOICE,
    speed: 1.0,
  },

  realtimeConfig: {
    enable: false,
    provider: "OpenAI" as ServiceProvider,
    model: "gpt-4o-realtime-preview-2024-10-01",
    apiKey: "",
    azure: {
      endpoint: "",
      deployment: "",
    },
    temperature: 0.9,
    voice: "alloy" as Voice,
  },
};

export type ModelConfig = typeof DEFAULT_CONFIG.modelConfig & Pick<LLMConfig, "chatParameters">;
export type ChatConfig = typeof DEFAULT_CONFIG & { modelConfig: ModelConfig };
export type TTSConfig = ChatConfig["ttsConfig"];
export type RealtimeConfig = ChatConfig["realtimeConfig"];

export function limitNumber(x: number, min: number, max: number, defaultValue: number) {
  if (isNaN(x)) {
    return defaultValue;
  }

  return Math.min(max, Math.max(min, x));
}

export const TTSConfigValidator = {
  engine(x: string) {
    return x as TTSEngineType;
  },
  model(x: string) {
    return x as TTSModelType;
  },
  voice(x: string) {
    return x as TTSVoiceType;
  },
  speed(x: number) {
    return limitNumber(x, 0.25, 4.0, 1.0);
  },
};

export const ModalConfigValidator = {
  model(x: string) {
    return x as ModelType;
  },
  max_tokens(x: number) {
    return limitNumber(x, 0, 512000, 1024);
  },
  contextWindowTokens(x: number) {
    return limitNumber(x, 1024, 2_000_000, 32_000);
  },
  presence_penalty(x: number) {
    return limitNumber(x, -2, 2, 0);
  },
  frequency_penalty(x: number) {
    return limitNumber(x, -2, 2, 0);
  },
  temperature(x: number) {
    return limitNumber(x, 0, 2, 1);
  },
  top_p(x: number) {
    return limitNumber(x, 0, 1, 1);
  },
};

export const useAppConfig = createPersistStore(
  { ...DEFAULT_CONFIG } as ChatConfig,
  (set, get) => ({
    reset() {
      set(() => ({ ...DEFAULT_CONFIG }));
    },

    mergeModels(newModels: LLMModel[]) {
      if (!newModels || newModels.length === 0) {
        return;
      }

      set({models:mergeModelLists(
        get().models.map(model=>({...model,available:false})),
        newModels.map(model=>({...model,available:true}))
      )});
    },

    allModels() {},
  }),
  {
    name: StoreKey.Config,
    version: 4.3,

    merge(persistedState, currentState) {
      const state = persistedState as ChatConfig | undefined;
      if (!state) return { ...currentState };
      const models = mergeModelLists(
        currentState.models,
        state.models ?? currentState.models,
      );
      const customModels =
        typeof state.customModels === "string"
          ? parseCustomModelConfig(state.customModels)
          : state.customModels;
      const persistedModelConfig = normalizeModelConfigReferences(
        state.modelConfig,
      );
      const modelConfig = {
        ...currentState.modelConfig,
        ...persistedModelConfig,
      };
      return {
        ...currentState,
        ...state,
        customModels,
        modelConfig,
        models,
      };
    },

    migrate(persistedState, version) {
      const state = persistedState as ChatConfig;
      const legacyModelConfig = state.modelConfig as any;

      if (version < 3.4) {
        legacyModelConfig.sendMemory = true;
        legacyModelConfig.historyMessageCount = 4;
        legacyModelConfig.compressMessageLengthThreshold = 1000;
        legacyModelConfig.frequency_penalty = 0;
        legacyModelConfig.top_p = 1;
        legacyModelConfig.template = DEFAULT_INPUT_TEMPLATE;
        state.dontShowMaskSplashScreen = false;
        state.hideBuiltinMasks = false;
      }

      if (version < 3.5) {
        (state as any).customModels = "claude,claude-100k";
      }

      if (version < 3.6) {
        legacyModelConfig.enableInjectSystemPrompts = true;
      }

      if (version < 3.7) {
        state.enableAutoGenerateTitle = true;
      }

      if (version < 3.8) {
        state.lastUpdate = Date.now();
      }

      if (version < 3.9) {
        legacyModelConfig.template =
          legacyModelConfig.template !== DEFAULT_INPUT_TEMPLATE
            ? legacyModelConfig.template
            : (config?.template ?? DEFAULT_INPUT_TEMPLATE);
      }

      if (version < 4.1) {
        legacyModelConfig.compressModel = DEFAULT_CONFIG.modelConfig.compressModel;
        legacyModelConfig.compressProviderName = DEFAULT_CONFIG.modelConfig.compressProviderName;
      }

      if (version < 4.2) {
        state.modelConfig.enableConversationSummaries =
          legacyModelConfig.sendMemory ?? DEFAULT_CONFIG.modelConfig.enableConversationSummaries;
        state.modelConfig.contextWindowTokens = DEFAULT_CONFIG.modelConfig.contextWindowTokens;
        state.modelConfig.titleModel = DEFAULT_CONFIG.modelConfig.titleModel;
        state.modelConfig.titleProviderName = DEFAULT_CONFIG.modelConfig.titleProviderName;
        state.modelConfig.memoryModel = DEFAULT_CONFIG.modelConfig.memoryModel;
        state.modelConfig.memoryProviderName = DEFAULT_CONFIG.modelConfig.memoryProviderName;
        state.modelConfig.recentRawNodeCount =
          legacyModelConfig.historyMessageCount ?? DEFAULT_CONFIG.modelConfig.recentRawNodeCount;
        state.modelConfig.segmentTargetSourceTokens =
          legacyModelConfig.compressMessageLengthThreshold ??
          DEFAULT_CONFIG.modelConfig.segmentTargetSourceTokens;
        state.modelConfig.segmentMaxSourceNodes = DEFAULT_CONFIG.modelConfig.segmentMaxSourceNodes;
        state.modelConfig.checkpointTargetSegments =
          DEFAULT_CONFIG.modelConfig.checkpointTargetSegments;
        state.modelConfig.checkpointMergeTargetTokens = Math.max(
          DEFAULT_CONFIG.modelConfig.checkpointMergeTargetTokens,
          state.modelConfig.segmentTargetSourceTokens,
        );
        delete legacyModelConfig.historyMessageCount;
        delete legacyModelConfig.compressMessageLengthThreshold;
        delete legacyModelConfig.sendMemory;
      }

      state.customModels =
        typeof state.customModels === "string"
          ? parseCustomModelConfig(state.customModels)
          : (state.customModels ??
            structuredClone(DEFAULT_CONFIG.customModels));
      state.modelConfig = {
        ...DEFAULT_CONFIG.modelConfig,
        ...normalizeModelConfigReferences(state.modelConfig),
      };

      return state as any;
    },
  },
);
