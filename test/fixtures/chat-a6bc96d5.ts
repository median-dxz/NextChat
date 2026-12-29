// Fixed wire data from a6bc96d5's serializeChatState and serializeNode contracts.
// Keep this independent of the current factories, serializers and database layout.
const fields = {
  mask: {
    id: "mask",
    createdAt: 100,
    avatar: "gpt-bot",
    name: "baseline",
    context: [],
    modelConfig: { model: "gpt-4o-mini", providerName: "OpenAI" },
    lang: "en",
    builtin: false,
  },
  stat: { tokenCount: 0, wordCount: 0, charCount: 0 },
  globalMemory: { enabled: false, content: "", revision: 0, prompt: "" },
  lastUpdate: 123,
  pinnedInputs: [],
};
const message = {
  date: "2024/12/25 10:20:30",
  reasoning: "",
  tools: [],
  isError: false,
  isMcpResponse: false,
};

export const baselineChat = {
  version: 4.1,
  state: {
    _hasHydrated: true,
    currentSessionIndex: 1,
    lastInput: "last",
    lastUpdateTime: 345,
    sessions: [
      { ...fields, id: "first", topic: "first", messages: [] },
      {
        ...fields,
        id: "second",
        topic: "conversation",
        rootNodeId: "question",
        activeCursorId: "reply",
        pinnedInputs: [
          { ...message, id: "pin", role: "system", content: "pinned", date: "invalid" },
        ],
        messages: [
          { ...message, id: "question", role: "user", content: "hello", outlineLevel: 1 },
          {
            ...message,
            id: "reply",
            role: "assistant",
            parentId: "question",
            outlineLevel: 1,
            content: "yes",
            audio_url: "/voice.wav",
            reasoningDurationMs: 0,
            nodeSummaries: {
              segment: {
                content: "summary",
                provenance: "user-edited",
                sourceNodeIds: ["question", "reply"],
                sourceDigest: "old",
              },
            },
          },
          {
            ...message,
            id: "branch",
            parentId: "question",
            outlineLevel: 2,
            role: "assistant",
            content: "",
            date: "05/06/2024",
          },
        ],
      },
    ],
  },
};
