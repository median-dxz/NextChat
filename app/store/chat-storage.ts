import { promisifyRequest } from "idb-keyval";
import { shallow } from "zustand/vanilla/shallow";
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
import { sessionFields, restoreChatState, type SerializedChatState } from "./chat-serialization";
import type { ChatPersistedState, ChatSession } from "./chat-types";

export const CHAT_STORAGE_VERSION = 4.2;

type Value = StorageValue<ChatPersistedState>;

type ChatRoot = StorageValue<Omit<ChatPersistedState, "sessions">> & { revision: string };

type LegacyRoot = {
  version: 4.1;
  revision: string;
  state: Omit<SerializedChatState, "sessions"> & { sessions: string[] };
};
type LegacySessionRow = Omit<SerializedChatState["sessions"][number], "messages"> & {
  messages: string[];
};

type SessionRow = Omit<ChatSession, "pinnedInputs" | "conversation"> & {
  pinnedInputs: Conversation.PersistedMessage[];
  rootNodeId?: string;
  activeCursorId?: string;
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

function selectSessionRecord(session: ChatSession) {
  const { rootNodeId, activeCursorId } = session.conversation;

  return {
    ...sessionFields(session),
    pinnedInputs: session.pinnedInputs,
    rootNodeId,
    activeCursorId,
  };
}

function writeChanges(
  sessionsStore: IDBObjectStore,
  nodesStore: IDBObjectStore,
  next: ChatPersistedState,
  previous?: ChatPersistedState,
) {
  for (const id of next.sessionIds) {
    const session = next.sessions[id];
    const old = previous?.sessions[id];

    if (session === old) {
      continue;
    }

    const record = selectSessionRecord(session);

    if (!old || !shallow(record, selectSessionRecord(old))) {
      sessionsStore.put(
        {
          ...record,
          pinnedInputs: record.pinnedInputs.map(Conversation.persistMessage),
        } satisfies SessionRow,
        id,
      );
    }

    const nodes = session.conversation.nodes;
    const previousNodes = old?.conversation.nodes;

    if (nodes === previousNodes) {
      continue;
    }

    for (const nodeId of Object.keys(nodes)) {
      if (previousNodes?.[nodeId] !== nodes[nodeId]) {
        nodesStore.put(Conversation.persistNode(nodes[nodeId]), [id, nodeId]);
      }
    }

    if (previousNodes) {
      for (const nodeId of Object.keys(previousNodes)) {
        if (!Object.hasOwn(nodes, nodeId)) {
          nodesStore.delete([id, nodeId]);
        }
      }
    }
  }

  if (previous) {
    for (const id of previous.sessionIds) {
      if (Object.hasOwn(next.sessions, id)) {
        continue;
      }

      sessionsStore.delete(id);
      nodesStore.delete(IDBKeyRange.bound([id], [id, []]));
    }
  }
}

function restoreRows(
  root: ChatRoot,
  sessionKeys: IDBValidKey[],
  sessionRows: SessionRow[],
  nodeKeys: IDBValidKey[],
  nodeRows: Conversation.PersistedNode[],
): ChatPersistedState {
  const { sessionIds, currentSessionId, lastInput, lastUpdateTime } = root.state;
  const sessions: ChatPersistedState["sessions"] = Object.create(null);

  if (sessionIds.length !== sessionRows.length || new Set(sessionIds).size !== sessionIds.length) {
    throw new Error("Invalid persisted session list");
  }

  sessionRows.forEach((fields, index) => {
    const { rootNodeId, activeCursorId, pinnedInputs } = fields;

    if (fields.id !== sessionKeys[index]) {
      throw new Error("Invalid persisted session key");
    }

    sessions[fields.id] = {
      ...sessionFields(fields),
      pinnedInputs: pinnedInputs.map(Conversation.restoreMessage),
      conversation: { rootNodeId, activeCursorId, nodes: Object.create(null) },
    };
  });

  nodeRows.forEach((row, index) => {
    const [sessionId, nodeId] = nodeKeys[index] as [string, string];

    if (nodeId !== row.id || !sessions[sessionId]) {
      throw new Error("Invalid persisted node key");
    }

    sessions[sessionId].conversation.nodes[nodeId] = Conversation.restoreNode(row);
  });

  for (const id of sessionIds) {
    if (!sessions[id]) {
      throw new Error("Missing persisted session");
    }

    Conversation(sessions[id].conversation).validate();
  }

  if (sessionIds.length ? !sessions[currentSessionId] : currentSessionId !== "") {
    throw new Error("Invalid current session ID");
  }

  return { sessionIds, currentSessionId, sessions, lastInput, lastUpdateTime };
}

export function createChatStorage(): PersistStorage<ChatPersistedState, Promise<void>> {
  let baseline: { revision: string; state: ChatPersistedState } | undefined;
  let pending: PendingBatch | undefined;
  let active: Promise<void> | undefined;
  let readable = false;
  let hasLegacyLocalStorage = false;

  async function save(name: string, value: Value, upgrading?: LegacyRoot) {
    const nextRevision = nanoid();

    await withStorageTransaction(
      [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE],
      "readwrite",
      async (tx) => {
        const keyvalStore = tx.objectStore(KEYVAL_STORE);
        const sessionsStore = tx.objectStore(SESSIONS_STORE);
        const nodesStore = tx.objectStore(NODES_STORE);

        const current = await promisifyRequest<ChatRoot | LegacyRoot | string | undefined>(
          keyvalStore.get(name),
        );

        // Never replace a newer snapshot written between the 4.1 read and upgrade.
        if (
          upgrading &&
          (!current ||
            typeof current === "string" ||
            current.version !== upgrading.version ||
            current.revision !== upgrading.revision)
        ) {
          throw new Error("Chat storage changed during upgrade");
        }

        // Another tab may have replaced the snapshot since our last write.
        let previous: ChatPersistedState | undefined;

        if (
          baseline &&
          current &&
          typeof current !== "string" &&
          current.revision === baseline.revision
        ) {
          previous = baseline.state;
        } else {
          sessionsStore.clear();
          nodesStore.clear();
        }

        writeChanges(sessionsStore, nodesStore, value.state, previous);

        const { sessionIds, currentSessionId, lastInput, lastUpdateTime } = value.state;

        keyvalStore.put(
          {
            revision: nextRevision,
            version: value.version,
            state: { sessionIds, currentSessionId, lastInput, lastUpdateTime },
          } satisfies ChatRoot,
          name,
        );

        await promisifyRequest(tx);
      },
    );

    baseline = { revision: nextRevision, state: value.state };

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
      readable = false;

      if (active) {
        await active;
      }

      hasLegacyLocalStorage = false;
      baseline = undefined;

      const [root, sessionKeys, sessionRows, nodeKeys, nodeRows] = await withStorageTransaction(
        [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE],
        "readonly",
        (tx) => {
          const keyvalStore = tx.objectStore(KEYVAL_STORE);
          const sessionsStore = tx.objectStore(SESSIONS_STORE);
          const nodesStore = tx.objectStore(NODES_STORE);

          return Promise.all([
            promisifyRequest<ChatRoot | LegacyRoot | string | undefined>(keyvalStore.get(name)),
            promisifyRequest<IDBValidKey[]>(sessionsStore.getAllKeys()),
            promisifyRequest<SessionRow[] | LegacySessionRow[]>(sessionsStore.getAll()),
            promisifyRequest<IDBValidKey[]>(nodesStore.getAllKeys()),
            promisifyRequest<Conversation.PersistedNode[] | Conversation.SerializedNode[]>(
              nodesStore.getAll(),
            ),
          ]);
        },
      );

      if (root !== undefined && typeof root !== "string") {
        if (root.version === 4.1) {
          // PR #3 kept ordered ID lists in the root and session rows.
          const header = (root as LegacyRoot).state;
          const rows = new Map(
            (sessionRows as LegacySessionRow[]).map((row, index) => {
              if (row.id !== sessionKeys[index]) throw new Error("Invalid persisted session key");
              return [row.id, row] as const;
            }),
          );
          const nodes = new Map<string, Map<string, Conversation.SerializedNode>>();
          (nodeRows as Conversation.SerializedNode[]).forEach((node, index) => {
            const [sessionId, nodeId] = nodeKeys[index] as [string, string];
            if (node.id !== nodeId) throw new Error("Invalid persisted node key");
            const group = nodes.get(sessionId) ?? new Map<string, Conversation.SerializedNode>();
            group.set(nodeId, node);
            nodes.set(sessionId, group);
          });

          const sessions = header.sessions.map((id) => {
            const row = rows.get(id);
            if (!row) throw new Error("Missing persisted session");
            rows.delete(id);
            const group = nodes.get(id);
            const messages = row.messages.map((key) => {
              const node = group?.get(key);
              if (!node) throw new Error("Missing persisted node");
              return node;
            });
            if (messages.length !== (group?.size ?? 0)) throw new Error("Unlisted persisted node");
            nodes.delete(id);
            return { ...row, messages };
          });
          if (rows.size || nodes.size) throw new Error("Unlisted persisted session");

          const state = restoreChatState({ ...header, sessions });
          const value = { state, version: CHAT_STORAGE_VERSION };
          await save(name, value, root as LegacyRoot);
          readable = true;
          return value;
        }

        if (root.version !== CHAT_STORAGE_VERSION) {
          throw new Error("Unsupported chat storage version");
        }

        const state = restoreRows(
          root,
          sessionKeys,
          sessionRows as SessionRow[],
          nodeKeys,
          nodeRows as Conversation.PersistedNode[],
        );

        baseline = { revision: root.revision, state };
        readable = true;

        return { state, version: CHAT_STORAGE_VERSION };
      }

      const saved =
        root === undefined
          ? readLegacyLocalStorage<SerializedChatState>(name)
          : parseLegacyStorageValue<SerializedChatState>(root);

      if (!saved) {
        readable = true;

        return null;
      }

      hasLegacyLocalStorage = true;

      // Zustand passes older snapshots to the existing migrate hook before writing them back.
      if (saved.version !== undefined && saved.version < CHAT_STORAGE_VERSION) {
        readable = true;

        return saved as unknown as Value;
      }

      if (saved.version !== undefined && saved.version !== CHAT_STORAGE_VERSION) {
        throw new Error("Unsupported chat storage version");
      }

      const state = restoreChatState(saved.state);

      await save(name, { state, version: CHAT_STORAGE_VERSION });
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

      if (active) {
        await active;
      }

      baseline = undefined;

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
