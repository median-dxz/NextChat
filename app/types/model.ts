export interface ProviderReference {
  id: string;
  name: string;
}

export interface ModelReference {
  model: string;
  providerId: string;
  providerName: string;
}

export interface ModelOverrideConfig {
  defaultAvailable: boolean;
  models: ModelOverride[];
}

export interface ModelOverride {
  model: string;
  providerId?: string;
  providerName?: string;
  available?: boolean;
  displayName?: string;
}

export interface CustomProviderProfile {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  models: CustomProviderModel[];
  lastFetchedAt?: number;
}

export interface CustomProviderModel {
  model: string;
  displayName?: string;
  enabled: boolean;
  source: "remote" | "manual";
}

export interface OpenAICompatibleConnection {
  provider: ProviderReference;
  baseUrl: string;
  apiKey: string;
  mode: "builtin" | "custom";
}
