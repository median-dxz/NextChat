import { toastManager } from "../components/overlay-toast";
import { safeLocalStorage } from "../utils/local-storage";
import { nanoid } from "nanoid";

import { getMessageText, isDalle3, trimTopic } from "../utils";
import { requestText } from "../client/request-text";

import { ClientApi } from "../client/api";

import { executeMcpAction, isMcpEnabled } from "@/app/mcp/actions";
import { indexedDBStorage } from "@/app/utils/indexedDB-storage";

import {
  DEEPSEEK_SUMMARIZE_MODEL,
  GEMINI_SUMMARIZE_MODEL,
  isServiceProviderName,
  ServiceProvider,
  type ServiceProviderName,
  StoreKey,
  SUMMARIZE_MODEL,
} from "../constant";
import Locale from "../locales";
import { extractMcpJson, isMcpJson } from "../mcp/utils";
import { produce } from "immer";
import type {
  ChatPersistedState,
  ChatSession,
  ChatSessionDraft,
  ChatStat,
  SessionUpdater,
} from "./chat-types";

import { Conversation } from "../utils/conversation";
import { chatRunKey, useChatControllerStore } from "./chat-controller";
import { ChatSessionEditor } from "./chat-session-editor";
import { collectModelsWithDefaultModel, normalizePersistedModelConfig } from "../utils/model";
import {
  restoreChatSession,
  serializeChatSession,
  serializeChatState,
  restoreChatState,
  type SerializedChatState,
} from "./chat-serialization";
import { CHAT_STORAGE_VERSION, createChatStorage } from "./chat-storage";
import { createPersistStore } from "../utils/store";
import { estimateTokenLength } from "../utils/token";
import { useAccessStore } from "./access";
import { createChatOrchestrator, type ChatOrchestrator } from "./chat-orchestrator";
import { useAppConfig } from "./config";
import { createEmptyMask, Mask } from "./mask";
import { usePluginStore } from "./plugin";
import { createSummaryMaintenance, type SummaryMaintenance } from "./summary-maintenance";

const localStorage = safeLocalStorage();
const globalMemoryJobs = new Map<string, Promise<void>>();

interface MemoryModelOverride {
  model: string;
  providerName: ServiceProviderName;
}

export type { ChatSession, ChatStat };
export { restoreChatState, restoreChatSession, serializeChatSession, serializeChatState };

export const DEFAULT_TOPIC = Locale.Store.DefaultTopic;
export const BOT_HELLO: Conversation.Message = Conversation.createMessage({
  role: "assistant",
  content: Locale.Store.BotHello,
});

function createEmptySession(): ChatSession {
  return {
    id: nanoid(),
    topic: DEFAULT_TOPIC,
    conversation: { nodes: {} },
    pinnedInputs: [],
    globalMemory: Conversation.createMemory(),
    stat: {
      tokenCount: 0,
      wordCount: 0,
      charCount: 0,
    },
    lastUpdate: Date.now(),
    mask: createEmptyMask(),
  };
}

function migrateSessionToConversation(session: any) {
  const oldMessages = Array.isArray(session.messages) ? session.messages : [];
  const maskContext = Array.isArray(session.mask?.context) ? session.mask.context : [];

  for (const message of oldMessages) {
    message.id ??= nanoid();
  }

  for (const message of maskContext) {
    message.id ??= nanoid();
  }

  const nodes = oldMessages.map((message: Conversation.SerializedMessage, index: number) => ({
    ...message,
    parentId: oldMessages[index - 1]?.id,
    outlineLevel: 1,
    activeBranchRootId: undefined,
  }));

  session.messages = nodes;
  session.rootNodeId = nodes[0]?.id;
  session.activeCursorId = nodes.at(-1)?.id;
  session.pinnedInputs = maskContext;

  const oldMemory = String(session.memoryPrompt ?? "").trim();

  session.globalMemory = Conversation.createMemory();

  Object.assign(session.globalMemory, {
    enabled: session.mask?.modelConfig?.sendMemory ?? true,
    content: oldMemory,
  });

  session.mask.modelConfig.enableConversationSummaries =
    session.mask?.modelConfig?.sendMemory ?? true;

  session.mask.modelConfig.contextWindowTokens ??= 32_000;
  session.mask.modelConfig.memoryModel ??= "";
  session.mask.modelConfig.memoryProviderName ??= "";
  session.mask.modelConfig.titleModel ??= "";
  session.mask.modelConfig.titleProviderName ??= "";
  session.mask.modelConfig.recentRawNodeCount = session.mask.modelConfig.historyMessageCount ?? 4;

  session.mask.modelConfig.segmentTargetSourceTokens =
    session.mask.modelConfig.compressMessageLengthThreshold ?? 1000;

  session.mask.modelConfig.segmentMaxSourceNodes = 16;
  session.mask.modelConfig.checkpointTargetSegments = 4;

  session.mask.modelConfig.checkpointMergeTargetTokens = Math.max(
    1000,
    session.mask.modelConfig.segmentTargetSourceTokens,
  );

  delete session.mask.modelConfig.historyMessageCount;
  delete session.mask.modelConfig.compressMessageLengthThreshold;
  delete session.mask.modelConfig.sendMemory;
}

