import type { ChatOptions, ChatTools, ClientApi, MultimodalContent } from "../client/api";
import {
  DEFAULT_INPUT_TEMPLATE,
  DEFAULT_MODELS,
  DEFAULT_SYSTEM_TEMPLATE,
  KnowledgeCutOffDate,
  MCP_SYSTEM_TEMPLATE,
  MCP_TOOLS_TEMPLATE,
  ServiceProvider,
  type ServiceProviderName,
} from "../constant";
import { getLang } from "../locales";
import { getAllTools, isMcpEnabled } from "../mcp/actions";
import { Conversation } from "../utils/conversation";
import { prettyObject } from "../utils/format";
import { useChatControllerStore } from "./chat-controller";
import type { ChatSession } from "./chat-types";
import type { ModelConfig } from "./config";

export type ChatRunCommand =
  | {
      kind: "input";
      sessionId: string;
      content: string;
      attachImages?: string[];
      isMcpResponse?: boolean;
    }
  | {
      kind: "retry";
      sessionId: string;
      sourceNodeId: string;
    };

export type ChatRunResult =
  | {
      status: "completed";
      sessionId: string;
      userNodeId: string;
      assistantNodeId: string;
    }
  | {
      status: "cancelled";
      sessionId: string;
      userNodeId: string;
      assistantNodeId: string;
    }
  | {
      status: "failed";
      sessionId: string;
      userNodeId: string;
      assistantNodeId: string;
      error: Error;
    };

export interface ChatRunHandle {
  readonly sessionId: string;
  readonly userNodeId: string;
  readonly assistantNodeId: string;
  cancel(): void;
  readonly completion: Promise<ChatRunResult>;
}

export interface AssistantCommitted {
  sessionId: string;
  userNodeId: string;
  assistantNodeId: string;
}

export interface ChatCompletionEffects {
  dispatch(event: AssistantCommitted): void;
}

export interface ChatOrchestratorDependencies {
  withStructure<T>(sessionId: string, action: (session: ChatSession) => T | Promise<T>): Promise<T>;
  getSession(sessionId: string): ChatSession | undefined;
  updateSession(sessionId: string, updater: () => ChatSession): void;
  updateNode(
    sessionId: string,
    nodeId: string,
    updater: (draft: Conversation.NodeDraft) => void,
  ): void;
  createClient(providerName: ServiceProviderName): ClientApi;
  resolveTools(pluginIds: string[]): ChatTools | undefined;
  completionEffects: ChatCompletionEffects;
}

export interface ChatOrchestrator {
  /** Starts a new chat run based on the provided command. */
  start(command: ChatRunCommand): Promise<ChatRunHandle>;
}

type ProviderRunResult =
  | { status: "completed"; message: string }
  | { status: "cancelled" }
  | { status: "failed"; error: Error };

interface ProviderRun {
  cancel(): void;
  completion: Promise<ProviderRunResult>;
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error));
}

function startProviderRun(
  api: ClientApi,
  options: Omit<ChatOptions, "onFinish"> & {
    onFinish?: ChatOptions["onFinish"];
  },
): ProviderRun {
  let controller: AbortController | undefined;
  let cancelRequested = false;
  let settled = false;
  let resolveCompletion!: (result: ProviderRunResult) => void;

  const completion = new Promise<ProviderRunResult>((resolve) => {
    resolveCompletion = resolve;
  });

  const settle = (result: ProviderRunResult) => {
    if (settled) {
      return;
    }

    settled = true;
    resolveCompletion(result);
  };

  const whileRunning = <Args extends unknown[]>(callback?: (...args: Args) => void) => {
    return (...args: Args) => {
      if (!settled) {
        callback?.(...args);
      }
    };
  };

  try {
    const invocation = api.llm.chat({
      ...options,
      onUpdate: whileRunning(options.onUpdate),
      onBeforeTool: whileRunning(options.onBeforeTool),
      onAfterTool: whileRunning(options.onAfterTool),

      onFinish(message, response) {
        if (settled) {
          return;
        }

        if (!response.ok) {
          settle({
            status: "failed",
            error: new Error(message || `Provider request failed (${response.status})`),
          });

          return;
        }

        options.onFinish?.(message, response);
        settle(cancelRequested ? { status: "cancelled" } : { status: "completed", message });
      },

      onError(error) {
        if (settled) {
          return;
        }

        options.onError?.(error);

        settle(
          cancelRequested ? { status: "cancelled" } : { status: "failed", error: asError(error) },
        );
      },

      onController(nextController) {
        controller = nextController;
        options.onController?.(nextController);

        if (cancelRequested) {
          nextController.abort();
        }
      },
    });

    void Promise.resolve(invocation).catch((error) => {
      settle(
        cancelRequested ? { status: "cancelled" } : { status: "failed", error: asError(error) },
      );
    });
  } catch (error) {
    settle({ status: "failed", error: asError(error) });
  }

  return {
    cancel() {
      if (settled) {
        return;
      }

      cancelRequested = true;
      controller?.abort();
      settle({ status: "cancelled" });
    },

    completion,
  };
}

