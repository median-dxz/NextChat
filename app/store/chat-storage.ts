import { createStore, promisifyRequest } from "idb-keyval";
import { isEqual } from "lodash-es";
import { nanoid } from "nanoid";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { Conversation } from "../utils/conversation";
import type { ChatSession, serializeChatState } from "./chat";

type SerializedState = ReturnType<typeof serializeChatState>;
type Snapshot = Omit<SerializedState, "sessions"> & { sessions: ChatSession[] };
type Value = StorageValue<Snapshot>;
type Header = Omit<Snapshot, "sessions"> & { sessions: string[] };
type Root = StorageValue<Header> & { revision: string };
type SessionRow = Omit<SerializedState["sessions"][number], "messages"> & { messages: string[] };
type NodeRow = { sessionId: string; node: Conversation.SerializedNode };

const withChatStore = createStore("keyval-store", "keyval");
const rows = (name: string) => IDBKeyRange.bound([name], [name, []]);

export function serializeChatNode(node: Conversation.Node) {
  return Conversation.serializeNode({
    ...node,
    // An empty in-flight response must remain retryable after a reload.
    isError: node.isError || (node.streaming && !node.content.length && !node.reasoning.length),
  });
}

function sessionRow({ messages, pinnedInputs, ...session }: ChatSession): SessionRow {
  return {
    ...session,
    messages: messages.map((node) => node.id),
    pinnedInputs: pinnedInputs.map(Conversation.serializeMessage),
  };
}

function writeChanges(store: IDBObjectStore, name: string, next: Snapshot, previous?: Snapshot) {
  const oldSessions = new Map(previous?.sessions.map((session) => [session.id, session]));
  for (const session of next.sessions) {
    const old = oldSessions.get(session.id);
    oldSessions.delete(session.id);
    if (session === old) continue;

    const row = sessionRow(session);
    if (!old || !isEqual(row, sessionRow(old))) store.put(row, [name, session.id]);
    if (old?.messages === session.messages) continue;
    const oldNodes = new Map(old?.messages.map((node) => [node.id, node]));
    for (const node of session.messages) {
      if (oldNodes.get(node.id) !== node) {
        store.put({ sessionId: session.id, node: serializeChatNode(node) }, [
          name,
          session.id,
          node.id,
        ]);
      }
      oldNodes.delete(node.id);
    }
    for (const id of oldNodes.keys()) store.delete([name, session.id, id]);
  }
  for (const id of oldSessions.keys()) {
    store.delete(IDBKeyRange.bound([name, id], [name, id, []]));
  }
}

function assemble(root: Root, records: (SessionRow | NodeRow)[]): StorageValue<SerializedState> {
  const sessions = new Map<string, SessionRow>();
  const nodes = new Map<string, Map<string, Conversation.SerializedNode>>();
  for (const record of records) {
    if ("node" in record) {
      const group = nodes.get(record.sessionId) ?? new Map();
      group.set(record.node.id, record.node);
      nodes.set(record.sessionId, group);
    } else {
      sessions.set(record.id, record);
    }
  }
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

export function createChatStorage(
  version: number,
  restore: (session: SerializedState["sessions"][number]) => ChatSession,
  serialize: typeof serializeChatState,
  local: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): PersistStorage<Snapshot, Promise<void>> {
  let committed: Snapshot | undefined;
  let revision: string | undefined;
  let pending: Value | undefined;
  let active: Promise<void> | undefined;
  let fallback = false;
  let readable = false;

  async function save(name: string, value: Value) {
    const nextRevision = nanoid();
    await withChatStore("readwrite", async (store) => {
      const current = await promisifyRequest<Root | string | undefined>(store.get(name));
      // Another tab may have replaced the baseline. Never apply a delta to
      // an unrelated snapshot. Preserve the existing last-writer-wins behavior.
      const previous =
        typeof current === "object" && current.revision === revision ? committed : undefined;
      try {
        if (!previous) store.delete(rows(name));
        writeChanges(store, name, value.state, previous);
        const { sessions, ...fields } = value.state;
        store.put(
          {
            revision: nextRevision,
            version: value.version,
            state: { ...fields, sessions: sessions.map((session) => session.id) },
          } satisfies Root,
          name,
        );
      } catch (error) {
        store.transaction.abort();
        throw error;
      }
      await promisifyRequest(store.transaction);
    });
    committed = value.state;
    revision = nextRevision;
  }

  // Compare the newest snapshot with the last committed one, never with a
  // skipped intermediate state. Only one transaction can be in flight.
  async function drain(name: string) {
    try {
      while (pending) {
        const value = pending;
        pending = undefined;
        try {
          await save(name, value);
        } catch (error) {
          console.error("Failed to persist chat", error);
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
      committed = undefined;
      revision = undefined;
      let saved: StorageValue<SerializedState> | null = null;
      let root: Root | string | undefined;
      let records: (SessionRow | NodeRow)[] = [];
      try {
        fallback = typeof indexedDB === "undefined";
        if (!fallback) {
          [root, records] = await withChatStore("readonly", (store) =>
            Promise.all([
              promisifyRequest<Root | string | undefined>(store.get(name)),
              promisifyRequest<(SessionRow | NodeRow)[]>(store.getAll(rows(name))),
            ]),
          );
        }
      } catch (error) {
        console.warn("IndexedDB unavailable, using localStorage for chat", error);
        fallback = true;
      }
      if (typeof root === "object") {
        saved = assemble(root, records);
        revision = root.revision;
      } else {
        const legacy = root ?? local.getItem(name);
        if (legacy) saved = JSON.parse(legacy);
      }
      // Zustand passes older versions directly to the existing migrate hook.
      if (saved && saved.version !== version && typeof saved.version === "number") {
        readable = true;
        return saved as Value;
      }
      const state = saved && { ...saved.state, sessions: saved.state.sessions.map(restore) };
      if (state && revision) committed = state;
      readable = true;
      return state ? { state, version } : null;
    },
    setItem(name, value) {
      if (!readable || !value.state._hasHydrated) return Promise.resolve();
      if (fallback) {
        try {
          local.setItem(name, JSON.stringify({ ...value, state: serialize(value.state) }));
        } catch (error) {
          console.error("Failed to persist chat", error);
        }
        return Promise.resolve();
      }
      pending = value;
      return (active ??= drain(name));
    },
    async removeItem(name) {
      pending = undefined;
      if (active) await active;
      committed = undefined;
      revision = undefined;
      local.removeItem(name);
      if (!fallback)
        await withChatStore("readwrite", (store) => {
          store.delete(name);
          store.delete(rows(name));
          return promisifyRequest(store.transaction);
        });
    },
  };
}
