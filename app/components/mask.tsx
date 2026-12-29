import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { PopoverContent } from "./popover";
import avatarStyles from "./avatar-picker.module.scss";
import { useModalState } from "./use-modal-state";
import { useConfirm } from "./overlay-confirm";

import { Modal, DialogSurface } from "./modal";
import { DragDropContext, Draggable, Droppable, type OnDragEndResponder } from "@hello-pangea/dnd";
import clsx from "clsx";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { Conversation } from "@/app/utils/conversation";

import { MultimodalContent } from "../client/api";
import { FileName, Path } from "../constant";
import AddIcon from "../icons/add.svg";
import CloseIcon from "../icons/close.svg";
import CopyIcon from "../icons/copy.svg";
import DeleteIcon from "../icons/delete.svg";
import DownloadIcon from "../icons/download.svg";
import DragIcon from "../icons/drag.svg";
import EditIcon from "../icons/edit.svg";
import EyeIcon from "../icons/eye.svg";
import UploadIcon from "../icons/upload.svg";
import Locale, { AllLangs, ALL_LANG_OPTIONS, Lang } from "../locales";
import { BUILTIN_MASK_STORE } from "../masks";
import { ModelConfig, ModelType, useAppConfig, useChatStore } from "../store";
import { DEFAULT_MASK_AVATAR, Mask, useMaskStore } from "../store/mask";
import { Updater } from "../typing";
import {
  copyToClipboard,
  downloadAs,
  getMessageImages,
  getMessageText,
  readFromFile,
} from "../utils";
import { IconButton } from "./button";
import contextStyles from "./context-prompt.module.scss";
import { Avatar, AvatarPicker } from "./emoji";
import { ErrorBoundary } from "./error";
import styles from "./resource-list.module.scss";
import maskStyles from "./mask.module.scss";
import { ModelConfigList } from "./model-config";
import { Input, List, ListItem, Select } from "./ui-lib";

// drag and drop helper function
function reorder<T>(list: T[], startIndex: number, endIndex: number): T[] {
  const result = [...list];
  const [removed] = result.splice(startIndex, 1);

  result.splice(endIndex, 0, removed);

  return result;
}

export function MaskAvatar(props: { avatar: string; model?: ModelType }) {
  return props.avatar !== DEFAULT_MASK_AVATAR ? (
    <Avatar avatar={props.avatar} />
  ) : (
    <Avatar model={props.model} />
  );
}

