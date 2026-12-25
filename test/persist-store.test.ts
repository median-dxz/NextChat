import { openV1Handle, rawStore, resetTestIndexedDB, seedV1Database } from "./helpers/indexeddb";
import { cleanup, render } from "@testing-library/react";
import { entries, get, set } from "idb-keyval";
import { createElement, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../app/components/overlay-toast";
import { StoreKey } from "../app/constant";
import Locale from "../app/locales";
import {
  DEFAULT_BLOCKED_TIMEOUT_MS,
  IndexedDBUnavailableError,
  KEYVAL_STORE,
  NODES_STORE,
  SESSIONS_STORE,
  closeStorageDatabase,
  indexedDBStorage,
  onStorageIssue,
} from "../app/utils/indexedDB-storage";
import { createPersistStore } from "../app/utils/store";

const keyval = rawStore(KEYVAL_STORE);
const sessions = rawStore(SESSIONS_STORE);
const nodes = rawStore(NODES_STORE);

beforeEach(resetTestIndexedDB);
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await closeStorageDatabase();
});

describe("createPersistStore and unified indexedDBStorage", () => {
  test("hydrates without persisting methods or _hasHydrated, preserves latest writes, and ignores corrupt localStorage", async () => {
    const storeName = "ordinary-object-store";
    const onFinishHydration = vi.fn();
    const createTestStore = () =>
      createPersistStore(
        { count: 0, label: "init" },
        (setState) => ({
          increment: () => setState((state) => ({ count: state.count + 1 })),
          rename: (label: string) => setState({ label }),
        }),
        {
          name: storeName,
          skipHydration: true,
          onRehydrateStorage: () => onFinishHydration,
        },
      );

    const first = createTestStore();
    expect(first.getState()._hasHydrated).toBe(false);
    await first.persist.rehydrate();
    expect(onFinishHydration).toHaveBeenCalledWith(
      expect.objectContaining({ _hasHydrated: false }),
      undefined,
    );
    expect(first.getState()._hasHydrated).toBe(true);

    first.getState().increment();
    first.getState().rename("saved");
    first.getState().increment();

    const raw = await get(storeName, keyval);
    expect(raw).toMatchObject({ state: { count: 2, label: "saved" }, version: 0 });
    expect(raw.state).not.toHaveProperty("_hasHydrated");
    expect(raw.state).not.toHaveProperty("increment");

    localStorage.setItem(storeName, "{corrupt-legacy");
    const reloaded = createTestStore();
    await reloaded.persist.rehydrate();
    expect(reloaded.getState().count).toBe(2);
    expect(reloaded.getState().label).toBe("saved");
    reloaded.getState().increment();
    expect(reloaded.getState().count).toBe(3);
    expect(await get(storeName, keyval)).toMatchObject({ state: { count: 3, label: "saved" } });
  });

  test("upgrades from localStorage-only legacy JSON and cleans localStorage only after commit", async () => {
    const key = "local-only-legacy";
    const legacy = { version: 1, state: { theme: "light" } };
    localStorage.setItem(key, JSON.stringify(legacy));

    const originalPut = IDBObjectStore.prototype.put;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new Error("quota exceeded");
    });

    const useStore = createPersistStore(
      { theme: "default" },
      () => ({}),
      { name: key, version: 1, skipHydration: true },
    );

    await useStore.persist.rehydrate();
    expect(useStore.getState()._hasHydrated).toBe(false);
    expect(useStore.getState().theme).toBe("default");
    expect(localStorage.getItem(key)).toBe(JSON.stringify(legacy));

    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(originalPut);
    await useStore.persist.rehydrate();
    expect(useStore.getState()._hasHydrated).toBe(true);
    expect(useStore.getState().theme).toBe("light");
    expect(localStorage.getItem(key)).toBeNull();
    expect(await get(key, keyval)).toMatchObject(legacy);
  });

  test("rejects write failures instead of swallowing them", async () => {
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new Error("quota");
    });
    await expect(
      indexedDBStorage.setItem("fail-write", { state: { ok: true }, version: 0 }),
    ).rejects.toThrow("quota");
  });

  test("isolates corrupt JSON in IndexedDB without breaking other stores or overwriting it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await seedV1Database({
      [StoreKey.Config]: "{corrupt-config",
      [StoreKey.Access]: JSON.stringify({ version: 2, state: { ok: true } }),
    });

    const useConfigTest = createPersistStore(
      { theme: "default" },
      () => ({}),
      { name: StoreKey.Config, version: 4.2, skipHydration: true },
    );

    await useConfigTest.persist.rehydrate();
    expect(useConfigTest.getState()._hasHydrated).toBe(false);
    expect(await get(StoreKey.Config, keyval)).toBe("{corrupt-config");
    expect(await get(StoreKey.Access, keyval)).toEqual({ version: 2, state: { ok: true } });

    useConfigTest.setState({ theme: "overwritten" });
    expect(await get(StoreKey.Config, keyval)).toBe("{corrupt-config");
  });

  test("reports blocked upgrade after timeout and recovers once the old tab closes", async () => {
    await seedV1Database({
      [StoreKey.Config]: JSON.stringify({ version: 4.2, state: { theme: "v1" } }),
    });
    const staleTab = await openV1Handle();
    const issueListener = vi.fn();
    const unsubscribe = onStorageIssue(issueListener);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      const useBlocked = createPersistStore(
        { theme: "default" },
        () => ({}),
        { name: StoreKey.Config, version: 4.2, skipHydration: true },
      );

      const hydratePromise = useBlocked.persist.rehydrate();
      await new Promise<void>((resolve) => {
        staleTab.onversionchange = () => resolve();
      });
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(DEFAULT_BLOCKED_TIMEOUT_MS + 10);
      await hydratePromise;

      expect(issueListener).toHaveBeenCalledWith("blocked");
      expect(useBlocked.getState()._hasHydrated).toBe(false);

      staleTab.close();
      await useBlocked.persist.rehydrate();
      expect(useBlocked.getState()._hasHydrated).toBe(true);
      expect(useBlocked.getState().theme).toBe("v1");
    } finally {
      unsubscribe();
      staleTab.close();
    }
  });

  test("shows a single unavailable toast under StrictMode and runs in memory when IndexedDB is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const store = createPersistStore(
      { count: 0 },
      (setState) => ({
        inc: () => setState((s) => ({ count: s.count + 1 })),
      }),
      { name: "no-idb-store", skipHydration: true },
    );

    await store.persist.rehydrate();
    await expect(indexedDBStorage.getItem("no-idb-store")).rejects.toBeInstanceOf(
      IndexedDBUnavailableError,
    );

    const view = render(createElement(StrictMode, null, createElement(ToastProvider, null, null)));
    const dialogs = view.getAllByRole("dialog");
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toHaveTextContent(Locale.Store.StorageUnavailable);

    expect(store.getState()._hasHydrated).toBe(false);
    store.getState().inc();
    expect(store.getState().count).toBe(1);
    expect(localStorage.getItem("no-idb-store")).toBeNull();
  });

  test("removeItem removes only the target key and clear empties all three tables", async () => {
    await indexedDBStorage.setItem("keep-me", { state: { ok: true }, version: 0 });
    await indexedDBStorage.setItem("remove-me", { state: { ok: false }, version: 0 });
    await set("s1", { id: "s1", messages: [] }, sessions);
    await set(["s1", "n1"], { id: "n1" }, nodes);

    await indexedDBStorage.removeItem("remove-me");
    expect(await indexedDBStorage.getItem("remove-me")).toBeNull();
    expect(await indexedDBStorage.getItem("keep-me")).toMatchObject({ state: { ok: true } });

    await indexedDBStorage.clear();
    expect(await entries(keyval)).toEqual([]);
    expect(await entries(sessions)).toEqual([]);
    expect(await entries(nodes)).toEqual([]);
  });
});
