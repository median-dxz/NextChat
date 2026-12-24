import { beforeEach, expect, test } from "vitest";
import { createEmptyPlugin, FunctionToolService, usePluginStore } from "../app/store/plugin";

const content = JSON.stringify({
  openapi: "3.0.0",
  info: { title: "Saved plugin", version: "2.0.0" },
  servers: [{ url: "https://example.com" }],
  paths: {
    "/item": { get: { operationId: "getItem", responses: { "200": { description: "OK" } } } },
  },
});

beforeEach(() => {
  usePluginStore.setState({ plugins: {} });
  FunctionToolService.tools = {};
});

test("empty drafts cannot publish plugins or tools", () => {
  const store = usePluginStore.getState();
  const plugin = { ...createEmptyPlugin(), authType: "bearer", authToken: "token" };
  expect(() => store.savePlugin(plugin)).toThrow();
  expect(store.getAll()).toEqual([]);
  expect(FunctionToolService.get(plugin.id)).toBeUndefined();
});

test("saving content derives metadata and reuses the committed tools", () => {
  const store = usePluginStore.getState();
  const plugin = { ...createEmptyPlugin(), content };
  store.savePlugin(plugin);
  expect(store.get(plugin.id)).toMatchObject({ title: "Saved plugin", version: "2.0.0", content });
  expect(store.getAsTools([plugin.id]).definitions[0].function.name).toBe("getItem");
  expect(FunctionToolService.get(plugin.id).api.definition.info.title).toBe("Saved plugin");
  expect(FunctionToolService.add(store.get(plugin.id))).toBe(FunctionToolService.get(plugin.id));
});

test("failed schema edits leave the saved plugin and tool cache intact", () => {
  const store = usePluginStore.getState();
  const plugin = { ...createEmptyPlugin(), content };
  store.savePlugin(plugin);
  const saved = structuredClone(store.get(plugin.id));
  const tools = FunctionToolService.get(plugin.id);
  for (const invalid of [
    "",
    "openapi: [",
    JSON.stringify({ openapi: "3.0.0", info: { title: "Incomplete" }, paths: {} }),
  ]) {
    expect(() => store.savePlugin({ ...plugin, content: invalid, authToken: "changed" })).toThrow();
    expect(store.get(plugin.id)).toEqual(saved);
    expect(FunctionToolService.get(plugin.id)).toBe(tools);
  }
});
