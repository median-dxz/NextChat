import { DialogSurface } from "../modal";
import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";
import BrainIcon from "../../icons/brain.svg";
import CancelIcon from "../../icons/cancel.svg";
import DeleteIcon from "../../icons/clear.svg";
import ConfirmIcon from "../../icons/confirm.svg";
import LoadingButtonIcon from "../../icons/loading.svg";
import PinIcon from "../../icons/pin.svg";
import Locale from "../../locales";
import { getMessageText } from "../../utils";
import { Conversation } from "../../utils/conversation";
import { IconButton } from "../button";
import { Select } from "../ui-lib";
import styles from "./node-viewer-modal.module.scss";
import { useSessionEditor } from "./session-editor";

export function NodeViewerModal({
  sessionId,
  active,
  nodeId,
  onPin,
}: {
  sessionId: string;
  active: boolean;
  nodeId: string;

  onPin: (message: Conversation.ReadonlyMessage) => void;
}) {
  const {
    session,
    draft,
    levelOptions,
    dispatch,
    save,
    generateSummary: requestSummary,
    generatingKinds,
  } = useSessionEditor(sessionId, active);
  const node = session?.conversation.nodes[nodeId];
  const draftNode = draft?.conversation.findNode(nodeId)?.value;
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const [segmentOpen, setSegmentOpen] = useState(() => Boolean(node?.nodeSummaries?.segment));
  const [checkpointOpen, setCheckpointOpen] = useState(() =>
    Boolean(node?.nodeSummaries?.checkpoint),
  );
  const [editingProperty, setEditingProperty] = useState<"outline-level" | "role">();
  const hasSegment = Boolean(draftNode?.nodeSummaries?.segment?.content.trim());
  const hasCheckpoint = Boolean(draftNode?.nodeSummaries?.checkpoint?.content.trim());

  useEffect(() => {
    if (hasSegment) {
      setSegmentOpen(true);
    }
  }, [hasSegment]);

  useEffect(() => {
    if (hasCheckpoint) {
      setCheckpointOpen(true);
    }
  }, [hasCheckpoint]);

  if (!session || !draft || !node || !draftNode) {
    return null;
  }

  const generating = generatingKinds.length > 0;
  const outlineLevelOptions = levelOptions(draftNode.id);
  const generateSummary = (kind: Conversation.SummaryKind) => requestSummary(draftNode.id, kind);
  const deleteSummary = (kind: Conversation.SummaryKind) => {
    dispatch({ type: "user-edit-summary", nodeId: draftNode.id, kind });
  };
  const summaryEditors = [
    {
      kind: "segment" as const,
      label: Locale.Chat.Graph.Segment,
      value: draftNode.nodeSummaries?.segment?.content ?? "",
      open: segmentOpen,
      setOpen: setSegmentOpen,
    },
    {
      kind: "checkpoint" as const,
      label: Locale.Chat.Graph.Checkpoint,
      value: draftNode.nodeSummaries?.checkpoint?.content ?? "",
      open: checkpointOpen,
      setOpen: setCheckpointOpen,
    },
  ];

  return (
    <DialogSurface
      title={Locale.Chat.Graph.Node}
      className={styles["node-viewer-dialog"]}
      contentClassName={styles["node-viewer-dialog-content"]}
      initialFocus={contentRef}
      actions={[
        <IconButton
          key="cancel"
          text={Locale.UI.Cancel}
          icon={<CancelIcon />}
          render={<Dialog.Close />}
        />,
        <IconButton
          key="save"
          type="primary"
          text={Locale.Chat.Graph.Save}
          icon={<ConfirmIcon />}
          disabled={generating}
          render={
            <Dialog.Close
              onClick={(event) => {
                if (!save()) {
                  event.preventBaseUIHandler();
                }
              }}
            />
          }
        />,
      ]}
    >
      <div className={styles["node-viewer"]}>
        <div className={styles["node-viewer-properties"]}>
          <div className={styles["node-viewer-level"]}>
            <span id="node-outline-level-label">{Locale.Chat.Graph.OutlineLevel}</span>
            {editingProperty === "outline-level" ? (
              <Select
                autoFocus
                value={draftNode.outlineLevel}
                aria-labelledby="node-outline-level-label"
                disabled={generating}
                onBlur={() => setEditingProperty(undefined)}
                onChange={(event) => {
                  const level = Number(event.currentTarget.value);
                  const delta = level > draftNode.outlineLevel ? 1 : -1;

                  dispatch({
                    type: "shift-node-level",
                    nodeId: draftNode.id,
                    delta,
                  });
                }}
              >
                {outlineLevelOptions.map((level) => (
                  <option key={level} value={level}>
                    L{level}
                  </option>
                ))}
              </Select>
            ) : (
              <button
                type="button"
                className={styles["node-viewer-property-tag"]}
                aria-label={`${Locale.Chat.Graph.OutlineLevel}: L${draftNode.outlineLevel}`}
                disabled={generating || outlineLevelOptions.length === 1}
                onClick={() => setEditingProperty("outline-level")}
              >
                L{draftNode.outlineLevel}
              </button>
            )}
          </div>
          <div className={styles["node-viewer-role"]}>
            <span id="node-role-label">{Locale.Chat.Graph.Role}</span>
            {editingProperty === "role" ? (
              <Select
                autoFocus
                value={draftNode.role}
                aria-labelledby="node-role-label"
                disabled={generating}
                onBlur={() => setEditingProperty(undefined)}
                onChange={(event) => {
                  const role = event.currentTarget.value as Conversation.Message["role"];

                  dispatch({ type: "set-node-role", nodeId: draftNode.id, role });
                }}
              >
                {Conversation.roles.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            ) : (
              <button
                type="button"
                className={styles["node-viewer-property-tag"]}
                aria-label={`${Locale.Chat.Graph.Role}: ${draftNode.role}`}
                disabled={generating}
                onClick={() => setEditingProperty("role")}
              >
                {draftNode.role}
              </button>
            )}
          </div>
        </div>
        <label className={styles["node-viewer-content"]}>
          <span>{Locale.Chat.Actions.Edit}</span>
          <textarea
            ref={contentRef}
            rows={7}
            value={getMessageText(draftNode.content)}
            disabled={generating}
            onChange={(event) => {
              const text = event.target.value;

              dispatch({ type: "set-node-text", nodeId: draftNode.id, text });
            }}
          />
        </label>
        <div className={styles["node-viewer-secondary-action"]}>
          <IconButton
            text={Locale.Chat.Graph.SaveToPinned}
            icon={<PinIcon />}
            onClick={() => onPin(draftNode)}
          />
        </div>
        {draftNode.role === "assistant" && (
          <div className={styles["node-summary-editor"]}>
            {summaryEditors.map((summaryEditor) => (
              <details
                key={summaryEditor.kind}
                open={summaryEditor.open}
                onToggle={(event) => summaryEditor.setOpen(event.currentTarget.open)}
              >
                <summary>
                  <span>{summaryEditor.label}</span>
                  <span aria-hidden="true">{summaryEditor.open ? "−" : "+"}</span>
                </summary>
                <textarea
                  rows={4}
                  value={summaryEditor.value}
                  disabled={generating}
                  onChange={(event) => {
                    const content = event.currentTarget.value;

                    dispatch({
                      type: "user-edit-summary",
                      nodeId: draftNode.id,
                      kind: summaryEditor.kind,
                      content,
                    });
                  }}
                />
                <div className={styles["node-summary-actions"]}>
                  <IconButton
                    text={Locale.Chat.Graph.GenerateSummary}
                    type="tonal"
                    icon={
                      generatingKinds.includes(summaryEditor.kind) ? (
                        <LoadingButtonIcon />
                      ) : (
                        <BrainIcon />
                      )
                    }
                    disabled={generating}
                    onClick={() => void generateSummary(summaryEditor.kind)}
                  />
                  <IconButton
                    text={Locale.Chat.Actions.Delete}
                    icon={<DeleteIcon />}
                    disabled={generating}
                    onClick={() => deleteSummary(summaryEditor.kind)}
                  />
                </div>
              </details>
            ))}
          </div>
        )}
      </div>
    </DialogSurface>
  );
}
