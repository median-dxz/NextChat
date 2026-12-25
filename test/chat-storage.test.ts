import { rawStore, resetTestIndexedDB } from "./helpers/indexeddb";
import { del, get, keys, set } from "idb-keyval";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StoreKey } from "../app/constant";
import { useChatStore } from "../app/store/chat";
import { CHAT_STORAGE_VERSION, createChatStorage } from "../app/store/chat-storage";
import { Conversation } from "../app/utils/conversation";
import {
  KEYVAL_STORE,
  NODES_STORE,
  SESSIONS_STORE,
  closeStorageDatabase,
} from "../app/utils/indexedDB-storage";
import { createPersistStore } from "../app/utils/store";
import { linearConversation } from "./fixtures/conversation";

const name = "test-chat";
const keyval = rawStore(KEYVAL_STORE);
const sessions = rawStore(SESSIONS_STORE);
const nodes = rawStore(NODES_STORE);

function snapshot() {
  const session = {
    ...useChatStore.getState().currentSession(),
    id: "one",
    ...linearConversation([
      { id: "user", role: "user", content: "question" },
      { id: "bot", role: "assistant", content: "partial" },
    ]),
  };
  return {
    version: CHAT_STORAGE_VERSION,
    state: {
      sessions: [session, { ...session, id: "two" }],
      lastInput: "",
      currentSessionIndex: 1,
      lastUpdateTime: 0,
    },
  };
}

beforeEach(resetTestIndexedDB);
afterEach(async () => {
  vi.restoreAllMocks();
  await closeStorageDatabase();
});

test("writes only the changed node and root without touching localStorage, and ignores corrupt localStorage on reload", async () => {
  const storage = createChatStorage();
  expect(await storage.getItem(name)).toBeNull();
  const value = snapshot();
  await storage.setItem(name, value);

  const [first, second] = value.state.sessions;
  const graph = Conversation(first).updateNodeData("bot", (node) => {
    node.streaming = true;
    node.reasoning = "thinking";
    node.content = "answer";
  });

  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  const removeLocal = vi.spyOn(Storage.prototype, "removeItem");
  await storage.setItem(name, {
    ...value,
    state: { ...value.state, sessions: [{ ...first, ...graph.state }, second] },
  });

  expect(write.mock.calls.map(([, key]) => key)).toEqual([["one", "bot"], name]);
  expect(removeLocal).not.toHaveBeenCalled();

  localStorage.setItem(name, "{corrupt-legacy");
  const saved = (await createChatStorage().getItem(name))!;
  expect(saved.state.currentSessionIndex).toBe(1);
  expect(saved.state.sessions[0].messages[1]).toMatchObject({
    content: "answer",
    reasoning: "thinking",
    streaming: false,
  });
  expect(saved.state.sessions[1].messages[1].content).toBe("partial");
});

test("preserves legacy localStorage on migrate throw or write abort without _hasHydrated, then retries cleanly", async () => {
  const oldSnapshot = {
    version: 3.9,
    state: {
      sessions: [snapshot().state.sessions[0]],
      currentSessionIndex: 0,
      lastInput: "legacy",
      lastUpdateTime: 0,
    },
  };
  const raw = JSON.stringify(oldSnapshot);
  localStorage.setItem(StoreKey.Chat, raw);

  const originalPut = IDBObjectStore.prototype.put;
  vi.spyOn(console, "error").mockImplementation(() => {});
  const createTestChat = (migrate: (persisted: any) => any) =>
    createPersistStore(
      { sessions: [] as typeof oldSnapshot.state.sessions, currentSessionIndex: 0, lastInput: "" },
      () => ({}),
      {
        name: StoreKey.Chat,
        version: CHAT_STORAGE_VERSION,
        storage: createChatStorage(),
        skipHydration: true,
        migrate,
      },
    );

  const migrateFailed = createTestChat(() => {
    throw new Error("migrate boom");
  });
  await migrateFailed.persist.rehydrate();
  expect(migrateFailed.getState()._hasHydrated).toBe(false);
  migrateFailed.setState({ lastInput: "overwrite-attempt" });
  expect(localStorage.getItem(StoreKey.Chat)).toBe(raw);
  expect(await get(StoreKey.Chat, keyval)).toBeUndefined();

  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
    throw new Error("tx abort");
  });
  const writeFailed = createTestChat((persisted) => ({
    ...persisted,
    lastInput: "migrated-input",
  }));
  await writeFailed.persist.rehydrate();
  expect(writeFailed.getState()._hasHydrated).toBe(false);
  expect(localStorage.getItem(StoreKey.Chat)).toBe(raw);
  expect(await get(StoreKey.Chat, keyval)).toBeUndefined();

  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(originalPut);
  const retried = createTestChat((persisted) => ({
    ...persisted,
    lastInput: "migrated-input",
  }));
  await retried.persist.rehydrate();
  expect(retried.getState()._hasHydrated).toBe(true);
  expect(retried.getState().lastInput).toBe("migrated-input");
  expect(localStorage.getItem(StoreKey.Chat)).toBeNull();
  expect((await get(StoreKey.Chat, keyval))?.state).not.toHaveProperty("_hasHydrated");
});