function getSummarizeModel(
  currentModel: string,
  providerName: ServiceProviderName,
): [model: string, providerName: ServiceProviderName] {
  // if it is using gpt-* models, force to use 4o-mini to summarize
  if (currentModel.startsWith("gpt") || currentModel.startsWith("chatgpt")) {
    const configStore = useAppConfig.getState();
    const accessStore = useAccessStore.getState();

    const allModel = collectModelsWithDefaultModel(
      configStore.models,
      [configStore.customModels, accessStore.customModels].join(","),
      accessStore.defaultModel,
    );

    const summarizeModel = allModel.find((m) => m.name === SUMMARIZE_MODEL && m.available);
    const summarizeProvider = summarizeModel?.provider?.providerName;

    if (summarizeModel && summarizeProvider && isServiceProviderName(summarizeProvider)) {
      return [summarizeModel.name, summarizeProvider];
    }
  }

  if (currentModel.startsWith("gemini")) {
    return [GEMINI_SUMMARIZE_MODEL, ServiceProvider.Google];
  } else if (currentModel.startsWith("deepseek-")) {
    return [DEEPSEEK_SUMMARIZE_MODEL, ServiceProvider.DeepSeek];
  }

  return [currentModel, providerName];
}

function countMessages(msgs: readonly Conversation.ReadonlyNode[]) {
  return msgs.reduce((pre, cur) => pre + estimateTokenLength(getMessageText(cur.content)), 0);
}

function singleSession(session: ChatSession) {
  return {
    sessions: { [session.id]: session },
    sessionIds: [session.id],
    currentSessionId: session.id,
  };
}

const DEFAULT_CHAT_STATE = { ...singleSession(createEmptySession()), lastInput: "" };

const chatStorage = createChatStorage();

