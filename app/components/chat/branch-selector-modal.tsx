import { useState, type RefObject } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { DialogSurface } from "../modal";
import BranchIcon from "../../icons/branch.svg";
import Locale from "../../locales";
import { useChatStore } from "../../store";
import { getMessageText } from "../../utils";
import { Conversation } from "../../utils/conversation";
import { IconButton } from "../button";

import styles from "./branch-selector-modal.module.scss";

export function BranchSelectorModal({
  sessionId,
  parentId,
  branchInputRef,
}: {
  sessionId: string;
  parentId: string;
  branchInputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [started, setStarted] = useState(false);
  const tree = useChatStore((state) => state.sessions[sessionId].conversation);
  const parentNode = Conversation(tree).findNode(parentId);

  if (!parentNode) {
    return null;
  }

  const parent = parentNode.value;
  const branches = parentNode.branches
    .map((branch) => branch.value)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const select = (branchRootId?: string) => {
    useChatStore.getState().selectConversationBranch(sessionId, parent.id, branchRootId);
  };

  return (
    <DialogSurface
      finalFocus={started ? branchInputRef : undefined}
      title={Locale.Chat.Graph.BranchTitle}
      className={styles["branch-selector-dialog"]}
      showMaximize={false}
      actions={[
        <IconButton
          key="new-branch"
          type="primary"
          text={Locale.Chat.Graph.NewBranch}
          icon={<BranchIcon />}
          render={<Dialog.Close />}
          onClick={() => {
            useChatStore.getState().startConversationBranch(sessionId, parent.id);
            setStarted(true);
          }}
        />,
      ]}
    >
      <div className={styles["branch-selector"]}>
        <Dialog.Close aria-pressed={!parent.activeBranchRootId} onClick={() => select(undefined)}>
          <span className={styles["branch-selector-indicator"]} />
          <span className={styles["branch-selector-copy"]}>
            <strong>{Locale.Chat.Graph.NoBranch}</strong>
          </span>
        </Dialog.Close>
        {branches.map((branch) => (
          <Dialog.Close
            key={branch.id}
            aria-pressed={parent.activeBranchRootId === branch.id}
            onClick={() => select(branch.id)}
          >
            <span className={styles["branch-selector-indicator"]} />
            <span className={styles["branch-selector-copy"]}>
              <strong>{getMessageText(branch.content).slice(0, 120) || branch.id}</strong>
            </span>
            <span className={styles["branch-selector-level"]}>L{branch.outlineLevel}</span>
          </Dialog.Close>
        ))}
      </div>
    </DialogSurface>
  );
}
