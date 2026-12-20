import type { LLMModel, LLMModelProvider } from "../client/api";
import { sameModel, type ModelKey } from "./model-list";
import { DEFAULT_MODELS, ServiceProvider } from "../constant";
import type { ModelOverride, ModelOverrideConfig, ModelReference } from "../types/model";

const CustomSeq = {
  val: -1000,
  cache: new Map<string, number>(),
  next: (id: string) => {
    if (CustomSeq.cache.has(id)) {
      return CustomSeq.cache.get(id) as number;
    }
    const seq = CustomSeq.val++;
    CustomSeq.cache.set(id, seq);
    return seq;
  },
};

const BUILTIN_PROVIDERS = new Map<string, LLMModelProvider>();
const BUILTIN_PROVIDER_IDS = new Map<string, string>();

DEFAULT_MODELS.forEach((model) => {
  const provider = model.provider as LLMModelProvider;
  BUILTIN_PROVIDERS.set(provider.id, provider);
  BUILTIN_PROVIDER_IDS.set(provider.id.toLowerCase(), provider.id);
  BUILTIN_PROVIDER_IDS.set(provider.providerName.toLowerCase(), provider.id);
});

function customProvider(providerId: string, providerName: string) {
  return {
    id: providerId,
    providerName,
    providerType: "custom",
    sorted: CustomSeq.next(providerId),
  };
}

function getProvider(providerId: string, providerName: string) {
  return (
    BUILTIN_PROVIDERS.get(providerId) ?? customProvider(providerId, providerName || providerId)
  );
}

type ModelTableEntry = LLMModel & {
  displayName: string;
  isDefault?: boolean;
  serverControlled?: boolean;
};

const sortModelTable = (models: ModelTableEntry[]) =>
  models.sort((a, b) => {
    const providerOrder = a.provider.sorted - b.provider.sorted;
    return providerOrder === 0 ? a.sorted - b.sorted : providerOrder;
  });

/**
 * Splits a legacy model/provider value at its final `@` character.
 */
export function getModelProvider(modelWithProvider: string): [string, string?] {
  const [model, provider] = modelWithProvider.split(/@(?!.*@)/);
  return [model, provider];
}

export function resolveLegacyProviderId(providerName: string): string {
  if (providerName.startsWith("custom:")) return providerName;
  const normalizedName = providerName.trim().toLowerCase();
  if (!normalizedName) return "";
  return BUILTIN_PROVIDER_IDS.get(normalizedName) ?? normalizedName;
}

export function normalizeModelReference(
  model: string,
  providerId = "",
  providerName = "",
): ModelReference {
  if (!model) {
    return { model: "", providerId: "", providerName: "" };
  }

  const id = providerId || BUILTIN_PROVIDER_IDS.get(providerName.trim().toLowerCase()) || "openai";
  const name = providerId
    ? providerName || BUILTIN_PROVIDERS.get(id)?.providerName || id
    : BUILTIN_PROVIDERS.get(id)?.providerName || id;
  return { model, providerId: id, providerName: name };
}

export function toModelReference(model: Pick<LLMModel, "name" | "provider">): ModelReference {
  return {
    model: model.name,
    providerId: model.provider.id,
    providerName: model.provider.providerName,
  };
}

export function modelKey(reference: Pick<ModelReference, "model" | "providerId">): ModelKey {
  return [reference.providerId, reference.model];
}
function catalogKey(model: LLMModel): ModelKey {
  return [
    model.provider.id,
    model.provider.id === "bytedance" && model.displayName ? model.displayName : model.name,
  ];
}

type ModelConfigReferences = {
  model?: string;
  providerId?: string;
  providerName?: string;
  compressModel?: string;
  compressProviderId?: string;
  compressProviderName?: string;
  memoryModel?: string;
  memoryProviderId?: string;
  memoryProviderName?: string;
  titleModel?: string;
  titleProviderId?: string;
  titleProviderName?: string;
};

