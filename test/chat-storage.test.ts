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

let storage: ReturnType<typeof createStorage>;
let initial: Parameters<typeof serializeChatState>[0];
const save = (changes: Partial<typeof initial> = {}) =>
  storage.setItem(name, { version: 4.1, state: { ...initial, ...changes } });
const reload = async () => (await createStorage().getItem(name))!.state;

beforeEach(async () => {
  await clear();
  localStorage.clear();
  storage = createStorage();
  const session = {
    ...useChatStore.getState().currentSession(),
    id: "one",
    ...linearConversation([
      { id: "user", role: "user", content: "question" },
      { id: "bot", role: "assistant", content: "partial" },
    ]),
  };
  const state = serializeChatState({
    ...useChatStore.getState(),
    sessions: [session, { ...session, id: "two" }],
    _hasHydrated: true,
  });
  await set(name, JSON.stringify({ version: 4.1, state }));
  initial = (await storage.getItem(name))!.state;
});
afterEach(() => vi.restoreAllMocks());

test("migrates the legacy string, then writes only the changed node and root", async () => {
  await save();
  const [first, second] = initial.sessions;
  const graph = Conversation(first).updateNodeData("bot", (node) => {
    node.streaming = true;
    node.reasoning = "thinking";
    node.content = "answer";
  });
  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  await save({ sessions: [{ ...first, ...graph.state }, second] });
  expect(write.mock.calls.map(([, key]) => key)).toEqual([[name, "one", "bot"], name]);
  const saved = await reload();
  expect(saved.sessions[0].messages[1]).toMatchObject({
    content: "answer",
    reasoning: "thinking",
    streaming: false,
  });
  expect(saved.sessions[1].messages[1].content).toBe("partial");
});

test("a burst keeps the first and newest snapshots, including skipped changes and deletions", async () => {
  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  const first = save();
  const session = initial.sessions[1];
  const next = {
    ...session,
    topic: "changed",
    messages: session.messages.slice(0, 1),
    activeCursorId: "user",
  };
  for (let i = 1; i <= 1000; i++) {
    save({ sessions: [next], lastInput: String(i) });
  }
  await first;
  expect(write.mock.calls.filter(([, key]) => key === name)).toHaveLength(2);
  expect(await reload()).toMatchObject({
    sessions: [{ id: "two", topic: "changed", messages: [{ id: "user" }] }],
    lastInput: "1000",
  });
  expect((await keys()).filter((key) => Array.isArray(key) && key[0] === name)).toEqual([
    [name, "two"],
    [name, "two", "user"],
  ]);
});

test("removing the store discards buffered writes without clearing unrelated keys", async () => {
  await set("unrelated", "still here");
  save();
  save();
  await storage.removeItem(name);
  expect(await storage.getItem(name)).toBeNull();
  expect(await get("unrelated")).toBe("still here");
});

test("aborts partial updates on a failed write and retries against the committed state", async () => {
  await save();

  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const [first, second] = initial.sessions;
  const updated = { sessions: [{ ...first, topic: "updated" }, second] };
  // Fail the root put after the session row was already enqueued.
  const original = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    row,
    key,
  ) {
    if (key === name) throw new Error("quota");
    return original.call(this, row, key);
  });
  await save(updated);
  expect(error).toHaveBeenCalled();
  expect((await reload()).sessions[0].topic).toBe(first.topic);
  vi.mocked(IDBObjectStore.prototype.put).mockRestore();
  await save(updated);
  expect((await reload()).sessions[0].topic).toBe("updated");
});

test("restores session order and message order across tabs with different baselines", async () => {
  const otherTab = createStorage();
  await save();
  const other = (await otherTab.getItem(name))!;
  const [first, second] = initial.sessions;
  await save({ sessions: [first] });
  await otherTab.setItem(name, {
    ...other,
    state: { ...other.state, sessions: other.state.sessions.slice().reverse() },
  });
  const saved = await reload();
  expect(saved.sessions.map((s) => s.id)).toEqual([second.id, first.id]);
  expect(saved.sessions[0].messages.map((m) => m.id)).toEqual(["user", "bot"]);
});

test("does not replace a broken snapshot with default data on a failed read", async () => {
  await save();
  const root = await get(name);
  await del([name, "one", "bot"]);
  await expect(storage.getItem(name)).rejects.toThrow("Missing persisted message");
  await save();
  expect(await get(name)).toEqual(root);
});

test("a null root migrates the fallback only after a successful commit", async () => {
  const legacy = await get<string>(name);
  localStorage.setItem(name, legacy!);
  await set(name, null);
  expect((await storage.getItem(name))!.state.sessions).toHaveLength(2);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
    throw new Error("quota");
  });
  await save();
  expect(localStorage.getItem(name)).toBe(legacy);
  await save();
  expect(localStorage.getItem(name)).toBeNull();
  expect((await reload()).sessions).toHaveLength(2);
});

test("removal before hydration works without IndexedDB", async () => {
  localStorage.setItem(name, "legacy");
  vi.stubGlobal("indexedDB", undefined);
  try {
    await createStorage().removeItem(name);
    expect(localStorage.getItem(name)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
