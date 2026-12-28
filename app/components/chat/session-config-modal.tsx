import { DialogSurface } from "../modal";
import { useNavigate } from "react-router";
import { Path } from "../../constant";
import CopyIcon from "../../icons/copy.svg";
import Locale from "../../locales";
import { useChatStore } from "../../store";
import { useMaskStore } from "../../store/mask";
import { Conversation } from "../../utils/conversation";
import { IconButton } from "../button";
import { ContextPrompts, MaskConfig } from "../mask";

export function SessionConfigModal({ sessionId }: { sessionId: string }) {
  const mask = useChatStore((state) => state.sessions[sessionId].mask);
  const pinnedInputs = useChatStore((state) => state.sessions[sessionId].pinnedInputs);
  const updateSession = useChatStore((state) => state.updateSession);
  const maskStore = useMaskStore();
  const navigate = useNavigate();

  return (
    <DialogSurface
      title={Locale.Context.Edit}
      actions={[
        <IconButton
          key="copy"
          icon={<CopyIcon />}
          text={Locale.Chat.Config.SaveAs}
          onClick={() => {
            navigate(Path.Masks);

            setTimeout(() => {
              maskStore.create({
                ...mask,
                context: pinnedInputs.map(Conversation.serializeMessage),
              });
            }, 500);
          }}
        />,
      ]}
    >
      <MaskConfig
        mask={mask}
        contextTitle={Locale.Context.PinnedTitle}
        contextEditor={
          <ContextPrompts
            context={pinnedInputs}
            createPrompt={Conversation.createMessage}
            updateContext={(updater) =>
              updateSession(sessionId, (draft) => {
                updater(draft.pinnedInputs);
              })
            }
          />
        }
        updateMask={(updater) => {
          updateSession(sessionId, (draft) => {
            updater(draft.mask);
          });
        }}
        shouldSyncFromGlobal
      />
    </DialogSurface>
  );
}
