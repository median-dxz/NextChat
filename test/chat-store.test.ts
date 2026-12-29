import { rawStore, resetTestIndexedDB } from "./helpers/indexeddb";
import { get, values } from "idb-keyval";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NODES_STORE, SESSIONS_STORE } from "../app/utils/indexedDB-storage";

const apiMocks = vi.hoisted(() => ({ chat: vi.fn() }));

vi.mock("../app/client/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/client/api")>()),
  ClientApi: class {
    llm: {
      providerName: string;
      chat: (options: unknown) => unknown;
    };

    constructor(providerName: string) {
      this.llm = {
        providerName,
        chat: (options) => apiMocks.chat(options, providerName),
      };
    }
  },
}));

vi.mock("../app/mcp/actions", () => ({
  executeMcpAction: vi.fn(),
  getAllTools: vi.fn().mockResolvedValue([]),
  isMcpEnabled: vi.fn().mockResolvedValue(false),
}));

vi.mock("../app/store/prompt", () => ({
  usePromptStore: {
    getState: () => ({ prompts: {} }),
    setState: vi.fn(),
  },
}));

import { DEFAULT_TOPIC, useChatStore } from "../app/store/chat";
import { useAppConfig } from "../app/store/config";
import { StoreKey } from "../app/constant";
import {
  deserializeAppState,
  getLocalAppState,
  mergeAppState,
  serializeAppState,
} from "../app/utils/sync";
import { Conversation } from "../app/utils/conversation";
import { generatedSummary, linearConversation } from "./fixtures/conversation";

const initialSession = structuredClone(useChatStore.getState().currentSession());
const initialConfig = useAppConfig.getState();

function message(role: Conversation.Message["role"], content: string): Conversation.Message {
  return Conversation.createMessage({
    id: `${role}-${content}`,
    createdAt: 0,
    role,
    content,
  });
}

function setSession(messages: Conversation.Message[]) {
  const session = structuredClone(initialSession);

  session.conversation = linearConversation(messages);
  session.topic = DEFAULT_TOPIC;

  session.mask.modelConfig = {
    ...session.mask.modelConfig,
    enableInjectSystemPrompts: false,
  };

  useChatStore.setState({
    sessions: { [session.id]: session },
    sessionIds: [session.id],
    currentSessionId: session.id,
  });

  return session;
}

const sessions = rawStore(SESSIONS_STORE);
const nodes = rawStore(NODES_STORE);

function seedLegacyChatState(version: number, legacySessions: unknown[]) {
  localStorage.setItem(
    StoreKey.Chat,
    JSON.stringify({
      state: {
        sessions: legacySessions,
        currentSessionIndex: 0,
        lastInput: "",
      },
      version,
    }),
  );
}

function setGlobalMemorySession() {
  const session = setSession([message("user", "question"), message("assistant", "answer")]);

  session.globalMemory = {
    enabled: true,
    prompt: "update memory",
    content: "old memory",
    revision: 0,
  };

  return session;
}

