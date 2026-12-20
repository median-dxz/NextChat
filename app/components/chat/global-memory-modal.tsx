import { useState } from "react";
import BrainIcon from "../../icons/brain.svg";
import ConfirmIcon from "../../icons/confirm.svg";
import LoadingButtonIcon from "../../icons/loading.svg";
import Locale from "../../locales";
import { useChatStore } from "../../store";
import { useAllModels } from "../../utils/hooks";
import { ModelSelectorButton } from "../model-selector";
import type { ModelReference } from "../../types/model";
import { IconButton } from "../button";
import { Modal } from "../ui-lib";
import styles from "./global-memory-modal.module.scss";

export function GlobalMemoryModal(props: { onClose: () => void }) {
  const chatStore = useChatStore();
  const session = chatStore.currentSession();
  const [enabled, setEnabled] = useState(session.globalMemory.enabled);
  const [prompt, setPrompt] = useState(session.globalMemory.prompt);
  const [content, setContent] = useState(session.globalMemory.content);
  const [updating, setUpdating] = useState(false);
  const [updateModel, setUpdateModel] = useState<ModelReference | null>(null);
  const models = useAllModels();

  const save = () => {
    chatStore.editGlobalMemory(session.id, { enabled, prompt, content });
  };
  const update = async () => {
    save();
    setUpdating(true);
    try {
      await chatStore.updateGlobalMemory(session.id, prompt, updateModel ?? undefined);
      setContent(useChatStore.getState().currentSession().globalMemory.content);
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="modal-mask">
      <Modal
        title={Locale.Chat.Graph.GlobalMemory}
        onClose={props.onClose}
        className={styles["global-memory-dialog"]}
        actions={[
          <IconButton
            key="update"
            text={Locale.Chat.Graph.UpdateMemory}
            icon={updating ? <LoadingButtonIcon /> : <BrainIcon />}
            disabled={updating || !enabled || !prompt.trim()}
            onClick={() => void update()}
          />,
          <IconButton
            key="save"
            type="primary"
            text={Locale.Chat.Graph.SaveMemory}
            icon={<ConfirmIcon />}
            onClick={() => {
              save();
              props.onClose();
            }}
          />,
        ]}
      >
        <div className={styles["global-memory-editor"]}>
          <label className={styles["global-memory-toggle"]}>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span>{Locale.Chat.Graph.Enabled}</span>
          </label>
          <label className={styles["global-memory-field"]}>
            <span>{Locale.Chat.Graph.Prompt}</span>
            <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <label className={styles["global-memory-field"]}>
            <span>{Locale.Chat.Graph.Content}</span>
            <textarea rows={6} value={content} onChange={(e) => setContent(e.target.value)} />
          </label>
          <div className={styles["global-memory-model"]}>
            <span>{Locale.Chat.Graph.TemporaryMemoryModel}</span>
            <ModelSelectorButton
              models={models}
              automatic
              automaticLabel={Locale.Chat.Graph.UseConfiguredMemoryModel}
              title={Locale.Chat.Graph.TemporaryMemoryModel}
              value={updateModel}
              onSelect={setUpdateModel}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