export function normalizeModelConfigReferences<T extends ModelConfigReferences>(
  modelConfig: T,
): T & {
  model: string;
  providerId: string;
  providerName: string;
  compressModel: string;
  compressProviderId: string;
  compressProviderName: string;
  memoryModel: string;
  memoryProviderId: string;
  memoryProviderName: string;
  titleModel: string;
  titleProviderId: string;
  titleProviderName: string;
} {
  const main = normalizeModelReference(
    modelConfig.model ?? "",
    modelConfig.providerId,
    modelConfig.providerName ?? "",
  );
  const compress = normalizeModelReference(
    modelConfig.compressModel ?? "",
    modelConfig.compressProviderId,
    modelConfig.compressProviderName ?? "",
  );
  const memory = normalizeModelReference(
    modelConfig.memoryModel ?? "",
    modelConfig.memoryProviderId,
    modelConfig.memoryProviderName ?? "",
  );
  const title = normalizeModelReference(
    modelConfig.titleModel ?? "",
    modelConfig.titleProviderId,
    modelConfig.titleProviderName ?? "",
  );

  return {
    ...modelConfig,
    model: main.model,
    providerId: main.providerId,
    providerName: main.providerName,
    compressModel: compress.model,
    compressProviderId: compress.providerId,
    compressProviderName: compress.providerName,
    memoryModel: memory.model,
    memoryProviderId: memory.providerId,
    memoryProviderName: memory.providerName,
    titleModel: title.model,
    titleProviderId: title.providerId,
    titleProviderName: title.providerName,
  };
}

function hasAllRule(value: string) {
  return value.split(",").some((item) => /^[+-]?all(?:=|$)/.test(item.trim()));
}

export function parseCustomModelConfig(value: string): ModelOverrideConfig {
  let defaultAvailable = true;
  const overrides: ModelOverride[] = [];

  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((item) => {
      const available = !item.startsWith("-");
      const unsigned = item.startsWith("+") || item.startsWith("-") ? item.slice(1) : item;
      const aliasSeparator = unsigned.indexOf("=");
      const qualifiedModel = aliasSeparator === -1 ? unsigned : unsigned.slice(0, aliasSeparator);
      const displayName = aliasSeparator === -1 ? undefined : unsigned.slice(aliasSeparator + 1);
      const [model, legacyProviderName] = getModelProvider(qualifiedModel);

      if (model === "all") {
        defaultAvailable = available;
        overrides.forEach((override) => {
          delete override.available;
        });
        return;
      }

      if (!model) return;
      const providerId = legacyProviderName
        ? resolveLegacyProviderId(legacyProviderName)
        : undefined;
      const index = overrides.findIndex(
        (item) => item.model === model && item.providerId === providerId,
      );
      const existing = overrides[index];
      const override: ModelOverride = {
        ...existing,
        model,
        providerId,
        providerName: legacyProviderName ?? existing?.providerName,
        available,
      };
      if (displayName !== undefined) override.displayName = displayName;

      if (index >= 0) overrides.splice(index, 1);
      overrides.push(override);
    });

  return { defaultAvailable, models: overrides };
}

