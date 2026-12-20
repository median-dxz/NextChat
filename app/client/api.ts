import type { Conversation } from "@/app/utils/conversation";

import { ServiceProvider, type ServiceProviderName } from "../constant";
import type { ChatParameters } from "./chat-parameters";
import type { ModelType } from "../store/config";
import { getClientConfig } from "../config/client";
import { ACCESS_CODE_PREFIX, OPENAI_BASE_URL } from "../constant";
import { useAccessStore } from "../store/access";
import { ChatGPTApi, DalleRequestPayload } from "./platforms/openai";
import { GeminiProApi } from "./platforms/google";
import { ClaudeApi } from "./platforms/anthropic";
import { ErnieApi } from "./platforms/baidu";
import { DoubaoApi } from "./platforms/bytedance";
import { QwenApi } from "./platforms/alibaba";
import { HunyuanApi } from "./platforms/tencent";
import { MoonshotApi } from "./platforms/moonshot";
import { SparkApi } from "./platforms/iflytek";
import { DeepSeekApi } from "./platforms/deepseek";
import { XAIApi } from "./platforms/xai";
import { ChatGLMApi } from "./platforms/glm";
import { SiliconflowApi } from "./platforms/siliconflow";
import { Ai302Api } from "./platforms/ai302";
import { LLMApi } from "./llm-api";

export { LLMApi } from "./llm-api";
import { getBearerToken, validString } from "./provider-headers";
export { getBearerToken, validString } from "./provider-headers";
import type { CustomProviderProfile, OpenAICompatibleConnection, ProviderReference } from "../types/model";
import { normalizeOpenAICompatibleBaseUrl } from "../utils/custom-provider";
import { resolveLegacyProviderId } from "../utils/model";
export type { ModelReference, OpenAICompatibleConnection, ProviderReference } from "../types/model";


export const Models = ["gpt-3.5-turbo", "gpt-4"] as const;
export const TTSModels = ["tts-1", "tts-1-hd"] as const;
export type ChatModel = ModelType;

export type MultimodalContent = Conversation.ContentPart;

export interface MultimodalContentForAlibaba {
  text?: string;
  image?: string;
}

export interface LLMConfig {
  chatParameters?: ChatParameters;
  model: string;
  providerId: string;
  providerName: string;
  temperature: number;
  top_p: number;
  max_tokens: number;
  stream?: boolean;
  presence_penalty: number;
  frequency_penalty: number;
  size?: DalleRequestPayload["size"];
  quality?: DalleRequestPayload["quality"];
  style?: DalleRequestPayload["style"];
}

export interface SpeechOptions {
  model: string;
  input: string;
  voice: string;
  response_format?: string;
  speed?: number;
  onController?: (controller: AbortController) => void;
}

export interface ChatToolDefinition {
  type: string;
  function: {
    name: string;
    description?: string;
    parameters: object;
  };
}

export interface ChatTools {
  definitions: ChatToolDefinition[];
  handlers: Record<string, Function>;
}

export interface ChatOptions {
  messages: Conversation.MessageInput[];
  config: LLMConfig;
  tools?: ChatTools;

  onUpdate?: (message: string, chunk: string) => void;
  onReasoningUpdate?: (reasoning: string, chunk: string) => void;
  onFinish: (message: string, responseRes: Response) => void;
  onError?: (err: Error) => void;
  onController?: (controller: AbortController) => void;
  onBeforeTool?: (tool: Conversation.MessageTool) => void;
  onAfterTool?: (tool: Conversation.MessageTool) => void;
}

export interface LLMUsage {
  used: number;
  total: number;
}

export interface LLMModel {
  name: string;
  displayName?: string;
  available: boolean;
  provider: LLMModelProvider;
  sorted: number;
}

export interface LLMModelProvider {
  id: string;
  providerName: string;
  providerType: string;
  sorted: number;
}

export class ClientApi {
  public llm: LLMApi;

  constructor(provider: ServiceProviderName = ServiceProvider.OpenAI, connection?: OpenAICompatibleConnection) {
    switch (provider) {
      case ServiceProvider.Google:
        this.llm = new GeminiProApi();
        break;
      case ServiceProvider.Anthropic:
        this.llm = new ClaudeApi();
        break;
      case ServiceProvider.Baidu:
        this.llm = new ErnieApi();
        break;
      case ServiceProvider.ByteDance:
        this.llm = new DoubaoApi();
        break;
      case ServiceProvider.Alibaba:
        this.llm = new QwenApi();
        break;
      case ServiceProvider.Tencent:
        this.llm = new HunyuanApi();
        break;
      case ServiceProvider.Moonshot:
        this.llm = new MoonshotApi();
        break;
      case ServiceProvider.Iflytek:
        this.llm = new SparkApi();
        break;
      case ServiceProvider.DeepSeek:
        this.llm = new DeepSeekApi();
        break;
      case ServiceProvider.XAI:
        this.llm = new XAIApi();
        break;
      case ServiceProvider.ChatGLM:
        this.llm = new ChatGLMApi();
        break;
      case ServiceProvider.SiliconFlow:
        this.llm = new SiliconflowApi();
        break;
      case ServiceProvider["302.AI"]:
        this.llm = new Ai302Api();
        break;
      case ServiceProvider.OpenAI:
      case ServiceProvider.Azure:
        this.llm = new ChatGPTApi(provider, connection);
        break;
      case ServiceProvider.Stability:
        throw new Error(`Unsupported chat provider: ${provider}`);
      default: {
        const unsupported: never = provider;
        throw new Error(`Unsupported service provider: ${unsupported}`);
      }
    }
  }

