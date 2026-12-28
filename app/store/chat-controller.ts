import { create } from "zustand";

export function chatRunKey(sessionId: string, messageId: string) {
  return JSON.stringify([sessionId, messageId]);
}

interface ChatControllerState {
  runs: Map<string, () => void | Promise<void>>;
  register(sessionId: string, messageId: string, cancel: () => void | Promise<void>): () => boolean;
  cancel(sessionId: string, messageId: string): void | Promise<void>;
  cancelAll(): void;
}

// Only live chat requests belong here; this state is never persisted or synced.
export const useChatControllerStore = create<ChatControllerState>((set, get) => ({
  runs: new Map(),

  register(sessionId, messageId, cancel) {
    const key = chatRunKey(sessionId, messageId);
    const oldCancel = get().runs.get(key);

    void oldCancel?.();

    set((state) => ({ runs: new Map(state.runs).set(key, cancel) }));

    return () => {
      if (get().runs.get(key) !== cancel) {
        return false;
      }

      set((state) => {
        const runs = new Map(state.runs);
        runs.delete(key);
        return { runs };
      });

      return true;
    };
  },

  cancel(sessionId, messageId) {
    return get().runs.get(chatRunKey(sessionId, messageId))?.();
  },

  cancelAll() {
    get().runs.forEach((cancel) => cancel());
  },
}));
