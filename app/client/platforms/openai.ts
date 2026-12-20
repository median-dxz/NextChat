"use client";

import { getClientConfig } from "@/app/config/client";
import {
  ApiPath,
  Azure,
  DEFAULT_MODELS,
  OPENAI_BASE_URL,
  OpenaiPath,
  REQUEST_TIMEOUT_MS,
  ServiceProvider,
} from "@/app/constant";
import { useAccessStore, useAppConfig } from "@/app/store";
import { DalleQuality, DalleStyle, ModelSize } from "@/app/typing";
import {
  getMessageText,
  getTimeoutMSByModel,
  isDalle3 as _isDalle3,
  isVisionModel,
} from "@/app/utils";
import { applyModelOverrides, collectModelsWithDefaultModel } from "@/app/utils/model";
import {
  base64Image2Blob,
  preProcessImageContent,
  streamWithThink,
  uploadImage,
} from "@/app/utils/chat";
import { cloudflareAIGatewayUrl } from "@/app/utils/cloudflare";
import type { Conversation } from "@/app/utils/conversation";
import { fetch } from "@/app/utils/stream";

import Locale from "../../locales";
import type { ChatOptions, LLMModel, LLMUsage, MultimodalContent, SpeechOptions } from "../api";
import { LLMApi } from "../llm-api";
import { chatParameters } from "../chat-parameters";
import { getOpenAICompatibleHeaders } from "../api";
import type { OpenAICompatibleConnection } from "../api";
import { getOpenAICompatibleRequestPath, joinOpenAICompatibleUrl } from "@/app/utils/custom-provider";

export interface OpenAIListModelResponse {
  object: string;
  data: Array<{
    id: string;
    object: string;
    root: string;
  }>;
}

export interface RequestPayload {
  messages: {
    role: "developer" | "system" | "user" | "assistant";
    content: string | MultimodalContent[];
  }[];
  stream?: boolean;
  model: string;
  temperature?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  top_p?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
}

export interface DalleRequestPayload {
  model: string;
  prompt: string;
  response_format: "url" | "b64_json";
  n: number;
  size: ModelSize;
  quality: DalleQuality;
  style: DalleStyle;
}

export type CustomProviderRequestErrorCode =
  "authentication" | "http" | "network" | "response";

export class CustomProviderRequestError extends Error {
  constructor(
    public readonly code: CustomProviderRequestErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CustomProviderRequestError";
  }
}

export class ChatGPTApi extends LLMApi {
  constructor(readonly providerName: "OpenAI" | "Azure" = ServiceProvider.OpenAI, private readonly connection?: OpenAICompatibleConnection) { super(); }
  getHeaders() { return this.connection ? getOpenAICompatibleHeaders(this.connection) : super.getHeaders(); }
  private disableListModels = true;

  path(path: string): string {
    if (this.connection?.mode === "custom") {
      if (getClientConfig()?.isApp) {
        return joinOpenAICompatibleUrl(this.connection.baseUrl, path);
      }
      const requestPath = getOpenAICompatibleRequestPath(
        this.connection.baseUrl,
        path,
      );
      return `/api/proxy/${requestPath}`;
    }

    const accessStore = useAccessStore.getState();

    let baseUrl = this.connection?.baseUrl ?? "";

    const isAzure = path.includes("deployments");
    if (!this.connection && accessStore.useCustomConfig) {
      if (isAzure && !accessStore.isValidAzure()) {
        throw Error("incomplete azure config, please check it in your settings page");
      }

      baseUrl = isAzure ? accessStore.azureUrl : accessStore.openaiUrl;
    }

    if (baseUrl.length === 0) {
      const isApp = !!getClientConfig()?.isApp;
      const apiPath = isAzure ? ApiPath.Azure : ApiPath.OpenAI;
      baseUrl = isApp ? OPENAI_BASE_URL : apiPath;
    }

    if (baseUrl.endsWith("/")) {
      baseUrl = baseUrl.slice(0, baseUrl.length - 1);
    }
    if (!baseUrl.startsWith("http") && !isAzure && !baseUrl.startsWith(ApiPath.OpenAI)) {
      baseUrl = "https://" + baseUrl;
    }

    console.log("[Proxy Endpoint] ", baseUrl, path);

    // try rebuild url, when using cloudflare ai gateway in client
    return cloudflareAIGatewayUrl([baseUrl, path].join("/"));
  }

