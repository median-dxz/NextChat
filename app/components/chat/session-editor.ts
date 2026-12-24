import { toastManager } from "../overlay-toast";
import { useLayoutEffect, useRef, useState } from "react";
import { useChatStore } from "../../store/chat";
import {
  ChatSessionEditor,
  ExcludedNodeEditError,
  type ChatSessionEditorCommand,
} from "../../store/chat-session-editor";
import Locale from "../../locales";
import { Conversation } from "../../utils/conversation";

interface EditScope {
  editor: ChatSessionEditor;
  release(): void;
  summaryRequest: number;
}

export function useSessionEditor(sessionId: string, active: boolean) {
  const session = useChatStore((store) => store.sessions.find((item) => item.id === sessionId));
  const [editor, setEditor] = useState<ChatSessionEditor>();
  const scope = useRef<EditScope | undefined>(undefined);
  const [generatingKinds, setGeneratingKinds] = useState<Conversation.SummaryKind[]>([]);

  const publish = (current: EditScope, next: ChatSessionEditor) => {
    current.editor = next;
    setEditor(next);
  };

  const readDraftSession = () => {
    const current = scope.current;
    if (!current) return;

    const latest = useChatStore.getState().sessions.find((item) => item.id === sessionId);
    if (!latest) return;

    const draft = current.editor.prepareCommit({
      topic: latest.topic,
      conversation: Conversation(latest),
    });

    return { ...latest, ...draft.conversation.state, topic: draft.topic };
  };

  useLayoutEffect(() => {
    if (!active) return;
    const lease = useChatStore.getState().beginSessionEdit(sessionId);
    const current: EditScope = { ...lease, summaryRequest: 0 };
    scope.current = current;
    setEditor(current.editor);
    const release = () => {
      scope.current = undefined;
      current.release();
    };
    return release;
  }, [sessionId, active]);

  const dispatch = (command: ChatSessionEditorCommand) => {
    const current = scope.current;
    if (!current) return;

    try {
      publish(current, current.editor.apply(command));
    } catch (error) {
      toastManager.add({
        title:
          error instanceof ExcludedNodeEditError
            ? Locale.Chat.EditMessage.ExcludedNodeAffected
            : error instanceof Error
              ? error.message
              : String(error),
      });
    }
  };

  const save = () => {
    const current = scope.current;
    if (!current) return false;

    try {
      useChatStore.getState().updateSession(sessionId, (latest) => {
        const result = current.editor.prepareCommit(latest);
        latest.topic = result.topic;
        latest.conversation = result.conversation;
      });

      return true;
    } catch (error) {
      toastManager.add({ title: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  const generateSummary = async (nodeId: string, kind?: Conversation.SummaryKind) => {
    const current = scope.current;
    if (!current || !session) return;

    const request = ++current.summaryRequest;
    const active = () => scope.current === current && current.summaryRequest === request;
    setGeneratingKinds(kind ? [kind] : ["segment", "checkpoint"]);

    try {
      await useChatStore.getState().requestNodeSummary(
        session,
        nodeId,
        true,
        kind,
        () => {
          if (!active()) return;

          const draft = readDraftSession();
          return draft ? Conversation(draft) : undefined;
        },
        (nodeId, kind, summary) => {
          if (!active()) return;

          publish(current, current.editor.apply({ type: "update-summary", nodeId, kind, summary }));
          setGeneratingKinds((kinds) => kinds.filter((item) => item !== kind));
        },
      );
    } catch (error) {
      if (active()) {
        toastManager.add({ title: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (active()) setGeneratingKinds([]);
    }
  };

  const view = editor
    ? {
        draft: editor.state,
        levelOptions: editor.levelOptions,
      }
    : {
        draft: undefined,
        levelOptions: undefined,
      };

  return {
    ...view,
    session,
    dispatch,
    readDraftSession,
    save,
    generateSummary,
    generatingKinds,
    get active() {
      return scope.current !== undefined;
    },
  };
}