function fillTemplateWith(input: string, modelConfig: ModelConfig) {
  const cutoff = KnowledgeCutOffDate[modelConfig.model] ?? KnowledgeCutOffDate.default;
  const modelInfo = DEFAULT_MODELS.find((model) => model.name === modelConfig.model);
  const serviceProvider = modelInfo?.provider.providerName ?? ServiceProvider.OpenAI;

  const vars = {
    ServiceProvider: serviceProvider,
    cutoff,
    model: modelConfig.model,
    time: new Date().toString(),
    lang: getLang(),
    input,
  };

  let output = modelConfig.template ?? DEFAULT_INPUT_TEMPLATE;

  if (input.startsWith(output)) {
    output = "";
  }

  if (!output.includes("{{input}}")) {
    output += "\n{{input}}";
  }

  Object.entries(vars).forEach(([name, value]) => {
    output = output.replace(new RegExp(`{{${name}}}`, "g"), value.toString());
  });

  return output;
}

async function getMcpSystemPrompt() {
  const tools = await getAllTools();
  let toolsText = "";

  tools.forEach((client) => {
    if (!client.tools) {
      return;
    }

    toolsText += MCP_TOOLS_TEMPLATE.replace("{{ clientId }}", client.clientId).replace(
      "{{ tools }}",
      client.tools.tools.map((tool: object) => JSON.stringify(tool, null, 2)).join("\n"),
    );
  });

  return MCP_SYSTEM_TEMPLATE.replace("{{ MCP_TOOLS }}", toolsText);
}

async function resolveSystemInputs(modelConfig: ModelConfig): Promise<Conversation.MessageInput[]> {
  const shouldInjectSystemPrompts =
    modelConfig.enableInjectSystemPrompts &&
    (modelConfig.model.startsWith("gpt-") || modelConfig.model.startsWith("chatgpt-"));

  const mcpEnabled = await isMcpEnabled();
  const mcpSystemPrompt = mcpEnabled ? await getMcpSystemPrompt() : "";

  if (shouldInjectSystemPrompts) {
    return [
      {
        role: "system",
        content:
          fillTemplateWith("", {
            ...modelConfig,
            template: DEFAULT_SYSTEM_TEMPLATE,
          }) + mcpSystemPrompt,
      },
    ];
  }

  return mcpEnabled ? [{ role: "system", content: mcpSystemPrompt }] : [];
}

function prepareInput(
  command: Extract<ChatRunCommand, { kind: "input" }>,
  modelConfig: ModelConfig,
) {
  if (command.isMcpResponse) {
    return command.content;
  }

  if (command.attachImages?.length) {
    return [
      ...(command.content ? [{ type: "text" as const, text: command.content }] : []),
      ...command.attachImages.map((url) => ({
        type: "image_url" as const,
        image_url: { url },
      })),
    ] satisfies MultimodalContent[];
  }

  return fillTemplateWith(command.content, modelConfig);
}

