import { useEffect } from "react";
import isEqual from "lodash-es/isEqual";
import type { ChatSession, ModelConfig, useChatStore } from "../../store";
export function useSyncGlobalModelConfig(
  chatStore: Pick<ReturnType<typeof useChatStore.getState>, "updateSession">,
  session: ChatSession,
  modelConfig: ModelConfig,
) {
  useEffect(() => {
    if (!session.mask.syncGlobalConfig || isEqual(session.mask.modelConfig, modelConfig)) {
      return;
    }

    chatStore.updateSession(session.id, (session) => {
      if (!session.mask.syncGlobalConfig || isEqual(session.mask.modelConfig, modelConfig)) {
        return false;
      }

      session.mask.modelConfig = { ...modelConfig };
    });
  }, [chatStore, modelConfig, session.id, session.mask.modelConfig, session.mask.syncGlobalConfig]);
}