export const useChatStore = createPersistStore(
  DEFAULT_CHAT_STATE,
  (set, get) => {
    let chatOrchestrator: ChatOrchestrator;
    let summaryMaintenance: SummaryMaintenance;
    const edits = new Map<string, { closed: Promise<void>; release(): void }>();

    function prependSession(session: ChatSession) {
      const { sessions, sessionIds } = get();

      set({
        sessions: { ...sessions, [session.id]: session },
        sessionIds: [session.id, ...sessionIds],
        currentSessionId: session.id,
      });
    }

    const methods = {
      beginSessionEdit(sessionId: string) {
        if (edits.has(sessionId)) {
          throw new Error("This session is already being edited");
        }

        const session = get().sessions[sessionId];

        if (!session) {
          throw new Error("Chat session no longer exists");
        }

        let resolve!: () => void;

        const closed = new Promise<void>((done) => {
          resolve = done;
        });

        const lease = {
          closed,

          release() {
            if (edits.get(sessionId) !== lease) {
              return;
            }

            edits.delete(sessionId);
            resolve();
          },
        };

        edits.set(sessionId, lease);

        return { editor: ChatSessionEditor.open(session), release: lease.release };
      },

      async withConversationStructure<T>(
        sessionId: string,
        action: (session: ChatSession) => T | Promise<T>,
      ): Promise<T> {
        const edit = edits.get(sessionId);

        if (edit) {
          await edit.closed;

          return methods.withConversationStructure(sessionId, action);
        }

        const session = get().sessions[sessionId];

        if (!session) {
          throw new Error("Chat session no longer exists");
        }

        return action(session);
      },

      forkSession() {
        // 获取当前会话
        const currentSession = methods.currentSession();

        if (!currentSession) {
          return;
        }

        const newSession = createEmptySession();

        newSession.topic = currentSession.topic;

        // 克隆消息图并重建节点 ID
        newSession.conversation = Conversation(currentSession.conversation).clone(nanoid);

        newSession.pinnedInputs = currentSession.pinnedInputs.map((message) => ({
          ...message,
          id: nanoid(),
        }));

        newSession.globalMemory = { ...currentSession.globalMemory };

        // Summaries are derived from message IDs, so the fork rebuilds them.
        newSession.mask = {
          ...currentSession.mask,
          modelConfig: {
            ...currentSession.mask.modelConfig,
          },
        };

        prependSession(newSession);
      },

      clearSessions() {
        set(singleSession(createEmptySession()));

        for (const edit of edits.values()) {
          edit.release();
        }
      },

      selectSession(sessionId: string) {
        const { currentSessionId, sessions } = get();

        if (sessionId !== currentSessionId && sessions[sessionId]) {
          set({ currentSessionId: sessionId });
        }
      },

      moveSession(from: number, to: number) {
        if (from === to) {
          return;
        }

        const sessionIds = get().sessionIds.slice();
        const [id] = sessionIds.splice(from, 1);

        sessionIds.splice(to, 0, id);
        set({ sessionIds });
      },

      newSession(mask?: Mask) {
        const session = createEmptySession();

        if (mask) {
          const config = useAppConfig.getState();
          const globalModelConfig = config.modelConfig;

          session.mask = {
            ...mask,
            modelConfig: {
              ...globalModelConfig,
              ...mask.modelConfig,
            },
          };

          session.topic = mask.name;
          session.pinnedInputs = mask.context.map(Conversation.deserializeMessage);
        }

        prependSession(session);
      },

      nextSession(delta: number) {
        const { sessionIds, currentSessionId } = get();
        const n = sessionIds.length;

        if (n) {
          methods.selectSession(sessionIds[(sessionIds.indexOf(currentSessionId) + n + delta) % n]);
        }
      },

      deleteSession(sessionId: string) {
        const { sessions, sessionIds, currentSessionId } = get();
        const index = sessionIds.indexOf(sessionId);

        if (index === -1) {
          return;
        }

        const remainingIds = sessionIds.toSpliced(index, 1);
        const { [sessionId]: deleted, ...remaining } = sessions;

        let replacement: ChatSession | undefined;

        if (remainingIds.length === 0) {
          replacement = createEmptySession();

          set(singleSession(replacement));
        } else {
          let nextSessionId = currentSessionId;

          if (sessionId === currentSessionId) {
            nextSessionId = remainingIds[index] ?? remainingIds[index - 1];
          }

          set({
            sessions: remaining,
            sessionIds: remainingIds,
            currentSessionId: nextSessionId,
          });
        }

        edits.get(sessionId)?.release();

        const toastId = toastManager.add({
          title: Locale.Home.DeleteToast,
          actionProps: {
            children: Locale.Home.Revert,

            onClick() {
              toastManager.close(toastId);

              const latest = get();

              if (latest.sessions[sessionId]) {
                return;
              }

              // A reply may have settled while its session was absent. Restore only live handles as streaming.
              const runs = useChatControllerStore.getState().runs;

              const session = produce(deleted, (draft) => {
                for (const node of Object.values(draft.conversation.nodes)) {
                  if (node.streaming && !runs.has(chatRunKey(sessionId, node.id))) {
                    node.streaming = false;
                  }
                }
              });

              const restored = { ...latest.sessions, [sessionId]: session };
              let order = latest.sessionIds.slice();

              if (replacement && latest.sessions[replacement.id] === replacement) {
                delete restored[replacement.id];
                order = order.filter((id) => id !== replacement.id);
              }

              order.splice(index, 0, sessionId);

              set({
                sessions: restored,
                sessionIds: order,
                currentSessionId: restored[currentSessionId] ? currentSessionId : sessionId,
              });
            },
          },
          timeout: 5000,
        });
      },

      currentSession() {
        const { sessions, currentSessionId } = get();

        return sessions[currentSessionId];
      },

      onUserInput(content: string, attachImages?: string[], isMcpResponse?: boolean) {
        return chatOrchestrator.start({
          kind: "input",
          sessionId: methods.currentSession().id,
          content,
          attachImages,
          isMcpResponse,
        });
      },

      async requestSessionTitle(
        targetSession: ChatSession,
        refreshTitle: boolean = false,
      ): Promise<string | undefined> {
        const config = useAppConfig.getState();
        const session = targetSession;
        const modelConfig = session.mask.modelConfig;

        // skip summarize when using dalle3?
        if (isDalle3(modelConfig.model)) {
          return undefined;
        }

        const [titleModel, titleProviderName] =
          modelConfig.titleModel && modelConfig.titleProviderName
            ? [modelConfig.titleModel, modelConfig.titleProviderName]
            : getSummarizeModel(
                session.mask.modelConfig.model,
                session.mask.modelConfig.providerName,
              );

        // remove error messages if any
        const messages = Conversation(session.conversation).projectToCursor();

        // should summarize topic after chating more than 50 words
        const SUMMARIZE_MIN_LEN = 50;

        if (
          (config.enableAutoGenerateTitle &&
            session.topic === DEFAULT_TOPIC &&
            countMessages(messages) >= SUMMARIZE_MIN_LEN) ||
          refreshTitle
        ) {
          const startIndex = Math.max(0, messages.length - modelConfig.recentRawNodeCount);

          const topicMessages: Conversation.MessageInput[] = [
            ...messages
              .slice(
                startIndex < messages.length ? startIndex : messages.length - 1,
                messages.length,
              )
              .map((node) => session.conversation.nodes[node.id]),
            { role: "user", content: Locale.Store.Prompt.Topic },
          ];

          const message = await requestText(new ClientApi(titleProviderName), topicMessages, {
            ...modelConfig,
            model: titleModel,
          });

          return message.length > 0 ? trimTopic(message) : DEFAULT_TOPIC;
        }

        return undefined;
      },

      generateSessionTitle(targetSession: ChatSession, refreshTitle: boolean = false) {
        const topicAtRequest = targetSession.topic;

        void methods
          .requestSessionTitle(targetSession, refreshTitle)
          .then((topic) => {
            if (topic === undefined) {
              return;
            }

            methods.updateSession(targetSession.id, (draft) => {
              if (draft.topic !== topicAtRequest) {
                return;
              }

              draft.topic = topic;
            });
          })
          .catch((error) => console.error("[Title]", error));
      },

      async generateNodeSummary(
        sessionId: string,
        nodeId: string,
        force = false,
        onlyKind?: Conversation.SummaryKind,
      ): Promise<void> {
        return summaryMaintenance.maintain({
          sessionId,
          targetNodeId: nodeId,
          force,
          onlyKind,
        });
      },

      async requestNodeSummary(
        session: ChatSession,
        nodeId: string,
        force: boolean,
        onlyKind: Conversation.SummaryKind | undefined,
        readConversation: () => Conversation.Reader | undefined,
        receive: (
          nodeId: string,
          kind: Conversation.SummaryKind,
          summary: Conversation.Summary,
        ) => void,
      ): Promise<void> {
        return summaryMaintenance.generate(
          session,
          {
            targetNodeId: nodeId,
            force,
            onlyKind,
          },
          readConversation,
          receive,
        );
      },

      deleteNodeSummary(sessionId: string, nodeId: string, kind: Conversation.SummaryKind) {
        methods.updateSession(sessionId, (draft) => {
          draft.conversation.summaries.findNode(nodeId)?.remove(kind);
        });
      },

      editGlobalMemory(
        sessionId: string,
        update: Partial<Pick<Conversation.GlobalMemory, "enabled" | "prompt" | "content">>,
      ) {
        methods.updateSession(sessionId, (draft) => {
          Object.assign(draft.globalMemory, update);
          draft.globalMemory.revision += 1;
        });
      },

      async updateGlobalMemory(
        sessionId: string,
        prompt?: string,
        modelOverride?: MemoryModelOverride,
      ) {
        const previous = globalMemoryJobs.get(sessionId) ?? Promise.resolve();

        const execution = previous
          .catch(() => undefined)
          .then(async () => {
            const session = get().sessions[sessionId];

            if (!session || !session.globalMemory.enabled) {
              return;
            }

            const memoryInstruction = (prompt ?? session.globalMemory.prompt).trim();

            if (!memoryInstruction) {
              return;
            }

            const projection = Conversation(session.conversation).projectToCursor();

            const assistant = projection
              .slice()
              .reverse()
              .find((node) => node.role === "assistant" && !node.streaming && !node.isError);

            const user = assistant?.parentId
              ? session.conversation.nodes[assistant.parentId]
              : undefined;

            if (!assistant || !user || user.role !== "user") {
              return;
            }

            const revision = session.globalMemory.revision;
            const modelConfig = session.mask.modelConfig;

            let model: string;
            let providerName: ServiceProviderName;

            if (modelOverride) {
              model = modelOverride.model;
              providerName = modelOverride.providerName;
            } else if (modelConfig.memoryModel && modelConfig.memoryProviderName) {
              model = modelConfig.memoryModel;
              providerName = modelConfig.memoryProviderName;
            } else if (modelConfig.compressModel && modelConfig.compressProviderName) {
              model = modelConfig.compressModel;
              providerName = modelConfig.compressProviderName;
            } else {
              [model, providerName] = getSummarizeModel(
                modelConfig.model,
                modelConfig.providerName,
              );
            }

            const messages: Conversation.MessageInput[] = [
              { role: "system", content: memoryInstruction },
              { role: "system", content: session.globalMemory.content },
              user,
              session.conversation.nodes[assistant.id],
            ];

            const content = await requestText(new ClientApi(providerName), messages, {
              ...modelConfig,
              model,
            });

            if (!content) {
              throw new Error(
                `Global memory request returned empty content (${providerName}/${model})`,
              );
            }

            const current = get().sessions[sessionId];

            if (!current || current.globalMemory.revision !== revision) {
              return;
            }

            methods.updateSession(sessionId, (draft) => {
              if (draft.globalMemory.revision !== revision) {
                return;
              }

              draft.globalMemory.content = content;
              draft.globalMemory.revision += 1;
            });
          });

        globalMemoryJobs.set(sessionId, execution);

        return execution.finally(() => {
          if (globalMemoryJobs.get(sessionId) === execution) {
            globalMemoryJobs.delete(sessionId);
          }
        });
      },

      deleteMessage(sessionId: string, messageId: string) {
        return methods.withConversationStructure(sessionId, () => {
          methods.updateSession(sessionId, (draft) => {
            draft.conversation.findNode(messageId)?.remove();
          });
        });
      },

      async retryMessage(sessionId: string, messageId: string) {
        const session = get().sessions[sessionId];

        if (!session || methods.currentSession().id !== sessionId) {
          return false;
        }

        await chatOrchestrator.start({
          kind: "retry",
          sessionId,
          sourceNodeId: messageId,
        });

        return true;
      },

      setNextOutlineDelta(sessionId: string, delta?: -1 | 1) {
        return methods.withConversationStructure(sessionId, (session) => {
          const cursor = Conversation(session.conversation).cursor?.value;

          if (!cursor || (delta === -1 && cursor.outlineLevel <= 1)) {
            return;
          }

          methods.updateSession(sessionId, (draft) => {
            draft.pendingOutlineDelta = draft.pendingOutlineDelta === delta ? undefined : delta;
          });
        });
      },

      continueFromNode(sessionId: string, nodeId: string) {
        return methods.withConversationStructure(sessionId, (session) => {
          if (
            !Conversation(session.conversation)
              .projectActive()
              .some((node) => node.id === nodeId)
          ) {
            return;
          }

          methods.updateSession(sessionId, (draft) => {
            draft.conversation.moveCursor(nodeId);
          });
        });
      },

      selectConversationBranch(sessionId: string, parentId: string, branchRootId?: string) {
        return methods.withConversationStructure(sessionId, () => {
          methods.updateSession(sessionId, (draft) => {
            draft.conversation.node(parentId).setBranch(branchRootId);
          });
        });
      },

      startConversationBranch(sessionId: string, parentId: string) {
        return methods.withConversationStructure(sessionId, (session) => {
          if (
            !Conversation(session.conversation)
              .projectActive()
              .some((node) => node.id === parentId)
          ) {
            return;
          }

          methods.updateSession(sessionId, (draft) => {
            draft.pendingOutlineDelta = 1;
            draft.conversation.moveCursor(parentId);
          });
        });
      },

      insertMessageBetween(sessionId: string, message: Conversation.Node, previousId?: string) {
        return methods.withConversationStructure(sessionId, () => {
          methods.updateSession(sessionId, (draft) => {
            draft.conversation.insertProjected(message, previousId);
          });
        });
      },

      swapMessages(sessionId: string, firstId: string, secondId: string) {
        return methods.withConversationStructure(sessionId, () => {
          methods.updateSession(sessionId, (draft) => {
            draft.conversation.swap(firstId, secondId);
          });
        });
      },

      updateSession(sessionId: string, updater: SessionUpdater) {
        const { sessions } = get();
        const current = sessions[sessionId];

        if (!current) {
          return;
        }

        const next = produce(current, (draft) => {
          const { id: _id, conversation, ...fields } = draft;

          const edit: ChatSessionDraft = {
            ...fields,
            conversation: Conversation.bind(conversation),
          };

          const result = updater(edit);

          if (result) {
            return result;
          }

          const { conversation: _editor, ...metadata } = edit;

          Object.assign(draft, metadata);
        });

        if (next === current) {
          return;
        }

        set({
          sessions: { ...sessions, [sessionId]: next },
        });
      },

      updateNode(
        sessionId: string,
        nodeId: string,
        updater: (node: Conversation.NodeDraft) => void,
      ) {
        methods.updateSession(sessionId, (session) => {
          session.conversation.findNode(nodeId)?.update(updater);
        });
      },

      async clearAllData() {
        await chatStorage.removeItem(StoreKey.Chat);
        await indexedDBStorage.clear();
        localStorage.clear();
        location.reload();
      },

      setLastInput(lastInput: string) {
        set({
          lastInput,
        });
      },

      /** check if the message contains MCP JSON and execute the MCP action */
      async checkMcpJson(message: Conversation.Message, sessionId?: string) {
        const mcpEnabled = await isMcpEnabled();

        if (!mcpEnabled) {
          return;
        }

        const content = getMessageText(message.content);

        if (isMcpJson(content)) {
          try {
            const mcpRequest = extractMcpJson(content);

            if (mcpRequest) {
              console.debug("[MCP Request]", mcpRequest);

              executeMcpAction(mcpRequest.clientId, mcpRequest.mcp)
                .then((result) => {
                  console.log("[MCP Response]", result);

                  const mcpResponse =
                    typeof result === "object" ? JSON.stringify(result) : String(result);

                  return chatOrchestrator.start({
                    kind: "input",
                    sessionId: sessionId ?? methods.currentSession().id,
                    content: `\`\`\`json:mcp-response:${mcpRequest.clientId}\n${mcpResponse}\n\`\`\``,
                    attachImages: [],
                    isMcpResponse: true,
                  });
                })
                .catch((error) =>
                  toastManager.add({
                    title: "MCP execution failed",
                    description: error instanceof Error ? error.message : String(error),
                  }),
                );
            }
          } catch (error) {
            console.error("[Check MCP JSON]", error);
          }
        }
      },
    };

    summaryMaintenance = createSummaryMaintenance({
      getSession(sessionId) {
        return get().sessions[sessionId];
      },

      updateConversation(sessionId, updater) {
        methods.updateSession(sessionId, (draft) => {
          updater(draft.conversation);
        });
      },

      createClient: (providerName) => new ClientApi(providerName),
      resolveDefaultModel: getSummarizeModel,
      summaryPrompt: Locale.Store.Prompt.Summarize,
    });

    chatOrchestrator = createChatOrchestrator({
      withStructure: methods.withConversationStructure,

      getSession(sessionId) {
        return get().sessions[sessionId];
      },

      updateSession: methods.updateSession,
      updateNode: methods.updateNode,
      createClient: (providerName) => new ClientApi(providerName),

      resolveTools(pluginIds) {
        if (pluginIds.length === 0) {
          return undefined;
        }

        return usePluginStore.getState().getAsTools(pluginIds);
      },

      completionEffects: {
        dispatch(event) {
          const session = get().sessions[event.sessionId];
          const message = session?.conversation.nodes[event.assistantNodeId];

          if (!session || !message) {
            return;
          }

          methods.updateSession(session.id, (draft) => {
            draft.lastUpdate = Date.now();
            draft.stat.charCount += message.content.length;
          });

          methods.checkMcpJson(message, session.id);
          methods.generateSessionTitle(session);

          if (session.mask.modelConfig.enableConversationSummaries) {
            void methods
              .generateNodeSummary(session.id, message.id)
              .catch((error) => console.error("[Node Summary]", error));
          }

          if (session.globalMemory.enabled) {
            void methods
              .updateGlobalMemory(session.id)
              .catch((error) => console.error("[Global Memory]", error));
          }
        },
      },
    });

    return methods;
  },
  {
    name: StoreKey.Chat,
    version: CHAT_STORAGE_VERSION,
    storage: chatStorage,
    partialize: ({ sessions, sessionIds, currentSessionId, lastInput, lastUpdateTime }) => ({
      sessions,
      currentSessionId,
      sessionIds,
      lastInput,
      lastUpdateTime,
    }),

    migrate(persistedState, version) {
      const state = persistedState as any;
      const newState = JSON.parse(JSON.stringify(state)) as SerializedChatState;

      if (version < 2) {
        newState.sessions = [];

        const oldSessions = state.sessions;

        for (const oldSession of oldSessions) {
          const newSession = serializeChatSession(createEmptySession());
          const legacyModelConfig = newSession.mask.modelConfig as any;

          newSession.topic = oldSession.topic;
          newSession.messages = [...oldSession.messages];
          legacyModelConfig.sendMemory = true;
          legacyModelConfig.historyMessageCount = 4;
          legacyModelConfig.compressMessageLengthThreshold = 1000;
          newState.sessions.push(newSession);
        }
      }

      if (version < 3) {
        // migrate id to nanoid
        newState.sessions.forEach((session) => {
          session.id = nanoid();
          session.messages.forEach((message) => (message.id = nanoid()));
        });
      }

      // Enable `enableInjectSystemPrompts` attribute for old sessions.
      // Resolve issue of old sessions not automatically enabling.
      if (version < 3.1) {
        newState.sessions.forEach((session) => {
          if (
            // Exclude those already set by user
            !session.mask.modelConfig.hasOwnProperty("enableInjectSystemPrompts")
          ) {
            // Because users may have changed this configuration,
            // the user's current configuration is used instead of the default.
            const config = useAppConfig.getState();

            session.mask.modelConfig.enableInjectSystemPrompts =
              config.modelConfig.enableInjectSystemPrompts;
          }
        });
      }

      // revert default summarize model for every session
      if (version < 3.3) {
        newState.sessions.forEach((session) => {
          session.mask.modelConfig.compressModel = "";
          session.mask.modelConfig.compressProviderName = "";
        });
      }

      if (version < 4) {
        newState.sessions.forEach((session: any) => {
          migrateSessionToConversation(session);
          session.mask.modelConfig = normalizePersistedModelConfig(session.mask.modelConfig);
        });
      }

      if (version < 4.2) {
        newState.lastUpdateTime ??= 0;
        newState.lastInput ??= "";

        return restoreChatState(newState);
      }

      return newState as unknown as ChatPersistedState;
    },
  },
);

