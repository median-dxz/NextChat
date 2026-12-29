import { rawStore, resetTestIndexedDB, seedV1Database } from "./helpers/indexeddb";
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
import { deserializeAppState, getLocalAppState, mergeAppState } from "../app/utils/sync";
import {
  restoreChatState,
  serializeChatState,
  type SerializedChatState,
} from "../app/store/chat-serialization";
import type { ChatPersistedState } from "../app/store/chat-types";
import { baselineChat } from "./fixtures/chat-a6bc96d5";
import { linearConversation } from "./fixtures/conversation";

vi.mock("../app/store/prompt", () => ({
  usePromptStore: { getState: () => ({ prompts: {} }), setState: vi.fn() },
}));

const name = "test-chat";
const keyval = rawStore(KEYVAL_STORE);
const sessions = rawStore(SESSIONS_STORE);
const nodes = rawStore(NODES_STORE);

const reload = async () => (await createChatStorage().getItem(name))!.state;

function snapshot() {
  const session = {
    ...useChatStore.getState().currentSession(),
    id: "one",
    conversation: linearConversation([
      { id: "user", role: "user", content: "question" },
      { id: "bot", role: "assistant", content: "partial" },
    ]),
  };

  return {
    version: CHAT_STORAGE_VERSION,
    state: {
      sessions: { one: session, two: { ...session, id: "two" } },
      sessionIds: ["one", "two"],
      lastInput: "",
      currentSessionId: "two",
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

  const { one: first, two: second } = value.state.sessions;

  const conversation = Conversation.mutate(first.conversation, (tree) =>
    tree.node("bot").update((node) => {
      node.streaming = true;
      node.reasoning = "thinking";
      node.content = "answer";
    }),
  );

  const write = vi.spyOn(IDBObjectStore.prototype, "put");
  const removeLocal = vi.spyOn(Storage.prototype, "removeItem");

  await storage.setItem(name, {
    ...value,
    state: { ...value.state, sessions: { one: { ...first, conversation }, two: second } },
  });

  expect(write.mock.calls.map(([, key]) => key)).toEqual([["one", "bot"], name]);
  expect(removeLocal).not.toHaveBeenCalled();

  localStorage.setItem(name, "{corrupt-legacy");

  const saved = await reload();

  expect(saved.currentSessionId).toBe("two");
  expect(saved.sessions.one.conversation.nodes.bot).toMatchObject({
    content: "answer",
    reasoning: "thinking",
    streaming: false,
  });
  expect(saved.sessions.two.conversation.nodes.bot.content).toBe("partial");
});

test("preserves legacy localStorage on migrate throw or write abort without _hasHydrated, then retries cleanly", async () => {
  const {
    sessions: oldSessions,
    currentSessionIndex,
    lastInput,
    lastUpdateTime,
  } = baselineChat.state;

  const oldSnapshot = {
    version: 3.9,
    state: { sessions: oldSessions, currentSessionIndex, lastInput, lastUpdateTime },
  };

  const raw = JSON.stringify(oldSnapshot);

  localStorage.setItem(StoreKey.Chat, raw);

  const originalPut = IDBObjectStore.prototype.put;

  vi.spyOn(console, "error").mockImplementation(() => {});

  const createTestChat = (migrate: (persisted: unknown) => ChatPersistedState) =>
    createPersistStore(
      {
        sessions: {} as ChatPersistedState["sessions"],
        sessionIds: [] as string[],
        currentSessionId: "",
        lastInput: "",
      },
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
    ...restoreChatState(persisted as SerializedChatState),
    lastInput: "migrated-input",
  }));

  await writeFailed.persist.rehydrate();

  expect(writeFailed.getState()._hasHydrated).toBe(false);
  expect(localStorage.getItem(StoreKey.Chat)).toBe(raw);
  expect(await get(StoreKey.Chat, keyval)).toBeUndefined();

  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(originalPut);

  const retried = createTestChat((persisted) => ({
    ...restoreChatState(persisted as SerializedChatState),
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
  const session = value.state.sessions.two;

  const next = {
    ...session,
    topic: "changed",
    conversation: {
      ...session.conversation,
      nodes: { user: session.conversation.nodes.user },
      activeCursorId: "user",
    },
  };

  let last!: Promise<void>;

  for (let i = 1; i <= 5; i++) {
    last = storage.setItem(name, {
      ...value,
      state: { ...value.state, sessionIds: ["two"], sessions: { two: next }, lastInput: String(i) },
    });
  }

  await Promise.all([first, last]);

  expect(write.mock.calls.filter(([, key]) => key === name)).toHaveLength(2);
  expect(await reload()).toMatchObject({
    sessionIds: ["two"],
    sessions: {
      two: { id: "two", topic: "changed", conversation: { nodes: { user: { id: "user" } } } },
    },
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
  const { one: first, two: second } = value.state.sessions;

  const updated = {
    ...value,
    state: { ...value.state, sessions: { one: { ...first, topic: "updated" }, two: second } },
  };

  write
    .mockImplementationOnce(function (this: IDBObjectStore, row, key) {
      return original.call(this, row, key);
    })
    .mockImplementationOnce(() => {
      throw new Error("quota");
    });

  await expect(storage.setItem(name, updated)).rejects.toThrow("quota");

  expect((await reload()).sessions.one.topic).toBe(first.topic);

  await storage.setItem(name, updated);

  expect((await reload()).sessions.one.topic).toBe("updated");
});

test("restores session order and message order across tabs with different baselines", async () => {
  const a = createChatStorage();
  const b = createChatStorage();

  await a.getItem(name);

  const value = snapshot();

  await a.setItem(name, value);

  const other = (await b.getItem(name))!;
  const { one: first, two: second } = value.state.sessions;

  await a.setItem(name, {
    ...value,
    state: {
      ...value.state,
      sessions: { one: first },
      sessionIds: ["one"],
      currentSessionId: "one",
    },
  });

  await b.setItem(name, {
    ...other,
    state: { ...other.state, sessionIds: other.state.sessionIds.slice().reverse() },
  });

  const saved = await reload();

  expect(saved.sessionIds).toEqual([second.id, first.id]);
  expect(
    Conversation(saved.sessions.two.conversation)
      .projectActive()
      .map((m) => m.id),
  ).toEqual(["user", "bot"]);
});

test("does not replace a broken snapshot with default data on a failed read", async () => {
  const storage = createChatStorage();

  await storage.getItem(name);

  const value = snapshot();

  await storage.setItem(name, value);

  const root = await get(name, keyval);

  await del(["one", "bot"], nodes);
  await expect(storage.getItem(name)).rejects.toThrow();
  await storage.setItem(name, snapshot());

  expect(await get(name, keyval)).toEqual(root);
});

// 57630fcd stored ordered IDs on the root and session rows, with wire messages
// keyed by [sessionId, nodeId]. Keep this independent of the 4.2 writer.
async function seedThreeTable41() {
  const [first, second] = baselineChat.state.sessions;
  const root = {
    version: 4.1,
    revision: "pr3",
    state: {
      sessions: ["second", "first"],
      currentSessionIndex: 1,
      lastInput: "last",
      lastUpdateTime: 345,
    },
  };
  await set(name, root, keyval);
  await set(
    "first",
    { ...first, messages: ["question"], rootNodeId: "question", activeCursorId: "question" },
    sessions,
  );
  await set(["first", "question"], { ...second.messages[0], content: "other session" }, nodes);
  await set("second", { ...second, messages: second.messages.map((node) => node.id) }, sessions);
  for (const node of second.messages) {
    await set(["second", node.id], node, nodes);
  }
  return root;
}

test("upgrades PR #3 tables atomically and exports all branches after retry and reload", async () => {
  const root = await seedThreeTable41();
  const storage = createChatStorage();
  const original = IDBObjectStore.prototype.put;
  const write = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (this.name === KEYVAL_STORE) throw new Error("abort upgrade");
    return original.call(this, value, key);
  });
  await expect(storage.getItem(name)).rejects.toThrow("abort upgrade");
  write.mockRestore();
  await storage.setItem(name, snapshot());
  expect(await get(name, keyval)).toEqual(root);
  expect((await get("second", sessions)).messages).toEqual(["question", "reply", "branch"]);
  expect((await get(["second", "reply"], nodes)).audio_url).toBe("/voice.wav");

  const upgraded = await storage.getItem(name);
  expect(upgraded?.version).toBe(4.2);
  expect((await get(name, keyval)).version).toBe(4.2);
  expect(await get("second", sessions)).not.toHaveProperty("messages");
  const restored = await reload();
  expect(restored).toEqual(upgraded!.state);
  expect(restored).toMatchObject({
    sessionIds: ["second", "first"],
    currentSessionId: "first",
    lastInput: "last",
    lastUpdateTime: 345,
  });
  const [second, first] = serializeChatState(restored).sessions;
  expect(first.messages[0].content).toBe("other session");
  expect(second.activeCursorId).toBe("reply");
  expect(second.pinnedInputs[0].content).toBe("pinned");
  expect(second.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "question", content: "hello" }),
      expect.objectContaining({ id: "branch", parentId: "question" }),
      expect.objectContaining({
        id: "reply",
        audio_url: "/voice.wav",
        nodeSummaries: expect.objectContaining({
          segment: expect.objectContaining({ content: "summary" }),
        }),
      }),
    ]),
  );
});