  async extractMessage(res: any) {
    if (res.error) {
      return "```\n" + JSON.stringify(res, null, 4) + "\n```";
    }
    // dalle3 model return url, using url create image message
    if (res.data) {
      let url = res.data?.at(0)?.url ?? "";
      const b64_json = res.data?.at(0)?.b64_json ?? "";
      if (!url && b64_json) {
        // uploadImage
        url = await uploadImage(base64Image2Blob(b64_json, "image/png"));
      }
      return [
        {
          type: "image_url",
          image_url: {
            url,
          },
        },
      ];
    }
    return res.choices?.at(0)?.message?.content ?? res;
  }

  async speech(options: SpeechOptions): Promise<ArrayBuffer> {
    const requestPayload = {
      model: options.model,
      input: options.input,
      voice: options.voice,
      response_format: options.response_format,
      speed: options.speed,
    };

    console.log("[Request] openai speech payload: ", requestPayload);

    const controller = new AbortController();
    options.onController?.(controller);

    try {
      const speechPath = this.path(OpenaiPath.SpeechPath);
      const speechPayload = {
        method: "POST",
        body: JSON.stringify(requestPayload),
        signal: controller.signal,
        headers: this.getHeaders(),
      };

      // make a fetch request
      const requestTimeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      const res = await fetch(speechPath, speechPayload);
      clearTimeout(requestTimeoutId);
      return await res.arrayBuffer();
    } catch (e) {
      console.log("[Request] failed to make a speech request", e);
      throw e;
    }
  }

