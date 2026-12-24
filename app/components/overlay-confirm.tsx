"use client";

import CancelIcon from "@/app/icons/cancel.svg";
import ConfirmIcon from "@/app/icons/confirm.svg";
import { useAsyncResult } from "@/app/utils/use-async-result";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

import Locale from "../locales";
import { IconButton } from "./button";
import { DialogSurface } from "./modal";
import layerStyles from "./dialog-layer.module.scss";

export const ConfirmContext = createContext<((content: string) => Promise<boolean>) | null>(null);

export function useConfirm() {
  return useContext(ConfirmContext)!;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [handle] = useState(() => AlertDialog.createHandle<string>());

  const { wait, resolve } = useAsyncResult(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const confirm = useCallback(
    (content: string) => {
      handle.openWithPayload(content);
      return wait();
    },
    [wait, handle],
  );

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog.Root
        handle={handle}
        onOpenChange={(open) => {
          if (!open) resolve(false);
        }}
      >
        {({ payload }) => (
          <AlertDialog.Portal className={layerStyles.layer}>
            <DialogSurface
              title={Locale.UI.Confirm}
              initialFocus={cancelRef}
              actions={[
                <IconButton
                  key="cancel"
                  ref={cancelRef}
                  text={Locale.UI.Cancel}
                  icon={<CancelIcon />}
                  render={<AlertDialog.Close />}
                />,
                <IconButton
                  key="confirm"
                  type="primary"
                  text={Locale.UI.Confirm}
                  icon={<ConfirmIcon />}
                  render={<AlertDialog.Close onClick={() => resolve(true)} />}
                />,
              ]}
            >
              <AlertDialog.Description render={<div />}>{payload}</AlertDialog.Description>
            </DialogSurface>
          </AlertDialog.Portal>
        )}
      </AlertDialog.Root>
    </ConfirmContext.Provider>
  );
}
