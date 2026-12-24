import { Button } from "@base-ui/react/button";
import { useConfirm } from "../overlay-confirm";
import { toastManager } from "../overlay-toast";
import { ImageDialog, Modal, DialogSurface } from "../modal";
import { useModalState } from "../use-modal-state";
import layoutStyles from "@/app/components/conversation-layout.module.scss";
import actionStyles from "../action-button.module.scss";
import styles from "@/app/components/sd/sd.module.scss";
import homeStyles from "@/app/components/home.module.scss";

import { IconButton } from "@/app/components/button";
import ReturnIcon from "@/app/icons/return.svg";
import Locale from "@/app/locales";
import { Path } from "@/app/constant";
import React, { useMemo, useRef } from "react";
import { copyToClipboard, getMessageText, useMobileScreen } from "@/app/utils";
import { useNavigate, useLocation } from "react-router";
import { useAppConfig } from "@/app/store";
import MinIcon from "@/app/icons/min.svg";
import MaxIcon from "@/app/icons/max.svg";
import { getClientConfig } from "@/app/config/client";
import { ActionButton } from "../action-button";
import DeleteIcon from "@/app/icons/clear.svg";
import CopyIcon from "@/app/icons/copy.svg";
import PromptIcon from "@/app/icons/prompt.svg";
import ResetIcon from "@/app/icons/reload.svg";
import { useSdStore } from "@/app/store/sd";
import LoadingIcon from "@/app/icons/three-dots.svg";
import ErrorIcon from "@/app/icons/delete.svg";
import SDIcon from "@/app/icons/sd.svg";

import { removeImage } from "@/app/utils/chat";
import { SideBar } from "./sd-sidebar";
import { WindowContent } from "@/app/components/home";
import { params } from "./sd-panel";
import clsx from "clsx";

function getSdTaskStatus(item: any, showError: (error: React.ReactNode) => void) {
  let s: string;
  let color: React.CSSProperties["color"] | undefined = undefined;
  switch (item.status) {
    case "success":
      s = Locale.Sd.Status.Success;
      color = "green";
      break;
    case "error":
      s = Locale.Sd.Status.Error;
      color = "red";
      break;
    case "wait":
      s = Locale.Sd.Status.Wait;
      color = "yellow";
      break;
    case "running":
      s = Locale.Sd.Status.Running;
      color = "blue";
      break;
    default:
      s = item.status.toUpperCase();
  }
  return (
    <p className={styles["line-1"]} title={item.error} style={{ color: color }}>
      <span>
        {Locale.Sd.Status.Name}: {s}
      </span>
      {item.status === "error" && (
        <Button
          nativeButton={false}
          render={<span />}
          className="clickable"
          onClick={() => {
            showError(<div style={{ color: color, userSelect: "text" }}>{item.error}</div>);
          }}
        >
          - {item.error}
        </Button>
      )}
    </p>
  );
}

