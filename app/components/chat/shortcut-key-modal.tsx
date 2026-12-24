import { Dialog } from "@base-ui/react/dialog";
import { DialogSurface } from "../modal";
import ConfirmIcon from "../../icons/confirm.svg";
import Locale from "../../locales";
import { IconButton } from "../button";

import styles from "./shortcut-key-modal.module.scss";

export function ShortcutKeyModal() {
  const isMac = navigator.platform.toUpperCase().indexOf("MAC") >= 0;
  const shortcuts = [
    {
      title: Locale.Chat.ShortcutKey.newChat,
      keys: isMac ? ["⌘", "Shift", "O"] : ["Ctrl", "Shift", "O"],
    },
    { title: Locale.Chat.ShortcutKey.focusInput, keys: ["Shift", "Esc"] },
    {
      title: Locale.Chat.ShortcutKey.copyLastCode,
      keys: isMac ? ["⌘", "Shift", ";"] : ["Ctrl", "Shift", ";"],
    },
    {
      title: Locale.Chat.ShortcutKey.copyLastMessage,
      keys: isMac ? ["⌘", "Shift", "C"] : ["Ctrl", "Shift", "C"],
    },
    {
      title: Locale.Chat.ShortcutKey.showShortcutKey,
      keys: isMac ? ["⌘", "/"] : ["Ctrl", "/"],
    },
  ];
  return (
    <DialogSurface
      title={Locale.Chat.ShortcutKey.Title}
      actions={[
        <IconButton
          type="primary"
          text={Locale.UI.Confirm}
          icon={<ConfirmIcon />}
          key="ok"
          render={<Dialog.Close />}
        />,
      ]}
    >
      <div className={styles["shortcut-key-container"]}>
        <div className={styles["shortcut-key-grid"]}>
          {shortcuts.map((shortcut, index) => (
            <div key={index} className={styles["shortcut-key-item"]}>
              <div className={styles["shortcut-key-title"]}>{shortcut.title}</div>
              <div className={styles["shortcut-key-keys"]}>
                {shortcut.keys.map((key, i) => (
                  <div key={i} className={styles["shortcut-key"]}>
                    <span>{key}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </DialogSurface>
  );
}
