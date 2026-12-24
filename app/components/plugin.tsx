import OpenAPIClientAxios from "openapi-client-axios";
import * as yaml from "js-yaml";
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

import { usePluginStore, FunctionToolService } from "../store/plugin";
import { PasswordInput, List, ListItem } from "./ui-lib";
import Locale from "../locales";
import { useNavigate } from "react-router";
import { useState, useEffect, useRef } from "react";
import clsx from "clsx";

export function PluginPage() {
  const editor = useModalState<{ id: string }>();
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
              onClick={() => {
                const createdPlugin = pluginStore.create();
                editor.show({ id: createdPlugin.id! });
              }}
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
                    onClick={() => editor.show({ id: m.id })}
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

      <PluginEditor id={editor.data?.id} {...editor.modalProps} />
    </ErrorBoundary>
  );
}

function PluginEditor({ id, ...modal }: { id?: string } & ModalProps) {
  const importRequest = useRef<AbortController | undefined>(undefined);
  const contentRef = useRef<HTMLElement>(null);
  const pluginStore = usePluginStore();
  const editingPluginId = id;
  const editingPlugin = pluginStore.get(editingPluginId);
  const editingPluginTool = FunctionToolService.get(editingPlugin?.id);

  const applyContent = (content: string) => {
    if (content === usePluginStore.getState().get(id).content) return true;
    try {
      const api = new OpenAPIClientAxios({
        definition: yaml.load(content) as any,
      });
      api.initSync();
      pluginStore.updatePlugin(editingPlugin.id, (plugin) => {
        plugin.content = content;
        const tool = FunctionToolService.add(plugin, true);
        plugin.title = tool.api.definition.info.title;
        plugin.version = tool.api.definition.info.version;
      });
      return true;
    } catch (e) {
      console.error(e);
      toastManager.add({ title: Locale.Plugin.EditModal.Error });
      return false;
    }
  };

  const [loadUrl, setLoadUrl] = useState<string>("");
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
        applyContent(content);
      }
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      toastManager.add({ title: Locale.Plugin.EditModal.Error });
    }
  };

  useEffect(() => () => importRequest.current?.abort(), [modal.open, id]);

  const close = () => {
    importRequest.current?.abort();
    if (!applyContent(contentRef.current!.innerText)) {
      return false;
    }
    modal.onClose();
  };

  return (
    <Modal {...modal} onClose={close}>
      {editingPlugin && (
        <DialogSurface
          title={Locale.Plugin.EditModal.Title(editingPlugin?.builtin)}
          actions={[
            <IconButton
              icon={<ConfirmIcon />}
              text={Locale.UI.Confirm}
              key="export"
              render={<Dialog.Close />}
            />,
          ]}
        >
          <List>
            <ListItem title={Locale.Plugin.EditModal.Auth}>
              <select
                value={editingPlugin?.authType}
                onChange={(e) => {
                  pluginStore.updatePlugin(editingPlugin.id, (plugin) => {
                    plugin.authType = e.target.value;
                  });
                }}
              >
                <option value="">{Locale.Plugin.Auth.None}</option>
                <option value="bearer">{Locale.Plugin.Auth.Bearer}</option>
                <option value="basic">{Locale.Plugin.Auth.Basic}</option>
                <option value="custom">{Locale.Plugin.Auth.Custom}</option>
              </select>
            </ListItem>
            {["bearer", "basic", "custom"].includes(editingPlugin.authType as string) && (
              <ListItem title={Locale.Plugin.Auth.Location}>
                <select
                  value={editingPlugin?.authLocation}
                  onChange={(e) => {
                    pluginStore.updatePlugin(editingPlugin.id, (plugin) => {
                      plugin.authLocation = e.target.value;
                    });
                  }}
                >
                  <option value="header">{Locale.Plugin.Auth.LocationHeader}</option>
                  <option value="query">{Locale.Plugin.Auth.LocationQuery}</option>
                  <option value="body">{Locale.Plugin.Auth.LocationBody}</option>
                </select>
              </ListItem>
            )}
            {editingPlugin.authType == "custom" && (
              <ListItem title={Locale.Plugin.Auth.CustomHeader}>
                <input
                  type="text"
                  value={editingPlugin?.authHeader}
                  onChange={(e) => {
                    pluginStore.updatePlugin(editingPlugin.id, (plugin) => {
                      plugin.authHeader = e.target.value;
                    });
                  }}
                ></input>
              </ListItem>
            )}
            {["bearer", "basic", "custom"].includes(editingPlugin.authType as string) && (
              <ListItem title={Locale.Plugin.Auth.Token}>
                <PasswordInput
                  type="text"
                  value={editingPlugin?.authToken}
                  onChange={(e) => {
                    pluginStore.updatePlugin(editingPlugin.id, (plugin) => {
                      plugin.authToken = e.currentTarget.value;
                    });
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
                  onInput={(e) => setLoadUrl(e.currentTarget.value)}
                ></input>
                <IconButton
                  icon={<ReloadIcon />}
                  text={Locale.Plugin.EditModal.Load}
                  onClick={() => loadFromUrl(loadUrl)}
                />
              </div>
            </ListItem>
            <ListItem
              subTitle={
                <div className={clsx("markdown-body", pluginStyles["plugin-content"])} dir="auto">
                  <pre>
                    <code
                      ref={contentRef}
                      contentEditable={true}
                      dangerouslySetInnerHTML={{
                        __html: editingPlugin.content,
                      }}
                      onInput={() => importRequest.current?.abort()}
                      onBlur={(e) => applyContent(e.currentTarget.innerText)}
                    ></code>
                  </pre>
                </div>
              }
            ></ListItem>
            {editingPluginTool?.tools.map((tool, index) => (
              <ListItem
                key={index}
                title={tool?.function?.name}
                subTitle={tool?.function?.description}
              />
            ))}
          </List>
        </DialogSurface>
      )}
    </Modal>
  );
}
