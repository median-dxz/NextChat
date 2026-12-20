import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { CustomProviderUnavailableError, getClientApi } from "../app/client/api";
import { CustomProviderRequestError } from "../app/client/platforms/openai";
import { useAccessStore } from "../app/store/access";
import type { CustomProviderProfile } from "../app/types/model";
import {
  getCustomProviderProfileErrors,
  joinOpenAICompatibleUrl,
  mergeDiscoveredProviderModels,
} from "../app/utils/custom-provider";
import { indexedDBStorage } from "../app/utils/indexedDB-storage";
import { handle as handleProxy } from "../app/api/proxy";
import { NextRequest } from "next/server";

function profile(
  id: string,
  name: string,
  baseUrl: string,
  apiKey: string,
  enabled = true,
): CustomProviderProfile {
  return { id, name, baseUrl, apiKey, enabled, models: [] };
}

beforeEach(() => {
  useAccessStore.setState({
    accessCode: "server-access-code",
    openaiApiKey: "global-openai-key",
    customProviders: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("OpenAI-compatible Provider profiles", () => {
  test("normalizes /v1 paths without duplicating the version segment", () => {
    expect(joinOpenAICompatibleUrl("https://example.com", "v1/models")).toBe(
      "https://example.com/v1/models",
    );
    expect(
      joinOpenAICompatibleUrl("https://example.com/v1/", "/v1/models"),
    ).toBe("https://example.com/v1/models");
  });

  test("accepts valid keyless profiles with model IDs shared across Providers", () => {
    const first = profile("custom:first", "Local", "http://localhost:11434/v1", "");
    const second = profile("custom:second", "Remote", "https://remote.test/v1", "key");
    first.models = [{ model: "shared-model", enabled: true, source: "manual" }];
    second.models = [{ model: "shared-model", enabled: false, source: "remote" }];
    expect(getCustomProviderProfileErrors(first, [first, second])).toEqual({});
    expect(getCustomProviderProfileErrors(second, [first, second])).toEqual({});
  });

  test.each(["name", "baseUrl", "models"] as const)(
    "rejects an invalid %s without flagging valid fields",
    (field) => {
      const first = profile("custom:first", "Local Provider", "https://first.test", "");
      const second = profile("custom:second", "Remote Provider", "https://second.test", "");
      if (field === "name") second.name = " local provider ";
      if (field === "baseUrl") first.baseUrl = "file:///models";
      if (field === "models") {
        first.models = [
      { model: "same", enabled: true, source: "manual" },
      { model: "same", enabled: false, source: "remote" },
    ];
      }
      expect(Object.keys(getCustomProviderProfileErrors(first, [first, second]))).toEqual([field]);
    },
  );

  test("refreshes the remote catalog without losing manual models or user edits", () => {
    const merged = mergeDiscoveredProviderModels(
      [
        {
          model: "retained-remote",
          displayName: "Remote Alias",
          enabled: false,
          source: "remote",
        },
        {
          model: "manual-model",
          displayName: "Manual Alias",
          enabled: false,
          source: "manual",
        },
        {
          model: "stale-remote",
          enabled: true,
          source: "remote",
        },
      ],
      ["manual-model", "retained-remote", "new-remote", "new-remote"],
    );

    expect(merged).toHaveLength(3);
    expect(merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: "manual-model",
          displayName: "Manual Alias",
          enabled: false,
          source: "manual",
        }),
        expect.objectContaining({
          model: "new-remote",
          enabled: true,
          source: "remote",
        }),
        expect.objectContaining({
          model: "retained-remote",
          displayName: "Remote Alias",
          enabled: false,
          source: "remote",
        }),
      ]),
    );
  });

  test("isolates concurrent profile URL and key snapshots", async () => {
    const first = profile("custom:first", "First", "https://first.test/v1", "first-key");
    const second = profile("custom:second", "Second", "https://second.test", "second-key");
    useAccessStore.setState({ customProviders: [first, second] });
    const firstApi = getClientApi({ id: first.id, name: first.name });
    const secondApi = getClientApi({ id: second.id, name: second.name });
    useAccessStore.setState({
      customProviders: [
        { ...first, baseUrl: "https://changed.test", apiKey: "changed-key" },
        second,
      ],
    });

    const requests: Array<{ url: string; headers: Headers }> = [];
    vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
      requests.push({
        url: String(input),
        headers: new Headers(init?.headers),
      });
      return new Response(
        JSON.stringify({
          data: [{ id: "z-model" }, { id: "a-model" }, { id: "z-model" }],
        }),
        { status: 200 },
      );
    });

    const [firstModels, secondModels] = await Promise.all([
      firstApi.llm.models(),
      secondApi.llm.models(),
    ]);

    expect(requests).toHaveLength(2);
    expect(
      requests.map(({ url, headers }) => ({
        url,
        baseUrl: headers.get("X-Base-URL"),
        authorization: headers.get("Authorization"),
      })),
    ).toEqual(
      expect.arrayContaining([
        {
          url: "/api/proxy/models",
          baseUrl: "https://first.test/v1",
          authorization: "Bearer first-key",
        },
        {
          url: "/api/proxy/v1/models",
          baseUrl: "https://second.test",
          authorization: "Bearer second-key",
        },
      ]),
    );
    expect(firstModels.map((model) => model.name)).toEqual(["a-model", "z-model"]);
    expect(firstModels[0].provider).toMatchObject({
      id: first.id,
      providerName: first.name,
    });
    expect(secondModels[0].provider).toMatchObject({
      id: second.id,
      providerName: second.name,
    });
  });

  test("does not send global credentials for a keyless custom profile", async () => {
    const local = profile(
      "custom:local",
      "Local",
      "http://127.0.0.1:11434/v1",
      "",
    );
    useAccessStore.setState({ customProviders: [local] });
    const request = vi
      .spyOn(window, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: "local-model" }] })),
      );

    await getClientApi({ id: local.id, name: local.name }).llm.models();

    const modelRequest = request.mock.calls.find(
      ([url, init]) =>
        String(url) === "/api/proxy/models" &&
        new Headers(init?.headers).get("X-Provider-Mode") === "custom" &&
        new Headers(init?.headers).get("X-Base-URL") ===
          "http://127.0.0.1:11434/v1",
    );
    expect(modelRequest).toBeDefined();
    const headers = new Headers(modelRequest?.[1]?.headers);
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("X-Provider-Mode")).toBe("custom");
  });

  test("does not inject the server OpenAI key for a marked custom proxy request", async () => {
    vi.stubEnv("OPENAI_API_KEY", "server-openai-key");
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ data: [] })));
    const request = new NextRequest("http://localhost/api/proxy/models", {
      headers: {
        "X-Base-URL": "https://api.openai.com/v1",
        "X-Provider-Mode": "custom",
      },
    });

    await handleProxy(request, { params: { path: ["models"] } });

    const upstreamRequest = upstream.mock.calls.find(
      ([url]) => String(url) === "https://api.openai.com/v1/models?",
    );
    expect(upstreamRequest).toBeDefined();
    const headers = new Headers(upstreamRequest?.[1]?.headers);
    expect(headers.has("Authorization")).toBe(false);
  });

  test("blocks missing and disabled profiles before a network request", () => {
    const disabled = profile(
      "custom:disabled",
      "Disabled",
      "https://disabled.test",
      "key",
      false,
    );
    useAccessStore.setState({ customProviders: [disabled] });
    const request = vi.spyOn(window, "fetch");
    const callsBefore = request.mock.calls.length;

    expect(() =>
      getClientApi({ id: "custom:missing", name: "Missing" }),
    ).toThrow(CustomProviderUnavailableError);
    expect(() =>
      getClientApi({ id: disabled.id, name: disabled.name }),
    ).toThrow(/disabled/);
    expect(request.mock.calls).toHaveLength(callsBefore);
  });

  test.each([
    [401, "authentication"],
    [429, "http"],
  ])("classifies HTTP %s model discovery errors", async (status, code) => {
    const remote = profile("custom:remote", "Remote", "https://remote.test", "key");
    useAccessStore.setState({ customProviders: [remote] });
    vi.spyOn(window, "fetch").mockResolvedValue(
        new Response("error", { status: status as number }),
      );

    await expect(
      getClientApi({ id: remote.id, name: remote.name }).llm.models(),
    ).rejects.toMatchObject({ code });
  });

  test("classifies invalid JSON and network failures without response bodies", async () => {
    const remote = profile("custom:remote", "Remote", "https://remote.test", "key");
    useAccessStore.setState({ customProviders: [remote] });
    const request = vi.spyOn(window, "fetch");
    request.mockResolvedValueOnce(new Response("not-json", { status: 200 }));
    await expect(getClientApi({ id: remote.id, name: remote.name }).llm.models()).rejects.toEqual(
      expect.objectContaining<Partial<CustomProviderRequestError>>({
        code: "response",
      }),
    );

    request.mockRejectedValueOnce(new TypeError("secret network detail"));
    await expect(
      getClientApi({ id: remote.id, name: remote.name }).llm.models(),
    ).rejects.toMatchObject({
      code: "network",
      message: expect.not.stringContaining("secret network detail"),
    });
  });

  test("rejects syntactically valid JSON with an incompatible model catalog", async () => {
    const remote = profile("custom:remote", "Remote", "https://remote.test", "key");
    useAccessStore.setState({ customProviders: [remote] });
    vi.spyOn(window, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ name: "not-an-id" }] })),
    );
    await expect(
      getClientApi({ id: remote.id, name: remote.name }).llm.models(),
    ).rejects.toMatchObject({ code: "response" });
  });

  test("migrates Access Store v2 with an empty profile list", async () => {
    vi.spyOn(indexedDBStorage, "getItem").mockResolvedValue(
      JSON.stringify({
        state: { openaiApiKey: "legacy-key", _hasHydrated: true },
        version: 2,
      }),
    );

    await useAccessStore.persist.rehydrate();

    expect(useAccessStore.getState().customProviders).toEqual([]);
    expect(useAccessStore.getState().openaiApiKey).toBe("legacy-key");
  });
});
