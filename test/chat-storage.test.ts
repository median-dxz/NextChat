import "fake-indexeddb/auto";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { get, set, clear, keys, del } from "idb-keyval";
import { createChatStorage } from "../app/store/chat-storage";
import { restoreChatSession, serializeChatState, useChatStore } from "../app/store/chat";
import { Conversation } from "../app/utils/conversation";
import { linearConversation } from "./fixtures/conversation";

const name = "test-chat";
const createStorage = () =>
  createChatStorage(4.1, restoreChatSession, serializeChatState, localStorage);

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
    version: 4.1,
    state: {
      sessions: [session, { ...session, id: "two" }],
      lastInput: "",
      currentSessionIndex: 0,
      lastUpdateTime: 0,
      _hasHydrated: true,
    },
  };
}

beforeEach(async () => {
  await clear();
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

test("migrates the legacy string, then writes only the changed node and root", async () => {
  const storage = createStorage();
  const value = snapshot();
  await set(name, JSON.stringify(value));
  const loaded = (await storage.getItem(name))!;
  await storage.setItem(name, loaded);
  const [first, second] = loaded.state.sessions;
  const graph = Conversation(first).updateNodeData("bot", (node) => {
    node.streaming = true;
    node.reasoning = "thinking";
    node.content = "answer";
  });
  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  await storage.setItem(name, {
    ...loaded,
    state: { ...loaded.state, sessions: [{ ...first, ...graph.state }, second] },
  });
  expect(write.mock.calls.map(([, key]) => key)).toEqual([[name, "one", "bot"], name]);
  const saved = (await createStorage().getItem(name))!;
  expect(saved.state.sessions[0].messages[1]).toMatchObject({
    content: "answer",
    reasoning: "thinking",
    streaming: false,
  });
  expect(saved.state.sessions[1].messages[1].content).toBe("partial");
});

test("a burst keeps the first and newest snapshots, including skipped changes and deletions", async () => {
  const storage = createStorage();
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
  for (let i = 1; i <= 1000; i++) {
    storage.setItem(name, {
      ...value,
      state: { ...value.state, sessions: [next], lastInput: String(i) },
    });
  }
  await first;
  expect(write.mock.calls.filter(([, key]) => key === name)).toHaveLength(2);
  expect((await createStorage().getItem(name))?.state).toMatchObject({
    sessions: [{ id: "two", topic: "changed", messages: [{ id: "user" }] }],
    lastInput: "1000",
  });
  expect((await keys()).filter((key) => Array.isArray(key) && key[0] === name)).toEqual([
    [name, "two"],
    [name, "two", "user"],
  ]);
});

test("removing the store discards buffered writes without clearing unrelated keys", async () => {
  const storage = createStorage();
  await storage.getItem(name);
  await set("unrelated", "still here");
  storage.setItem(name, snapshot());
  storage.setItem(name, snapshot());
  await storage.removeItem(name);
  expect(await storage.getItem(name)).toBeNull();
  expect(await get("unrelated")).toBe("still here");
});

test("aborts partial updates on a failed write and retries against the committed state", async () => {
  const storage = createStorage();
  await storage.getItem(name);
  const value = snapshot();
  await storage.setItem(name, value);
  const original = IDBObjectStore.prototype.put;
  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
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
  await storage.setItem(name, updated);
  expect(error).toHaveBeenCalled();
  expect((await createStorage().getItem(name))?.state.sessions[0].topic).toBe(first.topic);
  await storage.setItem(name, updated);
  expect((await createStorage().getItem(name))?.state.sessions[0].topic).toBe("updated");
});

test("restores session order and message order across tabs with different baselines", async () => {
  const a = createStorage();
  const b = createStorage();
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
  const saved = (await createStorage().getItem(name))!;
  expect(saved.state.sessions.map((s) => s.id)).toEqual([second.id, first.id]);
  expect(saved.state.sessions[0].messages.map((m) => m.id)).toEqual(["user", "bot"]);
});

test("does not replace a broken snapshot with default data on a failed read", async () => {
  const storage = createStorage();
  await storage.getItem(name);
  const value = snapshot();
  await storage.setItem(name, value);
  const root = await get(name);
  await del([name, "one", "bot"]);
  await expect(storage.getItem(name)).rejects.toThrow("Missing persisted message");
  await storage.setItem(name, snapshot());
  expect(await get(name)).toEqual(root);
});
