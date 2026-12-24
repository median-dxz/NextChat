import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";

import type { Conversation } from "@/app/utils/conversation";

import Locale from "../locales";
import { useAppConfig, useChatStore } from "../store";
import { Updater } from "../typing";
import { getMessageText } from "../utils";
import { IconButton } from "./button";
import { Avatar } from "./emoji";
import { MaskAvatar } from "./mask";
import styles from "./message-selector.module.scss";

export function useMessageSelector() {
  const [selection, setSelection] = useState(new Set<string>());
  const updateSelection: Updater<Set<string>> = (updater) => {
    const newSelection = new Set<string>(selection);
    updater(newSelection);
    setSelection(newSelection);
  };

  return {
    selection,
    updateSelection,
  };
}

export function MessageSelector(props: {
  sessionId: string;
  selection: Set<string>;
  updateSelection: Updater<Set<string>>;
  defaultSelectAll?: boolean;
  onSelected?: (messages: Conversation.Message[]) => void;
}) {
  const LATEST_COUNT = 4;
  const chatStore = useChatStore();
  const session = chatStore.sessions.find((item) => item.id === props.sessionId)!;
  const isValid = (m: Conversation.Message) => m.content && !m.isError && !m.streaming;
  const messages = useMemo(
    () =>
      session.messages.filter(
        (m, i) =>
          m.id && // message must have id
          isValid(m) &&
          (i >= session.messages.length - 1 || isValid(session.messages[i + 1])),
      ),
    [session.messages],
  );
  const messageCount = messages.length;
  const config = useAppConfig();

  const [searchInput, setSearchInput] = useState("");
  const rangeStart = useRef<number | undefined>(undefined);
  useEffect(() => {
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") rangeStart.current = undefined;
    };
    window.addEventListener("keyup", onKeyUp);
    return () => window.removeEventListener("keyup", onKeyUp);
  }, []);

  const selectAll = () => {
    props.updateSelection((selection) => messages.forEach((m) => selection.add(m.id!)));
  };

  useEffect(() => {
    if (props.defaultSelectAll) {
      selectAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={styles["message-selector"]}>
      <div className={styles["message-filter"]}>
        <input
          type="text"
          placeholder={Locale.Select.Search}
          className={clsx(styles["filter-item"], styles["search-bar"])}
          value={searchInput}
          onInput={(e) => setSearchInput(e.currentTarget.value)}
        ></input>

        <div className={styles["actions"]}>
          <IconButton
            text={Locale.Select.All}
            className={styles["filter-item"]}
            onClick={selectAll}
          />
          <IconButton
            text={Locale.Select.Latest}
            className={styles["filter-item"]}
            onClick={() =>
              props.updateSelection((selection) => {
                selection.clear();
                messages.slice(messageCount - LATEST_COUNT).forEach((m) => selection.add(m.id!));
              })
            }
          />
          <IconButton
            text={Locale.Select.Clear}
            className={styles["filter-item"]}
            onClick={() => props.updateSelection((selection) => selection.clear())}
          />
        </div>
      </div>

      <div className={styles["messages"]}>
        {messages.map((m, i) => {
          if (searchInput && !getMessageText(m.content).includes(searchInput)) return null;
          const id = m.id ?? i;
          const isSelected = props.selection.has(id);

          return (
            <div
              className={clsx(styles["message"], {
                [styles["message-selected"]]: props.selection.has(m.id!),
              })}
              key={i}
              onClick={(event) => {
                props.updateSelection((selection) => {
                  if (event.shiftKey && rangeStart.current !== undefined) {
                    const start = Math.min(rangeStart.current, i);
                    const end = Math.max(rangeStart.current, i);
                    for (let index = start; index <= end; index++)
                      selection.add(messages[index].id);
                  } else {
                    selection.has(id) ? selection.delete(id) : selection.add(id);
                    rangeStart.current = i;
                  }
                });
              }}
            >
              <div className={styles["avatar"]}>
                {m.role === "user" ? (
                  <Avatar avatar={config.avatar}></Avatar>
                ) : (
                  <MaskAvatar
                    avatar={session.mask.avatar}
                    model={m.model || session.mask.modelConfig.model}
                  />
                )}
              </div>
              <div className={styles["body"]}>
                <div className={styles["date"]}>{new Date(m.date).toLocaleString()}</div>
                <div className={clsx(styles["content"], "one-line")}>
                  {getMessageText(m.content)}
                </div>
              </div>

              <div className={styles["checkbox"]}>
                <input type="checkbox" checked={isSelected} readOnly></input>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
