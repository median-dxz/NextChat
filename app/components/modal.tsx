"use client";
import React, { useCallback, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import Locale from "../locales";
import CloseIcon from "../icons/close.svg";
import MaxIcon from "../icons/max.svg";
import MinIcon from "../icons/min.svg";
import styles from "./modal.module.scss";
import layerStyles from "./dialog-layer.module.scss";

export interface ModalProps {
  open: boolean;
  onClose: () => void | false;
  onExited: () => void;
  children?: React.ReactNode;
}

export interface ModalContentProps {
  finalFocus?: Dialog.Popup.Props["finalFocus"];
}

interface SurfaceProps extends ModalContentProps {
  title: string;
  children?: React.ReactNode;
  className?: string;
  initialFocus?: Dialog.Popup.Props["initialFocus"];
  actions?: React.ReactNode[];
  defaultMax?: boolean;
  contentClassName?: string;
  showMaximize?: boolean;
  footer?: React.ReactNode;
}

export function DialogSurface({
  title,
  actions,
  defaultMax,
  contentClassName,
  showMaximize,
  footer,
  children,
  className,
  initialFocus,
  finalFocus,
}: SurfaceProps) {
  const [isMax, setMax] = useState(Boolean(defaultMax));

  return (
    <>
      <Dialog.Backdrop className={layerStyles.backdrop} />
      <Dialog.Viewport className={layerStyles.viewport}>
        <Dialog.Popup
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          data-maximized={isMax}
          className={clsx(styles.modal, isMax && styles.maximized, className)}
        >
          <div className={styles.header}>
            <Dialog.Title className={styles.title}>{title}</Dialog.Title>
            <div className={styles["header-actions"]}>
              {showMaximize !== false && (
                <button
                  type="button"
                  onClick={() => setMax(!isMax)}
                  aria-label={isMax ? Locale.UI.Restore : Locale.UI.Maximize}
                >
                  {isMax ? <MinIcon /> : <MaxIcon />}
                </button>
              )}
              <Dialog.Close aria-label={Locale.UI.Close}>
                <CloseIcon />
              </Dialog.Close>
            </div>
          </div>

          <div className={clsx(styles.content, contentClassName)}>{children}</div>

          {(footer || actions?.length) && (
            <div className={styles.footer}>
              {footer}
              <div className={styles.actions}>
                {actions?.map((action, i) => (
                  <div className={styles.action} key={i}>
                    {action}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Viewport>
    </>
  );
}

export function Modal({ open, onClose, onExited, children }: ModalProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(open, details) => {
        if (!open && onClose() === false) details.cancel();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) onExited();
      }}
    >
      <Dialog.Portal className={layerStyles.layer}>{children}</Dialog.Portal>
    </Dialog.Root>
  );
}

export function ImageDialog({
  src,
  fit = "natural",
  ...modal
}: ModalContentProps & {
  src: string | Blob;
  defaultMax?: boolean;
  fit?: "natural" | "container";
}) {
  const imageRef = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image || typeof src === "string") return;

      const url = URL.createObjectURL(src);
      image.src = url;

      return () => URL.revokeObjectURL(url);
    },
    [src],
  );

  return (
    <DialogSurface {...modal} title={Locale.Export.Image.Modal}>
      <div className={styles.image} data-fit={fit}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={imageRef} src={typeof src === "string" ? src : undefined} alt="preview" />
      </div>
    </DialogSurface>
  );
}
