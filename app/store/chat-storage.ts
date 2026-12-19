import { createStore, promisifyRequest } from "idb-keyval";
import { isEqual } from "lodash-es";
import { nanoid } from "nanoid";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { Conversation } from "../utils/conversation";
import type { ChatSession, serializeChatState } from "./chat";

type SerializedState = ReturnType<typeof serializeChatState>;
type Snapshot = Parameters<typeof serializeChatState>[0];
type Value = StorageValue<Snapshot>;
type Root = StorageValue<Omit<Snapshot, "sessions"> & { sessions: string[] }> & {
  revision: string;
};
type SessionRow = ReturnType<typeof sessionRow>;
type NodeRow = { sessionId: string; node: Conversation.SerializedNode };

const withChatStore = createStore("keyval-store", "keyval");
const rows = (...path: string[]) => IDBKeyRange.bound(path, [...path, []]);

export function serializeChatNode(node: Conversation.Node) {
  return Conversation.serializeNode({
    ...node,
    // An empty in-flight response must remain retryable after a reload.
    isError: node.isError || (node.streaming && !node.content.length && !node.reasoning.length),
  });
}

function sessionRow({ messages, pinnedInputs, ...session }: ChatSession) {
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
        const row: NodeRow = { sessionId: session.id, node: serializeChatNode(node) };
        store.put(row, [name, session.id, node.id]);
      }
      oldNodes.delete(node.id);
    }
    for (const id of oldNodes.keys()) store.delete([name, session.id, id]);
  }
  for (const id of oldSessions.keys()) store.delete(rows(name, id));
}

function assemble(root: Root, records: (SessionRow | NodeRow)[]) {
  const sessions = new Map<string, SessionRow>();
  const nodes = new Map<string, Map<string, Conversation.SerializedNode>>();
  for (const record of records) {
    if ("node" in record) {
      const { sessionId, node } = record;
      if (!nodes.has(sessionId)) nodes.set(sessionId, new Map());
      nodes.get(sessionId)!.set(node.id, node);
    } else {
      sessions.set(record.id, record);
    }
  }

  const ordered = root.state.sessions.map((id) => {
    const session = sessions.get(id);
    if (!session) throw new Error("Missing persisted session");
    const messages = session.messages.map((key) => {
      const node = nodes.get(id)?.get(key);
      if (!node) throw new Error("Missing persisted message");
      return node;
    });
    return { ...session, messages };
  });
  return { ...root.state, sessions: ordered };
}

async function readChat(name: string) {
  try {
    if (typeof indexedDB === "undefined") return null;
    return await withChatStore("readonly", (store) =>
      Promise.all([
        promisifyRequest<Root | string | undefined>(store.get(name)),
        promisifyRequest<(SessionRow | NodeRow)[]>(store.getAll(rows(name))),
      ]),
    );
  } catch (error) {
    console.warn("IndexedDB unavailable, using localStorage for chat", error);
    return null;
  }
}

export function createChatStorage(
  version: number,
  restore: (session: SerializedState["sessions"][number]) => ChatSession,
  serialize: typeof serializeChatState,
  local: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): PersistStorage<Snapshot, Promise<void>> {
  let baseline: { revision: string; state: Snapshot } | undefined;
  let backend: "indexedDB" | "localStorage" | undefined;
  let migrating: string | null = null;
  let pending: Value | undefined;
  let active: Promise<void> | undefined;

  async function save(name: string, { state, version }: Value) {
    const revision = nanoid();
    await withChatStore("readwrite", async (store) => {
      const current = await promisifyRequest<Root | string | undefined>(store.get(name));
      // A different tab may have replaced our baseline. Only diff matching revisions.
      const previous =
        current != null && typeof current === "object" && current.revision === baseline?.revision
          ? baseline?.state
          : undefined;
      try {
        if (!previous) store.delete(rows(name));
        writeChanges(store, name, state, previous);
        const sessions = state.sessions.map((session) => session.id);
        const root: Root = { revision, version, state: { ...state, sessions } };
        store.put(root, name);
      } catch (error) {
        store.transaction.abort();
        throw error;
      }
      await promisifyRequest(store.transaction);
    });
    baseline = { revision, state };
    // Another tab may have updated the fallback while the transaction was open.
    const source = migrating;
    migrating = null;
    if (source !== null && local.getItem(name) === source) local.removeItem(name);
  }

  // Coalesce only complete snapshots. Skipped writes never become the diff baseline.
  async function drain(name: string) {
    while (pending) {
      const next = pending;
      pending = undefined;
      try {
        await save(name, next);
      } catch (error) {
        console.error("Failed to persist chat", error);
      }
    }
    active = undefined;
  }

  return {
    async getItem(name) {
      if (active) await active;
      backend = undefined;
      baseline = undefined;
      const data = await readChat(name);
      const [root, records] = data ?? [undefined, []];
      const fallback = root == null ? local.getItem(name) : null;
      migrating = data ? fallback : null;
      const saved: StorageValue<SerializedState> | null =
        root != null && typeof root === "object"
          ? { version: root.version, state: assemble(root, records) }
          : JSON.parse(root ?? fallback ?? "null");
      const target = data ? "indexedDB" : "localStorage";
      if (!saved || (typeof saved.version === "number" && saved.version !== version)) {
        // Zustand passes old snapshots directly to the migration hook.
        backend = target;
        return saved as Value | null;
      }
      const state = { ...saved.state, sessions: saved.state.sessions.map(restore) };
      if (root != null && typeof root === "object") baseline = { revision: root.revision, state };
      backend = target;
      return { state, version };
    },
    setItem(name, value) {
      if (!backend || !value.state._hasHydrated) return Promise.resolve();
      if (backend === "localStorage") {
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
      baseline = undefined;
      migrating = null;
      local.removeItem(name);
      if (typeof indexedDB === "undefined") return;
      await withChatStore("readwrite", (store) => {
        store.delete(name);
        store.delete(rows(name));
        return promisifyRequest(store.transaction);
      });
    },
  };
}
