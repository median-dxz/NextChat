"use client";

import { Toast } from "@base-ui/react/toast";
import { useEffect, type ReactNode } from "react";
import Locale from "../locales";
import { onStorageIssue } from "../utils/indexedDB-storage";
import styles from "./overlay-toast.module.scss";

const STORAGE_ISSUE_TOAST_ID = "storage-issue";

export const toastManager = Toast.createToastManager();

export function ToastViewport() {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport className={styles.viewport}>
        {toasts.map((toast) => (
          <Toast.Root key={toast.id} toast={toast} className={styles.toast}>
            <Toast.Content className={styles.content}>
              <div>
                <Toast.Title render={<span />} />
                <Toast.Description />
              </div>
              <Toast.Action className={styles.action} />
            </Toast.Content>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    return onStorageIssue((issue) => {
      toastManager.add({
        id: STORAGE_ISSUE_TOAST_ID,
        title: issue === "blocked" ? Locale.Store.StorageBlocked : Locale.Store.StorageUnavailable,
      });
    });
  }, []);

  return (
    <Toast.Provider toastManager={toastManager} timeout={3000} limit={5}>
      {children}
      <ToastViewport />
    </Toast.Provider>
  );
}
