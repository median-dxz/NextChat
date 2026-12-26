import { del, get, promisifyRequest, set, type UseStore } from "idb-keyval";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { StoreKey } from "../constant";
import { safeLocalStorage } from "./local-storage";

const localStorage = safeLocalStorage();

export const STORAGE_DB_NAME = "keyval-store";
export const STORAGE_DB_VERSION = 2;
export const KEYVAL_STORE = "keyval";
export const SESSIONS_STORE = "sessions";
export const NODES_STORE = "nodes";
export const DEFAULT_BLOCKED_TIMEOUT_MS = 3000;

export type StorageTableName = typeof KEYVAL_STORE | typeof SESSIONS_STORE | typeof NODES_STORE;

const ORDINARY_STORE_KEYS = Object.values(StoreKey).filter((key) => key !== StoreKey.Chat);

export class IndexedDBUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "IndexedDBUnavailableError";
  }
}

export class IndexedDBBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IndexedDBBlockedError";
  }
}

export function isStorageValue(value: unknown): value is StorageValue<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.state !== "object" || candidate.state === null) return false;
  if (candidate.version !== undefined && typeof candidate.version !== "number") return false;
  return true;
}

export function parseLegacyStorageValue<T = Record<string, unknown>>(raw: string): StorageValue<T> {
  const parsed: unknown = JSON.parse(raw);
  if (!isStorageValue(parsed)) {
    throw new Error("Invalid persisted storage value");
  }
  return parsed as StorageValue<T>;
}

export function readLegacyLocalStorage<T = Record<string, unknown>>(
  name: string,
): StorageValue<T> | null {
  const raw = localStorage.getItem(name);
  return raw === null ? null : parseLegacyStorageValue<T>(raw);
}

export function removeLegacyLocalStorage(name: string): void {
  localStorage.removeItem(name);
}

export type StorageIssue = "unavailable" | "blocked";

let dbPromise: Promise<IDBDatabase> | null = null;
let currentDb: IDBDatabase | null = null;
let storageIssue: StorageIssue | null = null;
const storageIssueListeners = new Set<(issue: StorageIssue) => void>();

export function onStorageIssue(listener: (issue: StorageIssue) => void): () => void {
  if (storageIssue) {
    listener(storageIssue);
  }
  storageIssueListeners.add(listener);
  return () => {
    storageIssueListeners.delete(listener);
  };
}

function reportStorageIssue(issue: StorageIssue) {
  if (storageIssue === issue) return;
  storageIssue = issue;
  for (const listener of storageIssueListeners) {
    listener(issue);
  }
}

function clearDatabaseCache(db?: IDBDatabase) {
  if (!db || currentDb === db) {
    currentDb = null;
    dbPromise = null;
  }
}

export async function closeStorageDatabase(): Promise<void> {
  storageIssue = null;
  const pending = dbPromise;
  const db = currentDb;
  currentDb = null;
  dbPromise = null;
  if (db) {
    db.close();
    return;
  }
  if (pending) {
    try {
      (await pending).close();
    } catch {}
  }
}

