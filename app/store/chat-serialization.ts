import { Conversation } from "../utils/conversation";
import type { ChatPersistedState, ChatSession } from "./chat-types";

export function sessionFields({
  id,
  topic,
  pendingOutlineDelta,
  globalMemory,
  stat,
  lastUpdate,
  mask,
}: Omit<ChatSession, "conversation" | "pinnedInputs">) {
  return { id, topic, pendingOutlineDelta, globalMemory, stat, lastUpdate, mask };
}

// Backups retain the array-based exchange format, including inactive branches.
export function serializeChatSession(session: ChatSession) {
  const { conversation, pinnedInputs } = session;
  const { rootNodeId, activeCursorId, nodes } = conversation;

  return {
    ...sessionFields(session),
    rootNodeId,
    activeCursorId,
    messages: Object.values(nodes).map(Conversation.serializeNode),
    pinnedInputs: pinnedInputs.map(Conversation.serializeMessage),
  };
}

export type SerializedChatSession = ReturnType<typeof serializeChatSession>;

export function restoreChatSession(session: SerializedChatSession): ChatSession {
  const { rootNodeId, activeCursorId, messages, pinnedInputs } = session;
  const nodes: Conversation.State["nodes"] = Object.create(null);

  for (const message of messages) {
    if (Object.hasOwn(nodes, message.id)) {
      throw new Error(`Duplicate conversation node ID: ${message.id}`);
    }

    nodes[message.id] = Conversation.deserializeNode(message);
  }

  const conversation = { rootNodeId, activeCursorId, nodes };

  Conversation(conversation).validate();

  return {
    ...sessionFields(session),
    conversation,
    pinnedInputs: pinnedInputs.map(Conversation.deserializeMessage),
  };
}

export function serializeChatState(state: ChatPersistedState) {
  return {
    sessions: state.sessionIds.map((id) => serializeChatSession(state.sessions[id])),
    currentSessionIndex: state.sessionIds.indexOf(state.currentSessionId),
    lastInput: state.lastInput,
    lastUpdateTime: state.lastUpdateTime,
  };
}

export type SerializedChatState = ReturnType<typeof serializeChatState>;

export function restoreChatState(data: SerializedChatState): ChatPersistedState {
  const { currentSessionIndex, lastInput, lastUpdateTime } = data;

  const sessions: ChatPersistedState["sessions"] = Object.create(null);

  const sessionIds = data.sessions.map((session) => {
    if (Object.hasOwn(sessions, session.id)) {
      throw new Error(`Duplicate session ID: ${session.id}`);
    }

    sessions[session.id] = restoreChatSession(session);

    return session.id;
  });

  if (sessionIds.length && !sessionIds[currentSessionIndex]) {
    throw new Error("Invalid current session index");
  }

  return {
    sessions,
    sessionIds,
    currentSessionId: sessionIds[currentSessionIndex] ?? "",
    lastInput,
    lastUpdateTime,
  };
}
