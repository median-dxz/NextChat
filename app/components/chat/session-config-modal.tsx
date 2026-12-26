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
  const chatStore = useChatStore();
  const session = chatStore.sessions.find((item) => item.id === sessionId)!;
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
                ...session.mask,
                context: session.pinnedInputs.map(Conversation.serializeMessage),
              });
            }, 500);
          }}
        />,
      ]}
    >
      <MaskConfig
        mask={session.mask}
        contextTitle={Locale.Context.PinnedTitle}
        contextEditor={
          <ContextPrompts
            context={session.pinnedInputs}
            createPrompt={Conversation.createMessage}
            updateContext={(updater) =>
              chatStore.updateSession(session.id, (draft) => {
                updater(draft.pinnedInputs);
              })
            }
          />
        }
        updateMask={(updater) => {
          const mask = { ...session.mask };
          updater(mask);
          chatStore.updateSession(session.id, (draft) => {
            draft.mask = mask;
          });
        }}
        shouldSyncFromGlobal
      />
    </DialogSurface>
  );
}
