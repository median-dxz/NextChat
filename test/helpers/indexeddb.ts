import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { promisifyRequest, type UseStore } from "idb-keyval";
import { vi } from "vitest";
import {
  KEYVAL_STORE,
  NODES_STORE,
  SESSIONS_STORE,
  STORAGE_DB_NAME,
  STORAGE_DB_VERSION,
  closeStorageDatabase,
  type StorageTableName,
} from "../../app/utils/indexedDB-storage";

export async function resetTestIndexedDB(): Promise<void> {
  await closeStorageDatabase();
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.clear();
}

export function openV1Handle(): Promise<IDBDatabase> {
  const req = indexedDB.open(STORAGE_DB_NAME, 1);
  req.onupgradeneeded = () => {
    if (!req.result.objectStoreNames.contains(KEYVAL_STORE)) {
      req.result.createObjectStore(KEYVAL_STORE);
    }
  };
  return promisifyRequest(req);
}

export async function seedV1Database(records: Record<string, unknown>): Promise<void> {
  const db = await openV1Handle();
  try {
    const tx = db.transaction(KEYVAL_STORE, "readwrite");
    const store = tx.objectStore(KEYVAL_STORE);
    for (const [key, value] of Object.entries(records)) {
      store.put(value, key);
    }
    await promisifyRequest(tx);
  } finally {
    db.close();
  }
}

export function rawStore(table: StorageTableName): UseStore {
  return async (txMode, callback) => {
    const req = indexedDB.open(STORAGE_DB_NAME, STORAGE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [KEYVAL_STORE, SESSIONS_STORE, NODES_STORE]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    const db = await promisifyRequest(req);
    try {
      return await callback(db.transaction(table, txMode).objectStore(table));
    } finally {
      db.close();
    }
  };
}
