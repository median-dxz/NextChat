import { useMemo } from "react";
import { useAccessStore, useAppConfig } from "../store";
import { applyModelOverrides, collectModelsWithDefaultModel } from "./model";
import { mergeModelLists } from "./model-list";

export function useAllModels() {
  const accessStore = useAccessStore();
  const configStore = useAppConfig();
  const models = useMemo(() => {
    const profileModels = accessStore.customProviders.flatMap((profile, providerIndex) =>
      profile.models.map((model, modelIndex) => ({
        name: model.model,
        displayName: model.displayName,
        available: profile.enabled && model.enabled,
        sorted: modelIndex,
        provider: {
          id: profile.id,
          providerName: profile.name,
          providerType: "custom",
          sorted: providerIndex,
        },
      })),
    );
    const local = applyModelOverrides(configStore.models, configStore.customModels);
    const catalog = mergeModelLists(local, profileModels);
    const models = collectModelsWithDefaultModel(
      catalog,
      accessStore.customModels,
      accessStore.defaultModel,
    );
    // A server allow-list must never revive an unavailable connection.
    const enabled = new Map(
      accessStore.customProviders.map((profile) => [
        profile.id,
        new Set(
          profile.models
            .filter((item) => profile.enabled && item.enabled)
            .map((item) => item.model),
        ),
      ]),
    );
    return models.filter((model) => {
      if (!model.provider.id.startsWith("custom:")) return true;
      return enabled.get(model.provider.id)?.has(model.name);
    });
  }, [
    accessStore.customModels,
    accessStore.customProviders,
    accessStore.defaultModel,
    configStore.customModels,
    configStore.models,
  ]);

  return models;
}