test("rejects a missing inactive PR #3 leaf without overwriting the old tables", async () => {
  const root = await seedThreeTable41();
  await del(["second", "branch"], nodes);
  const storage = createChatStorage();
  await expect(storage.getItem(name)).rejects.toThrow(/missing persisted node/i);
  await storage.setItem(name, snapshot());
  expect(await get(name, keyval)).toEqual(root);
  expect(await get(["second", "reply"], nodes)).toHaveProperty("audio_url");
});

test("a competing PR #3 upgrade cannot overwrite the first committed revision", async () => {
  await seedThreeTable41();
  const a = createChatStorage();
  const b = createChatStorage();
  const results = await Promise.allSettled([a.getItem(name), b.getItem(name)]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results).toContainEqual({
    status: "rejected",
    reason: new Error("Chat storage changed during upgrade"),
  });
  expect((await reload()).sessionIds).toEqual(["second", "first"]);
});

test("does not treat other table versions as PR #3", async () => {
  const root = { ...(await seedThreeTable41()), version: 4.3 };
  await set(name, root, keyval);
  const storage = createChatStorage();
  await expect(storage.getItem(name)).rejects.toThrow("Unsupported chat storage version");
  await storage.setItem(name, snapshot());
  expect(await get(name, keyval)).toEqual(root);
});

