import { useModalState } from "./use-modal-state";
import { Dialog } from "@base-ui/react/dialog";
import { useConfirm } from "./overlay-confirm";
import { toastManager } from "./overlay-toast";

import { Modal, DialogSurface, type ModalProps } from "./modal";
import { PLUGINS_REPO_URL } from "../constant";
import { IconButton } from "./button";
import { ErrorBoundary } from "./error";

import styles from "./resource-list.module.scss";
import pluginStyles from "./plugin.module.scss";

import EditIcon from "../icons/edit.svg";
import AddIcon from "../icons/add.svg";
import CloseIcon from "../icons/close.svg";
import DeleteIcon from "../icons/delete.svg";
import ConfirmIcon from "../icons/confirm.svg";
import ReloadIcon from "../icons/reload.svg";
import GithubIcon from "../icons/github.svg";

import {
  createEmptyPlugin,
  FunctionToolService,
  type Plugin,
  usePluginStore,
} from "../store/plugin";
import { Input, PasswordInput, List, ListItem } from "./ui-lib";
import Locale from "../locales";
import { useNavigate } from "react-router";
import { useState, useEffect, useRef } from "react";
import clsx from "clsx";

export function PluginPage() {
  const editor = useModalState<Plugin>();
  const confirm = useConfirm();

  const navigate = useNavigate();
  const pluginStore = usePluginStore();

  const allPlugins = pluginStore.getAll();
  const [searchText, setSearchText] = useState("");
  const plugins = allPlugins.filter((plugin) =>
    plugin.title.toLowerCase().includes(searchText.toLowerCase()),
  );

  return (
    <ErrorBoundary>
      <div className={styles["page"]}>
        <div className="window-header">
          <div className="window-header-title">
            <div className="window-header-main-title">{Locale.Plugin.Page.Title}</div>
            <div className="window-header-submai-title">
              {Locale.Plugin.Page.SubTitle(plugins.length)}
            </div>
          </div>

          <div className="window-actions">
            <div className="window-action-button">
              <a href={PLUGINS_REPO_URL} target="_blank" rel="noopener noreferrer">
                <IconButton icon={<GithubIcon />} />
              </a>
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
              placeholder={Locale.Plugin.Page.Search}
              autoFocus
              onInput={(e) => setSearchText(e.currentTarget.value)}
            />

            <IconButton
              className={styles["create"]}
              icon={<AddIcon />}
              text={Locale.Plugin.Page.Create}
              onClick={() => editor.show(createEmptyPlugin())}
            />
          </div>

          <div>
            {plugins.length == 0 && (
              <div
                className={pluginStyles["plugin-empty-state"]}
                style={{
                  display: "flex",
                  margin: "60px auto",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {Locale.Plugin.Page.Find}
                <a
                  href={PLUGINS_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ marginLeft: 16 }}
                >
                  <IconButton icon={<GithubIcon />} />
                </a>
              </div>
            )}
            {plugins.map((m) => (
              <div className={styles["item"]} key={m.id}>
                <div className={styles["header"]}>
                  <div className={styles["icon"]}></div>
                  <div className={styles["title"]}>
                    <div className={styles["name"]}>
                      {m.title}@<small>{m.version}</small>
                    </div>
                    <div className={clsx(styles["info"], "one-line")}>
                      {Locale.Plugin.Item.Info(FunctionToolService.add(m)?.length ?? 0)}
                    </div>
                  </div>
                </div>
                <div className={styles["actions"]}>
                  <IconButton
                    icon={<EditIcon />}
                    text={Locale.Plugin.Item.Edit}
                    onClick={() => editor.show(m)}
                  />
                  {!m.builtin && (
                    <IconButton
                      icon={<DeleteIcon />}
                      text={Locale.Plugin.Item.Delete}
                      onClick={async () => {
                        if (await confirm(Locale.Plugin.Item.DeleteConfirm)) {
                          pluginStore.delete(m.id);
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

      {editor.data && (
        <PluginEditor key={editor.data.id} plugin={editor.data} {...editor.modalProps} />
      )}
    </ErrorBoundary>
  );
}

function PluginEditor({ plugin, ...modal }: { plugin: Plugin } & ModalProps) {
  const [draft, setDraft] = useState(() => ({ ...plugin }));
  const importRequest = useRef<AbortController | undefined>(undefined);
  const savePlugin = usePluginStore((store) => store.savePlugin);
  const tools =
    draft.content === plugin.content ? FunctionToolService.get(plugin.id)?.tools : undefined;

  const [loadUrl, setLoadUrl] = useState("");
  const loadFromUrl = async (loadUrl: string) => {
    importRequest.current?.abort();
    const controller = new AbortController();
    importRequest.current = controller;
    const signal = controller.signal;

    try {
      const res = await fetch(loadUrl, { signal }).catch((error) => {
        if (signal.aborted) throw error;
        const url = new URL(loadUrl);
        return fetch(`/api/proxy/${url.pathname}?${url.search}`, {
          signal,
          headers: { "X-Base-URL": url.origin },
        });
      });
      if (!res.ok) throw Error(`Plugin import failed: HTTP ${res.status}`);
      let content = await res.text();

      if (!signal.aborted) {
        try {
          content = JSON.stringify(JSON.parse(content), null, "  ");
        } catch {
          /* YAML content is preserved. */
        }
        setDraft((current) => ({ ...current, content }));
      }
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      toastManager.add({ title: Locale.Plugin.EditModal.Error });
    }
  };

  useEffect(() => () => importRequest.current?.abort(), []);

  const close = () => {
    importRequest.current?.abort();
    modal.onClose();
  };

  return (
    <Modal {...modal} onClose={close}>
      <DialogSurface
        title={Locale.Plugin.EditModal.Title(draft.builtin)}
        actions={[
          <IconButton key="cancel" text={Locale.UI.Cancel} render={<Dialog.Close />} />,
          <IconButton
            icon={<ConfirmIcon />}
            text={Locale.UI.Confirm}
            key="confirm"
            render={
              <Dialog.Close
                onClick={(event) => {
                  try {
                    savePlugin(draft);
                  } catch (error) {
                    event.preventBaseUIHandler();
                    console.error(error);
                    toastManager.add({ title: Locale.Plugin.EditModal.Error });
                  }
                }}
              />
            }
          />,
        ]}
      >
        <List>
          <ListItem title={Locale.Plugin.EditModal.Auth}>
            <select
              value={draft.authType ?? ""}
              onChange={(e) => {
                const authType = e.currentTarget.value;
                setDraft((current) => ({ ...current, authType }));
              }}
            >
              <option value="">{Locale.Plugin.Auth.None}</option>
              <option value="bearer">{Locale.Plugin.Auth.Bearer}</option>
              <option value="basic">{Locale.Plugin.Auth.Basic}</option>
              <option value="custom">{Locale.Plugin.Auth.Custom}</option>
            </select>
          </ListItem>
          {["bearer", "basic", "custom"].includes(draft.authType ?? "") && (
            <ListItem title={Locale.Plugin.Auth.Location}>
              <select
                value={draft.authLocation ?? "header"}
                onChange={(e) => {
                  const authLocation = e.currentTarget.value;
                  setDraft((current) => ({ ...current, authLocation }));
                }}
              >
                <option value="header">{Locale.Plugin.Auth.LocationHeader}</option>
                <option value="query">{Locale.Plugin.Auth.LocationQuery}</option>
                <option value="body">{Locale.Plugin.Auth.LocationBody}</option>
              </select>
            </ListItem>
          )}
          {draft.authType === "custom" && (
            <ListItem title={Locale.Plugin.Auth.CustomHeader}>
              <input
                type="text"
                value={draft.authHeader ?? ""}
                onChange={(e) => {
                  const authHeader = e.currentTarget.value;
                  setDraft((current) => ({ ...current, authHeader }));
                }}
              ></input>
            </ListItem>
          )}
          {["bearer", "basic", "custom"].includes(draft.authType ?? "") && (
            <ListItem title={Locale.Plugin.Auth.Token}>
              <PasswordInput
                aria-label={Locale.Plugin.Auth.Token}
                value={draft.authToken ?? ""}
                onChange={(e) => {
                  const authToken = e.currentTarget.value;
                  setDraft((current) => ({ ...current, authToken }));
                }}
              ></PasswordInput>
            </ListItem>
          )}
        </List>
        <List>
          <ListItem title={Locale.Plugin.EditModal.Content}>
            <div className={pluginStyles["plugin-schema"]}>
              <input
                type="text"
                style={{ minWidth: 200 }}
                aria-label={Locale.Plugin.EditModal.Load}
                value={loadUrl}
                onChange={(e) => setLoadUrl(e.currentTarget.value)}
              ></input>
              <IconButton
                icon={<ReloadIcon />}
                text={Locale.Plugin.EditModal.Load}
                disabled={!loadUrl.trim()}
                onClick={() => loadFromUrl(loadUrl)}
              />
            </div>
          </ListItem>
          <ListItem vertical>
            <Input
              aria-label={Locale.Plugin.EditModal.Content}
              className={pluginStyles["plugin-content"]}
              rows={10}
              spellCheck={false}
              value={draft.content}
              onChange={(event) => {
                importRequest.current?.abort();
                const content = event.currentTarget.value;
                setDraft((current) => ({ ...current, content }));
              }}
            />
          </ListItem>
          {tools?.map((tool, index) => (
            <ListItem
              key={index}
              title={tool?.function?.name}
              subTitle={tool?.function?.description}
            />
          ))}
        </List>
      </DialogSurface>
    </Modal>
  );
}
