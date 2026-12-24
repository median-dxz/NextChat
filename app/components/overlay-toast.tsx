"use client";

import { Toast } from "@base-ui/react/toast";
import type { ReactNode } from "react";
import styles from "./overlay-toast.module.scss";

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
  return (
    <Toast.Provider toastManager={toastManager} timeout={3000} limit={5}>
      {children}
      <ToastViewport />
    </Toast.Provider>
  );
}