function failUnavailable(message: string, cause?: unknown): IndexedDBUnavailableError {
  reportStorageIssue("unavailable");
  return new IndexedDBUnavailableError(message, cause === undefined ? undefined : { cause });
}

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  if (typeof indexedDB === "undefined" || indexedDB === null) {
    return Promise.reject(failUnavailable("IndexedDB is not available"));
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(STORAGE_DB_NAME, STORAGE_DB_VERSION);
    } catch (error) {
      clearDatabaseCache();
      reject(failUnavailable("Failed to open IndexedDB", error));
      return;
    }

    let upgradeStarted = false;
    let timedOut = false;
    let blockedTimer: ReturnType<typeof setTimeout> | undefined;
    const upgradedOrdinaryKeys: string[] = [];

    const clearBlockedTimer = () => {
      if (blockedTimer !== undefined) {
        clearTimeout(blockedTimer);
        blockedTimer = undefined;
      }
    };

    request.onblocked = () => {
      console.warn("IndexedDB upgrade blocked by another tab");
      if (blockedTimer === undefined && !timedOut) {
        blockedTimer = setTimeout(() => {
          blockedTimer = undefined;
          timedOut = true;
          clearDatabaseCache();
          reportStorageIssue("blocked");
          reject(new IndexedDBBlockedError("IndexedDB upgrade blocked by another tab"));
        }, DEFAULT_BLOCKED_TIMEOUT_MS);
      }
    };

    request.onupgradeneeded = () => {
      clearBlockedTimer();
      upgradeStarted = true;
      const db = request.result;
      for (const table of [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE]) {
        if (!db.objectStoreNames.contains(table)) {
          db.createObjectStore(table);
        }
      }

      const keyvalStore = request.transaction!.objectStore(KEYVAL_STORE);
      for (const key of ORDINARY_STORE_KEYS) {
        const getReq = keyvalStore.get(key);
        getReq.onsuccess = () => {
          if (typeof getReq.result !== "string") return;
          try {
            keyvalStore.put(parseLegacyStorageValue(getReq.result), key);
            upgradedOrdinaryKeys.push(key);
          } catch (error) {
            // Leave corrupt raw string intact so that store fails cleanly on read
            // without aborting upgrades for other stores.
            console.error("Failed to upgrade legacy store value", key, error);
          }
        };
      }
    };

    request.onsuccess = () => {
      clearBlockedTimer();
      const db = request.result;
      if (timedOut) {
        db.close();
        return;
      }
      storageIssue = null;
      currentDb = db;
      db.onversionchange = () => {
        db.close();
        clearDatabaseCache(db);
      };
      db.onclose = () => clearDatabaseCache(db);

      for (const key of upgradedOrdinaryKeys) {
        removeLegacyLocalStorage(key);
      }
      resolve(db);
    };

    request.onerror = () => {
      clearBlockedTimer();
      clearDatabaseCache();
      if (timedOut) return;
      if (upgradeStarted || request.error?.name === "VersionError") {
        reject(request.error ?? new Error("IndexedDB upgrade failed"));
      } else {
        reject(failUnavailable("Failed to open IndexedDB", request.error));
      }
    };
  });

  return dbPromise;
}

export async function withStorageTransaction<T>(
  storeNames: StorageTableName | readonly StorageTableName[],
  mode: IDBTransactionMode,
  callback: (tx: IDBTransaction) => T | PromiseLike<T>,
): Promise<T> {
  const db = await openDatabase();
  let tx: IDBTransaction;
  try {
    tx = db.transaction(storeNames, mode);
  } catch (error) {
    if (error instanceof DOMException && error.name === "InvalidStateError") {
      clearDatabaseCache(db);
      tx = (await openDatabase()).transaction(storeNames, mode);
    } else {
      throw error;
    }
  }

  try {
    return await callback(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {}
    throw error;
  }
}

const useKeyvalStore: UseStore = (txMode, callback) =>
  withStorageTransaction(KEYVAL_STORE, txMode, (tx) => callback(tx.objectStore(KEYVAL_STORE)));

class IndexedDBStorage implements PersistStorage<any, Promise<void>> {
  public async getItem(name: string): Promise<StorageValue<any> | null> {
    const value: unknown = await get(name, useKeyvalStore);
    if (value !== undefined) {
      if (!isStorageValue(value)) {
        throw new Error("Invalid persisted storage value");
      }
      return value;
    }

    const legacy = readLegacyLocalStorage(name);
    if (!legacy) return null;
    await set(name, legacy, useKeyvalStore);
    removeLegacyLocalStorage(name);
    return legacy;
  }

  public async setItem(name: string, value: StorageValue<any>): Promise<void> {
    await set(name, value, useKeyvalStore);
  }

  public async removeItem(name: string): Promise<void> {
    await del(name, useKeyvalStore);
    removeLegacyLocalStorage(name);
  }

  public clear(): Promise<void> {
    return withStorageTransaction(
      [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE],
      "readwrite",
      (tx) => {
        tx.objectStore(KEYVAL_STORE).clear();
        tx.objectStore(SESSIONS_STORE).clear();
        tx.objectStore(NODES_STORE).clear();
        return promisifyRequest(tx);
      },
    );
  }
}

export const indexedDBStorage = new IndexedDBStorage();