test("a burst keeps the first and newest snapshots and deletes removed session rows and nodes", async () => {
  const storage = createChatStorage();
  await storage.getItem(name);
  const value = snapshot();
  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  const first = storage.setItem(name, value);
  const session = value.state.sessions[1];
  const next = {
    ...session,
    topic: "changed",
    messages: session.messages.slice(0, 1),
    activeCursorId: "user",
  };
  let last!: Promise<void>;
  for (let i = 1; i <= 5; i++) {
    last = storage.setItem(name, {
      ...value,
      state: { ...value.state, sessions: [next], lastInput: String(i) },
    });
  }
  await Promise.all([first, last]);
  expect(write.mock.calls.filter(([, key]) => key === name)).toHaveLength(2);
  expect((await createChatStorage().getItem(name))?.state).toMatchObject({
    sessions: [{ id: "two", topic: "changed", messages: [{ id: "user" }] }],
    lastInput: "5",
  });
  expect(await keys(sessions)).toEqual(["two"]);
  expect(await keys(nodes)).toEqual([["two", "user"]]);
});

test("removing chat discards buffered writes and preserves unrelated ordinary stores in keyval", async () => {
  const storage = createChatStorage();
  await storage.getItem(name);
  await set("unrelated", { version: 0, state: { keep: true } }, keyval);
  storage.setItem(name, snapshot());
  storage.setItem(name, snapshot());
  await storage.removeItem(name);
  expect(await storage.getItem(name)).toBeNull();
  expect(await get("unrelated", keyval)).toEqual({ version: 0, state: { keep: true } });
  expect(await keys(sessions)).toEqual([]);
  expect(await keys(nodes)).toEqual([]);
});

test("rejects and aborts partial updates on a failed write, then retries against committed state", async () => {
  const storage = createChatStorage();
  await storage.getItem(name);
  const value = snapshot();
  await storage.setItem(name, value);
  const original = IDBObjectStore.prototype.put;
  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  const [first, second] = value.state.sessions;
  const updated = {
    ...value,
    state: { ...value.state, sessions: [{ ...first, topic: "updated" }, second] },
  };
  write
    .mockImplementationOnce(function (this: IDBObjectStore, row, key) {
      return original.call(this, row, key);
    })
    .mockImplementationOnce(() => {
      throw new Error("quota");
    });
  await expect(storage.setItem(name, updated)).rejects.toThrow("quota");
  expect((await createChatStorage().getItem(name))?.state.sessions[0].topic).toBe(first.topic);
  await storage.setItem(name, updated);
  expect((await createChatStorage().getItem(name))?.state.sessions[0].topic).toBe("updated");
});

test("restores session order and message order across tabs with different baselines", async () => {
  const a = createChatStorage();
  const b = createChatStorage();
  await a.getItem(name);
  const value = snapshot();
  await a.setItem(name, value);
  const other = (await b.getItem(name))!;
  const [first, second] = value.state.sessions;
  await a.setItem(name, { ...value, state: { ...value.state, sessions: [first] } });
  await b.setItem(name, {
    ...other,
    state: { ...other.state, sessions: other.state.sessions.slice().reverse() },
  });
  const saved = (await createChatStorage().getItem(name))!;
  expect(saved.state.sessions.map((s) => s.id)).toEqual([second.id, first.id]);
  expect(saved.state.sessions[0].messages.map((m) => m.id)).toEqual(["user", "bot"]);
});

test("does not replace a broken snapshot with default data on a failed read", async () => {
  const storage = createChatStorage();
  await storage.getItem(name);
  const value = snapshot();
  await storage.setItem(name, value);
  const root = await get(name, keyval);
  await del(["one", "bot"], nodes);
  await expect(storage.getItem(name)).rejects.toThrow("Missing persisted message");
  await storage.setItem(name, snapshot());
  expect(await get(name, keyval)).toEqual(root);
});