export function createChatOrchestrator(
  dependencies: ChatOrchestratorDependencies,
): ChatOrchestrator {
  const { updateNode } = dependencies;

  return {
    async start(command) {
      const initialSession = dependencies.getSession(command.sessionId);

      if (!initialSession) {
        throw new Error("Chat session no longer exists");
      }

      const modelConfig = initialSession.mask.modelConfig;
      const systemInputs = await resolveSystemInputs(modelConfig);

      if (command.kind === "retry") {
        const currentSession = dependencies.getSession(command.sessionId);

        if (!currentSession) {
          throw new Error("Chat session no longer exists");
        }

        const current = Conversation(currentSession.conversation);
        const target = current.node(command.sourceNodeId);
        const source = target.value.role === "assistant" && target.parent ? target.parent : target;
        const response = source.sameLevelSuccessor?.value;

        if (response?.role === "assistant") {
          await useChatControllerStore.getState().cancel(command.sessionId, response.id);
        }
      }

      const { session, assembly, userNodeId, assistantNodeId } = await dependencies.withStructure(
        command.sessionId,
        (session) => {
          let userNodeId!: string;
          let assistantNodeId!: string;

          const conversation = Conversation.mutate(session.conversation, (tree) => {
            let responseId: string | undefined;

            if (command.kind === "retry") {
              const target = tree.node(command.sourceNodeId);
              const source =
                target.value.role === "assistant" && target.parent ? target.parent : target;

              if (source.value.role !== "user") {
                throw new Error("Retry requires a user message");
              }

              userNodeId = source.value.id;
              const successor = source.sameLevelSuccessor?.value;

              if (successor?.role === "assistant") {
                responseId = successor.id;
              }

              tree.moveCursor(userNodeId);

              source.update((node) => {
                node.isError = false;
              });
            } else {
              const user = Conversation.createNode({
                role: "user",
                content: prepareInput(command, modelConfig),
              });

              userNodeId = user.id;
              const cursor = tree.cursor;

              if (cursor && session.pendingOutlineDelta === 1) {
                cursor.setBranch(user);
                tree.moveCursor(user.id);
              } else {
                if (cursor && session.pendingOutlineDelta === -1 && cursor.value.outlineLevel > 1) {
                  let target = cursor;
                  while (target.value.outlineLevel === cursor.value.outlineLevel) {
                    target = target.parent!;
                  }

                  tree.moveCursor(target.value.id);
                }

                tree.insert(user);
              }
            }

            type NodeUpdate = Conversation.MessageInput & Partial<Conversation.Node>;
            const reply: NodeUpdate = {
              role: "assistant" as const,
              content: "",
              streaming: true,
              model: modelConfig.model,
            };

            if (responseId) {
              tree.node(responseId).replace(reply, Date.now());
              assistantNodeId = responseId;
              tree.moveCursor(responseId);
            } else {
              const assistant = Conversation.createNode(reply);
              assistantNodeId = assistant.id;

              if (command.kind === "retry") {
                tree.insertReply(assistant, userNodeId);
              } else {
                tree.insert(assistant);
              }
            }
          });

          const assembly = Conversation(conversation).context.assemble(userNodeId, {
            systemInputs,
            pinnedInputs: session.pinnedInputs,
            globalMemoryInput:
              session.globalMemory.enabled && session.globalMemory.content.trim()
                ? { role: "system", content: session.globalMemory.content }
                : undefined,
            budget: {
              contextWindowTokens: modelConfig.contextWindowTokens,
              requestedOutputTokens: modelConfig.max_tokens,
            },
            recentRawNodeCount: modelConfig.recentRawNodeCount,
            summaries: modelConfig.enableConversationSummaries ? "enabled" : "disabled",
          });

          dependencies.updateSession(command.sessionId, () => ({
            ...session,
            conversation,
            pendingOutlineDelta: command.kind === "retry" ? session.pendingOutlineDelta : undefined,
          }));

          return { session, assembly, userNodeId, assistantNodeId };
        },
      );

      const api = dependencies.createClient(modelConfig.providerName);

      const providerRun = startProviderRun(api, {
        messages: assembly.messages,
        config: {
          model: modelConfig.model,
          temperature: modelConfig.temperature,
          top_p: modelConfig.top_p,
          max_tokens: assembly.effectiveMaxOutputTokens,
          presence_penalty: modelConfig.presence_penalty,
          frequency_penalty: modelConfig.frequency_penalty,
          stream: true,
          size: modelConfig.size,
          quality: modelConfig.quality,
          style: modelConfig.style,
        },
        tools: dependencies.resolveTools(session.mask.plugin ?? []),

        onUpdate({ content, reasoning, reasoningDurationMs }) {
          updateNode(command.sessionId, assistantNodeId, (node) => {
            node.content = content;
            node.reasoning = reasoning;
            node.reasoningDurationMs = reasoningDurationMs;
          });
        },

        onBeforeTool(tool: Conversation.MessageTool) {
          updateNode(command.sessionId, assistantNodeId, (node) => {
            node.tools.push(tool);
          });
        },

        onAfterTool(tool: Conversation.MessageTool) {
          updateNode(command.sessionId, assistantNodeId, (node) => {
            const index = node.tools.findIndex((item) => item.id === tool.id);

            if (index >= 0) {
              node.tools[index] = { ...tool };
            }
          });
        },
      });

      const toChatRunResult = (result: ProviderRunResult): ChatRunResult => ({
        sessionId: command.sessionId,
        userNodeId,
        assistantNodeId,
        ...(result.status === "failed"
          ? { status: result.status, error: result.error }
          : { status: result.status }),
      });

      const completion = providerRun.completion.then((providerResult) => {
        // A replacement owns this node even if the old Provider already settled.
        if (!release()) {
          return toChatRunResult({ status: "cancelled" });
        }

        updateNode(command.sessionId, assistantNodeId, (node) => {
          node.streaming = false;

          if (providerResult.status === "completed") {
            node.content = providerResult.message;
          } else if (providerResult.status === "failed") {
            node.content +=
              "\n\n" + prettyObject({ error: true, message: providerResult.error.message });

            node.isError = true;
          }
        });

        if (providerResult.status === "completed") {
          try {
            dependencies.completionEffects.dispatch({
              sessionId: command.sessionId,
              userNodeId,
              assistantNodeId,
            });
          } catch (error) {
            console.error("[Chat Completion Effects]", error);
          }
        }

        return toChatRunResult(providerResult);
      });

      const handle: ChatRunHandle = {
        sessionId: command.sessionId,
        userNodeId,
        assistantNodeId,
        cancel: () => providerRun.cancel(),
        completion,
      };

      const release = useChatControllerStore
        .getState()
        .register(command.sessionId, assistantNodeId, async () => {
          handle.cancel();
          await handle.completion;
        });

      return handle;
    },
  };
}
