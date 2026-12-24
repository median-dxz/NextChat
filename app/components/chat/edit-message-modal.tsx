import { toastManager } from "../overlay-toast";
import { DialogSurface } from "../modal";
import { Dialog } from "@base-ui/react/dialog";
import { DragDropContext, Droppable, type OnDragEndResponder } from "@hello-pangea/dnd";
import CancelIcon from "../../icons/cancel.svg";
import ConfirmIcon from "../../icons/confirm.svg";
import LoadingButtonIcon from "../../icons/loading.svg";
import ReloadIcon from "../../icons/reload.svg";
import Locale from "../../locales";
import { IconButton } from "../button";
import { List, ListItem } from "../ui-lib";
import { EditableMessageRow } from "./editable-message-row";
import { useSessionEditor } from "./session-editor";
import { useTitleGeneration } from "./title-generation";
import styles from "./edit-message-modal.module.scss";

export function EditMessageModal({ sessionId, active }: { sessionId: string; active: boolean }) {
  const edit = useSessionEditor(sessionId, active);
  const { session, draft, dispatch, save } = edit;
  const { generateTitle, generatingTitle, setTitle } = useTitleGeneration(edit);

  if (!session || !draft) return null;

  const messages = draft.conversation.projectActive();

  const onDragEnd: OnDragEndResponder = (result) => {
    if (!result.destination || result.source.index === result.destination.index) return;

    if (messages[result.destination.index].streaming) return;

    dispatch({
      type: "swap-nodes",
      firstId: messages[result.source.index].id,
      secondId: messages[result.destination.index].id,
    });
  };

  return (
    <DialogSurface
      title={Locale.Chat.EditMessage.Title}
      className={styles["graph-editor-dialog"]}
      actions={[
        <IconButton
          text={Locale.UI.Cancel}
          icon={<CancelIcon />}
          key="cancel"
          render={<Dialog.Close />}
        />,
        <IconButton
          type="primary"
          text={Locale.UI.Confirm}
          icon={<ConfirmIcon />}
          key="ok"
          disabled={generatingTitle}
          render={
            <Dialog.Close
              onClick={(event) => {
                if (!save()) event.preventBaseUIHandler();
              }}
            />
          }
        />,
      ]}
    >
      <List>
        <ListItem
          title={Locale.Chat.EditMessage.Topic.Title}
          subTitle={Locale.Chat.EditMessage.Topic.SubTitle}
          className={styles["graph-editor-topic-row"]}
        >
          <div className={styles["graph-editor-topic"]}>
            <input
              type="text"
              value={draft.topic}
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
            <IconButton
              icon={generatingTitle ? <LoadingButtonIcon /> : <ReloadIcon />}
              aria={Locale.Chat.Actions.RefreshTitle}
              title={Locale.Chat.Actions.RefreshTitle}
              disabled={generatingTitle}
              onClick={() => {
                toastManager.add({ title: Locale.Chat.Actions.RefreshToast });
                void generateTitle();
              }}
            />
          </div>
        </ListItem>
      </List>
      <div className={styles["graph-editor"]}>
        <DragDropContext onDragEnd={onDragEnd}>
          <Droppable droppableId="conversation-graph-editor">
            {(droppable) => (
              <div ref={droppable.innerRef} {...droppable.droppableProps}>
                {messages.map((message, index) => (
                  <EditableMessageRow
                    key={message.id}
                    message={message}
                    index={index}
                    outlineBoundary={
                      messages[index + 1] !== undefined &&
                      messages[index + 1].outlineLevel !== message.outlineLevel
                    }
                    dispatch={dispatch}
                  />
                ))}
                {droppable.placeholder}
              </div>
            )}
          </Droppable>
        </DragDropContext>
      </div>
    </DialogSurface>
  );
}