export function Sd() {
  const confirm = useConfirm();
  const detail = useModalState<{ title: string; children: React.ReactNode }>();
  const image = useModalState<string>();

  const isMobileScreen = useMobileScreen();
  const navigate = useNavigate();
  const location = useLocation();
  const clientConfig = useMemo(() => getClientConfig(), []);
  const showMaxIcon = !isMobileScreen && !clientConfig?.isApp;
  const config = useAppConfig();
  const scrollRef = useRef<HTMLDivElement>(null);
  const sdStore = useSdStore();
  const sdImages = sdStore.draw;
  const isSd = location.pathname === Path.Sd;

  return (
    <>
      <SideBar className={clsx({ [homeStyles["sidebar-show"]]: isSd })} />
      <WindowContent>
        <div className={layoutStyles.page} key={"1"}>
          <div className="window-header" data-tauri-drag-region>
            {isMobileScreen && (
              <div className="window-actions">
                <div className={"window-action-button"}>
                  <IconButton
                    icon={<ReturnIcon />}
                    title={Locale.Chat.Actions.ChatList}
                    onClick={() => navigate(Path.Sd)}
                  />
                </div>
              </div>
            )}
            <div className={clsx("window-header-title", layoutStyles.title)}>
              <div className={`window-header-main-title`}>Stability AI</div>
              <div className="window-header-sub-title">
                {Locale.Sd.SubTitle(sdImages.length || 0)}
              </div>
            </div>

            <div className="window-actions">
              {showMaxIcon && (
                <div className="window-action-button">
                  <IconButton
                    aria={Locale.Chat.Actions.FullScreen}
                    icon={config.tightBorder ? <MinIcon /> : <MaxIcon />}
                    onClick={() => {
                      config.update((config) => (config.tightBorder = !config.tightBorder));
                    }}
                  />
                </div>
              )}
              {isMobileScreen && <SDIcon width={50} height={50} />}
            </div>
          </div>
          <div className={layoutStyles.body} ref={scrollRef}>
            <div className={styles["sd-img-list"]}>
              {sdImages.length > 0 ? (
                sdImages.map((item: any) => {
                  return (
                    <div
                      key={item.id}
                      style={{ display: "flex" }}
                      className={styles["sd-img-item"]}
                    >
                      {item.status === "success" ? (
                        <>
                          {/* Generated base64 images are not optimizable by next/image. */}
                          <Button
                            nativeButton={false}
                            render={
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={item.img_data} alt={item.id} />
                            }
                            className={styles["img"]}
                            onClick={() => image.show(item.img_data)}
                          />
                        </>
                      ) : item.status === "error" ? (
                        <div className={styles["pre-img"]}>
                          <ErrorIcon />
                        </div>
                      ) : (
                        <div className={styles["pre-img"]}>
                          <LoadingIcon />
                        </div>
                      )}
                      <div style={{ marginLeft: "10px" }} className={styles["sd-img-item-info"]}>
                        <p className={styles["line-1"]}>
                          {Locale.SdPanel.Prompt}:{" "}
                          <Button
                            nativeButton={false}
                            render={<span />}
                            className="clickable"
                            title={item.params.prompt}
                            onClick={() => {
                              detail.show({
                                title: Locale.Sd.Detail,
                                children: (
                                  <div style={{ userSelect: "text" }}>{item.params.prompt}</div>
                                ),
                              });
                            }}
                          >
                            {item.params.prompt}
                          </Button>
                        </p>
                        <p>
                          {Locale.SdPanel.AIModel}: {item.model_name}
                        </p>
                        {getSdTaskStatus(item, (error) =>
                          detail.show({ title: Locale.Sd.Detail, children: error }),
                        )}
                        <p>{item.created_at}</p>
                        <div className={actionStyles.group}>
                          <ActionButton
                            text={Locale.Sd.Actions.Params}
                            icon={<PromptIcon />}
                            onClick={() => {
                              detail.show({
                                title: Locale.Sd.GenerateParams,
                                children: (
                                  <div style={{ userSelect: "text" }}>
                                    {Object.keys(item.params).map((key) => {
                                      let label = key;
                                      let value = item.params[key];
                                      switch (label) {
                                        case "prompt":
                                          label = Locale.SdPanel.Prompt;
                                          break;
                                        case "negative_prompt":
                                          label = Locale.SdPanel.NegativePrompt;
                                          break;
                                        case "aspect_ratio":
                                          label = Locale.SdPanel.AspectRatio;
                                          break;
                                        case "seed":
                                          label = "Seed";
                                          value = value || 0;
                                          break;
                                        case "output_format":
                                          label = Locale.SdPanel.OutFormat;
                                          value = value?.toUpperCase();
                                          break;
                                        case "style":
                                          label = Locale.SdPanel.ImageStyle;
                                          value = params
                                            .find((item) => item.value === "style")
                                            ?.options?.find((item) => item.value === value)?.name;
                                          break;
                                        default:
                                          break;
                                      }

                                      return (
                                        <div key={key} style={{ margin: "10px" }}>
                                          <strong>{label}: </strong>
                                          {value}
                                        </div>
                                      );
                                    })}
                                  </div>
                                ),
                              });
                            }}
                          />
                          <ActionButton
                            text={Locale.Sd.Actions.Copy}
                            icon={<CopyIcon />}
                            onClick={() => copyToClipboard(getMessageText(item.params.prompt))}
                          />
                          <ActionButton
                            text={Locale.Sd.Actions.Retry}
                            icon={<ResetIcon />}
                            onClick={() => {
                              const reqData = {
                                model: item.model,
                                model_name: item.model_name,
                                status: "wait",
                                params: { ...item.params },
                                created_at: new Date().toLocaleString(),
                                img_data: "",
                              };
                              sdStore.sendTask(reqData);
                            }}
                          />
                          <ActionButton
                            text={Locale.Sd.Actions.Delete}
                            icon={<DeleteIcon />}
                            onClick={async () => {
                              if (await confirm(Locale.Sd.Danger.Delete)) {
                                // remove img_data + remove item in list
                                try {
                                  const response = await removeImage(item.img_data);
                                  if (!response.ok)
                                    throw Error(`Image deletion failed: HTTP ${response.status}`);
                                  useSdStore.setState((state) => ({
                                    draw: state.draw.filter((i: any) => i.id !== item.id),
                                  }));
                                  sdStore.getNextId();
                                } catch (error) {
                                  console.error(error);
                                  toastManager.add({
                                    title: error instanceof Error ? error.message : String(error),
                                  });
                                }
                              }
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div>{Locale.Sd.EmptyRecord}</div>
              )}
            </div>
          </div>
        </div>
      </WindowContent>
      <Modal {...detail.modalProps}>{detail.data && <DialogSurface {...detail.data} />}</Modal>
      <Modal {...image.modalProps}>
        {image.data && <ImageDialog src={image.data} defaultMax fit="container" />}
      </Modal>
    </>
  );
}