test.each(["indexedDB", "localStorage"])(
  "migrates a6bc96d5 from %s atomically and can retry after an abort",
  async (source) => {
    const raw = JSON.stringify(baselineChat);

    if (source === "indexedDB") {
      await seedV1Database({ [name]: raw });
      localStorage.setItem(name, "{broken-copy");
    } else {
      localStorage.setItem(name, raw);
    }

    vi.spyOn(console, "error").mockImplementation(() => {});

    const createTestChat = () =>
      createPersistStore(
        {
          sessions: {} as ChatPersistedState["sessions"],
          sessionIds: [] as string[],
          currentSessionId: "",
          lastInput: "",
        },
        () => ({}),
        {
          name,
          version: CHAT_STORAGE_VERSION,
          storage: createChatStorage(),
          skipHydration: true,
          partialize: ({ sessions, sessionIds, currentSessionId, lastInput, lastUpdateTime }) => ({
            sessions,
            sessionIds,
            currentSessionId,
            lastInput,
            lastUpdateTime,
          }),
          migrate: (persisted) => restoreChatState(persisted as SerializedChatState),
        },
      );

    const original = IDBObjectStore.prototype.put;

    const write = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      row,
      key,
    ) {
      if (this.name === NODES_STORE) {
        throw new Error("abort migration");
      }

      return original.call(this, row, key);
    });

    const failed = createTestChat();

    await failed.persist.rehydrate();
    expect(failed.getState()._hasHydrated).toBe(false);
    failed.setState({ lastInput: "overwrite-attempt" });

    expect(await keys(sessions)).toEqual([]);
    expect(await keys(nodes)).toEqual([]);
    expect(await get(name, keyval)).toBe(source === "indexedDB" ? raw : undefined);
    expect(localStorage.getItem(name)).toBe(source === "localStorage" ? raw : "{broken-copy");

    write.mockRestore();

    const retried = createTestChat();

    await retried.persist.rehydrate();
    expect(retried.getState()._hasHydrated).toBe(true);

    const { sessions: migratedSessions, sessionIds, currentSessionId, lastInput, lastUpdateTime } =
      retried.getState();

    const state = {
      sessions: migratedSessions,
      sessionIds,
      currentSessionId,
      lastInput,
      lastUpdateTime,
    };

    expect(state).toMatchObject({
      sessionIds: ["first", "second"],
      currentSessionId: "second",
      lastInput: "last",
      lastUpdateTime: 345,
    });
    expect(localStorage.getItem(name)).toBeNull();
    expect((await get(name, keyval)).version).toBe(CHAT_STORAGE_VERSION);
    expect((await get(name, keyval)).state).toEqual({
      sessionIds: ["first", "second"],
      currentSessionId: "second",
      lastInput: "last",
      lastUpdateTime: 345,
    });

    const row = await get("second", sessions);

    expect(row).not.toHaveProperty("messages");
    expect(row).not.toHaveProperty("nodeIds");
    expect(row).not.toHaveProperty("nodeCount");

    const stored = await get(["second", "reply"], nodes);

    expect(stored).not.toHaveProperty("date");
    expect(stored).not.toHaveProperty("audio_url");
    expect(stored).not.toHaveProperty("streaming");
    expect(stored).not.toHaveProperty("isMcpResponse");

    const restored = await reload();

    expect(restored).toEqual(state);

    const { conversation, pinnedInputs } = restored.sessions.second;

    expect(
      Conversation(conversation)
        .projectActive()
        .map((node) => node.id),
    ).toEqual(["question", "reply"]);
    expect(conversation.nodes.branch).toMatchObject({ createdAt: 0, content: "", isError: false });
    expect(conversation.nodes.reply).toMatchObject({
      audioUrl: "/voice.wav",
      createdAt: new Date(2024, 11, 25, 10, 20, 30).getTime(),
      reasoningDurationMs: 0,
      nodeSummaries: { segment: { content: "summary" } },
    });
    expect(pinnedInputs[0]).toMatchObject({ createdAt: 0, content: "pinned", streaming: false });
  },
);

