import { REQUEST_TIMEOUT_MS } from "../constant";
import { Conversation } from "../utils/conversation";
import { prettyObject } from "../utils/format";
import type { Mask } from "./mask";

export interface ChatStat {
  tokenCount: number;
  wordCount: number;
  charCount: number;
}

export interface ChatSession extends Conversation.State {
  id: string;
  topic: string;

  pendingOutlineDelta?: -1 | 1;
  pinnedInputs: Conversation.Message[];
  globalMemory: Conversation.GlobalMemory;
  stat: ChatStat;
  lastUpdate: number;

  mask: Mask;
}

export interface ChatPersistedState {
  sessions: ChatSession[];
  currentSessionIndex: number;
  lastInput: string;
  lastUpdateTime: number;
}

export function serializeChatNode(node: Conversation.Node) {
  return Conversation.serializeNode({
    ...node,
    // An empty in-flight response must remain retryable after a reload.
    isError: node.isError || (node.streaming && !node.content.length && !node.reasoning.length),
  });
}

export function serializeChatSession(session: ChatSession) {
  return {
    ...session,
    messages: session.messages.map(serializeChatNode),
    pinnedInputs: session.pinnedInputs.map(Conversation.serializeMessage),
  };
}

export type SerializedChatSession = ReturnType<typeof serializeChatSession>;

export function restoreChatSession(session: SerializedChatSession): ChatSession {
  const stopTiming = Date.now() - REQUEST_TIMEOUT_MS;
  return {
    ...session,
    messages: session.messages.map((message) => {
      const restored = Conversation.deserializeNode(message);
      const isStale = new Date(message.date).getTime() < stopTiming;
      if (
        message.content.length === 0 &&
        !message.reasoning &&
        ((message as Conversation.SerializedNode & { streaming?: boolean }).streaming ||
          message.isError ||
          isStale)
      ) {
        restored.isError = true;
        restored.content = prettyObject({ error: true, message: "empty response" });
      }
      return restored;
    }),
    pinnedInputs: session.pinnedInputs.map(Conversation.deserializeMessage),
  };
}

export function serializeChatState(state: ChatPersistedState) {
  return {
    sessions: state.sessions.map(serializeChatSession),
    currentSessionIndex: state.currentSessionIndex,
    lastInput: state.lastInput,
    lastUpdateTime: state.lastUpdateTime,
  };
}

export type SerializedChatState = ReturnType<typeof serializeChatState>;
