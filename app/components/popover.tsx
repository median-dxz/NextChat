import type { ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import clsx from "clsx";
import styles from "./popover.module.scss";

export function PopoverContent({
  children,
  className,
  ...positionerProps
}: Pick<Popover.Positioner.Props, "side" | "align" | "sideOffset"> & {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Popover.Portal className={styles.layer}>
      <Popover.Backdrop className={styles.backdrop} />
      <Popover.Positioner side="bottom" align="end" sideOffset={10} {...positionerProps}>
        <Popover.Popup className={clsx(styles.popup, className)}>{children}</Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