function applyModelOverridesToTable(
  models: readonly LLMModel[],
  config: ModelOverrideConfig,
  applyDefaultAvailable: boolean,
  server = false,
) {
  const modelTable: ModelTableEntry[] = models.map((model) => ({
    ...model,
    available: applyDefaultAvailable ? config.defaultAvailable : model.available,
    serverControlled: server && applyDefaultAvailable,
    displayName: model.displayName ?? model.name,
  }));

  config.models.forEach((override) => {
    const providerId =
      override.providerId ||
      (override.providerName ? resolveLegacyProviderId(override.providerName) : undefined);
    let count = 0;

    modelTable.forEach((entry) => {
      const [entryProviderId, modelName] = catalogKey(entry);
      if (
        modelName !== override.model ||
        (providerId !== undefined && providerId !== entryProviderId)
      ) {
        return;
      }

      count += 1;
      if (override.available !== undefined) {
        entry.available = override.available;
        entry.serverControlled = server;
      }
      if (override.displayName !== undefined) {
        if (entryProviderId === "bytedance") {
          entry.name = override.displayName;
          entry.displayName = modelName;
        } else {
          entry.displayName = override.displayName;
        }
      }
    });

    if (count > 0) return;

    const newProviderId = providerId || "openai";
    const providerName =
      override.providerName || BUILTIN_PROVIDERS.get(newProviderId)?.providerName || override.model;
    const provider = getProvider(newProviderId, providerName);
    let modelName = override.model;
    let displayName = override.displayName ?? override.model;
    if (provider.id === "bytedance" && override.displayName !== undefined) {
      modelName = override.displayName;
      displayName = override.model;
    }
    modelTable.push({
      name: modelName,
      displayName,
      available: override.available ?? config.defaultAvailable,
      serverControlled: server,
      provider: { ...provider },
      sorted: modelTable.length - 1000,
    });
  });

  return modelTable;
}

export function applyModelOverrides(models: readonly LLMModel[], overrides: ModelOverrideConfig) {
  return applyModelOverridesToTable(models, overrides, true);
}

export function collectModelTable(models: readonly LLMModel[], customModels: string) {
  const overrides = parseCustomModelConfig(customModels);
  return applyModelOverridesToTable(models, overrides, hasAllRule(customModels), true);
}

export function collectModelTableWithDefaultModel(
  models: readonly LLMModel[],
  customModels: string,
  defaultModel: string,
) {
  const modelTable = collectModelTable(models, customModels);
  if (!defaultModel) return modelTable;

  const [name, provider] = getModelProvider(defaultModel);
  const selected = modelTable.find(
    (m) =>
      m.available &&
      (provider
        ? sameModel(catalogKey(m), [resolveLegacyProviderId(provider), name])
        : catalogKey(m)[1] === name),
  );
  if (selected) selected.isDefault = true;
  return modelTable;
}

export function collectModels(models: readonly LLMModel[], customModels: string) {
  return sortModelTable(collectModelTable(models, customModels));
}

export function collectModelsWithDefaultModel(
  models: readonly LLMModel[],
  customModels: string,
  defaultModel: string,
) {
  return sortModelTable(collectModelTableWithDefaultModel(models, customModels, defaultModel));
}

export function isModelAvailableInServer(
  customModels: string,
  modelName: string,
  providerName: string,
) {
  return (
    collectModelTable(DEFAULT_MODELS, customModels).find((m) =>
      sameModel(catalogKey(m), [resolveLegacyProviderId(providerName), modelName]),
    )?.available === false
  );
}

export function isGPT4Model(modelName: string): boolean {
  return (
    (modelName.startsWith("gpt-4") ||
      modelName.startsWith("chatgpt-4o") ||
      modelName.startsWith("o1")) &&
    !modelName.startsWith("gpt-4o-mini")
  );
}

export function isModelNotavailableInServer(
  customModels: string,
  modelName: string,
  providerNames: string | string[],
): boolean {
  if (process.env.DISABLE_GPT4 === "1" && isGPT4Model(modelName.toLowerCase())) {
    return true;
  }

  const modelTable = collectModelTable(DEFAULT_MODELS, customModels);
  const providerNamesArray = Array.isArray(providerNames) ? providerNames : [providerNames];

  for (const providerName of providerNamesArray) {
    if (providerName === ServiceProvider.ByteDance) {
      return !modelTable.some(
        (m) => m.provider.id === "bytedance" && m.name === modelName && m.available,
      );
    }
    const providerId = resolveLegacyProviderId(providerName);
    if (modelTable.some((m) => sameModel(catalogKey(m), [providerId, modelName]) && m.available))
      return false;
  }
  return true;
}
