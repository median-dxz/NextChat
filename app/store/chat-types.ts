import type { Conversation } from "../utils/conversation";
import type { Mask } from "./mask";

export interface ChatStat {
  tokenCount: number;
  wordCount: number;
  charCount: number;
}

export interface ChatSession {
  id: string;
  topic: string;
  pendingOutlineDelta?: -1 | 1;
  pinnedInputs: Conversation.Message[];
  globalMemory: Conversation.GlobalMemory;
  stat: ChatStat;
  lastUpdate: number;
  mask: Mask;
  conversation: Conversation.State;
}

export type ChatSessionDraft = Omit<ChatSession, "conversation" | "id"> & {
  readonly conversation: Conversation.Editor;
};

// Edit the draft or return a complete replacement.
export type SessionUpdater = (draft: ChatSessionDraft) => void | ChatSession;

export interface ChatPersistedState {
  sessionIds: string[];
  sessions: Record<string, ChatSession>;
  currentSessionId: string;
  lastInput: string;
  lastUpdateTime: number;
}