type ChatStoreState = ReturnType<typeof useChatStore.getState>;

type ChatActionKey = {
  [K in keyof ChatStoreState]: ChatStoreState[K] extends (...args: never[]) => unknown ? K : never;
}[keyof ChatStoreState];

function forward<K extends ChatActionKey>(key: K): ChatStoreState[K] {
  return ((...args: Parameters<ChatStoreState[K]>) =>
    (useChatStore.getState()[key] as (...args: Parameters<ChatStoreState[K]>) => unknown)(
      ...args,
    )) as ChatStoreState[K];
}

export const chatActions = {
  newSession: forward("newSession"),
  nextSession: forward("nextSession"),
  forkSession: forward("forkSession"),
  deleteSession: forward("deleteSession"),
  selectSession: forward("selectSession"),
  moveSession: forward("moveSession"),
  clearSessions: forward("clearSessions"),
  clearAllData: forward("clearAllData"),
  onUserInput: forward("onUserInput"),
  setLastInput: forward("setLastInput"),
  updateSession: forward("updateSession"),
  updateNode: forward("updateNode"),
  deleteMessage: forward("deleteMessage"),
  retryMessage: forward("retryMessage"),
  continueFromNode: forward("continueFromNode"),
  setNextOutlineDelta: forward("setNextOutlineDelta"),
  selectConversationBranch: forward("selectConversationBranch"),
  startConversationBranch: forward("startConversationBranch"),
  beginSessionEdit: forward("beginSessionEdit"),
  withConversationStructure: <T>(
    sessionId: string,
    action: (session: ChatSession) => T | Promise<T>,
  ) => useChatStore.getState().withConversationStructure(sessionId, action),
  generateSessionTitle: forward("generateSessionTitle"),
  requestNodeSummary: forward("requestNodeSummary"),
  deleteNodeSummary: forward("deleteNodeSummary"),
  editGlobalMemory: forward("editGlobalMemory"),
  updateGlobalMemory: forward("updateGlobalMemory"),
};
