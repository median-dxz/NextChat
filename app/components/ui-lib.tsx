import styles from "./ui-lib.module.scss";
import LoadingIcon from "../icons/three-dots.svg";
import EyeIcon from "../icons/eye.svg";
import EyeOffIcon from "../icons/eye-off.svg";
import DownIcon from "../icons/down.svg";
import MaxIcon from "../icons/max.svg";
import MinIcon from "../icons/min.svg";

import React, { HTMLProps, MouseEvent, useEffect, useState, useCallback, useRef } from "react";
import { IconButton } from "./button";
import clsx from "clsx";

export function Card(props: { children: React.ReactElement[]; className?: string }) {
  return <div className={clsx(styles.card, props.className)}>{props.children}</div>;
}

export function ListItem(props: {
  as?: "div" | "label";
  "data-disabled"?: boolean;
  title?: string;
  subTitle?: string | React.ReactElement;
  children?: React.ReactElement | React.ReactElement[];
  icon?: React.ReactElement;
  className?: string;
  onClick?: (e: MouseEvent) => void;
  vertical?: boolean;
}) {
  const Tag = props.as ?? "div";
  return (
    <Tag
      data-disabled={props["data-disabled"] || undefined}
      className={clsx(
        styles["list-item"],
        {
          [styles["vertical"]]: props.vertical,
        },
        props.className,
      )}
      onClick={props.onClick}
    >
      <div className={styles["list-header"]}>
        {props.icon && <div className={styles["list-icon"]}>{props.icon}</div>}
        <div className={styles["list-item-title"]}>
          <div>{props.title}</div>
          {props.subTitle && <div className={styles["list-item-sub-title"]}>{props.subTitle}</div>}
        </div>
      </div>
      {props.children}
    </Tag>
  );
}

export function List(props: { children: React.ReactNode; id?: string; className?: string }) {
  return (
    <div className={clsx(styles.list, props.className)} id={props.id}>
      {props.children}
    </div>
  );
}

export function Loading() {
  return (
    <div
      style={{
        height: "100vh",
        width: "100vw",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <LoadingIcon />
    </div>
  );
}

export type InputProps = React.HTMLProps<HTMLTextAreaElement> & {
  autoHeight?: boolean;
  rows?: number;
};

export function Input(props: InputProps) {
  return <textarea {...props} className={clsx(styles["input"], props.className)}></textarea>;
}

export function PasswordInput(props: HTMLProps<HTMLInputElement> & { aria?: string }) {
  const { aria, ...inputProps } = props;
  const [visible, setVisible] = useState(false);
  function changeVisibility() {
    setVisible(!visible);
  }

  return (
    <div className={styles["password-input-container"]}>
      <IconButton
        aria={aria}
        icon={visible ? <EyeIcon /> : <EyeOffIcon />}
        onClick={changeVisibility}
        className={styles["password-eye"]}
      />
      <input
        {...inputProps}
        type={visible ? "text" : "password"}
        className={styles["password-input"]}
      />
    </div>
  );
}

export function Select(
  props: React.DetailedHTMLProps<
    React.SelectHTMLAttributes<HTMLSelectElement> & {
      align?: "left" | "center";
    },
    HTMLSelectElement
  >,
) {
  const { className, children, align, ...otherProps } = props;
  return (
    <div
      className={clsx(
        styles["select-with-icon"],
        {
          [styles["left-align-option"]]: align === "left",
        },
        className,
      )}
    >
      <select className={styles["select-with-icon-select"]} {...otherProps}>
        {children}
      </select>
      <DownIcon className={styles["select-with-icon-icon"]} />
    </div>
  );
}

export function FullScreen(props: any) {
  const { children, right = 10, top = 10, ...rest } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      ref.current?.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  }, []);
  useEffect(() => {
    const handleScreenChange = (e: any) => {
      if (e.target === ref.current) {
        setFullScreen(!!document.fullscreenElement);
      }
    };
    document.addEventListener("fullscreenchange", handleScreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleScreenChange);
    };
  }, []);
  return (
    <div ref={ref} style={{ position: "relative" }} {...rest}>
      <div className={styles["fullscreen-control"]} style={{ position: "absolute", right, top }}>
        <IconButton icon={fullScreen ? <MinIcon /> : <MaxIcon />} onClick={toggleFullscreen} />
      </div>
      {children}
    </div>
  );
}