  async chat(options: ChatOptions) {
    const modelConfig = options.config;

    let requestPayload: RequestPayload | DalleRequestPayload;

    const isDalle3 = _isDalle3(options.config.model);
    const isO1OrO3 =
      options.config.model.startsWith("o1") ||
      options.config.model.startsWith("o3") ||
      options.config.model.startsWith("o4-mini");
    const isGpt5 = options.config.model.startsWith("gpt-5");
    if (isDalle3) {
      const lastMessage = options.messages.at(-1);
      const prompt = lastMessage ? getMessageText(lastMessage.content) : "";
      requestPayload = {
        model: options.config.model,
        prompt,
        // URLs are only valid for 60 minutes after the image has been generated.
        response_format: "b64_json", // using b64_json, and save image in CacheStorage
        n: 1,
        size: options.config?.size ?? "1024x1024",
        quality: options.config?.quality ?? "standard",
        style: options.config?.style ?? "vivid",
      };
    } else {
      const visionModel = isVisionModel(options.config.model);
      const messages: RequestPayload["messages"] = [];
      for (const v of options.messages) {
        const content = visionModel
          ? await preProcessImageContent(v.content)
          : getMessageText(v.content);
        const role = v.role;
        if (!(isO1OrO3 && role === "system")) messages.push({ role, content });
      }

      const chatRequestPayload: RequestPayload = {
        ...chatParameters(this.providerName, modelConfig, { isO1OrO3, isGpt5 }),
        messages,
        stream: options.config.stream,
        model: modelConfig.model,
        // max_tokens: Math.max(modelConfig.max_tokens, 1024),
        // Please do not ask me why not send max_tokens, no reason, this param is just shit, I dont want to explain anymore.
      };

      if (isGpt5) {
        // Remove max_tokens if present
        delete chatRequestPayload.max_tokens;
        // Add max_completion_tokens (or max_completion_tokens if that's what you meant)
        chatRequestPayload.max_completion_tokens = modelConfig.max_tokens;
      } else if (isO1OrO3) {
        // by default the o1/o3 models will not attempt to produce output that includes markdown formatting
        // manually add "Formatting re-enabled" developer message to encourage markdown inclusion in model responses
        // (https://learn.microsoft.com/en-us/azure/ai-services/openai/how-to/reasoning?tabs=python-secure#markdown-output)
        chatRequestPayload.messages.unshift({
          role: "developer",
          content: "Formatting re-enabled",
        });

        // o1/o3 uses max_completion_tokens to control the number of tokens (https://platform.openai.com/docs/guides/reasoning#controlling-costs)
        chatRequestPayload.max_completion_tokens = modelConfig.max_tokens;
      }

      // add max_tokens to vision model
      if (visionModel && !isO1OrO3 && !isGpt5) {
        chatRequestPayload.max_tokens = modelConfig.max_tokens;
      }
      requestPayload = chatRequestPayload;
    }

    console.log("[Request] openai payload: ", requestPayload);

    const shouldStream = !isDalle3 && !!options.config.stream;
    const controller = new AbortController();
    options.onController?.(controller);

    try {
      let chatPath = "";
      if (this.providerName === ServiceProvider.Azure) {
        // find model, and get displayName as deployName
        const { models: configModels, customModels: configCustomModels } = useAppConfig.getState();
        const {
          defaultModel,
          customModels: accessCustomModels,
          useCustomConfig,
        } = useAccessStore.getState();
        const locallyOverriddenModels = applyModelOverrides(
          configModels,
          configCustomModels,
        );
        const models = collectModelsWithDefaultModel(
          locallyOverriddenModels,
          accessCustomModels,
          defaultModel,
        );
        const model = models.find(
          (model) =>
            model.name === modelConfig.model &&
            model?.provider?.providerName === ServiceProvider.Azure,
        );
        chatPath = this.path(
          (isDalle3 ? Azure.ImagePath : Azure.ChatPath)(
            (model?.displayName ?? model?.name) as string,
            useCustomConfig ? useAccessStore.getState().azureApiVersion : "",
          ),
        );
      } else {
        chatPath = this.path(isDalle3 ? OpenaiPath.ImagePath : OpenaiPath.ChatPath);
      }
      if (shouldStream) {
        let index = -1;
        const tools = options.tools?.definitions ?? [];
        const funcs = options.tools?.handlers ?? {};
        streamWithThink(
          chatPath,
          requestPayload,
          this.getHeaders(),
          tools as any,
          funcs,
          controller,
          // parseSSE
          (text: string, runTools: Conversation.MessageTool[]) => {
            // console.log("parseSSE", text, runTools);
            const json = JSON.parse(text);
            const choices = json.choices as Array<{
              delta: {
                content: string;
                tool_calls: Conversation.MessageTool[];
                reasoning_content: string | null;
              };
            }>;

            if (!choices?.length) return { isThinking: false, content: "" };

            const tool_calls = choices[0]?.delta?.tool_calls;
            if (tool_calls?.length > 0) {
              const id = tool_calls[0]?.id;
              const args = tool_calls[0]?.function?.arguments;
              if (id) {
                index += 1;
                runTools.push({
                  id,
                  type: tool_calls[0]?.type,
                  function: {
                    name: tool_calls[0]?.function?.name as string,
                    arguments: args,
                  },
                });
              } else {
                // @ts-ignore
                runTools[index]["function"]["arguments"] += args;
              }
            }

            const reasoning = choices[0]?.delta?.reasoning_content;
            const content = choices[0]?.delta?.content;

            // Skip if both content and reasoning_content are empty or null
            if ((!reasoning || reasoning.length === 0) && (!content || content.length === 0)) {
              return {
                isThinking: false,
                content: "",
              };
            }

            if (reasoning && reasoning.length > 0) {
              return {
                isThinking: true,
                content: reasoning,
              };
            } else if (content && content.length > 0) {
              return {
                isThinking: false,
                content: content,
              };
            }

            return {
              isThinking: false,
              content: "",
            };
          },
          // processToolMessage, include tool_calls message and tool call results
          (requestPayload: RequestPayload, toolCallMessage: any, toolCallResult: any[]) => {
            // reset index value
            index = -1;
            // @ts-ignore
            requestPayload?.messages?.splice(
              // @ts-ignore
              requestPayload?.messages?.length,
              0,
              toolCallMessage,
              ...toolCallResult,
            );
          },
          options,
        );
      } else {
        const chatPayload = {
          method: "POST",
          body: JSON.stringify(requestPayload),
          signal: controller.signal,
          headers: this.getHeaders(),
        };

        // make a fetch request
        const requestTimeoutId = setTimeout(
          () => controller.abort(),
          getTimeoutMSByModel(options.config.model),
        );

        const res = await fetch(chatPath, chatPayload);
        clearTimeout(requestTimeoutId);

        const resJson = await res.json();
        const message = await this.extractMessage(resJson);
        options.onFinish(message, res);
      }
    } catch (e) {
      console.log("[Request] failed to make a chat request", e);
      options.onError?.(e as Error);
    }
  }
  async usage() {
    const formatDate = (d: Date) =>
      `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, "0")}-${d.getDate().toString().padStart(2, "0")}`;
    const ONE_DAY = 1 * 24 * 60 * 60 * 1000;
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startDate = formatDate(startOfMonth);
    const endDate = formatDate(new Date(Date.now() + ONE_DAY));

    const [used, subs] = await Promise.all([
      fetch(
        this.path(
          `${OpenaiPath.UsagePath}?start_date=${startDate}&end_date=${endDate}`,
        ),
        {
          method: "GET",
          headers: this.getHeaders(),
        },
      ),
      fetch(this.path(OpenaiPath.SubsPath), {
        method: "GET",
        headers: this.getHeaders(),
      }),
    ]);

    if (used.status === 401) {
      throw new Error(Locale.Error.Unauthorized);
    }

    if (!used.ok || !subs.ok) {
      throw new Error("Failed to query usage from openai");
    }

    const response = (await used.json()) as {
      total_usage?: number;
      error?: {
        type: string;
        message: string;
      };
    };

    const total = (await subs.json()) as {
      hard_limit_usd?: number;
    };

    if (response.error && response.error.type) {
      throw Error(response.error.message);
    }

    if (response.total_usage) {
      response.total_usage = Math.round(response.total_usage) / 100;
    }

    if (total.hard_limit_usd) {
      total.hard_limit_usd = Math.round(total.hard_limit_usd * 100) / 100;
    }

    return {
      used: response.total_usage,
      total: total.hard_limit_usd,
    } as LLMUsage;
  }

