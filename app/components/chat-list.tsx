import { Button } from "@base-ui/react/button";
import { DragDropContext, Draggable, Droppable, OnDragEndResponder } from "@hello-pangea/dnd";
import clsx from "clsx";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { useShallow } from "zustand/shallow";

import DeleteIcon from "../icons/delete.svg";
import styles from "./home.module.scss";

import { Path } from "../constant";
import Locale from "../locales";
import { useChatStore } from "../store";
import { useMobileScreen } from "../utils";
import { useConfirm } from "./overlay-confirm";

import { MaskAvatar } from "./mask";

export function ChatItem(props: {
  onClick?: () => void;
  onDelete?: () => void;
  selected: boolean;
  id: string;
  index: number;
  narrow?: boolean;
}) {
  const {
    topic: title,
    lastUpdate: time,
    mask,
    conversation,
  } = useChatStore((state) => state.sessions[props.id]);
  const count = Object.keys(conversation.nodes).length;
  const draggableRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (props.selected && draggableRef.current) {
      draggableRef.current?.scrollIntoView({
        block: "center",
      });
    }
  }, [props.selected]);

  const { pathname: currentPath } = useLocation();

  return (
    <Draggable draggableId={`${props.id}`} index={props.index}>
      {(provided) => (
        <div
          className={clsx(styles["chat-item"], {
            [styles["chat-item-selected"]]:
              props.selected && (currentPath === Path.Chat || currentPath === Path.Home),
          })}
          onClick={props.onClick}
          ref={(ele) => {
            draggableRef.current = ele;
            provided.innerRef(ele);
          }}
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          title={`${title}\n${Locale.ChatItem.ChatItemCount(count)}`}
        >
          {props.narrow ? (
            <div className={styles["chat-item-narrow"]}>
              <div className={clsx(styles["chat-item-avatar"], "no-dark")}>
                <MaskAvatar avatar={mask.avatar} model={mask.modelConfig.model} />
              </div>
              <div className={styles["chat-item-narrow-count"]}>{count}</div>
            </div>
          ) : (
            <>
              <div className={styles["chat-item-title"]}>{title}</div>
              <div className={styles["chat-item-info"]}>
                <div className={styles["chat-item-count"]}>
                  {Locale.ChatItem.ChatItemCount(count)}
                </div>
                <div className={styles["chat-item-date"]}>{new Date(time).toLocaleString()}</div>
              </div>
            </>
          )}

          <Button
            nativeButton={false}
            render={<div />}
            className={styles["chat-item-delete"]}
            onClick={(e) => {
              e.stopPropagation();
              props.onDelete?.();
            }}
          >
            <DeleteIcon />
          </Button>
        </div>
      )}
    </Draggable>
  );
}

export function ChatList(props: { narrow?: boolean }) {
  const [sessionIds, selectedId, selectSession, moveSession, deleteSession] = useChatStore(
    useShallow((state) => [
      state.sessionIds,
      state.currentSessionId,
      state.selectSession,
      state.moveSession,
      state.deleteSession,
    ]),
  );

  const confirm = useConfirm();

  const navigate = useNavigate();
  const isMobileScreen = useMobileScreen();

  const onDragEnd: OnDragEndResponder = (result) => {
    const { destination, source } = result;

    if (!destination) {
      return;
    }

    if (destination.droppableId === source.droppableId && destination.index === source.index) {
      return;
    }

    moveSession(source.index, destination.index);
  };

  return (
    <DragDropContext onDragEnd={onDragEnd}>
      <Droppable droppableId="chat-list">
        {(provided) => (
          <div className={styles["chat-list"]} ref={provided.innerRef} {...provided.droppableProps}>
            {sessionIds.map((id, i) => (
              <ChatItem
                key={id}
                id={id}
                index={i}
                selected={id === selectedId}
                onClick={() => {
                  navigate(Path.Chat);
                  selectSession(id);
                }}
                onDelete={async () => {
                  if (props.narrow || isMobileScreen) {
                    const confirmed = await confirm(Locale.Home.DeleteChat);

                    if (!confirmed) {
                      return;
                    }
                  }

                  deleteSession(id);
                }}
                narrow={props.narrow}
              />
            ))}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  );
}
