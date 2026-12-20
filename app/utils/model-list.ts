import type { LLMModel } from "../client/api";

export type ModelKey = readonly [providerId: string, modelId: string];

export function sameModel([p, m]: ModelKey, [otherProvider, otherModel]: ModelKey) {
  return p === otherProvider && m === otherModel;
}

export function mergeModelLists(base: readonly LLMModel[], overrides: readonly LLMModel[]) {
  const providers = new Map<string, Map<string, LLMModel>>();
  for (const model of [...base, ...overrides]) {
    const id = model.provider.id;
    const models = providers.get(id) ?? new Map<string, LLMModel>();
    models.set(model.name, model);
    providers.set(id, models);
  }
  return Array.from(providers.values()).flatMap((models) => Array.from(models.values()));
}
