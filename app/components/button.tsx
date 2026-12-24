import * as React from "react";
import { useRender } from "@base-ui/react/use-render";

import styles from "./button.module.scss";
import clsx from "clsx";

export type ButtonType = "primary" | "danger" | "tonal" | null;

export function IconButton({
  render,
  ref,
  icon,
  type,
  text,
  aria,
  ...props
}: Omit<useRender.ComponentProps<"button">, "type"> & {
  icon?: React.ReactElement;
  type?: ButtonType;
  text?: string;
  aria?: string;
}) {
  return useRender({
    defaultTagName: "button",
    render,
    ref,
    props: {
      ...props,
      className: clsx("clickable", styles["icon-button"], styles[type ?? ""], props.className),
      "aria-label": aria || props["aria-label"] || (!text ? props.title : undefined),
      children: (
        <>
          {icon && (
            <div
              aria-hidden="true"
              className={clsx(styles["icon-button-icon"], {
                "no-dark": type === "primary",
              })}
            >
              {icon}
            </div>
          )}

          {text && <div className={styles["icon-button-text"]}>{text}</div>}
        </>
      ),
    },
  });
}
