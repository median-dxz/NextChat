import { useAccessStore, useAppConfig, useChatStore } from "../store";
import { restoreChatState, serializeChatState } from "../store/chat-serialization";
import { useMaskStore } from "../store/mask";
import { usePromptStore } from "../store/prompt";
import { StoreKey } from "../constant";
import { Conversation } from "./conversation";
import { merge } from "./merge";

type NonFunctionKeys<T> = {
  [K in keyof T]: T[K] extends (...args: any[]) => any ? never : K;
}[keyof T];

type NonFunctionFields<T> = Pick<T, NonFunctionKeys<T>>;

export function getNonFunctionFileds<T extends object>(obj: T) {
  const ret: any = {};

  Object.entries(obj).map(([k, v]) => {
    if (typeof v !== "function") {
      ret[k] = v;
    }
  });

  return ret as NonFunctionFields<T>;
}

export type GetStoreState<T> = T extends { getState: () => infer U } ? NonFunctionFields<U> : never;

const LocalStateSetters = {
  [StoreKey.Chat]: useChatStore.setState,
  [StoreKey.Access]: useAccessStore.setState,
  [StoreKey.Config]: useAppConfig.setState,
  [StoreKey.Mask]: useMaskStore.setState,
  [StoreKey.Prompt]: usePromptStore.setState,
} as const;

const LocalStateGetters = {
  [StoreKey.Chat]: () => getNonFunctionFileds(useChatStore.getState()),
  [StoreKey.Access]: () => getNonFunctionFileds(useAccessStore.getState()),
  [StoreKey.Config]: () => getNonFunctionFileds(useAppConfig.getState()),
  [StoreKey.Mask]: () => getNonFunctionFileds(useMaskStore.getState()),
  [StoreKey.Prompt]: () => getNonFunctionFileds(usePromptStore.getState()),
} as const;

export type AppState = {
  [k in keyof typeof LocalStateGetters]: ReturnType<(typeof LocalStateGetters)[k]>;
};

type Merger<T extends keyof AppState, U = AppState[T]> = (localState: U, remoteState: U) => U;

type StateMerger = {
  [K in keyof AppState]: Merger<K>;
};

// we merge remote state to local state
const MergeStates: StateMerger = {
  [StoreKey.Chat]: (localState, remoteState) => {
    const sessions = { ...localState.sessions };
    const sessionIds = localState.sessionIds.slice();

    for (const id of remoteState.sessionIds) {
      const remote = remoteState.sessions[id];

      if (!remote.conversation.rootNodeId) {
        continue;
      }

      const local = Object.hasOwn(sessions, id) ? sessions[id] : undefined;
      let candidate = remote;

      if (local) {
        const { nodes } = local.conversation;
        const incoming = remote.conversation.nodes;

        if (Object.keys(incoming).every((key) => Object.hasOwn(nodes, key))) {
          continue;
        }

        // Keep the local version of every shared node, including active streams.
        candidate = {
          ...local,
          conversation: { ...local.conversation, nodes: { ...incoming, ...nodes } },
        };
      }

      try {
        Conversation(candidate.conversation).validate();
      } catch (error) {
        console.warn("[Sync] Ignored invalid conversation merge", { sessionId: id, error });
        continue;
      }

      if (!local) {
        sessionIds.push(id);
      }

      sessions[id] = candidate;
    }

    sessionIds.sort((a, b) => sessions[b].lastUpdate - sessions[a].lastUpdate);

    return {
      ...localState,
      sessions,
      sessionIds,
      currentSessionId: localState.currentSessionId || sessionIds[0] || "",
    };
  },
  [StoreKey.Prompt]: (localState, remoteState) => {
    localState.prompts = {
      ...remoteState.prompts,
      ...localState.prompts,
    };

    return localState;
  },
  [StoreKey.Mask]: (localState, remoteState) => {
    localState.masks = {
      ...remoteState.masks,
      ...localState.masks,
    };

    return localState;
  },
  [StoreKey.Config]: mergeWithUpdate<AppState[StoreKey.Config]>,
  [StoreKey.Access]: mergeWithUpdate<AppState[StoreKey.Access]>,
};

export function getLocalAppState() {
  const appState = Object.fromEntries(
    Object.entries(LocalStateGetters).map(([key, getter]) => {
      return [key, getter()];
    }),
  ) as AppState;

  return appState;
}

export function serializeAppState(state: AppState): string {
  return JSON.stringify({ ...state, [StoreKey.Chat]: serializeChatState(state[StoreKey.Chat]) });
}

export function deserializeAppState(json: string): AppState {
  const data = JSON.parse(json) as Omit<AppState, StoreKey.Chat> & {
    [StoreKey.Chat]: ReturnType<typeof serializeChatState>;
  };

  return {
    ...data,
    [StoreKey.Chat]: {
      ...restoreChatState(data[StoreKey.Chat]),
      _hasHydrated: useChatStore.getState()._hasHydrated,
    },
  };
}

export function setLocalAppState(appState: AppState) {
  (Object.keys(LocalStateSetters) as Array<keyof AppState>).forEach((key) => {
    const setter = LocalStateSetters[key] as (state: AppState[typeof key]) => void;

    setter(appState[key]);
  });
}

export function mergeAppState(localState: AppState, remoteState: AppState) {
  Object.keys(localState).forEach(<T extends keyof AppState>(k: string) => {
    const key = k as T;
    const localStoreState = localState[key];
    const remoteStoreState = remoteState[key];

    Object.assign(localState, {
      [key]: MergeStates[key](localStoreState, remoteStoreState),
    });
  });

  return localState;
}

/**
 * Merge state with `lastUpdateTime`, older state will be override
 */
export function mergeWithUpdate<T extends { lastUpdateTime?: number }>(
  localState: T,
  remoteState: T,
) {
  const localUpdateTime = localState.lastUpdateTime ?? 0;
  const remoteUpdateTime = localState.lastUpdateTime ?? 1;

  if (localUpdateTime < remoteUpdateTime) {
    merge(remoteState, localState);

    return { ...remoteState };
  } else {
    merge(localState, remoteState);

    return { ...localState };
  }
}
