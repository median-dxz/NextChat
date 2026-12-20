import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const chatMocks = vi.hoisted(() => ({
  streamWithThink: vi.fn(),
}));

vi.mock("../app/utils/chat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/utils/chat")>()),
  streamWithThink: chatMocks.streamWithThink,
}));

import { getClientApi } from "../app/client/api";
import { ServiceProvider } from "../app/constant";
import { useAccessStore } from "../app/store/access";

const initialAccessState = useAccessStore.getState();
afterEach(() => useAccessStore.setState(initialAccessState));

describe("custom Provider chat routing", () => {
  beforeEach(() => {
    chatMocks.streamWithThink.mockClear();
  });

  test("uses custom routing when a custom Provider is named Azure", async () => {
    useAccessStore.setState({
      customProviders: [
        {
          id: "custom:azure-name",
          name: ServiceProvider.Azure,
          baseUrl: "https://custom.test/v1",
          apiKey: "custom-key",
          enabled: true,
          models: [],
        },
      ],
    });
    const api = getClientApi({ id: "custom:azure-name", name: ServiceProvider.Azure });

    await api.llm.chat({
      messages: [{ role: "user", content: "hello" }],
      config: {
        model: "custom-model",
        providerId: "custom:azure-name",
        providerName: ServiceProvider.Azure,
        temperature: 0.5,
        top_p: 1,
        max_tokens: 128,
        presence_penalty: 0,
        frequency_penalty: 0,
        stream: true,
      },
      onFinish: vi.fn(),
    });

    expect(chatMocks.streamWithThink).toHaveBeenCalledTimes(1);
    expect(chatMocks.streamWithThink.mock.calls[0][0]).toBe(
      "/api/proxy/chat/completions",
    );
    const headers = new Headers(chatMocks.streamWithThink.mock.calls[0][2]);
    expect(headers.get("X-Base-URL")).toBe("https://custom.test/v1");
    expect(headers.get("Authorization")).toBe("Bearer custom-key");
    expect(headers.has("api-key")).toBe(false);
  });
});
