import OpenAPIClientAxios from "openapi-client-axios";
import { StoreKey } from "../constant";
import { nanoid } from "nanoid";
import { createPersistStore } from "../utils/store";
import { getClientConfig } from "../config/client";
import * as yaml from "js-yaml";
import { adapter, getOperationId } from "../utils";
import { useAccessStore } from "./access";
import type { ChatToolDefinition, ChatTools } from "../client/api";

const isApp = getClientConfig()?.isApp !== false;

export type Plugin = {
  id: string;
  createdAt: number;
  title: string;
  version: string;
  content: string;
  builtin: boolean;
  authType?: string;
  authLocation?: string;
  authHeader?: string;
  authToken?: string;
};

export type FunctionToolItem = ChatToolDefinition;

type FunctionToolServiceItem = {
  api: OpenAPIClientAxios;
  length: number;
  tools: FunctionToolItem[];
  funcs: Record<string, Function>;
};

function buildTools(plugin: Plugin): FunctionToolServiceItem {
  const headerName = (
    plugin?.authType == "custom" ? plugin?.authHeader : "Authorization"
  ) as string;
  const tokenValue =
    plugin?.authType == "basic"
      ? `Basic ${plugin?.authToken}`
      : plugin?.authType == "bearer"
        ? `Bearer ${plugin?.authToken}`
        : plugin?.authToken;
  const authLocation = plugin?.authLocation || "header";
  const definition = yaml.load(plugin.content) as any;
  const serverURL = definition?.servers?.[0]?.url;
  const baseURL = !isApp ? "/api/proxy" : serverURL;
  const headers: Record<string, string | undefined> = {
    "X-Base-URL": !isApp ? serverURL : undefined,
  };
  if (authLocation == "header") {
    headers[headerName] = tokenValue;
  }
  // try using openaiApiKey for Dalle3 Plugin.
  if (!tokenValue && plugin.id === "dalle3") {
    const openaiApiKey = useAccessStore.getState().openaiApiKey;
    if (openaiApiKey) {
      headers[headerName] = `Bearer ${openaiApiKey}`;
    }
  }
  const api = new OpenAPIClientAxios({
    definition,
    axiosConfigDefaults: {
      adapter: (window.__TAURI__ ? adapter : ["xhr"]) as any,
      baseURL,
      headers,
    },
  });
  api.initSync();
  const { title, version } = api.definition.info;
  if (typeof title !== "string" || typeof version !== "string")
    throw Error("Plugin schema must provide info.title and info.version");
  const operations = api.getOperations();
  return {
    api,
    length: operations.length,
    tools: operations.map((o) => {
      // @ts-ignore
      const parameters = o?.requestBody?.content["application/json"]?.schema || {
        type: "object",
        properties: {},
      };
      if (!parameters["required"]) {
        parameters["required"] = [];
      }
      if (o.parameters instanceof Array) {
        o.parameters.forEach((p) => {
          // @ts-ignore
          if (p?.in == "query" || p?.in == "path") {
            // const name = `${p.in}__${p.name}`
            // @ts-ignore
            const name = p?.name;
            parameters["properties"][name] = {
              // @ts-ignore
              type: p.schema.type,
              // @ts-ignore
              description: p.description,
            };
            // @ts-ignore
            if (p.required) {
              parameters["required"].push(name);
            }
          }
        });
      }
      return {
        type: "function",
        function: {
          name: getOperationId(o),
          description: o.description || o.summary,
          parameters: parameters,
        },
      } as FunctionToolItem;
    }),
    funcs: operations.reduce((s, o) => {
      // @ts-ignore
      s[getOperationId(o)] = function (args) {
        const parameters: Record<string, any> = {};
        if (o.parameters instanceof Array) {
          o.parameters.forEach((p) => {
            // @ts-ignore
            parameters[p?.name] = args[p?.name];
            // @ts-ignore
            delete args[p?.name];
          });
        }
        if (authLocation == "query") {
          parameters[headerName] = tokenValue;
        } else if (authLocation == "body") {
          args[headerName] = tokenValue;
        }
        // @ts-ignore if o.operationId is null, then using o.path and o.method
        return api.client.paths[o.path][o.method](parameters, args, api.axiosConfigDefaults);
      };
      return s;
    }, {}),
  };
}

export const FunctionToolService = {
  tools: {} as Record<string, FunctionToolServiceItem>,
  add(plugin: Plugin) {
    if (!plugin.content) return;
    if (this.tools[plugin.id]) return this.tools[plugin.id];
    return (this.tools[plugin.id] = buildTools(plugin));
  },
  get(id: string) {
    return this.tools[id];
  },
};

export const createEmptyPlugin = () =>
  ({
    id: nanoid(),
    title: "",
    version: "1.0.0",
    content: "",
    builtin: false,
    createdAt: Date.now(),
  }) as Plugin;

export const DEFAULT_PLUGIN_STATE = {
  plugins: {} as Record<string, Plugin>,
};

export const usePluginStore = createPersistStore(
  { ...DEFAULT_PLUGIN_STATE },

  (set, get) => ({
    create(plugin?: Partial<Plugin>) {
      const plugins = get().plugins;
      const id = plugin?.id || nanoid();
      plugins[id] = {
        ...createEmptyPlugin(),
        ...plugin,
        id,
        builtin: false,
      };

      set(() => ({ plugins }));
      get().markUpdate();

      return plugins[id];
    },
    updatePlugin(id: string, updater: (plugin: Plugin) => void) {
      const plugins = get().plugins;
      const plugin = plugins[id];
      if (!plugin) return;
      const updatePlugin = { ...plugin };
      updater(updatePlugin);
      if (plugin.content || updatePlugin.content) {
        const tool = buildTools(updatePlugin);
        const { title, version } = tool.api.definition.info;
        updatePlugin.title = title;
        updatePlugin.version = version;
        FunctionToolService.tools[id] = tool;
      }
      plugins[id] = updatePlugin;
      set(() => ({ plugins }));
      get().markUpdate();
    },
    delete(id: string) {
      const plugins = get().plugins;
      delete plugins[id];
      set(() => ({ plugins }));
      get().markUpdate();
    },

    getAsTools(ids: string[]): ChatTools {
      const plugins = get().plugins;
      const selected = (ids || [])
        .map((id) => plugins[id])
        .filter((plugin) => plugin?.content)
        .map((plugin) => FunctionToolService.add(plugin)!);
      return {
        definitions: selected.flatMap((item) => item.tools),
        handlers: selected.reduce((handlers, item) => Object.assign(handlers, item.funcs), {}),
      };
    },
    get(id?: string) {
      return get().plugins[id ?? 1145141919810];
    },
    getAll() {
      return Object.values(get().plugins).sort((a, b) => b.createdAt - a.createdAt);
    },
  }),
  {
    name: StoreKey.Plugin,
    version: 1,
    onRehydrateStorage(state) {
      // Skip store rehydration on server side
      if (typeof window === "undefined") {
        return;
      }

      fetch("./plugins.json")
        .then((res) => res.json())
        .then((res) => {
          Promise.all(
            res.map((item: any) =>
              // skip get schema
              state.get(item.id)
                ? item
                : fetch(item.schema)
                    .then((res) => res.text())
                    .then((content) => ({
                      ...item,
                      content,
                    }))
                    .catch((e) => item),
            ),
          ).then((builtinPlugins: any) => {
            builtinPlugins
              .filter((item: any) => item?.content)
              .forEach((item: any) => {
                const plugin = state.create(item);
                state.updatePlugin(plugin.id, (plugin) => {
                  plugin.builtin = true;
                });
              });
          });
        });
    },
  },
);
