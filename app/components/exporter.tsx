import { toastManager } from "./overlay-toast";
import { DialogSurface } from "./modal";
/* eslint-disable @next/next/no-img-element */
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import clsx from "clsx";
import { toBlob, toPng } from "html-to-image";
import dynamic from "next/dynamic";
import NextImage from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";

import { Conversation } from "@/app/utils/conversation";

import { getClientConfig } from "../config/client";
import ChatGptIcon from "../icons/chatgpt.png";
import CopyIcon from "../icons/copy.svg";
import DownloadIcon from "../icons/download.svg";
import LoadingIcon from "../icons/three-dots.svg";
import Locale from "../locales";
import { useAppConfig, useChatStore } from "../store";
import {
  copyToClipboard,
  downloadAs,
  getMessageImages,
  getMessageText,
  useMobileScreen,
} from "../utils";
import { formatReasoningForExport } from "../utils/thinking";
import { IconButton } from "./button";
import { Avatar } from "./emoji";
import { MaskAvatar } from "./mask";
import { MessageSelector, useMessageSelector } from "./message-selector";
import styles from "./exporter.module.scss";
import { List, ListItem, Select } from "./ui-lib";

const Markdown = dynamic(async () => (await import("./markdown")).Markdown, {
  loading: () => <LoadingIcon />,
});

export function getExportMessageContent(
  message: Conversation.ReadonlyMessage,
  includeReasoning: boolean,
) {
  const content = getMessageText(message.content);

  if (!includeReasoning || message.role !== "assistant" || !message.reasoning) {
    return content;
  }

  return formatReasoningForExport(content, message.reasoning, Locale.Chat.Reasoning);
}

interface ExporterProps {
  sessionId: string;
  active: boolean;
  onOpenImage: (src: string | Blob) => void;
}

export function ExportMessageModal(props: ExporterProps) {
  return (
    <DialogSurface
      title={Locale.Export.Title}
      footer={
        <div
          style={{
            width: "100%",
            textAlign: "center",
            fontSize: 14,
            opacity: 0.5,
          }}
        >
          {Locale.Exporter.Description.Title}
        </div>
      }
    >
      <div style={{ minHeight: "40vh" }}>
        <MessageExporter {...props} />
      </div>
    </DialogSurface>
  );
}

function useSteps(
  steps: Array<{
    name: string;
    value: string;
  }>,
) {
  const stepCount = steps.length;
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const nextStep = () => setCurrentStepIndex((currentStepIndex + 1) % stepCount);
  const prevStep = () => setCurrentStepIndex((currentStepIndex - 1 + stepCount) % stepCount);

  return {
    currentStepIndex,
    setCurrentStepIndex,
    nextStep,
    prevStep,
    currentStep: steps[currentStepIndex],
  };
}

