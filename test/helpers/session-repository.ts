import { Conversation } from "../../app/utils/conversation";
import type { ChatSession } from "../../app/store/chat-types";

export function createInMemorySessionStore(initialSessions: ChatSession[]) {
  const sessions = new Map(
    initialSessions.map((session) => [session.id, structuredClone(session)]),
  );

  function updateConversation(
    sessionId: string,
    updater: (conversation: Conversation.Editor) => void,
  ) {
    const current = sessions.get(sessionId)!;

    sessions.set(sessionId, {
      ...current,
      conversation: Conversation.mutate(current.conversation, updater),
    });
  }

  return {
    getSession(sessionId: string) {
      return sessions.get(sessionId);
    },

    updateConversation,

    updateNode(
      sessionId: string,
      nodeId: string,
      updater: (draft: Conversation.NodeDraft) => void,
    ) {
      updateConversation(sessionId, (tree) => tree.findNode(nodeId)?.update(updater));
    },

    updateSession(sessionId: string, updater: () => ChatSession) {
      sessions.set(sessionId, updater());
    },
  };
}