  async models(): Promise<LLMModel[]> {
    if (this.connection?.mode !== "custom") {
      return DEFAULT_MODELS.slice();
    }

    let res: Response;
    try {
      res = await fetch(this.path(OpenaiPath.ListModelPath), {
        method: "GET",
        headers: this.getHeaders(),
      });
    } catch {
      throw new CustomProviderRequestError(
        "network",
        "Unable to fetch models. Check the address, service availability, CORS, and proxy settings.",
      );
    }

    if (res.status === 401 || res.status === 403) {
      throw new CustomProviderRequestError(
        "authentication",
        "Provider authentication failed",
      );
    }
    if (!res.ok) {
      throw new CustomProviderRequestError(
        "http",
        `Unable to fetch models (HTTP ${res.status})`,
      );
    }

    let response: unknown;
    try {
      response = await res.json();
    } catch {
      throw new CustomProviderRequestError(
        "response",
        "Incompatible model list response",
      );
    }
    const data = (response as { data?: unknown })?.data;
    if (
      !Array.isArray(data) ||
      !data.every(
        (item) =>
          typeof (item as { id?: unknown })?.id === "string" &&
          (item as { id: string }).id.trim().length > 0,
      )
    ) {
      throw new CustomProviderRequestError(
        "response",
        "Incompatible model list response",
      );
    }

    const modelIds = Array.from(
      new Set(data.map((item) => (item as { id: string }).id)),
    ).sort((a, b) => a.localeCompare(b));
    console.log("[Models]", modelIds);

    return modelIds.map((model, index) => ({
      name: model,
      available: true,
      sorted: index,
      provider: {
        id: this.connection!.provider.id,
        providerName: this.connection!.provider.name,
        providerType: "custom",
        sorted: 0,
      },
    }));
  }
}
export { OpenaiPath };
