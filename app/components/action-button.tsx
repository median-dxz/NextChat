import React, { useEffect, useRef, useState } from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import clsx from "clsx";
import styles from "./action-button.module.scss";

export function ActionButton(
  props: React.ComponentProps<"button"> & {
    text: string;
    icon: React.ReactElement;
    active?: boolean;
    disabled?: boolean;
  },
) {
  const iconRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isLongPressRef = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState({
    full: 16,
    icon: 16,
  });

  function updateWidth() {
    if (!iconRef.current || !textRef.current) return;
    const getWidth = (dom: HTMLDivElement) => dom.scrollWidth;
    const textWidth = getWidth(textRef.current);
    const iconWidth = getWidth(iconRef.current);
    setWidth({
      full: textWidth + iconWidth,
      icon: iconWidth,
    });
  }

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const { text, icon, active, ...buttonProps } = props;
  const mergedProps = mergeProps<"button">(
    // eslint-disable-next-line react-hooks/refs -- mergeProps composes handlers without invoking them, so refs are only accessed on events.
    {
      className: clsx(styles.button, "clickable", {
        [styles.active]: active,
        [styles.expanded]: expanded,
      }),
      style: {
        "--icon-width": `${width.icon}px`,
        "--full-width": `${width.full}px`,
      } as React.CSSProperties,
      onClick() {
        setTimeout(updateWidth, 1);
      },
      onPointerEnter(event) {
        if (event.pointerType !== "touch") {
          updateWidth();
        }
      },
      onTouchStart() {
        updateWidth();
        isLongPressRef.current = false;
        if (timerRef.current) clearTimeout(timerRef.current);

        timerRef.current = setTimeout(() => {
          isLongPressRef.current = true;
          setExpanded(true);
        }, 350);
      },
      onTouchMove(event) {
        const touch = event.touches[0];
        if (!touch) return;
        const rect = event.currentTarget.getBoundingClientRect();
        // Cancel only if finger genuinely leaves the button bounding box
        const isOutOfBounds =
          touch.clientX < rect.left ||
          touch.clientX > rect.right ||
          touch.clientY < rect.top ||
          touch.clientY > rect.bottom;

        if (isOutOfBounds) {
          if (timerRef.current) clearTimeout(timerRef.current);
          if (isLongPressRef.current) {
            setExpanded(false);
          }
        }
      },
      onTouchEnd(event) {
        if (timerRef.current) clearTimeout(timerRef.current);

        if (isLongPressRef.current) {
          event.preventDefault();
          isLongPressRef.current = false;
          setExpanded(false);
        }
        // Fast taps rely on native onClick to avoid premature modal mounting and ghost-click bleed
      },
      onTouchCancel() {
        if (timerRef.current) clearTimeout(timerRef.current);
        isLongPressRef.current = false;
        setExpanded(false);
      },
      onFocus: updateWidth,
      onBlur: () => setExpanded(false),
    },
    buttonProps,
  );

  return (
    <button {...mergedProps} type="button" aria-label={text} aria-pressed={active}>
      <>
        <div ref={iconRef} className={styles["icon"]}>
          {icon}
        </div>
        <div className={styles["text"]} ref={textRef}>
          {text}
        </div>
      </>
    </button>
  );
}