  config() {}

  prompts() {}

  masks() {}
}
export function getOpenAICompatibleHeaders(
  connection: OpenAICompatibleConnection,
  ignoreHeaders = false,
) {
  const headers: Record<string, string> = ignoreHeaders
    ? {}
    : {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
  const isAzure = connection.provider.id === "azure";

  if (connection.mode === "custom" && !getClientConfig()?.isApp) {
    headers["X-Base-URL"] = connection.baseUrl;
    headers["X-Provider-Mode"] = "custom";
  }
  if (connection.apiKey) {
    headers[isAzure ? "api-key" : "Authorization"] = getBearerToken(
      connection.apiKey,
      isAzure,
    );
  } else if (connection.mode === "builtin") {
    const accessStore = useAccessStore.getState();
    if (
      accessStore.enabledAccessControl() &&
      validString(accessStore.accessCode)
    ) {
      headers.Authorization = getBearerToken(
        ACCESS_CODE_PREFIX + accessStore.accessCode,
      );
    }
  }

  return headers;
}

function freezeConnection(
  connection: OpenAICompatibleConnection,
): OpenAICompatibleConnection {
  return Object.freeze({
    ...connection,
    provider: Object.freeze({ ...connection.provider }),
  });
}

function createBuiltinOpenAIConnection(
  provider: ProviderReference,
): OpenAICompatibleConnection {
  const accessStore = useAccessStore.getState();
  const isApp = !!getClientConfig()?.isApp;
  const isAzure = provider.id === "azure";
  const configuredBaseUrl = isAzure
    ? accessStore.azureUrl
    : accessStore.openaiUrl;
  const defaultBaseUrl = isApp
    ? OPENAI_BASE_URL
    : isAzure
      ? "/api/azure"
      : "/api/openai";
  const baseUrl =
    accessStore.useCustomConfig && configuredBaseUrl
      ? configuredBaseUrl
      : defaultBaseUrl;

  return freezeConnection({
    provider,
    baseUrl,
    apiKey: isAzure ? accessStore.azureApiKey : accessStore.openaiApiKey,
    mode: "builtin",
  });
}

export function createCustomProviderClient(
  profile: Pick<CustomProviderProfile, "id" | "name" | "baseUrl" | "apiKey">,
) {
  const connection = freezeConnection({
    provider: { id: profile.id, name: profile.name },
    baseUrl: normalizeOpenAICompatibleBaseUrl(profile.baseUrl),
    apiKey: profile.apiKey,
    mode: "custom",
  });
  return new ClientApi(ServiceProvider.OpenAI, connection);
}

export class CustomProviderUnavailableError extends Error {
  constructor(provider: ProviderReference, reason: "missing" | "disabled") {
    super(
      reason === "disabled"
        ? `Provider "${provider.name}" is disabled. Open model settings and choose or enable a Provider.`
        : `Provider "${provider.name}" no longer exists. Open model settings and choose another Provider.`,
    );
    this.name = "CustomProviderUnavailableError";
  }
}

export function getClientApi(provider: ProviderReference): ClientApi;
export function getClientApi(provider?: ServiceProvider): ClientApi;
export function getClientApi(
  provider: ProviderReference | ServiceProvider = ServiceProvider.OpenAI,
): ClientApi {
  const reference =
    typeof provider === "string"
      ? { id: resolveLegacyProviderId(provider), name: provider }
      : provider;

  if (reference.id.startsWith("custom:")) {
    const profile = useAccessStore
      .getState()
      .customProviders.find((item) => item.id === reference.id);
    if (!profile) {
      throw new CustomProviderUnavailableError(reference, "missing");
    }
    if (!profile.enabled) {
      throw new CustomProviderUnavailableError(reference, "disabled");
    }
    return createCustomProviderClient(profile);
  }

  switch (reference.id) {
    case "google":
      return new ClientApi(ServiceProvider.Google);
    case "anthropic":
      return new ClientApi(ServiceProvider.Anthropic);
    case "baidu":
      return new ClientApi(ServiceProvider.Baidu);
    case "bytedance":
      return new ClientApi(ServiceProvider.ByteDance);
    case "alibaba":
      return new ClientApi(ServiceProvider.Alibaba);
    case "tencent":
      return new ClientApi(ServiceProvider.Tencent);
    case "moonshot":
      return new ClientApi(ServiceProvider.Moonshot);
    case "iflytek":
      return new ClientApi(ServiceProvider.Iflytek);
    case "deepseek":
      return new ClientApi(ServiceProvider.DeepSeek);
    case "xai":
      return new ClientApi(ServiceProvider.XAI);
    case "chatglm":
      return new ClientApi(ServiceProvider.ChatGLM);
    case "siliconflow":
      return new ClientApi(ServiceProvider.SiliconFlow);
    case "ai302":
      return new ClientApi(ServiceProvider["302.AI"]);
    default:
      return new ClientApi(
        reference.id === "azure" ? ServiceProvider.Azure : ServiceProvider.OpenAI,
        createBuiltinOpenAIConnection(reference),
      );
  }
}
