import { ImageDialog, Modal } from "../modal";
import { useConfirm } from "../overlay-confirm";
import { toastManager } from "../overlay-toast";
import { useModalState } from "../use-modal-state";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import BrainIcon from "../../icons/brain.svg";
import BranchIcon from "../../icons/branch.svg";
import DeleteIcon from "../../icons/clear.svg";
import CloseIcon from "../../icons/close.svg";
import ConfirmIcon from "../../icons/confirm.svg";
import ContinueIcon from "../../icons/continue.svg";
import CopyIcon from "../../icons/copy.svg";
import LoadingButtonIcon from "../../icons/loading.svg";
import MaxIcon from "../../icons/max.svg";
import MinIcon from "../../icons/min.svg";
import ResetIcon from "../../icons/reload.svg";
import { default as EditIcon, default as RenameIcon } from "../../icons/rename.svg";
import ReturnIcon from "../../icons/return.svg";
import SendWhiteIcon from "../../icons/send-white.svg";
import ExportIcon from "../../icons/share.svg";
import SpeakStopIcon from "../../icons/speak-stop.svg";
import SpeakIcon from "../../icons/speak.svg";
import LoadingIcon from "../../icons/three-dots.svg";

import StopIcon from "../../icons/pause.svg";
import {
  BOT_HELLO,
  type ChatSession,
  DEFAULT_TOPIC,
  SubmitKey,
  useAccessStore,
  useAppConfig,
  useChatStore,
} from "../../store";

import {
  autoGrowTextArea,
  copyToClipboard,
  getMessageImages,
  getMessageText,
  isVisionModel,
  safeLocalStorage,
  useMobileScreen,
} from "../../utils";

import { uploadImage as uploadImageRemote } from "@/app/utils/chat";

import dynamic from "next/dynamic";

import Locale from "../../locales";
import { Prompt, usePromptStore } from "../../store/prompt";

import actionStyles from "../action-button.module.scss";
import { IconButton } from "../button";
import layoutStyles from "../conversation-layout.module.scss";
import styles from "./chat.module.scss";

import { useNavigate } from "react-router";
import { ClientApi } from "../../client/api";
import { ChatCommandPrefix, useChatCommand, useCommand } from "../../command";
import { getClientConfig } from "../../config/client";
import {
  CHAT_PAGE_SIZE,
  DEFAULT_TTS_ENGINE,
  Path,
  ServiceProvider,
  UNFINISHED_INPUT,
} from "../../constant";
import { useChatControllerStore } from "../../store/chat-controller";
import { createTTSPlayer } from "../../utils/audio";
import { prettyObject } from "../../utils/format";
import { MsEdgeTTS, OUTPUT_FORMAT } from "../../utils/ms_edge_tts";
import { Avatar } from "../emoji";
import { ExportMessageModal } from "../exporter";
import { MaskAvatar } from "../mask";
import { ReasoningDisclosure } from "../reasoning";

import clsx from "clsx";
import { isEmpty } from "lodash-es";
import { useShallow } from "zustand/shallow";
import { Conversation } from "../../utils/conversation";
import { ActionButton } from "../action-button";
import { BranchSelectorModal } from "./branch-selector-modal";
import { ChatActions } from "./chat-actions";
import { useSyncGlobalModelConfig } from "./chat-model-hooks";
import { getChatScrollUpdate, useScrollToBottom } from "./chat-scroll";
import { EditMessageModal } from "./edit-message-modal";
import { GlobalMemoryModal } from "./global-memory-modal";
import { NodeViewerModal } from "./node-viewer-modal";
import { SessionConfigModal } from "./session-config-modal";
import { ShortcutKeyModal } from "./shortcut-key-modal";

const localStorage = safeLocalStorage();

const ttsPlayer = createTTSPlayer();

const Markdown = dynamic(async () => (await import("../markdown")).Markdown, {
  loading: () => <LoadingIcon />,
});

const RealtimeChat = dynamic(
  async () => (await import("@/app/components/realtime-chat")).RealtimeChat,
  {
    loading: () => <LoadingIcon />,
  },
);

function PinnedInputHint(props: { visible: boolean; onOpen: () => void }) {
  const context = useChatStore((state) => state.sessions[state.currentSessionId].pinnedInputs);

  return (
    <div className={styles["prompt-toast"]} key="prompt-toast">
      {props.visible && context.length > 0 && (
        <button
          type="button"
          onClick={props.onOpen}
          className={clsx(styles["prompt-toast-inner"], "clickable")}
        >
          <BrainIcon />
          <span className={styles["prompt-toast-content"]}>
            {Locale.Context.Toast(context.length)}
          </span>
        </button>
      )}
    </div>
  );
}