test("backups keep old selection and audio fields, numeric times and inactive branches", () => {
  const state = restoreChatState(JSON.parse(JSON.stringify(baselineChat.state)));
  const reply = state.sessions.second.conversation.nodes.reply;

  reply.updatedAt = reply.createdAt + 1234;

  const backup = serializeChatState(state);

  expect(backup.currentSessionIndex).toBe(1);
  expect(backup.sessions[1].messages.find((message) => message.id === "reply")).toMatchObject({
    audio_url: "/voice.wav",
    date: expect.any(String),
    updatedAt: reply.updatedAt,
  });

  backup.sessions[1].messages.reverse().forEach((message) => {
    message.date = "invalid";
  });

  expect(restoreChatState(JSON.parse(JSON.stringify(backup)))).toEqual(state);
});

test("session ordering, cursor, and inactive branches write only affected records", async () => {
  const storage = createChatStorage();

  await storage.getItem(name);

  const { version, state } = snapshot();

  await storage.setItem(name, { version, state });

  const write = vi.spyOn(IDBObjectStore.prototype, "put");

  const reordered = { ...state, sessionIds: ["two", "one"] };

  await storage.setItem(name, { version, state: reordered });

  expect(write.mock.calls.map(([, key]) => key)).toEqual([name]);

  write.mockClear();

  const selected = { ...reordered, currentSessionId: "one" };

  await storage.setItem(name, { version, state: selected });

  expect(write.mock.calls.map(([, key]) => key)).toEqual([name]);

  write.mockClear();

  const { one, two } = selected.sessions;
  const moved = { ...one, conversation: { ...one.conversation, activeCursorId: "user" } };

  await storage.setItem(name, { version, state: { ...selected, sessions: { one: moved, two } } });

  expect(write.mock.calls.map(([, key]) => key)).toEqual(["one", name]);

  write.mockClear();

  const branch = Conversation.createNode({
    id: "branch",
    role: "assistant",
    parentId: "user",
    outlineLevel: 2,
  });

  const inserted = {
    ...moved,
    conversation: { ...moved.conversation, nodes: { ...moved.conversation.nodes, branch } },
  };

  await storage.setItem(name, {
    version,
    state: { ...selected, sessions: { one: inserted, two } },
  });

  expect(write.mock.calls.map(([, key]) => key)).toEqual([["one", "branch"], name]);
  expect((await reload()).sessions.one.conversation.nodes.branch).toEqual(branch);
});

test("a valid remote tree that conflicts with a local successor is rejected without losing other sessions or selection", () => {
  const local = getLocalAppState();
  const chat = local[StoreKey.Chat];
  const { one } = snapshot().state.sessions;

  Object.assign(chat, {
    sessions: { one },
    sessionIds: ["one"],
    currentSessionId: "one",
  });

  const remote = structuredClone(local);
  const { two } = snapshot().state.sessions;

  two.lastUpdate = one.lastUpdate + 1;

  const conflicting = {
    ...one,
    conversation: linearConversation([
      { id: "user", role: "user", content: "question" },
      { id: "other-reply", role: "assistant", content: "other answer" },
    ]),
  };

  Object.assign(remote[StoreKey.Chat], {
    sessions: { one: conflicting, two },
    sessionIds: ["two", "one"],
    currentSessionId: "two",
  });

  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

  const result = mergeAppState(local, remote)[StoreKey.Chat];

  expect(warning).toHaveBeenCalledOnce();
  expect(result.sessions.one).toBe(one);
  expect(result.sessions.two).toBe(two);
  expect(result.sessionIds).toEqual(["two", "one"]);
  expect(result.currentSessionId).toBe("one");
});

test("the application backup importer accepts a6bc96d5 data and validates its graph before publication", () => {
  const data = { [StoreKey.Chat]: structuredClone(baselineChat.state) };
  const state = deserializeAppState(JSON.stringify(data))[StoreKey.Chat];

  expect(state.currentSessionId).toBe("second");
  expect(state.sessions.second.conversation.nodes.branch.content).toBe("");

  Object.assign(data[StoreKey.Chat].sessions[1].messages[0], { parentId: "missing" });

  expect(() => deserializeAppState(JSON.stringify(data))).toThrow();
});
