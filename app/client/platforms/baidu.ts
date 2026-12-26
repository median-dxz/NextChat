"use client";
import { ApiPath, Baidu, BAIDU_BASE_URL, ServiceProvider } from "@/app/constant";
import { useAccessStore } from "@/app/store";
import { getAccessToken } from "@/app/utils/baidu";

import type { ChatOptions, LLMModel, MultimodalContent, SpeechOptions } from "../api";
import { LLMApi } from "../llm-api";
import Locale from "../../locales";
import { EventStreamContentType, fetchEventSource } from "@fortaine/fetch-event-source";
import { createStreamBuffer } from "@/app/utils/stream-buffer";
import { prettyObject } from "@/app/utils/format";
import { getClientConfig } from "@/app/config/client";
import { getMessageText, getTimeoutMSByModel } from "@/app/utils";
import { fetch } from "@/app/utils/stream";
import { toBaiduRole } from "./roles";

export interface OpenAIListModelResponse {
  object: string;
  data: Array<{
    id: string;
    object: string;
    root: string;
  }>;
}

interface RequestPayload {
  messages: {
    role: "system" | "user" | "assistant";
    content: string | MultimodalContent[];
  }[];
  stream?: boolean;
  model: string;
  temperature: number;
  presence_penalty: number;
  frequency_penalty: number;
  top_p: number;
  max_tokens?: number;
}

export class ErnieApi extends LLMApi {
  readonly providerName = ServiceProvider.Baidu;
  path(path: string): string {
    const accessStore = useAccessStore.getState();

    let baseUrl = "";

    if (accessStore.useCustomConfig) {
      baseUrl = accessStore.baiduUrl;
    }

    if (baseUrl.length === 0) {
      const isApp = !!getClientConfig()?.isApp;
      // do not use proxy for baidubce api
      baseUrl = isApp ? BAIDU_BASE_URL : ApiPath.Baidu;
    }

    if (baseUrl.endsWith("/")) {
      baseUrl = baseUrl.slice(0, baseUrl.length - 1);
    }
    if (!baseUrl.startsWith("http") && !baseUrl.startsWith(ApiPath.Baidu)) {
      baseUrl = "https://" + baseUrl;
    }

    console.log("[Proxy Endpoint] ", baseUrl, path);

    return [baseUrl, path].join("/");
  }

  speech(options: SpeechOptions): Promise<ArrayBuffer> {
    throw new Error("Method not implemented.");
  }

  async chat(options: ChatOptions) {
    const messages: RequestPayload["messages"] = options.messages.map((v) => ({
      // "error_code": 336006, "error_msg": "the role of message with even index in the messages must be user or function",
      role: toBaiduRole(v.role),
      content: getMessageText(v.content),
    }));

    // "error_code": 336006, "error_msg": "the length of messages must be an odd number",
    if (messages.length % 2 === 0) {
      if (messages.at(0)?.role === "user") {
        messages.splice(1, 0, {
          role: "assistant",
          content: " ",
        });
      } else {
        messages.unshift({
          role: "user",
          content: " ",
        });
      }
    }

    const modelConfig = options.config;

    const shouldStream = !!options.config.stream;
    const requestPayload: RequestPayload = {
      messages,
      stream: shouldStream,
      model: modelConfig.model,
      temperature: modelConfig.temperature,
      presence_penalty: modelConfig.presence_penalty,
      frequency_penalty: modelConfig.frequency_penalty,
      top_p: modelConfig.top_p,
    };

    console.log("[Request] Baidu payload: ", requestPayload);

    const controller = new AbortController();
    options.onController?.(controller);

    try {
      let chatPath = this.path(Baidu.ChatPath(modelConfig.model));

      // getAccessToken can not run in browser, because cors error
      if (!!getClientConfig()?.isApp) {
        const accessStore = useAccessStore.getState();
        if (accessStore.useCustomConfig) {
          if (accessStore.isValidBaidu()) {
            const { access_token } = await getAccessToken(
              accessStore.baiduApiKey,
              accessStore.baiduSecretKey,
            );
            chatPath = `${chatPath}${chatPath.includes("?") ? "&" : "?"}access_token=${access_token}`;
          }
        }
      }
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

      if (shouldStream) {
        const buffer = createStreamBuffer(options.onUpdate);
        let finished = false;
        let responseRes: Response;

        const finish = (responseText?: string) => {
          if (finished) return;
          finished = true;
          const { content } = buffer.finish();
          options.onFinish(responseText ?? content, responseRes);
        };

        controller.signal.onabort = () => finish();

        fetchEventSource(chatPath, {
          fetch: fetch as any,
          ...chatPayload,
          async onopen(res) {
            clearTimeout(requestTimeoutId);
            const contentType = res.headers.get("content-type");
            console.log("[Baidu] request response content type: ", contentType);
            responseRes = res;
            if (contentType?.startsWith("text/plain")) {
              return finish(await res.clone().text());
            }

            if (
              !res.ok ||
              !res.headers.get("content-type")?.startsWith(EventStreamContentType) ||
              res.status !== 200
            ) {
              const responseTexts: string[] = [];
              let extraInfo = await res.clone().text();
              try {
                const resJson = await res.clone().json();
                extraInfo = prettyObject(resJson);
              } catch {}

              if (res.status === 401) {
                responseTexts.push(Locale.Error.Unauthorized);
              }

              if (extraInfo) {
                responseTexts.push(extraInfo);
              }

              return finish(responseTexts.join("\n\n"));
            }
          },
          onmessage(msg) {
            if (msg.data === "[DONE]" || finished) {
              return finish();
            }
            const text = msg.data;
            let delta: string | undefined;
            try {
              const json = JSON.parse(text);
              delta = json?.result;
            } catch (e) {
              console.error("[Request] parse error", text, msg);
              return;
            }
            if (delta) buffer.push(delta);
          },
          onclose() {
            finish();
          },
          onerror(e) {
            if (!finished) {
              finished = true;
              buffer.finish();
              options.onError?.(e);
            }
            throw e;
          },
          openWhenHidden: true,
        });
      } else {
        const res = await fetch(chatPath, chatPayload);
        clearTimeout(requestTimeoutId);

        const resJson = await res.json();
        const message = resJson?.result;
        options.onFinish(message, res);
      }
    } catch (e) {
      console.log("[Request] failed to make a chat request", e);
      options.onError?.(e as Error);
    }
  }
  async usage() {
    return {
      used: 0,
      total: 0,
    };
  }

  async models(): Promise<LLMModel[]> {
    return [];
  }
}
export { Baidu };
