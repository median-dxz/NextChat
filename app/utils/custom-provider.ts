import type {
  CustomProviderModel,
  CustomProviderProfile,
} from "../types/model";

export type CustomProviderProfileErrors = Partial<
  Record<"name" | "baseUrl" | "models", string>
>;

export function normalizeOpenAICompatibleBaseUrl(value: string) {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Provider Base URL must be a valid HTTP(S) URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Provider Base URL must be a valid HTTP(S) URL");
  }

  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

export function getOpenAICompatibleRequestPath(baseUrl: string, path: string) {
  const normalizedBaseUrl = normalizeOpenAICompatibleBaseUrl(baseUrl);
  const basePath = new URL(normalizedBaseUrl).pathname.replace(/\/+$/, "");
  let requestPath = path.replace(/^\/+/, "");
  if (/\/v1$/i.test(basePath) && /^v1\//i.test(requestPath)) {
    requestPath = requestPath.slice(3);
  }
  return requestPath;
}

export function joinOpenAICompatibleUrl(baseUrl: string, path: string) {
  const normalizedBaseUrl = normalizeOpenAICompatibleBaseUrl(baseUrl);
  const requestPath = getOpenAICompatibleRequestPath(normalizedBaseUrl, path);
  return `${normalizedBaseUrl}/${requestPath}`;
}

export function getCustomProviderProfileErrors(
  profile: CustomProviderProfile,
  profiles: readonly CustomProviderProfile[],
): CustomProviderProfileErrors {
  const errors: CustomProviderProfileErrors = {};
  const name = profile.name.trim();
  if (!name) {
    errors.name = "Provider name is required";
  } else if (
    profiles.some(
      (item) =>
        item.id !== profile.id &&
        item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
    )
  ) {
    errors.name = "Provider name must be unique";
  }

  try {
    normalizeOpenAICompatibleBaseUrl(profile.baseUrl);
  } catch (error) {
    errors.baseUrl = (error as Error).message;
  }

  const modelIds = new Set<string>();
  if (
    profile.models.some((item) => {
      const model = item.model.trim();
      if (!model || modelIds.has(model)) return true;
      modelIds.add(model);
      return false;
    })
  ) {
    errors.models = "Model IDs must be non-empty and unique per Provider";
  }

  return errors;
}

export function mergeDiscoveredProviderModels(
  currentModels: readonly CustomProviderModel[],
  discoveredModelIds: readonly string[],
) {
  const currentById = new Map(
    currentModels.map((model) => [model.model, model]),
  );
  const merged = new Map<string, CustomProviderModel>();

  currentModels
    .filter((model) => model.source === "manual")
    .forEach((model) => merged.set(model.model, { ...model }));

  Array.from(new Set(discoveredModelIds))
    .sort((a, b) => a.localeCompare(b))
    .forEach((modelId) => {
      const current = currentById.get(modelId);
      merged.set(modelId, {
        model: modelId,
        displayName: current?.displayName,
        enabled: current?.enabled ?? true,
        source: current?.source === "manual" ? "manual" : "remote",
      });
    });

  return Array.from(merged.values()).sort((a, b) =>
    a.model.localeCompare(b.model),
  );
}