export function MaskConfig(props: {
  mask: Mask;
  updateMask: Updater<Mask>;
  contextEditor: ReactNode;
  contextTitle: string;
  readonly?: boolean;
  shouldSyncFromGlobal?: boolean;
}) {
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const confirm = useConfirm();

  const updateConfig = (updater: (config: ModelConfig) => void) => {
    if (props.readonly) {
      return;
    }

    const config = { ...props.mask.modelConfig };

    updater(config);

    props.updateMask((mask) => {
      mask.modelConfig = config;
      // if user changed current session mask, it will disable auto sync
      mask.syncGlobalConfig = false;
    });
  };

  const copyMaskLink = () => {
    const maskLink = `${location.protocol}//${location.host}/#${Path.NewChat}?mask=${props.mask.id}`;

    copyToClipboard(maskLink);
  };

  const globalConfig = useAppConfig();

  return (
    <>
      <section aria-labelledby="preset-context-title">
        <h3 id="preset-context-title" className={contextStyles["section-title"]}>
          {props.contextTitle}
        </h3>
        {props.contextEditor}
      </section>

      <List>
        <ListItem title={Locale.Mask.Config.Avatar}>
          <Popover.Root open={showAvatarPicker} onOpenChange={setShowAvatarPicker}>
            <Popover.Trigger
              className={avatarStyles.trigger}
              aria-label={Locale.Mask.Config.Avatar}
            >
              <MaskAvatar avatar={props.mask.avatar} model={props.mask.modelConfig.model} />
            </Popover.Trigger>
            <PopoverContent className={avatarStyles.picker}>
              <AvatarPicker
                onEmojiClick={(emoji) => {
                  props.updateMask((mask) => (mask.avatar = emoji));
                  setShowAvatarPicker(false);
                }}
              />
            </PopoverContent>
          </Popover.Root>
        </ListItem>
        <ListItem title={Locale.Mask.Config.Name}>
          <input
            aria-label={Locale.Mask.Config.Name}
            type="text"
            value={props.mask.name}
            onInput={(e) =>
              props.updateMask((mask) => {
                mask.name = e.currentTarget.value;
              })
            }
          ></input>
        </ListItem>
        <ListItem
          title={Locale.Mask.Config.HideContext.Title}
          subTitle={Locale.Mask.Config.HideContext.SubTitle}
        >
          <input
            aria-label={Locale.Mask.Config.HideContext.Title}
            type="checkbox"
            checked={props.mask.hideContext}
            onChange={(e) => {
              props.updateMask((mask) => {
                mask.hideContext = e.currentTarget.checked;
              });
            }}
          ></input>
        </ListItem>

        {globalConfig.enableArtifacts && (
          <ListItem
            title={Locale.Mask.Config.Artifacts.Title}
            subTitle={Locale.Mask.Config.Artifacts.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.Artifacts.Title}
              type="checkbox"
              checked={props.mask.enableArtifacts !== false}
              onChange={(e) => {
                props.updateMask((mask) => {
                  mask.enableArtifacts = e.currentTarget.checked;
                });
              }}
            ></input>
          </ListItem>
        )}
        {globalConfig.enableCodeFold && (
          <ListItem
            title={Locale.Mask.Config.CodeFold.Title}
            subTitle={Locale.Mask.Config.CodeFold.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.CodeFold.Title}
              type="checkbox"
              checked={props.mask.enableCodeFold !== false}
              onChange={(e) => {
                props.updateMask((mask) => {
                  mask.enableCodeFold = e.currentTarget.checked;
                });
              }}
            ></input>
          </ListItem>
        )}

        {!props.shouldSyncFromGlobal ? (
          <ListItem
            title={Locale.Mask.Config.Share.Title}
            subTitle={Locale.Mask.Config.Share.SubTitle}
          >
            <IconButton
              aria={Locale.Mask.Config.Share.Title}
              icon={<CopyIcon />}
              text={Locale.Mask.Config.Share.Action}
              onClick={copyMaskLink}
            />
          </ListItem>
        ) : null}

        {props.shouldSyncFromGlobal ? (
          <ListItem
            title={Locale.Mask.Config.Sync.Title}
            subTitle={Locale.Mask.Config.Sync.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.Sync.Title}
              type="checkbox"
              checked={props.mask.syncGlobalConfig}
              onChange={async (e) => {
                const checked = e.currentTarget.checked;

                if (checked && (await confirm(Locale.Mask.Config.Sync.Confirm))) {
                  props.updateMask((mask) => {
                    mask.syncGlobalConfig = checked;
                    mask.modelConfig = { ...globalConfig.modelConfig };
                  });
                } else if (!checked) {
                  props.updateMask((mask) => {
                    mask.syncGlobalConfig = checked;
                  });
                }
              }}
            ></input>
          </ListItem>
        ) : null}
      </List>

      <List>
        <ModelConfigList modelConfig={{ ...props.mask.modelConfig }} updateConfig={updateConfig} />
      </List>
    </>
  );
}

function ContextPromptItem<
  T extends Conversation.MessageInput & { id: string; updatedAt?: number },