function useSubmitHandler() {
  const config = useAppConfig();
  const submitKey = config.submitKey;
  const isComposing = useRef(false);

  useEffect(() => {
    const onCompositionStart = () => {
      isComposing.current = true;
    };
    const onCompositionEnd = () => {
      isComposing.current = false;
    };

    window.addEventListener("compositionstart", onCompositionStart);
    window.addEventListener("compositionend", onCompositionEnd);

    return () => {
      window.removeEventListener("compositionstart", onCompositionStart);
      window.removeEventListener("compositionend", onCompositionEnd);
    };
  }, []);

  const shouldSubmit = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Fix Chinese input method "Enter" on Safari
    if (e.keyCode == 229) {
      return false;
    }

    if (e.key !== "Enter") {
      return false;
    }

    if (e.key === "Enter" && (e.nativeEvent.isComposing || isComposing.current)) {
      return false;
    }

    return (
      (config.submitKey === SubmitKey.AltEnter && e.altKey) ||
      (config.submitKey === SubmitKey.CtrlEnter && e.ctrlKey) ||
      (config.submitKey === SubmitKey.ShiftEnter && e.shiftKey) ||
      (config.submitKey === SubmitKey.MetaEnter && e.metaKey) ||
      (config.submitKey === SubmitKey.Enter && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey)
    );
  };

  return {
    submitKey,
    shouldSubmit,
  };
}

export type RenderPrompt = Pick<Prompt, "title" | "content">;

export function PromptHints(props: {
  prompts: RenderPrompt[];
  onPromptSelect: (prompt: RenderPrompt) => void;
}) {
  const noPrompts = props.prompts.length === 0;
  const [selectIndex, setSelectIndex] = useState(0);
  const effectiveSelectIndex = Math.min(selectIndex, Math.max(0, props.prompts.length - 1));
  const selectedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A new result set starts keyboard navigation from its first item.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectIndex(0);
  }, [props.prompts]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (noPrompts || e.metaKey || e.altKey || e.ctrlKey) {
        return;
      }

      // arrow up / down to select prompt
      const changeIndex = (delta: number) => {
        e.stopPropagation();
        e.preventDefault();

        const nextIndex = Math.max(
          0,
          Math.min(props.prompts.length - 1, effectiveSelectIndex + delta),
        );

        setSelectIndex(nextIndex);

        selectedRef.current?.scrollIntoView({
          block: "center",
        });
      };

      if (e.key === "ArrowUp") {
        changeIndex(1);
      } else if (e.key === "ArrowDown") {
        changeIndex(-1);
      } else if (e.key === "Enter") {
        const selectedPrompt = props.prompts.at(effectiveSelectIndex);

        if (selectedPrompt) {
          props.onPromptSelect(selectedPrompt);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [effectiveSelectIndex, noPrompts, props]);

  if (noPrompts) {
    return null;
  }

  return (
    <div className={styles["prompt-hints"]}>
      {props.prompts.map((prompt, i) => (
        <div
          ref={i === effectiveSelectIndex ? selectedRef : null}
          className={clsx(styles["prompt-hint"], {
            [styles["prompt-hint-selected"]]: i === effectiveSelectIndex,
          })}
          key={prompt.title + i.toString()}
          onClick={() => props.onPromptSelect(prompt)}
          onMouseEnter={() => setSelectIndex(i)}
        >
          <div className={styles["hint-title"]}>{prompt.title}</div>
          <div className={styles["hint-content"]}>{prompt.content}</div>
        </div>
      ))}
    </div>
  );
}

export function isMessageInStreamingTurn(tree: Conversation.Reader, id: string) {
  const node = tree.node(id);

  if (node.value.streaming) {
    return true;
  }

  if (node.value.role !== "user") {
    return false;
  }

  const response = node.sameLevelSuccessor?.value;

  return response?.role === "assistant" && response.streaming;
}

export function DeleteImageButton(props: { deleteImage: () => void }) {
  return (
    <div className={styles["delete-image"]} onClick={props.deleteImage}>
      <DeleteIcon />
    </div>
  );
}

const unauthorizedHello = { ...BOT_HELLO, content: Locale.Error.Unauthorized };

type RenderMessage = Conversation.ReadonlyMessage & { preview?: boolean };

interface MessageActions {
  onUserStop(id: string): void;
  onDelete(id: string): void;
  onResend(message: Conversation.ReadonlyMessage): void;
  openaiSpeech(text: string): void;
  setUserInput(text: string): void;
  view(id: string): void;
  branch(id: string): void;
  continueFrom(id: string): void;
}

interface MessageRowProps {
  message: RenderMessage;
  mask: ChatSession["mask"];
  config: ReturnType<typeof useAppConfig.getState>;
  actions: MessageActions;
  isContext: boolean;
  isStored: boolean;
  showActions: boolean;
  active: boolean;
  isCursorNode: boolean;
  retryable: boolean;
  defaultShow: boolean;
  speechStatus: boolean;
  scrollRef: ReturnType<typeof useScrollToBottom>["scrollRef"];
  setActionMessageId: React.Dispatch<React.SetStateAction<string | undefined>>;
}

