import { create } from "zustand";
import { combine, persist } from "zustand/middleware";
import type { PersistOptions, PersistStorage } from "zustand/middleware";
import { Updater } from "../typing";
import { deepClone } from "./clone";
import { indexedDBStorage } from "@/app/utils/indexedDB-storage";

type MakeUpdater<T> = {
  lastUpdateTime: number;
  _hasHydrated: boolean;

  markUpdate: () => void;
  update: Updater<T>;
  setHasHydrated: (state: boolean) => void;
};

type SetStoreState<T> = (
  partial: T | Partial<T> | ((state: T) => T | Partial<T>),
  replace?: false,
) => void;

function persistableFields<S extends object>(state: S): Partial<S> {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    if (typeof value !== "function" && key !== "_hasHydrated") {
      data[key] = value;
    }
  }
  return data as Partial<S>;
}

export function createPersistStore<T extends object, M, P = T & M & MakeUpdater<T>>(
  state: T,
  methods: (set: SetStoreState<T & MakeUpdater<T>>, get: () => T & MakeUpdater<T>) => M,
  persistOptions: PersistOptions<T & M & MakeUpdater<T>, P>,
) {
  type Store = T & M & MakeUpdater<T>;
  const oldOnRehydrateStorage = persistOptions.onRehydrateStorage;
  const oldMigrate = persistOptions.migrate;
  const baseStorage =
    persistOptions.storage ?? (indexedDBStorage as PersistStorage<P, Promise<void>>);
  let writable = false;

  const gatedStorage: PersistStorage<P, unknown> = {
    getItem: (name) => baseStorage.getItem(name),
    setItem: (name, value) => (writable ? baseStorage.setItem(name, value) : Promise.resolve()),
    removeItem: (name) => baseStorage.removeItem(name),
  };

  const options: PersistOptions<Store, P> = {
    ...persistOptions,
    storage: gatedStorage,
    partialize: persistOptions.partialize ?? ((current) => persistableFields(current) as P),
    migrate: oldMigrate
      ? (persistedState, version) => {
          const result = oldMigrate(persistedState, version);
          if (result instanceof Promise) {
            return result.then((resolved) => {
              writable = true;
              return resolved;
            });
          }
          writable = true;
          return result;
        }
      : undefined,
    onRehydrateStorage: (storeState) => {
      writable = false;
      const oldOnFinishHydration = oldOnRehydrateStorage?.(storeState);
      return (rehydratedState, error) => {
        oldOnFinishHydration?.(rehydratedState, error);
        if (error) {
          storeState.setHasHydrated(false);
          console.error("Failed to hydrate", persistOptions.name, error);
          return;
        }
        storeState.setHasHydrated(true);
      };
    },
  };

  return create(
    persist(
      combine(
        {
          ...state,
          lastUpdateTime: 0,
          _hasHydrated: false,
        },
        (set, get) =>
          ({
            ...methods(set, get as () => T & MakeUpdater<T>),

            markUpdate() {
              set({ lastUpdateTime: Date.now() } as Partial<Store>);
            },
            update(updater: Updater<T>) {
              const currentState = deepClone(get());
              updater(currentState);
              set({
                ...currentState,
                lastUpdateTime: Date.now(),
              });
            },
            setHasHydrated(hydrated: boolean) {
              writable = false;
              set({ _hasHydrated: hydrated } as Partial<Store>);
              writable = hydrated;
            },
          }) as M & MakeUpdater<T>,
      ),
      options as any,
    ),
  );
}
