"use client";

import { useCallback, useEffect, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
import { CheckboxGroup } from "@base-ui/react/checkbox-group";
import { Checkbox } from "@base-ui/react/checkbox";
import Locale from "../locales";
import { Avatar } from "./emoji";
import { List, ListItem } from "./ui-lib";
import styles from "./selector.module.scss";
import layerStyles from "./dialog-layer.module.scss";

interface Selection<T extends string> {
  title?: string;
  items: Array<{ title: string; subTitle?: string; value: T; disable?: boolean }>;
  selected?: T[];
  multiple?: boolean;
  onSelection(selection: T[]): void;
}

export function useSelector(scopeKey?: string) {
  const [handle] = useState(() => Dialog.createHandle<Selection<string>>());

  useEffect(
    () => () => {
      if (handle.isOpen) handle.close();
    },
    [scopeKey, handle],
  );

  const select = useCallback(
    <T extends string>(selection: Selection<T>) =>
      handle.openWithPayload(selection as Selection<string>),
    [handle],
  );

  return { select, dialogProps: { handle } };
}

function Options<T extends string>({
  selection,
  onClose,
}: {
  selection: Selection<T>;
  onClose: () => void;
}) {
  const apply = (next: T[]) => {
    selection.onSelection(next);
    if (!selection.multiple) onClose();
  };

  const Control = selection.multiple ? Checkbox : Radio;

  const options = selection.items.map((item) => (
    <ListItem
      as="label"
      key={item.value}
      className={styles.item}
      data-disabled={item.disable || undefined}
      title={item.title}
      subTitle={item.subTitle}
      icon={<Avatar model={item.value} />}
      onClick={() => {
        if (!selection.multiple && !item.disable && selection.selected?.[0] === item.value)
          apply([item.value]);
      }}
    >
      <Control.Root value={item.value} disabled={item.disable} className={styles.control}>
        <Control.Indicator className={styles.indicator} />
      </Control.Root>
    </ListItem>
  ));

  return selection.multiple ? (
    <CheckboxGroup defaultValue={selection.selected} onValueChange={(next) => apply(next as T[])}>
      <List className={styles.list}>{options}</List>
    </CheckboxGroup>
  ) : (
    <RadioGroup
      defaultValue={selection.selected?.[0]}
      onValueChange={(value) => apply([value as T])}
    >
      <List className={styles.list}>{options}</List>
    </RadioGroup>
  );
}

export function SelectorDialog<T extends string>({
  handle,
}: {
  handle: Dialog.Handle<Selection<T>>;
}) {
  return (
    <Dialog.Root handle={handle}>
      {({ payload }) => (
        <Dialog.Portal className={layerStyles.layer}>
          <Dialog.Backdrop className={layerStyles.backdrop} />
          <Dialog.Viewport className={layerStyles.viewport}>
            <Dialog.Popup className={styles.panel}>
              <Dialog.Title className={styles.hidden}>
                {payload?.title ?? Locale.UI.Confirm}
              </Dialog.Title>
              <Dialog.Close className={styles.hidden} tabIndex={-1}>
                {Locale.UI.Close}
              </Dialog.Close>
              {payload && <Options selection={payload} onClose={() => handle.close()} />}
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