beforeEach(async () => {
  await resetTestIndexedDB();
  apiMocks.chat.mockReset();
  await useChatStore.persist.rehydrate();

  await useChatStore.setState({
    sessions: { [initialSession.id]: structuredClone(initialSession) },
    sessionIds: [initialSession.id],
    currentSessionId: initialSession.id,
    lastInput: "",
  });

  useAppConfig.setState({ enableAutoGenerateTitle: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  useAppConfig.setState(initialConfig);
});

describe("chat store persistence and owned lifecycles", () => {
  test("deletes the requested session after a new session shifts its index", () => {
    const targetId = useChatStore.getState().currentSession().id;

    useChatStore.getState().newSession();

    const newSessionId = useChatStore.getState().currentSession().id;

    useChatStore.getState().deleteSession(targetId);

    expect(useChatStore.getState().sessionIds).toEqual([newSessionId]);
    expect(useChatStore.getState().currentSession().id).toBe(newSessionId);
  });

  test("reordering and streaming preserve unrelated sessions, nodes and metadata", () => {
    const session = setSession([message("user", "question"), message("assistant", "partial")]);
    const { rootNodeId, activeCursorId } = session.conversation;

    useChatStore.getState().newSession();

    const before = useChatStore.getState();

    before.moveSession(0, 1);

    const moved = useChatStore.getState();

    expect(moved.currentSessionId).toBe(before.currentSessionId);
    expect(moved.sessions).toBe(before.sessions);

    moved.updateNode(session.id, activeCursorId!, (node) => {
      node.content = "complete";
    });

    const after = useChatStore.getState();
    const changed = after.sessions[session.id];

    expect(after.sessionIds).toBe(moved.sessionIds);
    expect(after.currentSession()).toBe(moved.currentSession());
    expect(changed.conversation.nodes[rootNodeId!]).toBe(session.conversation.nodes[rootNodeId!]);
    expect(changed.conversation.nodes[activeCursorId!].content).toBe("complete");
    expect(session.conversation.nodes[activeCursorId!].content).toBe("partial");

    for (const field of ["mask", "pinnedInputs", "globalMemory", "stat"] as const) {
      expect(changed[field]).toBe(session[field]);
    }

    after.updateSession(session.id, (draft) => {
      draft.stat.charCount = 12;
    });

    const updated = useChatStore.getState().sessions[session.id];

    expect(updated.conversation).toBe(changed.conversation);
    expect(updated.stat.charCount).toBe(12);
    expect(changed.stat.charCount).toBe(0);
  });

  test("publishes and persists only the successful transaction", () => {
    const session = setSession([message("user", "question")]);
    const original = useChatStore.getState();
    const save = vi.spyOn(useChatStore.persist.getOptions().storage!, "setItem");
    const listener = vi.fn();
    const unsubscribe = useChatStore.subscribe(listener);

    useChatStore.getState().updateNode(session.id, "deleted", () => {
      throw Error("unreachable");
    });

    useChatStore.getState().updateSession(session.id, () => {});

    expect(() =>
      original.updateSession(session.id, (draft) => {
        draft.topic = "discard";
        draft.conversation.insert(Conversation.createNode({ role: "assistant" }));

        throw new Error("cancel transaction");
      }),
    ).toThrow("cancel transaction");

    expect(useChatStore.getState()).toBe(original);
    expect(listener).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();

    original.updateSession(session.id, (draft) => {
      draft.topic = "saved";
      draft.conversation.insert(Conversation.createNode({ id: "reply", role: "assistant" }));

      draft.conversation.node("reply").update((node) => {
        node.content = "answer";
      });

      expect(draft.conversation.projectActive().at(-1)?.content).toBe("answer");
    });

    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(original.sessions[session.id].conversation.nodes.reply).toBeUndefined();
    expect(useChatStore.getState().currentSession().topic).toBe("saved");
  });

  test("keeps invalid remote conversations out while merging other sessions", () => {
    const template = setSession([message("user", "valid")]);
    const local = getLocalAppState();
    const remote = structuredClone(local);
    const invalid = structuredClone(template);

    invalid.id = "invalid-remote";
    invalid.conversation.nodes[invalid.conversation.rootNodeId!].parentId = "missing-parent";

    const valid = structuredClone(template);

    valid.id = "valid-remote";

    const extension = Conversation.createNode({
      ...message("assistant", "remote extension"),
      parentId: template.conversation.rootNodeId!,
      outlineLevel: 1,
    });

    const merged = structuredClone(template);

    merged.conversation.nodes[merged.conversation.rootNodeId!].content = "remote conflict";
    merged.conversation.nodes[extension.id] = extension;

    remote[StoreKey.Chat].sessions = {
      [invalid.id]: invalid,
      [valid.id]: valid,
      [merged.id]: merged,
    };

    remote[StoreKey.Chat].sessionIds = [invalid.id, valid.id, merged.id];
    vi.spyOn(console, "warn").mockImplementation(() => {});

    mergeAppState(local, remote);

    const ids = local[StoreKey.Chat].sessionIds;

    expect(ids).toContain("valid-remote");
    expect(ids).not.toContain("invalid-remote");

    const localSession = local[StoreKey.Chat].sessions[template.id];

    expect(
      Conversation(localSession.conversation)
        .projectActive()
        .map((node) => node.content),
    ).toEqual(["valid", "remote extension"]);
  });

  test("forks a session with independent pinned input IDs and the same global memory", () => {
    const original = setSession([message("user", "question"), message("assistant", "answer")]);

    original.pinnedInputs = [message("system", "pinned")];

    original.globalMemory = {
      enabled: true,
      prompt: "remember",
      content: "memory",
      revision: 2,
    };

    useChatStore.getState().forkSession();

    const fork = useChatStore.getState().currentSession();

    expect(fork.id).not.toBe(original.id);
    expect(fork.conversation.rootNodeId).not.toBe(original.conversation.rootNodeId);
    expect(fork.pinnedInputs[0].id).not.toBe(original.pinnedInputs[0].id);
    expect(fork.globalMemory).toEqual(original.globalMemory);
  });

  test("opens a persisted v3.3 session as a valid conversation", async () => {
    const legacyMask = structuredClone(initialSession.mask) as any;

    legacyMask.modelConfig.sendMemory = true;
    delete legacyMask.modelConfig.enableConversationSummaries;

    legacyMask.context = [
      { id: "preset-system", date: "", role: "system", content: "pinned system" },
      { id: "preset-user", date: "", role: "user", content: "preset user" },
      { id: "preset-assistant", date: "", role: "assistant", content: "preset answer" },
    ];

    legacyMask.modelConfig.historyMessageCount = 4;
    legacyMask.modelConfig.compressMessageLengthThreshold = 1000;

    for (const key of [
      "contextWindowTokens",
      "recentRawNodeCount",
      "segmentTargetSourceTokens",
      "segmentMaxSourceNodes",
      "checkpointTargetSegments",
      "checkpointMergeTargetTokens",
      "memoryModel",
      "memoryProviderName",
      "titleModel",
      "titleProviderName",
    ]) {
      delete legacyMask.modelConfig[key];
    }

    const persistedSession = {
      id: initialSession.id,
      topic: initialSession.topic,
      memoryPrompt: "legacy memory",
      messages: [
        {
          // v3 could contain messages without IDs.
          date: "",
          role: "user",
          content: "question",
          activeBranchRootId: "ignored",
        },
        { id: "legacy-assistant", date: "", role: "assistant", content: "", streaming: true },
      ],
      stat: structuredClone(initialSession.stat),
      lastUpdate: initialSession.lastUpdate,
      lastSummarizeIndex: 2,
      clearContextIndex: 1,
      mask: legacyMask,
    };

    await resetTestIndexedDB();
    seedLegacyChatState(3.3, [persistedSession]);

    await useChatStore.persist.rehydrate();

    const migrated = useChatStore.getState().currentSession();

    expect(localStorage.getItem(StoreKey.Chat)).toBeNull();
    expect(migrated.pinnedInputs.map((item) => [item.id, item.role, item.content])).toEqual(
      legacyMask.context.map((item: Conversation.SerializedMessage) => [
        item.id,
        item.role,
        item.content,
      ]),
    );
    expect(
      Conversation(migrated.conversation)
        .projectActive()
        .map((item) => item.content),
    ).toEqual(["question", ""]);
    expect(migrated.conversation.nodes["legacy-assistant"]).toMatchObject({
      streaming: false,
      isError: true,
    });
    expect(migrated.globalMemory).toMatchObject({
      enabled: true,
      prompt: "",
      content: "legacy memory",
    });
    expect(migrated).not.toHaveProperty("memoryPrompt");
    expect(migrated).not.toHaveProperty("clearContextIndex");
    expect(migrated.mask.context).toEqual(legacyMask.context);
    expect(() => Conversation(migrated.conversation).validate()).not.toThrow();
  });

  test("saves reasoning and the partial answer together before the stream finishes", async () => {
    const run = await useChatStore.getState().onUserInput("question");
    const request = apiMocks.chat.mock.calls[0][0];

    request.onUpdate({ content: "partial", reasoning: "thought" });

    await vi.waitFor(async () => {
      const savedNode = await get(
        [useChatStore.getState().currentSession().id, run.assistantNodeId],
        nodes,
      );

      expect(savedNode).toMatchObject({ content: "partial", reasoning: "thought" });
    });

    run.cancel();
    await run.completion;
    await useChatStore.persist.rehydrate();

    expect(
      useChatStore.getState().currentSession().conversation.nodes[run.assistantNodeId],
    ).toMatchObject({
      content: "partial",
      reasoning: "thought",
      streaming: false,
    });
  });

  test("round-trips a branched conversation without changing its live state", async () => {
    const session = setSession([message("user", "question"), message("assistant", "partial")]);
    const root = session.conversation.nodes[session.conversation.rootNodeId!];
    const answer = session.conversation.nodes[session.conversation.activeCursorId!];

    answer.nodeSummaries = {
      segment: generatedSummary([root, answer], "summary", "user-edited"),
    };

    answer.streaming = true;
    answer.reasoning = "partial reasoning";

    answer.tools = [
      { id: "tool", function: { name: "lookup" }, content: "result", isError: false },
    ];

    answer.audioUrl = "/audio.wav";

    const branch = Conversation.createNode({
      id: "branch",
      role: "assistant",
      content: "branch answer",
      streaming: true,
      parentId: root.id,
      outlineLevel: 2,
    });

    root.activeBranchRootId = branch.id;
    session.conversation.nodes[branch.id] = branch;
    session.conversation.activeCursorId = branch.id;
    session.pinnedInputs = [Conversation.createMessage({ role: "system", content: "pinned" })];

    const before = structuredClone(session);

    useChatStore.setState({ sessions: { [session.id]: session } });

    await vi.waitFor(async () => {
      expect((await get(session.id, sessions))?.activeCursorId).toBe(branch.id);
    });

    const savedSession = await get(session.id, sessions);
    const savedNodes = await values(nodes);

    for (const item of [...savedNodes, ...savedSession.pinnedInputs]) {
      expect(item).not.toHaveProperty("streaming");
    }

    expect(useChatStore.getState().currentSession()).toEqual(before);

    useChatStore.getState().setHasHydrated(false);
    useChatStore.setState({ sessions: {}, sessionIds: [], currentSessionId: "" });
    await useChatStore.persist.rehydrate();

    const restored = useChatStore.getState().currentSession();

    expect(() => Conversation(restored.conversation).validate()).not.toThrow();

    for (const node of Object.values(before.conversation.nodes)) {
      node.streaming = false;
    }

    expect(restored).toEqual(before);
  });

  test("restores incoming backup data while preserving a local active response during merge", () => {
    const session = setSession([
      message("user", "question"),
      message("assistant", "local partial"),
    ]);

    const answer = session.conversation.nodes[session.conversation.activeCursorId!];

    answer.streaming = true;

    const local = getLocalAppState();
    const remote = structuredClone(local);

    remote[StoreKey.Chat].sessions[session.id].conversation.nodes[answer.id].content =
      "remote conflict";

    const added = Conversation.createNode({
      id: "remote-extension",
      role: "user",
      content: "remote question",
      parentId: answer.id,
      outlineLevel: 1,
    });

    remote[StoreKey.Chat].sessions[session.id].conversation.nodes[added.id] = added;

    const json = serializeAppState(remote);

    expect(JSON.parse(json)[StoreKey.Chat].sessions[0].messages[1]).not.toHaveProperty("streaming");

    mergeAppState(local, deserializeAppState(json));

    const merged = local[StoreKey.Chat].sessions[session.id];

    expect(merged.conversation.nodes).toEqual({ ...session.conversation.nodes, [added.id]: added });
    expect(() => Conversation(merged.conversation).validate()).not.toThrow();
  });

  test("does not overwrite a title edited during generation", async () => {
    const session = setSession([message("user", "question")]);

    session.topic = "Existing topic";
    apiMocks.chat.mockImplementation(() => {});

    useChatStore.getState().generateSessionTitle(session, true);

    useChatStore.getState().updateSession(session.id, (draft) => {
      draft.topic = "Manual topic";
    });

    expect(apiMocks.chat).toHaveBeenCalledOnce();

    apiMocks.chat.mock.calls[0][0].onFinish("Generated topic", new Response(null, { status: 200 }));
    // generateSessionTitle returns void; let the request and writeback microtasks finish.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(useChatStore.getState().currentSession().topic).toBe("Manual topic");
  });

  test("queues concurrent memory updates and feeds each result into the next", async () => {
    const session = setGlobalMemorySession();
    const requests: any[] = [];

    apiMocks.chat.mockImplementation((options) => requests.push(options));

    const first = useChatStore.getState().updateGlobalMemory(session.id);
    const second = useChatStore.getState().updateGlobalMemory(session.id);

    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].onFinish("memory one", new Response(null, { status: 200 }));
    await vi.waitFor(() => expect(requests).toHaveLength(2));

    expect(requests[1].messages[1]).toEqual({
      role: "system",
      content: "memory one",
    });

    requests[1].onFinish("memory two", new Response(null, { status: 200 }));
    await Promise.all([first, second]);

    expect(useChatStore.getState().currentSession().globalMemory).toMatchObject({
      content: "memory two",
      revision: 2,
    });
  });

  test("does not overwrite a manual global memory edit", async () => {
    const session = setGlobalMemorySession();
    let finish: ((message: string, response: Response) => void) | undefined;

    apiMocks.chat.mockImplementation((options) => {
      finish = options.onFinish;
    });

    const updating = useChatStore.getState().updateGlobalMemory(session.id);

    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    useChatStore.getState().editGlobalMemory(session.id, { content: "manual memory" });
    finish?.("stale generated memory", new Response(null, { status: 200 }));
    await updating;

    expect(useChatStore.getState().currentSession().globalMemory.content).toBe("manual memory");
  });

  test("reports a failed global memory update and allows the next update", async () => {
    const session = setGlobalMemorySession();
    const error = new Error("Memory service unavailable");

    apiMocks.chat.mockImplementationOnce((options) => options.onError(error));
    await expect(useChatStore.getState().updateGlobalMemory(session.id)).rejects.toBe(error);

    expect(useChatStore.getState().currentSession().globalMemory.content).toBe("old memory");

    apiMocks.chat.mockImplementationOnce((options) =>
      options.onFinish("recovered memory", new Response(null, { status: 200 })),
    );

    await useChatStore.getState().updateGlobalMemory(session.id);

    expect(useChatStore.getState().currentSession().globalMemory.content).toBe("recovered memory");
  });
});
