import { promisifyRequest } from "idb-keyval";
import { isEqual } from "lodash-es";
import { nanoid } from "nanoid";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { Conversation } from "../utils/conversation";
import {
  KEYVAL_STORE,
  NODES_STORE,
  SESSIONS_STORE,
  parseLegacyStorageValue,
  readLegacyLocalStorage,
  removeLegacyLocalStorage,
  withStorageTransaction,
} from "../utils/indexedDB-storage";
import {
  restoreChatSession,
  serializeChatNode,
  type ChatPersistedState,
  type ChatSession,
  type SerializedChatState,
} from "./chat-serialization";

export const CHAT_STORAGE_VERSION = 4.1;

type Snapshot = ChatPersistedState;
type Value = StorageValue<Snapshot>;
type Header = Omit<Snapshot, "sessions"> & { sessions: string[] };
type ChatRoot = StorageValue<Header> & { revision: string };
type SessionRow = Omit<SerializedChatState["sessions"][number], "messages"> & {
  messages: string[];
};
type PendingBatch = {
  value: Value;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

function createBatch(value: Value): PendingBatch {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { value, promise, resolve, reject };
}

function isChatRoot(value: unknown): value is ChatRoot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.revision === "string" &&
    typeof candidate.state === "object" &&
    candidate.state !== null &&
    Array.isArray((candidate.state as Record<string, unknown>).sessions)
  );
}

function sessionRow({ messages, pinnedInputs, ...session }: ChatSession): SessionRow {
  return {
    ...session,
    messages: messages.map((node) => node.id),
    pinnedInputs: pinnedInputs.map(Conversation.serializeMessage),
  };
}

function writeChanges(
  sessionsStore: IDBObjectStore,
  nodesStore: IDBObjectStore,
  next: Snapshot,
  previous?: Snapshot,
) {
  const oldSessions = new Map(previous?.sessions.map((session) => [session.id, session]));
  for (const session of next.sessions) {
    const old = oldSessions.get(session.id);
    oldSessions.delete(session.id);
    if (session === old) continue;

    const row = sessionRow(session);
    if (!old || !isEqual(row, sessionRow(old))) {
      sessionsStore.put(row, session.id);
    }

    if (old?.messages === session.messages) continue;

    const oldNodes = new Map(old?.messages.map((node) => [node.id, node]));
    for (const node of session.messages) {
      if (oldNodes.get(node.id) !== node) {
        nodesStore.put(serializeChatNode(node), [session.id, node.id]);
      }
      oldNodes.delete(node.id);
    }

    for (const id of oldNodes.keys()) {
      nodesStore.delete([session.id, id]);
    }
  }

  for (const id of oldSessions.keys()) {
    sessionsStore.delete(id);
    nodesStore.delete(IDBKeyRange.bound([id], [id, []]));
  }
}

function assemble(
  root: ChatRoot,
  sessionKeys: IDBValidKey[],
  sessionRows: SessionRow[],
  nodeKeys: IDBValidKey[],
  nodeRows: Conversation.SerializedNode[],
): StorageValue<SerializedChatState> {
  const sessions = new Map<string, SessionRow>();
  sessionKeys.forEach((key, i) => {
    if (typeof key === "string") sessions.set(key, sessionRows[i]);
  });

  const nodes = new Map<string, Map<string, Conversation.SerializedNode>>();
  nodeKeys.forEach((key, i) => {
    if (!Array.isArray(key) || typeof key[0] !== "string" || typeof key[1] !== "string") return;
    const [sessionId, nodeId] = key;
    const group = nodes.get(sessionId) ?? new Map<string, Conversation.SerializedNode>();
    group.set(nodeId, nodeRows[i]);
    nodes.set(sessionId, group);
  });

  return {
    version: root.version,
    state: {
      ...root.state,
      sessions: root.state.sessions.map((id) => {
        const session = sessions.get(id);
        if (!session) throw new Error("Missing persisted session");

        return {
          ...session,
          messages: session.messages.map((key) => {
            const node = nodes.get(id)?.get(key);
            if (!node) throw new Error("Missing persisted message");
            return node;
          }),
        };
      }),
    },
  };
}

