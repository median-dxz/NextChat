import {
  applyModelOverrides,
  collectModelTable,
  collectModels,
  getModelProvider,
  normalizeModelConfigReferences,
  parseCustomModelConfig,
} from "../app/utils/model";
import { DEFAULT_MODELS } from "../app/constant";

describe("collectModelTable", () => {
  test("includes the built-in models keyed by name@providerId", () => {
    const table = collectModelTable(DEFAULT_MODELS, "");
    const gpt4 = table.find((m) => m.name === "gpt-4" && m.provider.id === "openai")!;
    expect(gpt4).toBeDefined();
    expect(gpt4.available).toBe(true);
    expect(gpt4.name).toBe("gpt-4");
    // displayName defaults to the model name
    expect(gpt4.displayName).toBe("gpt-4");
  });

  test("'-all' marks every model as unavailable", () => {
    const table = collectModelTable(DEFAULT_MODELS, "-all");
    expect(Object.values(table).every((m) => m.available === false)).toBe(true);
  });

  test("disabling a single model leaves the others available", () => {
    const table = collectModelTable(DEFAULT_MODELS, "-gpt-4@openai");
    expect(table.find((m) => m.name === "gpt-4" && m.provider.id === "openai")!.available).toBe(
      false,
    );
    expect(
      table.find((m) => m.name === "gpt-3.5-turbo" && m.provider.id === "openai")!.available,
    ).toBe(true);
  });

  test("adds a brand-new custom model with an explicit provider", () => {
    const table = collectModelTable(DEFAULT_MODELS, "+my-model@myorg");
    const custom = table.find((m) => m.name === "my-model" && m.provider.id === "myorg")!;
    expect(custom).toBeDefined();
    expect(custom.available).toBe(true);
    expect(custom.displayName).toBe("my-model");
  });

  test("honours a custom display name via name=displayName syntax", () => {
    const table = collectModelTable(DEFAULT_MODELS, "+my-model@myorg=Shiny");
    expect(table.find((m) => m.name === "my-model" && m.provider.id === "myorg")!.displayName).toBe(
      "Shiny",
    );
  });

  test("splits provider names at the final @ character", () => {
    expect(getModelProvider("org/model@2026@custom-provider")).toEqual([
      "org/model@2026",
      "custom-provider",
    ]);
  });

  test("folds legacy rules while preserving aliases across later all rules", () => {
    const parsed = parseCustomModelConfig("-all,+gpt-4@openai=Primary,-gpt-4@openai,+all");

    expect(parsed).toEqual({
      defaultAvailable: true,
      models: [
        {
          model: "gpt-4",
          providerId: "openai",
          providerName: "openai",
          displayName: "Primary",
        },
      ],
    });
  });

  test("binds providerless legacy additions to OpenAI so server rules can disable them", () => {
    const local = applyModelOverrides([], parseCustomModelConfig("+my-model"));
    expect(local).toEqual([
      expect.objectContaining({
        name: "my-model",
        provider: expect.objectContaining({ id: "openai" }),
      }),
    ]);
    expect(Object.values(collectModelTable(local, "-my-model@OpenAI"))).toEqual([
      expect.objectContaining({ name: "my-model", available: false }),
    ]);
  });

  test("applies local aliases before final server availability rules", () => {
    const locallyOverridden = applyModelOverrides(DEFAULT_MODELS, {
      defaultAvailable: true,
      models: [
        {
          model: "gpt-4",
          providerId: "openai",
          available: true,
          displayName: "Primary",
        },
      ],
    });
    const table = collectModelTable(locallyOverridden, "-gpt-4@openai");

    expect(table.find((m) => m.name === "gpt-4" && m.provider.id === "openai")!).toMatchObject({
      available: false,
      displayName: "Primary",
    });
  });

  test("preserves ByteDance deployment/display name exchange semantics", () => {
    const doubao = DEFAULT_MODELS.find((model) => model.provider.id === "bytedance");
    expect(doubao).toBeDefined();
    const table = collectModelTable([doubao!], `+${doubao!.name}@bytedance=deployment-id`);

    expect(
      table.find((m) => m.displayName === doubao!.name && m.provider.id === "bytedance")!,
    ).toMatchObject({
      name: "deployment-id",
      displayName: doubao!.name,
    });
  });

  test("keeps server ByteDance availability authoritative after a local deployment alias", () => {
    const doubao = DEFAULT_MODELS.find((model) => model.provider.id === "bytedance");
    expect(doubao).toBeDefined();
    const locallyOverridden = applyModelOverrides([doubao!], {
      defaultAvailable: true,
      models: [
        {
          model: doubao!.name,
          providerId: "bytedance",
          available: true,
          displayName: "deployment-id",
        },
      ],
    });
    const table = collectModelTable(locallyOverridden, `-${doubao!.name}@bytedance`);

    expect(
      table.find((m) => m.displayName === doubao!.name && m.provider.id === "bytedance")!,
    ).toMatchObject({
      name: "deployment-id",
      available: false,
    });
  });

  test("preserves explicit Provider IDs across name collisions and renames", () => {
    const source = {
      model: "shared-model",
      providerId: "custom:main",
      providerName: "Azure",
      compressModel: "shared-model",
      compressProviderId: "custom:summary",
      compressProviderName: "Google",
      memoryModel: "shared-model",
      memoryProviderId: "custom:memory",
      memoryProviderName: "OpenAI",
      titleModel: "shared-model",
      titleProviderId: "custom:title",
      titleProviderName: "DeepSeek",
    };
    expect(normalizeModelConfigReferences(source)).toEqual(source);
    const renamed = {
      ...source,
      providerName: "Renamed main",
      compressProviderName: "Renamed summary",
      memoryProviderName: "Renamed memory",
      titleProviderName: "Renamed title",
    };
    expect(normalizeModelConfigReferences(renamed)).toEqual(renamed);
  });

  test("normalizes model references without mutating the source", () => {
    const source = {
      model: "gpt-4o-mini",
      providerName: "OpenAI",
      compressModel: "",
      compressProviderName: "OpenAI",
      memoryModel: "legacy-memory",
      memoryProviderName: "My Provider",
      titleModel: "legacy-title",
      titleProviderName: "Google",
    };

    const normalized = normalizeModelConfigReferences(source);

    expect(normalized).toMatchObject({
      providerId: "openai",
      compressProviderId: "",
      compressProviderName: "",
      memoryProviderId: "openai",
      titleProviderId: "google",
    });
    expect(source).not.toHaveProperty("providerId");
    expect(normalizeModelConfigReferences(normalized)).toEqual(normalized);
  });
});

describe("collectModels", () => {
  test("returns one entry per row of the model table", () => {
    const table = collectModelTable(DEFAULT_MODELS, "");
    const models = collectModels(DEFAULT_MODELS, "");
    expect(models).toHaveLength(Object.keys(table).length);
  });

  test("contains the built-in gpt-4 model", () => {
    const models = collectModels(DEFAULT_MODELS, "");
    expect(models.some((m) => m.name === "gpt-4")).toBe(true);
  });
});