function Steps(props: {
  steps: Array<{
    name: string;
    value: string;
  }>;
  onStepChange: (index: number) => void;
  index: number;
}) {
  const steps = props.steps;
  const stepCount = steps.length;

  return (
    <div className={styles["steps"]}>
      <div className={styles["steps-progress"]}>
        <div
          className={styles["steps-progress-inner"]}
          style={{
            width: `${((props.index + 1) / stepCount) * 100}%`,
          }}
        ></div>
      </div>
      <div className={styles["steps-inner"]}>
        {steps.map((step, i) => {
          return (
            <div
              key={i}
              className={clsx("clickable", styles["step"], {
                [styles["step-finished"]]: i <= props.index,
                [styles["step-current"]]: i === props.index,
              })}
              onClick={() => {
                props.onStepChange(i);
              }}
              role="button"
            >
              <span className={styles["step-index"]}>{i + 1}</span>
              <span className={styles["step-name"]}>{step.name}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MessageExporter(props: ExporterProps) {
  const steps = [
    {
      name: Locale.Export.Steps.Select,
      value: "select",
    },
    {
      name: Locale.Export.Steps.Preview,
      value: "preview",
    },
  ];
  const { currentStep, setCurrentStepIndex, currentStepIndex } = useSteps(steps);
  const formats = ["text", "image", "json"] as const;

  type ExportFormat = (typeof formats)[number];

  const [exportConfig, setExportConfig] = useState({
    format: "image" as ExportFormat,
    includeContext: true,
    includeReasoning: false,
  });

  function updateExportConfig(updater: (config: typeof exportConfig) => void) {
    const config = { ...exportConfig };

    updater(config);
    setExportConfig(config);
  }

  const session = useChatStore((state) => state.sessions[props.sessionId]);
  const { selection, updateSelection } = useMessageSelector();
  const selectedMessages = useMemo(() => {
    const ret: Conversation.ReadonlyMessage[] = [];

    if (exportConfig.includeContext) {
      ret.push(...session.pinnedInputs);
    }

    ret.push(
      ...Conversation(session.conversation)
        .projectActive()
        .filter((m) => selection.has(m.id)),
    );

    return ret;
  }, [exportConfig.includeContext, session.conversation, session.pinnedInputs, selection]);

  function renderPreview() {
    const previewProps = {
      messages: selectedMessages,
      topic: session.topic,
      includeReasoning: exportConfig.includeReasoning,
    };

    switch (exportConfig.format) {
      case "text":
        return <MarkdownPreviewer {...previewProps} />;
      case "json":
        return <JsonPreviewer {...previewProps} />;
      case "image":
        return <ImagePreviewer {...previewProps} {...props} />;
    }
  }

  return (
    <>
      <Steps steps={steps} index={currentStepIndex} onStepChange={setCurrentStepIndex} />
      <div
        className={styles["message-exporter-body"]}
        style={currentStep.value !== "select" ? { display: "none" } : {}}
      >
        <List>
          <ListItem title={Locale.Export.Format.Title} subTitle={Locale.Export.Format.SubTitle}>
            <Select
              value={exportConfig.format}
              onChange={(e) =>
                updateExportConfig(
                  (config) => (config.format = e.currentTarget.value as ExportFormat),
                )
              }
            >
              {formats.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </Select>
          </ListItem>
          <ListItem
            title={Locale.Export.IncludeContext.Title}
            subTitle={Locale.Export.IncludeContext.SubTitle}
          >
            <input
              type="checkbox"
              checked={exportConfig.includeContext}
              onChange={(e) => {
                updateExportConfig((config) => (config.includeContext = e.currentTarget.checked));
              }}
            ></input>
          </ListItem>
          <ListItem
            title={Locale.Export.IncludeReasoning.Title}
            subTitle={Locale.Export.IncludeReasoning.SubTitle}
          >
            <input
              type="checkbox"
              checked={exportConfig.includeReasoning}
              onChange={(e) => {
                updateExportConfig((config) => (config.includeReasoning = e.currentTarget.checked));
              }}
            />
          </ListItem>
        </List>
        <MessageSelector
          sessionId={props.sessionId}
          selection={selection}
          updateSelection={updateSelection}
          defaultSelectAll
        />
      </div>
      {currentStep.value === "preview" && (
        <div className={styles["message-exporter-body"]}>{renderPreview()}</div>
      )}
    </>
  );
}

export function PreviewActions(props: {
  download: () => void;
  copy: () => void;
  showCopy?: boolean;
}) {
  return (
    <div className={styles["preview-actions"]}>
      {props.showCopy && (
        <IconButton text={Locale.Export.Copy} icon={<CopyIcon />} onClick={props.copy}></IconButton>
      )}
      <IconButton
        text={Locale.Export.Download}
        icon={<DownloadIcon />}
        onClick={props.download}
      ></IconButton>
    </div>
  );
}

interface PreviewProps {
  messages: Conversation.ReadonlyMessage[];
  topic: string;
  includeReasoning: boolean;
}

export function ImagePreviewer(props: PreviewProps & ExporterProps) {
  const requestScope = useRef(0);

  useEffect(
    () => () => {
      requestScope.current++;
    },
    [props.sessionId, props.active],
  );

  const session = useChatStore((state) => state.sessions[props.sessionId]);
  const mask = session.mask;
  const config = useAppConfig();

  const previewRef = useRef<HTMLDivElement>(null);

  const copy = async () => {
    toastManager.add({ title: Locale.Export.Image.Toast });

    try {
      const blob = await toBlob(previewRef.current!);

      if (!blob) {
        throw Error("Image export returned no data.");
      }

      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toastManager.add({ title: Locale.Copy.Success });
      refreshPreview();
    } catch (error) {
      console.error("[Copy Image] ", error);
      toastManager.add({ title: Locale.Copy.Failed });
    }
  };

  const isMobile = useMobileScreen();

  const download = async () => {
    const scope = requestScope.current;

    toastManager.add({ title: Locale.Export.Image.Toast });

    const dom = previewRef.current!;

    const isApp = getClientConfig()?.isApp;

    try {
      const blob = await toPng(dom);

      if (!blob) {
        throw Error("Image export returned no data.");
      }

      if (isMobile || (isApp && window.__TAURI__)) {
        if (isApp && window.__TAURI__) {
          const result = await save({
            defaultPath: `${props.topic}.png`,
            filters: [
              {
                name: "PNG Files",
                extensions: ["png"],
              },
              {
                name: "All Files",
                extensions: ["*"],
              },
            ],
          });

          if (result !== null) {
            const response = await fetch(blob);
            const buffer = await response.arrayBuffer();
            const uint8Array = new Uint8Array(buffer);

            await writeFile(result, uint8Array);
            toastManager.add({ title: Locale.Download.Success });
          } else {
            toastManager.add({ title: Locale.Download.Failed });
          }
        } else {
          if (scope === requestScope.current) {
            props.onOpenImage(blob);
          }
        }
      } else {
        const link = document.createElement("a");

        link.download = `${props.topic}.png`;
        link.href = blob;
        link.click();
        refreshPreview();
      }
    } catch (error) {
      console.error("[Download Image]", error);
      toastManager.add({ title: Locale.Download.Failed });
    }
  };

  const refreshPreview = () => {
    const dom = previewRef.current;

    if (dom) {
      dom.innerHTML = dom.innerHTML; // Refresh the content of the preview by resetting its HTML for fix a bug glitching
    }
  };

  return (
    <div className={styles["image-previewer"]}>
      <PreviewActions copy={copy} download={download} showCopy={!isMobile} />
      <div className={clsx(styles["preview-body"], styles["default-theme"])} ref={previewRef}>
        <div className={styles["chat-info"]}>
          <div className={clsx(styles["logo"], "no-dark")}>
            <NextImage src={ChatGptIcon.src} alt="logo" width={50} height={50} />
          </div>

          <div>
            <div className={styles["main-title"]}>NextChat</div>
            <div className={styles["sub-title"]}>github.com/ChatGPTNextWeb/ChatGPT-Next-Web</div>
            <div className={styles["icons"]}>
              <MaskAvatar avatar={config.avatar} />
              <span className={styles["icon-space"]}>&</span>
              <MaskAvatar avatar={mask.avatar} model={session.mask.modelConfig.model} />
            </div>
          </div>
          <div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Model}: {mask.modelConfig.model}
            </div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Messages}: {props.messages.length}
            </div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Topic}: {session.topic}
            </div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Time}:{" "}
              {props.messages.at(-1)?.createdAt
                ? new Date(props.messages.at(-1)!.createdAt).toLocaleString()
                : null}
            </div>
          </div>
        </div>
        {props.messages.map((m, i) => {
          return (
            <div className={clsx(styles["message"], styles["message-" + m.role])} key={i}>
              <div className={styles["avatar"]}>
                {m.role === "user" ? (
                  <Avatar avatar={config.avatar}></Avatar>
                ) : (
                  <MaskAvatar
                    avatar={session.mask.avatar}
                    model={m.model || session.mask.modelConfig.model}
                  />
                )}
              </div>

              <div className={styles["body"]}>
                <Markdown
                  content={getExportMessageContent(m, props.includeReasoning)}
                  fontSize={config.fontSize}
                  fontFamily={config.fontFamily}
                  defaultShow
                />
                {getMessageImages(m.content).length == 1 && (
                  <img
                    key={i}
                    src={getMessageImages(m.content)[0]}
                    alt="message"
                    className={styles["message-image"]}
                  />
                )}
                {getMessageImages(m.content).length > 1 && (
                  <div
                    className={styles["message-images"]}
                    style={
                      {
                        "--image-count": getMessageImages(m.content).length,
                      } as React.CSSProperties
                    }
                  >
                    {getMessageImages(m.content).map((src, i) => (
                      <img
                        key={i}
                        src={src}
                        alt="message"
                        className={styles["message-image-multi"]}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MarkdownPreviewer(props: PreviewProps) {
  const mdText =
    `# ${props.topic}\n\n` +
    props.messages
      .map((m) => {
        return m.role === "user"
          ? `## ${Locale.Export.MessageFromYou}:\n${getMessageText(m.content)}`
          : `## ${Locale.Export.MessageFromChatGPT}:\n${getExportMessageContent(m, props.includeReasoning).trim()}`;
      })
      .join("\n\n");

  const copy = () => {
    copyToClipboard(mdText);
  };
  const download = () => {
    downloadAs(mdText, `${props.topic}.md`);
  };

  return (
    <>
      <PreviewActions copy={copy} download={download} showCopy={true} />
      <div className={clsx("markdown-body", styles["markdown-preview"])}>
        <pre>{mdText}</pre>
      </div>
    </>
  );
}

export function JsonPreviewer(props: PreviewProps) {
  const msgs = {
    messages: [
      {
        role: "system",
        content: `${Locale.FineTuned.Sysmessage} ${props.topic}`,
      },
      ...props.messages.map((m) => ({
        role: m.role,
        content:
          props.includeReasoning && m.role === "assistant" && m.reasoning
            ? getExportMessageContent(m, true)
            : m.content,
      })),
    ],
  };
  const mdText = "```json\n" + JSON.stringify(msgs, null, 2) + "\n```";
  const minifiedJson = JSON.stringify(msgs);

  const copy = () => {
    copyToClipboard(minifiedJson);
  };
  const download = () => {
    downloadAs(JSON.stringify(msgs), `${props.topic}.json`);
  };

  return (
    <>
      <PreviewActions copy={copy} download={download} showCopy={false} />
      <div className="markdown-body" onClick={copy}>
        <Markdown content={mdText} />
      </div>
    </>
  );
}