export function createChatStorage(): PersistStorage<Snapshot, Promise<void>> {
  let committed: Snapshot | undefined;
  let revision: string | undefined;
  let pending: PendingBatch | undefined;
  let active: Promise<void> | undefined;
  let readable = false;
  let hasLegacyLocalStorage = false;

  async function save(name: string, value: Value) {
    const nextRevision = nanoid();
    await withStorageTransaction(
      [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE],
      "readwrite",
      async (tx) => {
        const keyvalStore = tx.objectStore(KEYVAL_STORE);
        const sessionsStore = tx.objectStore(SESSIONS_STORE);
        const nodesStore = tx.objectStore(NODES_STORE);

        const current = await promisifyRequest<ChatRoot | string | undefined>(
          keyvalStore.get(name),
        );
        // Another tab may have replaced the baseline. Never apply a delta to
        // an unrelated snapshot. Preserve the existing last-writer-wins behavior.
        const previous =
          isChatRoot(current) && current.revision === revision ? committed : undefined;

        if (!previous) {
          sessionsStore.clear();
          nodesStore.clear();
        }
        writeChanges(sessionsStore, nodesStore, value.state, previous);
        const { sessions, ...fields } = value.state;
        keyvalStore.put(
          {
            revision: nextRevision,
            version: value.version,
            state: { ...fields, sessions: sessions.map((session) => session.id) },
          } satisfies ChatRoot,
          name,
        );
        await promisifyRequest(tx);
      },
    );
    committed = value.state;
    revision = nextRevision;
    if (hasLegacyLocalStorage) {
      hasLegacyLocalStorage = false;
      removeLegacyLocalStorage(name);
    }
  }

  // Compare the newest snapshot with the last committed one, never with a
  // skipped intermediate state. Only one transaction can be in flight.
  async function drain(name: string) {
    try {
      while (pending) {
        const batch = pending;
        pending = undefined;
        try {
          await save(name, batch.value);
          batch.resolve();
        } catch (error) {
          batch.reject(error);
        }
      }
    } finally {
      active = undefined;
    }
  }

  return {
    async getItem(name) {
      if (active) await active;
      readable = false;
      hasLegacyLocalStorage = false;
      committed = undefined;
      revision = undefined;

      const [root, sessionKeys, sessionRows, nodeKeys, nodeRows] = await withStorageTransaction(
        [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE],
        "readonly",
        (tx) => {
          const keyvalStore = tx.objectStore(KEYVAL_STORE);
          const sessionsStore = tx.objectStore(SESSIONS_STORE);
          const nodesStore = tx.objectStore(NODES_STORE);
          return Promise.all([
            promisifyRequest<unknown>(keyvalStore.get(name)),
            promisifyRequest<IDBValidKey[]>(sessionsStore.getAllKeys()),
            promisifyRequest<SessionRow[]>(sessionsStore.getAll()),
            promisifyRequest<IDBValidKey[]>(nodesStore.getAllKeys()),
            promisifyRequest<Conversation.SerializedNode[]>(nodesStore.getAll()),
          ]);
        },
      );

      let saved: StorageValue<SerializedChatState> | null = null;
      let fromLegacy = false;

      if (root !== undefined) {
        if (isChatRoot(root)) {
          saved = assemble(root, sessionKeys, sessionRows, nodeKeys, nodeRows);
          revision = root.revision;
        } else if (typeof root === "string") {
          saved = parseLegacyStorageValue<SerializedChatState>(root);
          fromLegacy = true;
        } else {
          throw new Error("Invalid persisted chat root");
        }
      } else {
        saved = readLegacyLocalStorage<SerializedChatState>(name);
        fromLegacy = saved !== null;
      }

      if (!saved) {
        readable = true;
        return null;
      }

      hasLegacyLocalStorage = fromLegacy;

      // Zustand passes older versions directly to the existing migrate hook.
      if (typeof saved.version === "number" && saved.version !== CHAT_STORAGE_VERSION) {
        readable = true;
        return saved as Value;
      }

      const state: Snapshot = {
        ...saved.state,
        sessions: saved.state.sessions.map(restoreChatSession),
      };

      if (fromLegacy) {
        await save(name, { state, version: CHAT_STORAGE_VERSION });
      } else {
        committed = state;
      }

      readable = true;
      return { state, version: CHAT_STORAGE_VERSION };
    },

    setItem(name, value) {
      if (!readable) {
        return Promise.resolve();
      }

      if (pending) {
        pending.value = value;
        return pending.promise;
      }

      const batch = createBatch(value);
      pending = batch;
      active ??= drain(name);
      return batch.promise;
    },

    async removeItem(name) {
      pending?.resolve();
      pending = undefined;
      if (active) await active;

      committed = undefined;
      revision = undefined;

      await withStorageTransaction(
        [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE],
        "readwrite",
        (tx) => {
          tx.objectStore(KEYVAL_STORE).delete(name);
          tx.objectStore(SESSIONS_STORE).clear();
          tx.objectStore(NODES_STORE).clear();
          return promisifyRequest(tx);
        },
      );
      removeLegacyLocalStorage(name);
    },
  };
}