>(props: { index: number; prompt: T; update: (prompt: T) => void; remove: () => void }) {
  const [focusingInput, setFocusingInput] = useState(false);

  return (
    <div className={contextStyles["context-prompt-row"]}>
      {!focusingInput && (
        <>
          <div className={contextStyles["context-drag"]}>
            <DragIcon />
          </div>
          <Select
            value={props.prompt.role}
            className={contextStyles["context-role"]}
            onChange={(e) =>
              props.update({
                ...props.prompt,
                role: e.target.value as Conversation.Role,
              })
            }
          >
            {Conversation.roles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        </>
      )}
      <Input
        value={getMessageText(props.prompt.content)}
        type="text"
        className={contextStyles["context-content"]}
        rows={focusingInput ? 5 : 1}
        onFocus={() => setFocusingInput(true)}
        onBlur={() => {
          setFocusingInput(false);
          // If the selection is not removed when the user loses focus, some
          // extensions like "Translate" will always display a floating bar
          window?.getSelection()?.removeAllRanges();
        }}
        onInput={(e) =>
          props.update({
            ...props.prompt,
            content: e.currentTarget.value,
          })
        }
      />
      {!focusingInput && (
        <IconButton
          icon={<DeleteIcon />}
          className={contextStyles["context-delete-button"]}
          onClick={() => props.remove()}
        />
      )}
    </div>
  );
}

export function ContextPrompts<
  T extends Conversation.MessageInput & { id: string; updatedAt?: number },
>(props: {
  context: T[];
  updateContext: (updater: (context: T[]) => void) => void;
  createPrompt: (input: Conversation.MessageInput) => T;
}) {
  const context = props.context;

  const addContextPrompt = (prompt: T, i: number) => {
    props.updateContext((context) => context.splice(i, 0, prompt));
  };

  const removeContextPrompt = (i: number) => {
    props.updateContext((context) => context.splice(i, 1));
  };

  const updateContextPrompt = (i: number, prompt: T) => {
    props.updateContext((context) => {
      const previous = context[i];
      const images = getMessageImages(previous.content);

      context[i] = { ...prompt, updatedAt: Date.now() };

      if (images.length > 0) {
        const text = getMessageText(context[i].content);
        const newContext: MultimodalContent[] = [{ type: "text", text }];

        for (const img of images) {
          newContext.push({ type: "image_url", image_url: { url: img } });
        }

        context[i].content = newContext;
      }
    });
  };

  const onDragEnd: OnDragEndResponder = (result) => {
    if (!result.destination) {
      return;
    }

    const newContext = reorder(context, result.source.index, result.destination.index);

    props.updateContext((context) => {
      context.splice(0, context.length, ...newContext);
    });
  };

  return (
    <div className={contextStyles["context-prompt"]} style={{ marginBottom: 20 }}>
      <DragDropContext onDragEnd={onDragEnd}>
        <Droppable droppableId="context-prompt-list">
          {(provided) => (
            <div ref={provided.innerRef} {...provided.droppableProps}>
              {context.map((c, i) => (
                <Draggable draggableId={c.id || i.toString()} index={i} key={c.id}>
                  {(provided) => (
                    <div
                      ref={provided.innerRef}
                      {...provided.draggableProps}
                      {...provided.dragHandleProps}
                    >
                      <ContextPromptItem
                        index={i}
                        prompt={c}
                        update={(prompt) => updateContextPrompt(i, prompt)}
                        remove={() => removeContextPrompt(i)}
                      />
                      <div
                        className={contextStyles["context-prompt-insert"]}
                        onClick={() => {
                          addContextPrompt(
                            props.createPrompt({
                              role: "user",
                              content: "",
                            }),
                            i + 1,
                          );
                        }}
                      >
                        <AddIcon />
                      </div>
                    </div>
                  )}
                </Draggable>
              ))}
              {provided.placeholder}
            </div>
          )}
        </Droppable>
      </DragDropContext>

      {props.context.length === 0 && (
        <div className={contextStyles["context-prompt-row"]}>
          <IconButton
            icon={<AddIcon />}
            text={Locale.Context.Add}
            className={contextStyles["context-prompt-button"]}
            onClick={() =>
              addContextPrompt(
                props.createPrompt({
                  role: "user",
                  content: "",
                }),
                props.context.length,
              )
            }
          />
        </div>
      )}
    </div>
  );
}

export function MaskPage() {
  const editor = useModalState<{ id: string }>();
  const confirm = useConfirm();

  const navigate = useNavigate();

  const maskStore = useMaskStore();
  const chatStore = useChatStore();

  const filterLang = maskStore.language;

  const allMasks = maskStore.getAll().filter((m) => !filterLang || m.lang === filterLang);

  const [searchText, setSearchText] = useState("");
  const masks = allMasks.filter((mask) =>
    mask.name.toLowerCase().includes(searchText.toLowerCase()),
  );

  const downloadAll = () => {
    downloadAs(JSON.stringify(masks.filter((v) => !v.builtin)), FileName.Masks);
  };

  const importFromFile = () => {
    readFromFile().then((content) => {
      try {
        const importMasks = JSON.parse(content);

        if (Array.isArray(importMasks)) {
          for (const mask of importMasks) {
            if (mask.name) {
              maskStore.create(mask);
            }
          }

          return;
        }

        //if the content is a single mask.
        if (importMasks.name) {
          maskStore.create(importMasks);
        }
      } catch {}
    });
  };

  return (
    <ErrorBoundary>
      <div className={styles["page"]}>
        <div className="window-header">
          <div className="window-header-title">
            <div className="window-header-main-title">{Locale.Mask.Page.Title}</div>
            <div className="window-header-submai-title">
              {Locale.Mask.Page.SubTitle(allMasks.length)}
            </div>
          </div>

          <div className="window-actions">
            <div className="window-action-button">
              <IconButton icon={<DownloadIcon />} onClick={downloadAll} text={Locale.UI.Export} />
            </div>
            <div className="window-action-button">
              <IconButton
                icon={<UploadIcon />}
                text={Locale.UI.Import}
                onClick={() => importFromFile()}
              />
            </div>
            <div className="window-action-button">
              <IconButton icon={<CloseIcon />} onClick={() => navigate(-1)} />
            </div>
          </div>
        </div>

        <div className={styles["body"]}>
          <div className={styles["filter"]}>
            <input
              type="text"
              className={styles["search-bar"]}
              placeholder={Locale.Mask.Page.Search}
              autoFocus
              onInput={(e) => setSearchText(e.currentTarget.value)}
            />
            <Select
              className={maskStyles.language}
              value={filterLang ?? Locale.Settings.Lang.All}
              onChange={(e) => {
                const value = e.currentTarget.value;

                if (value === Locale.Settings.Lang.All) {
                  maskStore.setLanguage(undefined);
                } else {
                  maskStore.setLanguage(value as Lang);
                }
              }}
            >
              <option key="all" value={Locale.Settings.Lang.All}>
                {Locale.Settings.Lang.All}
              </option>
              {AllLangs.map((lang) => (
                <option value={lang} key={lang}>
                  {ALL_LANG_OPTIONS[lang]}
                </option>
              ))}
            </Select>

            <IconButton
              className={styles["create"]}
              icon={<AddIcon />}
              text={Locale.Mask.Page.Create}
              onClick={() => {
                const createdMask = maskStore.create();

                editor.show({ id: createdMask.id });
              }}
            />
          </div>

          <div>
            {masks.map((m) => (
              <div className={styles["item"]} key={m.id}>
                <div className={styles["header"]}>
                  <div className={styles["icon"]}>
                    <MaskAvatar avatar={m.avatar} model={m.modelConfig.model} />
                  </div>
                  <div className={styles["title"]}>
                    <div className={styles["name"]}>{m.name}</div>
                    <div className={clsx(styles["info"], "one-line")}>
                      {`${Locale.Mask.Item.Info(m.context.length)} / ${
                        ALL_LANG_OPTIONS[m.lang]
                      } / ${m.modelConfig.model}`}
                    </div>
                  </div>
                </div>
                <div className={styles["actions"]}>
                  <IconButton
                    icon={<AddIcon />}
                    text={Locale.Mask.Item.Chat}
                    onClick={() => {
                      chatStore.newSession(m);
                      navigate(Path.Chat);
                    }}
                  />
                  <IconButton
                    icon={m.builtin ? <EyeIcon /> : <EditIcon />}
                    text={m.builtin ? Locale.Mask.Item.View : Locale.Mask.Item.Edit}
                    onClick={() => editor.show({ id: m.id })}
                  />
                  {!m.builtin && (
                    <IconButton
                      icon={<DeleteIcon />}
                      text={Locale.Mask.Item.Delete}
                      onClick={async () => {
                        if (await confirm(Locale.Mask.Item.DeleteConfirm)) {
                          maskStore.delete(m.id);
                        }
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <Modal {...editor.modalProps}>{editor.data && <MaskEditor {...editor.data} />}</Modal>
    </ErrorBoundary>
  );
}

function MaskEditor({ id }: { id: string }) {
  const maskStore = useMaskStore();
  const navigate = useNavigate();
  const editingMaskId = id;
  const editingMask = maskStore.get(id) ?? BUILTIN_MASK_STORE.get(id);

  return (
    <DialogSurface
      title={Locale.Mask.EditModal.Title(editingMask?.builtin)}
      actions={[
        <IconButton
          icon={<DownloadIcon />}
          text={Locale.Mask.EditModal.Download}
          key="export"
          onClick={() => downloadAs(JSON.stringify(editingMask), `${editingMask.name}.json`)}
        />,
        <IconButton
          key="copy"
          render={<Dialog.Close />}
          icon={<CopyIcon />}
          text={Locale.Mask.EditModal.Clone}
          onClick={() => {
            navigate(Path.Masks);
            maskStore.create(editingMask);
          }}
        />,
      ]}
    >
      <MaskConfig
        mask={editingMask}
        contextTitle={Locale.Context.PresetTitle}
        updateMask={(updater) => maskStore.updateMask(editingMaskId!, updater)}
        contextEditor={
          <ContextPrompts
            context={editingMask.context}
            createPrompt={Conversation.createSerializedMessage}
            updateContext={(updater) =>
              maskStore.updateMask(editingMaskId!, (mask) => {
                const context = mask.context.slice();

                updater(context);
                mask.context = context;
              })
            }
          />
        }
        readonly={editingMask.builtin}
      />
    </DialogSurface>
  );
}