const MessageRow = React.memo(function MessageRow({
  message,
  mask,
  config,
  actions,
  isContext,
  isStored,
  showActions,
  active,
  isCursorNode,
  retryable,
  defaultShow,
  speechStatus,
  scrollRef,
  setActionMessageId,
}: MessageRowProps) {
  const { fontSize, fontFamily } = config;
  const { onUserStop, onDelete, onResend, openaiSpeech, setUserInput } = actions;
  const isMobileScreen = useMobileScreen();
  const isUser = message.role === "user";
  const messageText = getMessageText(message.content);
  const messageImages = getMessageImages(message.content);
  const renderActions = showActions && active;
  const showAvatarLoading = message.role === "assistant" && (message.preview || message.streaming);

  let avatarOverlay: React.ReactNode = null;

  if (showAvatarLoading) {
    avatarOverlay = (
      <div
        className={clsx(styles["chat-message-loading"], "no-dark")}
        role="progressbar"
        aria-label={Locale.Chat.Typing}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle
            cx="12"
            cy="12"
            r="9"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            pathLength="100"
          />
        </svg>
      </div>
    );
  } else if (isStored && !message.streaming) {
    avatarOverlay = (
      <IconButton
        icon={<EditIcon />}
        aria={Locale.Chat.Actions.Edit}
        onClick={() => actions.view(message.id)}
      />
    );
  }

  return (
    <div
      id={`chat-message-${message.id}`}
      className={clsx(
        isUser ? styles["chat-message-user"] : styles["chat-message"],
        active && styles["chat-message-actions-visible"],
      )}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") {
          setActionMessageId(message.id);
        }
      }}
      onFocusCapture={() => setActionMessageId(message.id)}
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") {
          setActionMessageId((current) => (current === message.id ? undefined : current));
        }
      }}
      onPointerDown={(event) => {
        if (event.pointerType === "touch") {
          setActionMessageId(message.id);
        }
      }}
    >
      <div className={styles["chat-message-container"]}>
        <div className={styles["chat-message-header"]}>
          <div className={styles["chat-message-avatar"]}>
            <div className={styles["chat-message-overlay"]}>{avatarOverlay}</div>
            {isUser ? (
              <Avatar avatar={config.avatar} />
            ) : ["system"].includes(message.role) ? (
              <Avatar avatar="2699-fe0f" />
            ) : (
              <MaskAvatar avatar={mask.avatar} model={message.model || mask.modelConfig.model} />
            )}
          </div>
          {!isUser && <div className={styles["chat-model-name"]}>{message.model}</div>}

          {renderActions && (
            <div className={styles["chat-message-actions"]}>
              <div className={actionStyles.group}>
                {message.streaming ? (
                  <ActionButton
                    text={Locale.Chat.Actions.Stop}
                    icon={<StopIcon />}
                    onClick={() => onUserStop(message.id)}
                  />
                ) : (
                  <>
                    <ActionButton
                      text={Locale.Chat.Actions.Retry}
                      icon={<ResetIcon />}
                      onClick={() => onResend(message)}
                      disabled={!retryable}
                    />

                    <ActionButton
                      text={Locale.Chat.Actions.Delete}
                      icon={<DeleteIcon />}
                      onClick={() => onDelete(message.id)}
                    />

                    <ActionButton
                      text={Locale.Chat.Actions.Copy}
                      icon={<CopyIcon />}
                      onClick={() => copyToClipboard(messageText)}
                    />
                    {config.ttsConfig.enable && (
                      <ActionButton
                        text={
                          speechStatus ? Locale.Chat.Actions.StopSpeech : Locale.Chat.Actions.Speech
                        }
                        icon={speechStatus ? <SpeakStopIcon /> : <SpeakIcon />}
                        onClick={() => openaiSpeech(messageText)}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        {message.tools.length > 0 && (
          <div className={styles["chat-message-tools"]}>
            {message.tools.map((tool) => (
              <div key={tool.id} title={tool.errorMsg} className={styles["chat-message-tool"]}>
                {tool.isError === false ? (
                  <ConfirmIcon />
                ) : tool.isError === true ? (
                  <CloseIcon />
                ) : (
                  <LoadingButtonIcon />
                )}
                <span>{tool.function?.name}</span>
              </div>
            ))}
          </div>
        )}
        <div className={styles["chat-message-item"]}>
          {!isUser && (
            <ReasoningDisclosure
              reasoning={message.reasoning}
              streaming={message.streaming}
              reasoningDurationMs={message.reasoningDurationMs}
              content={messageText}
            />
          )}
          <Markdown
            streaming={message.streaming}
            content={messageText}
            loading={
              (message.preview || message.streaming) && message.content.length === 0 && !isUser
            }
            onDoubleClickCapture={() => {
              if (!isMobileScreen) {
                return;
              }

              setUserInput(messageText);
            }}
            fontSize={fontSize}
            fontFamily={fontFamily}
            parentRef={scrollRef}
            defaultShow={defaultShow}
          />
          {messageImages.length == 1 && (
            <>
              {/* External and data URLs cannot use Next image optimization. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className={styles["chat-message-item-image"]} src={messageImages[0]} alt="" />
            </>
          )}
          {messageImages.length > 1 && (
            <div
              className={styles["chat-message-item-images"]}
              style={
                {
                  "--image-count": messageImages.length,
                } as React.CSSProperties
              }
            >
              {messageImages.map((image, index) => {
                return (
                  <React.Fragment key={index}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className={styles["chat-message-item-image-multi"]} src={image} alt="" />
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
        {message?.audioUrl && (
          <div className={styles["chat-message-audio"]}>
            <audio src={message.audioUrl} controls />
          </div>
        )}

        <div className={styles["chat-message-meta"]}>
          {showActions && isStored && (
            <div
              className={clsx(
                styles["chat-message-node-actions"],
                actionStyles.group,
                (isCursorNode || active) && styles["chat-message-node-actions-active"],
              )}
            >
              <ActionButton
                text={Locale.Chat.Graph.Branch}
                icon={<BranchIcon />}
                onClick={() => actions.branch(message.id)}
              />
              <ActionButton
                text={Locale.Chat.Graph.Continue}
                icon={<ContinueIcon />}
                active={isCursorNode}
                onClick={() => {
                  actions.continueFrom(message.id);
                }}
              />
            </div>
          )}
          <div className={styles["chat-message-action-date"]}>
            {isContext
              ? Locale.Chat.IsContext
              : message.createdAt
                ? new Date(message.createdAt).toLocaleString()
                : null}
          </div>
        </div>
      </div>
    </div>
  );
});

interface MessageListHandle {
  scrollToBottom(): void;
  copyLastReply(): void;
}

function MessageList({
  ref,
  scroll,
  inputRef,
  isLoading,
  userInput,
  speechStatus,
  actions,
}: {
  ref: React.Ref<MessageListHandle>;
  scroll: ReturnType<typeof useScrollToBottom>;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  isLoading: boolean;
  userInput: string;
  speechStatus: boolean;
  actions: MessageActions;
}) {
  const isMobileScreen = useMobileScreen();
  const { scrollRef, contentRef, handleScroll, requestBottom, userScrollHandlers } = scroll;
  const session = useChatStore((state) => state.sessions[state.currentSessionId]);
  const config = useAppConfig();
  const accessStore = useAccessStore();
  const [actionMessageId, setActionMessageId] = useState<string>();

  const context: RenderMessage[] = session.mask.hideContext ? [] : session.pinnedInputs.slice();

  const conversation = Conversation(session.conversation);
  const visibleSessionMessages = conversation.projectActive();

  if (context.length === 0 && visibleSessionMessages.at(0)?.content !== BOT_HELLO.content) {
    context.push(accessStore.isAuthorized() ? BOT_HELLO : unauthorizedHello);
  }

  const retryableMessageIds = new Set<string>();

  for (const node of visibleSessionMessages) {
    if (node.role !== "user") {
      continue;
    }

    retryableMessageIds.add(node.id);

    const response = conversation.node(node.id).sameLevelSuccessor?.value;

    if (response?.role === "assistant") {
      retryableMessageIds.add(response.id);
    }
  }

  const previews = React.useMemo(() => {
    const messages: RenderMessage[] = [];

    if (isLoading) {
      messages.push({
        ...Conversation.createMessage({ role: "assistant", content: "……" }),
        preview: true,
      });
    }

    if (userInput && config.sendPreviewBubble) {
      messages.push({
        ...Conversation.createMessage({ role: "user", content: userInput }),
        preview: true,
      });
    }

    return messages;
  }, [isLoading, userInput, config.sendPreviewBubble]);

  const renderMessages = context.concat(visibleSessionMessages, previews);
  const [msgRenderIndex, _setMsgRenderIndex] = useState(
    Math.max(0, renderMessages.length - CHAT_PAGE_SIZE),
  );
  const lastScrollTop = useRef(0);

  function setMsgRenderIndex(newIndex: number) {
    newIndex = Math.min(renderMessages.length - CHAT_PAGE_SIZE, newIndex);
    newIndex = Math.max(0, newIndex);
    _setMsgRenderIndex(newIndex);
  }

  const endRenderIndex = Math.min(msgRenderIndex + 3 * CHAT_PAGE_SIZE, renderMessages.length);
  const messages = renderMessages.slice(msgRenderIndex, endRenderIndex);

  const onChatBodyScroll = (e: HTMLElement) => {
    const previousScrollTop = lastScrollTop.current;
    const { pageDirection } = getChatScrollUpdate({
      scrollTop: e.scrollTop,
      clientHeight: e.clientHeight,
      scrollHeight: e.scrollHeight,
      isMobileScreen,
      previousScrollTop,
    });

    lastScrollTop.current = e.scrollTop;
    handleScroll();

    if (pageDirection !== 0) {
      setMsgRenderIndex(msgRenderIndex + pageDirection * CHAT_PAGE_SIZE);
    }
  };

  React.useImperativeHandle(ref, () => ({
    scrollToBottom() {
      setMsgRenderIndex(renderMessages.length - CHAT_PAGE_SIZE);
      requestBottom("button");
    },

    copyLastReply() {
      const last = messages.findLast((message) => message.role !== "user");

      if (last) {
        copyToClipboard(getMessageText(last.content));
      }
    },
  }));

  return (
    <div
      className={layoutStyles.body}
      ref={scrollRef}
      onScroll={(e) => onChatBodyScroll(e.currentTarget)}
      onWheel={userScrollHandlers.onWheel}
      onTouchMove={userScrollHandlers.onTouchMove}
      onTouchEnd={userScrollHandlers.onTouchEnd}
      onPointerDown={userScrollHandlers.onPointerDown}
      onKeyDown={userScrollHandlers.onKeyDown}
      onKeyUp={userScrollHandlers.onKeyUp}
      onMouseDown={() => inputRef.current?.blur()}
      onTouchStart={() => inputRef.current?.blur()}
    >
      <div ref={contentRef}>
        {messages.map((message, i) => {
          const index = msgRenderIndex + i;
          const isContext = index < context.length;
          const stored = !isContext && !message.preview;

          return (
            <MessageRow
              key={message.id}
              message={message}
              config={config}
              mask={session.mask}
              actions={actions}
              isContext={isContext}
              isStored={stored}
              showActions={
                stored && index > 0 && !isMessageInStreamingTurn(conversation, message.id)
              }
              active={actionMessageId === message.id}
              isCursorNode={stored && message.id === session.conversation.activeCursorId}
              retryable={retryableMessageIds.has(message.id)}
              defaultShow={i >= messages.length - 6}
              speechStatus={speechStatus}
              scrollRef={scrollRef}
              setActionMessageId={setActionMessageId}
            />
          );
        })}
      </div>
    </div>
  );
}

function ChatView() {
  const chatStore = useChatStore(
    useShallow((state) => ({
      updateSession: state.updateSession,
      newSession: state.newSession,
      nextSession: state.nextSession,
      forkSession: state.forkSession,
      deleteSession: state.deleteSession,
      onUserInput: state.onUserInput,
      setLastInput: state.setLastInput,
      deleteMessage: state.deleteMessage,
      retryMessage: state.retryMessage,
      continueFromNode: state.continueFromNode,
    })),
  );

  const session = useChatStore(
    useShallow((state) => {
      const { id, topic, mask } = state.sessions[state.currentSessionId];

      return { id, topic, mask };
    }),
  );
  const messageCount = useChatStore(
    (state) =>
      Conversation(state.sessions[state.currentSessionId].conversation).projectActive().length,
  );
  const listRef = useRef<MessageListHandle>(null);

  const config = useAppConfig();

  const confirm = useConfirm();
  const sessionConfig = useModalState();
  const exporter = useModalState();
  const editor = useModalState();
  const { show: openShortcuts, ...shortcuts } = useModalState();
  const nodeViewer = useModalState<string>();
  const branchSelector = useModalState<string>();
  const memory = useModalState();
  const image = useModalState<{ src: string | Blob }>();

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [userInput, setUserInput] = useState(() => {
    if (typeof localStorage === "undefined") {
      return "";
    }

    const key = UNFINISHED_INPUT(session.id);
    const unfinishedInput = localStorage.getItem(key) ?? "";

    if (unfinishedInput) {
      localStorage.removeItem(key);
    }

    return unfinishedInput;
  });
  const [isLoading, setIsLoading] = useState(false);
  const { submitKey, shouldSubmit } = useSubmitHandler();
  const isMobileScreen = useMobileScreen();

  const scroll = useScrollToBottom(isMobileScreen ? 4 : 10);
  const { isAtBottom, requestBottom } = scroll;

  const navigate = useNavigate();
  const [attachImages, setAttachImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);

  // prompt hints
  const promptStore = usePromptStore();
  const [promptHints, setPromptHints] = useState<RenderPrompt[]>([]);
  const onSearch = useDebouncedCallback(
    (text: string) => {
      const matchedPrompts = promptStore.search(text);

      setPromptHints(matchedPrompts);
    },
    100,
    { leading: true, trailing: true },
  );

  // auto grow input
  const [inputRows, setInputRows] = useState(2);
  const measure = useDebouncedCallback(
    () => {
      const rows = inputRef.current ? autoGrowTextArea(inputRef.current) : 1;
      const inputRows = Math.min(20, Math.max(2 + Number(!isMobileScreen), rows));

      setInputRows(inputRows);
    },
    100,
    {
      leading: true,
      trailing: true,
    },
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(measure, [userInput]);

  // chat commands shortcuts
  const chatCommands = useChatCommand({
    new: () => chatStore.newSession(),
    newm: () => navigate(Path.NewChat),
    prev: () => chatStore.nextSession(-1),
    next: () => chatStore.nextSession(1),
    fork: () => chatStore.forkSession(),
    del: () => {
      chatStore.deleteSession(useChatStore.getState().currentSessionId);
    },
  });

  // only search prompts when user input is short
  const SEARCH_TEXT_LIMIT = 30;
  const onInput = (text: string) => {
    setUserInput(text);

    const n = text.trim().length;

    // clear search results
    if (n === 0) {
      setPromptHints([]);
    } else if (text.match(ChatCommandPrefix)) {
      setPromptHints(chatCommands.search(text));
    } else if (!config.disablePromptHint && n < SEARCH_TEXT_LIMIT) {
      // check if need to trigger auto completion
      if (text.startsWith("/")) {
        let searchText = text.slice(1);

        onSearch(searchText);
      }
    }
  };

  const doSubmit = (userInput: string) => {
    if (userInput.trim() === "" && isEmpty(attachImages)) {
      return;
    }

    const matchCommand = chatCommands.match(userInput);

    if (matchCommand.matched) {
      setUserInput("");
      setPromptHints([]);
      matchCommand.invoke();

      return;
    }

    setIsLoading(true);

    chatStore
      .onUserInput(userInput, attachImages)
      .then(() => setIsLoading(false))
      .catch((error) => {
        setIsLoading(false);
        setUserInput(userInput);

        toastManager.add({
          title: error instanceof Error ? error.message : Locale.Memory.CompactFailed,
        });
      });

    setAttachImages([]);
    chatStore.setLastInput(userInput);
    setUserInput("");
    setPromptHints([]);

    if (!isMobileScreen) {
      inputRef.current?.focus();
    }

    requestBottom("send");
  };

  const onPromptSelect = (prompt: RenderPrompt) => {
    setTimeout(() => {
      setPromptHints([]);

      const matchedChatCommand = chatCommands.match(prompt.content);

      if (matchedChatCommand.matched) {
        // if user is selecting a chat command, just trigger it
        matchedChatCommand.invoke();
        setUserInput("");
      } else {
        // or fill the prompt
        setUserInput(prompt.content);
      }

      inputRef.current?.focus();
    }, 30);
  };

  useSyncGlobalModelConfig(chatStore, session, config.modelConfig);

  // check if should send message
  const onInputKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // if ArrowUp and no userInput, fill with last input
    if (e.key === "ArrowUp" && userInput.length <= 0 && !(e.metaKey || e.altKey || e.ctrlKey)) {
      setUserInput(useChatStore.getState().lastInput ?? "");
      e.preventDefault();

      return;
    }

    if (shouldSubmit(e) && promptHints.length === 0) {
      doSubmit(userInput);
      e.preventDefault();
    }
  };
  const onPinMessage = (message: Conversation.ReadonlyMessage) => {
    chatStore.updateSession(session.id, (session) => {
      session.pinnedInputs.push(
        Conversation.createMessage({ role: message.role, content: message.content.slice() }),
      );
    });

    const toastId = toastManager.add({
      title: Locale.Chat.Actions.SaveToPinnedToastContent,
      actionProps: {
        children: Locale.Chat.Actions.SaveToPinnedToastAction,
        onClick: () => {
          if (useChatStore.getState().currentSessionId === session.id) {
            sessionConfig.show();
          }

          toastManager.close(toastId);
        },
      },
    });
  };

  const accessStore = useAccessStore();
  const [speechStatus, setSpeechStatus] = useState(false);
  const [speechLoading, setSpeechLoading] = useState(false);

  const messageActions = useMemo<MessageActions>(
    () => ({
      onUserStop(messageId) {
        const state = useChatStore.getState();
        useChatControllerStore.getState().cancel(state.currentSessionId, messageId);
      },

      onDelete(msgId) {
        const state = useChatStore.getState();
        state.deleteMessage(state.currentSessionId, msgId);
      },

      onResend(message) {
        const state = useChatStore.getState();

        setIsLoading(true);

        state
          .retryMessage(state.currentSessionId, message.id)
          .then((prepared) => {
            setIsLoading(false);

            if (!prepared) {
              console.error("[Chat] failed to resend", message);
            }
          })
          .catch((error) => {
            setIsLoading(false);

            toastManager.add({
              title: error instanceof Error ? error.message : Locale.Memory.CompactFailed,
            });
          });

        inputRef.current?.focus();
      },

      async openaiSpeech(text) {
        if (speechStatus) {
          ttsPlayer.stop();
          setSpeechStatus(false);
        } else {
          const api = new ClientApi(ServiceProvider.OpenAI);
          const config = useAppConfig.getState();

          setSpeechLoading(true);
          ttsPlayer.init();

          let audioBuffer: ArrayBuffer;
          const { markdownToTxt } = require("markdown-to-txt");
          const textContent = markdownToTxt(text);

          if (config.ttsConfig.engine !== DEFAULT_TTS_ENGINE) {
            const edgeVoiceName = useAccessStore.getState().edgeVoiceName();
            const tts = new MsEdgeTTS();

            await tts.setMetadata(edgeVoiceName, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
            audioBuffer = await tts.toArrayBuffer(textContent);
          } else {
            audioBuffer = await api.llm.speech({
              model: config.ttsConfig.model,
              input: textContent,
              voice: config.ttsConfig.voice,
              speed: config.ttsConfig.speed,
            });
          }

          setSpeechStatus(true);

          ttsPlayer
            .play(audioBuffer, () => {
              setSpeechStatus(false);
            })
            .catch((e) => {
              console.error("[OpenAI Speech]", e);
              toastManager.add({ title: prettyObject(e) });
              setSpeechStatus(false);
            })
            .finally(() => setSpeechLoading(false));
        }
      },

      setUserInput,
      view: nodeViewer.show,
      branch: branchSelector.show,

      continueFrom(id) {
        const state = useChatStore.getState();

        state.continueFromNode(state.currentSessionId, id);
        inputRef.current?.focus();
      },
    }),
    [speechStatus, setUserInput, nodeViewer.show, branchSelector.show],
  );

  const [clientConfig] = useState(getClientConfig);

  const autoFocus = !isMobileScreen; // wont auto focus on mobile screen
  const showMaxIcon = !isMobileScreen && !clientConfig?.isApp;

  useCommand({
    fill: setUserInput,
    submit: (text) => {
      doSubmit(text);
    },
    code: (text) => {
      if (accessStore.disableFastLink) {
        return;
      }

      console.log("[Command] got code from url: ", text);

      confirm(Locale.URLCommand.Code + `code = ${text}`).then((res) => {
        if (res) {
          accessStore.update((access) => (access.accessCode = text));
        }
      });
    },
    settings: (text) => {
      if (accessStore.disableFastLink) {
        return;
      }

      try {
        const payload = JSON.parse(text) as {
          key?: string;
          url?: string;
        };

        console.log("[Command] got settings from url: ", payload);

        if (payload.key || payload.url) {
          confirm(Locale.URLCommand.Settings + `\n${JSON.stringify(payload, null, 4)}`).then(
            (res) => {
              if (!res) return;

              if (payload.key) {
                accessStore.update((access) => (access.openaiApiKey = payload.key!));
              }

              if (payload.url) {
                accessStore.update((access) => (access.openaiUrl = payload.url!));
              }

              accessStore.update((access) => (access.useCustomConfig = true));
            },
          );
        }
      } catch {
        console.error("[Command] failed to get settings from url: ", text);
      }
    },
  });

  // remember unfinished input
  useEffect(() => {
    const key = UNFINISHED_INPUT(session.id);
    const dom = inputRef.current;

    return () => {
      localStorage.setItem(key, dom?.value ?? "");
    };
  }, [session.id]);

  const handlePaste = useCallback(
    async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const currentModel = useChatStore.getState().currentSession().mask.modelConfig.model;

      if (!isVisionModel(currentModel)) {
        return;
      }

      const items = (event.clipboardData || window.clipboardData).items;

      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          event.preventDefault();

          const file = item.getAsFile();

          if (file) {
            const images: string[] = [];
            images.push(...attachImages);
            images.push(
              ...(await new Promise<string[]>((res, rej) => {
                setUploading(true);

                const imagesData: string[] = [];

                uploadImageRemote(file)
                  .then((dataUrl) => {
                    imagesData.push(dataUrl);
                    setUploading(false);
                    res(imagesData);
                  })
                  .catch((e) => {
                    setUploading(false);
                    rej(e);
                  });
              })),
            );

            const imagesLength = images.length;

            if (imagesLength > 3) {
              images.splice(3, imagesLength - 3);
            }

            setAttachImages(images);
          }
        }
      }
    },
    [attachImages],
  );

  async function uploadImage() {
    const images: string[] = [];

    images.push(...attachImages);

    images.push(
      ...(await new Promise<string[]>((res, rej) => {
        const fileInput = document.createElement("input");

        fileInput.type = "file";
        fileInput.accept = "image/png, image/jpeg, image/webp, image/heic, image/heif";
        fileInput.multiple = true;

        fileInput.onchange = (event: any) => {
          setUploading(true);

          const files = event.target.files;
          const imagesData: string[] = [];

          for (let i = 0; i < files.length; i++) {
            const file = event.target.files[i];

            uploadImageRemote(file)
              .then((dataUrl) => {
                imagesData.push(dataUrl);

                if (imagesData.length === 3 || imagesData.length === files.length) {
                  setUploading(false);
                  res(imagesData);
                }
              })
              .catch((e) => {
                setUploading(false);
                rej(e);
              });
          }
        };

        fileInput.click();
      })),
    );

    const imagesLength = images.length;

    if (imagesLength > 3) {
      images.splice(3, imagesLength - 3);
    }

    setAttachImages(images);
  }

  // 快捷键 shortcut keys

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // 打开新聊天 command + shift + o
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();

        setTimeout(() => {
          chatStore.newSession();
          navigate(Path.Chat);
        }, 10);
      }
      // 聚焦聊天输入 shift + esc
      else if (event.shiftKey && event.key.toLowerCase() === "escape") {
        event.preventDefault();
        inputRef.current?.focus();
      }
      // 复制最后一个代码块 command + shift + ;
      else if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === "Semicolon") {
        event.preventDefault();

        const copyCodeButton = document.querySelectorAll<HTMLElement>(".copy-code-button");

        if (copyCodeButton.length > 0) {
          copyCodeButton[copyCodeButton.length - 1].click();
        }
      }
      // 复制最后一个回复 command + shift + c
      else if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "c"
      ) {
        event.preventDefault();
        listRef.current?.copyLastReply();
      }
      // 展示快捷键 command + /
      else if ((event.metaKey || event.ctrlKey) && event.key === "/") {
        event.preventDefault();
        openShortcuts();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [chatStore, navigate, openShortcuts]);

  const [showChatSidePanel, setShowChatSidePanel] = useState(false);

  return (
    <>
      <div className={layoutStyles.page} key={session.id}>
        <div className="window-header" data-tauri-drag-region>
          {isMobileScreen && (
            <div className="window-actions">
              <div className={"window-action-button"}>
                <IconButton
                  icon={<ReturnIcon />}
                  title={Locale.Chat.Actions.ChatList}
                  onClick={() => navigate(Path.Home)}
                />
              </div>
            </div>
          )}

          <div className={clsx("window-header-title", layoutStyles.title)}>
            <button
              type="button"
              className={clsx("window-header-main-title", styles["chat-body-main-title"])}
              onClick={() => editor.show()}
            >
              {!session.topic ? DEFAULT_TOPIC : session.topic}
            </button>
            <div className="window-header-sub-title">{Locale.Chat.SubTitle(messageCount)}</div>
          </div>
          <div className="window-actions">
            {!isMobileScreen && (
              <div className="window-action-button">
                <IconButton
                  icon={<RenameIcon />}
                  title={Locale.Chat.EditMessage.Title}
                  aria={Locale.Chat.EditMessage.Title}
                  onClick={() => editor.show()}
                />
              </div>
            )}
            <div className="window-action-button">
              <IconButton
                icon={<ExportIcon />}
                title={Locale.Chat.Actions.Export}
                onClick={() => exporter.show()}
              />
            </div>
            {showMaxIcon && (
              <div className="window-action-button">
                <IconButton
                  icon={config.tightBorder ? <MinIcon /> : <MaxIcon />}
                  title={Locale.Chat.Actions.FullScreen}
                  aria={Locale.Chat.Actions.FullScreen}
                  onClick={() => {
                    config.update((config) => (config.tightBorder = !config.tightBorder));
                  }}
                />
              </div>
            )}
          </div>

          <PinnedInputHint visible={!isAtBottom} onOpen={() => sessionConfig.show()} />
        </div>
        <div className={styles["chat-main"]}>
          <div className={styles["chat-body-container"]}>
            <MessageList
              ref={listRef}
              scroll={scroll}
              inputRef={inputRef}
              isLoading={isLoading}
              userInput={userInput}
              speechStatus={speechStatus}
              actions={messageActions}
            />

            <div className={styles["chat-input-panel"]}>
              <PromptHints prompts={promptHints} onPromptSelect={onPromptSelect} />

              <ChatActions
                uploadImage={uploadImage}
                setAttachImages={setAttachImages}
                setUploading={setUploading}
                openSessionConfig={() => sessionConfig.show()}
                openMemory={() => memory.show()}
                scrollToBottom={() => listRef.current?.scrollToBottom()}
                hitBottom={isAtBottom}
                uploading={uploading}
                showPromptHints={() => {
                  // Click again to close
                  if (promptHints.length > 0) {
                    setPromptHints([]);

                    return;
                  }

                  inputRef.current?.focus();
                  setUserInput("/");
                  onSearch("");
                }}
                openShortcuts={openShortcuts}
                setUserInput={setUserInput}
                setShowChatSidePanel={setShowChatSidePanel}
              />
              <label
                className={clsx(styles["chat-input-panel-inner"], {
                  [styles["chat-input-panel-inner-attach"]]: attachImages.length !== 0,
                })}
                htmlFor="chat-input"
              >
                <textarea
                  id="chat-input"
                  ref={inputRef}
                  className={styles["chat-input"]}
                  placeholder={Locale.Chat.Input(submitKey)}
                  onInput={(e) => onInput(e.currentTarget.value)}
                  value={userInput}
                  onKeyDown={onInputKeyDown}
                  onPaste={handlePaste}
                  rows={inputRows}
                  autoFocus={autoFocus}
                  style={{
                    fontSize: config.fontSize,
                    fontFamily: config.fontFamily,
                  }}
                />
                {attachImages.length != 0 && (
                  <div className={styles["attach-images"]}>
                    {attachImages.map((image, index) => {
                      return (
                        <div
                          key={index}
                          className={styles["attach-image"]}
                          style={{ backgroundImage: `url("${image}")` }}
                        >
                          <div className={styles["attach-image-mask"]}>
                            <DeleteImageButton
                              deleteImage={() => {
                                setAttachImages(attachImages.filter((_, i) => i !== index));
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <IconButton
                  icon={<SendWhiteIcon />}
                  text={Locale.Chat.Send}
                  className={styles["chat-input-send"]}
                  type="primary"
                  onClick={() => doSubmit(userInput)}
                />
              </label>
            </div>
          </div>
          <div
            className={clsx(styles["chat-side-panel"], {
              [styles["chat-side-panel-show"]]: showChatSidePanel,
            })}
          >
            {showChatSidePanel && (
              <RealtimeChat
                onClose={() => {
                  setShowChatSidePanel(false);
                }}
                onStartVoice={async () => {
                  console.log("start voice");
                }}
              />
            )}
          </div>
        </div>
      </div>

      <Modal {...sessionConfig.modalProps}>
        <SessionConfigModal sessionId={session.id} />
      </Modal>
      <Modal {...exporter.modalProps}>
        <ExportMessageModal
          sessionId={session.id}
          active={exporter.modalProps.open}
          onOpenImage={(src) => image.show({ src })}
        />
      </Modal>
      <Modal {...editor.modalProps}>
        <EditMessageModal sessionId={session.id} active={editor.modalProps.open} />
      </Modal>
      <Modal {...shortcuts.modalProps}>
        <ShortcutKeyModal />
      </Modal>
      <Modal {...nodeViewer.modalProps}>
        {nodeViewer.data && (
          <NodeViewerModal
            sessionId={session.id}
            nodeId={nodeViewer.data}
            active={nodeViewer.modalProps.open}
            onPin={onPinMessage}
          />
        )}
      </Modal>
      <Modal {...branchSelector.modalProps}>
        {branchSelector.data && (
          <BranchSelectorModal
            sessionId={session.id}
            parentId={branchSelector.data}
            branchInputRef={inputRef}
          />
        )}
      </Modal>
      <Modal {...memory.modalProps}>
        <GlobalMemoryModal sessionId={session.id} />
      </Modal>
      <Modal {...image.modalProps}>{image.data && <ImageDialog {...image.data} />}</Modal>
    </>
  );
}

export function Chat() {
  const sessionId = useChatStore((state) => state.currentSessionId);

  return sessionId ? <ChatView key={sessionId} /> : null;
}
