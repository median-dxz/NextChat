import React, { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/shallow";
import { useNavigate } from "react-router";

import { getAvailableClientsCount, isMcpEnabled } from "@/app/mcp/actions";

import { Path, ServiceProvider } from "../../constant";
import Locale from "../../locales";
import { ModelType, useAppConfig, useChatStore, usePluginStore } from "../../store";
import { useChatControllerStore } from "../../store/chat-controller";
import type { ModelConfig } from "../../store/config";
import { DalleQuality, DalleStyle, ModelSize } from "../../typing";
import {
  getModelSizes,
  isDalle3,
  isVisionModel,
  showPlugins,
  supportsCustomSize,
  useMobileScreen,
} from "../../utils";
import { useAllModels } from "../../utils/hooks";
import { getModelProvider } from "../../utils/model";

import { ActionButton } from "../action-button";
import { toastManager } from "../overlay-toast";
import { SelectorDialog, useSelector } from "../selector";

import BottomIcon from "@/app/icons/bottom.svg";
import BrainIcon from "@/app/icons/brain.svg";
import SettingsIcon from "@/app/icons/chat-settings.svg";
import QualityIcon from "@/app/icons/hd.svg";
import HeadphoneIcon from "@/app/icons/headphone.svg";
import ImageIcon from "@/app/icons/image.svg";
import LoadingButtonIcon from "@/app/icons/loading.svg";
import MaskIcon from "@/app/icons/mask.svg";
import StyleIcon from "@/app/icons/palette.svg";
import StopIcon from "@/app/icons/pause.svg";
import PluginIcon from "@/app/icons/plugin.svg";
import PromptIcon from "@/app/icons/prompt.svg";
import RobotIcon from "@/app/icons/robot.svg";
import ShortcutkeyIcon from "@/app/icons/shortcutkey.svg";
import SizeIcon from "@/app/icons/size.svg";
import McpToolIcon from "@/app/icons/tool.svg";
import actionButtonStyles from "../action-button.module.scss";

import { useEnsureAvailableModel } from "./chat-model-hooks";

const MCPAction = () => {
  const navigate = useNavigate();
  const [count, setCount] = useState<number>(0);
  const [mcpEnabled, setMcpEnabled] = useState(false);

  useEffect(() => {
    const checkMcpStatus = async () => {
      const enabled = await isMcpEnabled();

      setMcpEnabled(enabled);

      if (enabled) {
        const count = await getAvailableClientsCount();

        setCount(count);
      }
    };

    checkMcpStatus();
  }, []);

  if (!mcpEnabled) return null;

  return (
    <ActionButton
      onClick={() => navigate(Path.McpMarket)}
      text={`MCP${count ? ` (${count})` : ""}`}
      icon={<McpToolIcon />}
    />
  );
};

export function ChatActions(props: {
  uploadImage: () => void;
  setAttachImages: (images: string[]) => void;
  setUploading: (uploading: boolean) => void;
  openSessionConfig: () => void;
  openMemory: () => void;
  scrollToBottom: () => void;
  showPromptHints: () => void;
  hitBottom: boolean;
  uploading: boolean;
  openShortcuts: () => void;
  setUserInput: (input: string) => void;
  setShowChatSidePanel: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const { setAttachImages, setUploading } = props;
  const config = useAppConfig();
  const navigate = useNavigate();
  const chatStore = useChatStore(
    useShallow(({ updateSession, setNextOutlineDelta }) => ({
      updateSession,
      setNextOutlineDelta,
    })),
  );
  const pluginStore = usePluginStore();
  const session = useChatStore(
    useShallow((state) => {
      const { id, mask, pendingOutlineDelta, globalMemory } =
        state.sessions[state.currentSessionId];

      return { id, mask, pendingOutlineDelta, globalMemory };
    }),
  );
  const { select, dialogProps: selectorProps } = useSelector();
  const cursorLevel = useChatStore((state) => {
    const { activeCursorId, nodes } = state.sessions[state.currentSessionId].conversation;

    return activeCursorId ? nodes[activeCursorId].outlineLevel : undefined;
  });

  // stop all responses
  const couldStop = useChatControllerStore((state) => state.runs.size > 0);
  const stopAll = useChatControllerStore((state) => state.cancelAll);

  // switch model
  const currentModel = session.mask.modelConfig.model;
  const currentProviderName = session.mask.modelConfig?.providerName || ServiceProvider.OpenAI;
  const allModels = useAllModels();
  const models = useMemo(() => {
    const filteredModels = allModels.filter((m) => m.available);
    const defaultModel = filteredModels.find((m) => m.isDefault);

    if (defaultModel) {
      const arr = [defaultModel, ...filteredModels.filter((m) => m !== defaultModel)];

      return arr;
    } else {
      return filteredModels;
    }
  }, [allModels]);
  const currentModelName =
    models.find((m) => m.name == currentModel && m?.provider?.providerName == currentProviderName)
      ?.displayName ?? "";

  const showUploadImage = isVisionModel(currentModel);

  const modelSizes = getModelSizes(currentModel);
  const dalle3Qualitys: DalleQuality[] = ["standard", "hd"];
  const dalle3Styles: DalleStyle[] = ["vivid", "natural"];

  const modelSelection = {
    selected: [`${currentModel}@${currentProviderName}`],
    items: models.map((m) => ({
      title: `${m.displayName}${m?.provider?.providerName ? " (" + m?.provider?.providerName + ")" : ""}`,
      value: `${m.name}@${m?.provider?.providerName}`,
    })),
    onSelection: (s: string[]) => {
      if (s.length === 0) {
        return;
      }

      const [model, providerName] = getModelProvider(s[0]);

      chatStore.updateSession(session.id, (draft) => {
        draft.mask.modelConfig.model = model as ModelType;
        draft.mask.modelConfig.providerName = providerName as ServiceProvider;
        draft.mask.syncGlobalConfig = false;
      });

      if (providerName == "ByteDance") {
        const selectedModel = models.find(
          (m) => m.name == model && m?.provider?.providerName == providerName,
        );

        toastManager.add({ title: selectedModel?.displayName ?? "" });
      } else {
        toastManager.add({ title: model });
      }
    },
  };

  const imageSelection = <K extends "size" | "quality" | "style">(
    field: K,
    current: NonNullable<ModelConfig[K]>,
    options: NonNullable<ModelConfig[K]>[],
  ) => ({
    selected: [current],
    items: options.map((value) => ({ title: value, value })),
    onSelection: ([value]: NonNullable<ModelConfig[K]>[]) => {
      chatStore.updateSession(session.id, (draft) => {
        draft.mask.modelConfig[field] = value;
      });

      toastManager.add({ title: value });
    },
  });

  const pluginSelection = {
    multiple: true,
    selected: session.mask.plugin,
    items: pluginStore.getAll().map((item) => ({
      title: `${item?.title}@${item?.version}`,
      value: item?.id,
    })),
    onSelection: (s: string[]) => {
      chatStore.updateSession(session.id, (draft) => {
        draft.mask.plugin = s as string[];
      });
    },
  };
  const currentSize = session.mask.modelConfig?.size ?? ("1024x1024" as ModelSize);
  const currentQuality = session.mask.modelConfig?.quality ?? "standard";
  const currentStyle = session.mask.modelConfig?.style ?? "vivid";

  const isMobileScreen = useMobileScreen();

  useEffect(() => {
    if (!showUploadImage) {
      setAttachImages([]);
      setUploading(false);
    }
  }, [showUploadImage, setAttachImages, setUploading]);

  useEnsureAvailableModel(chatStore, config, session, models);

  return (
    <>
      <div className={actionButtonStyles.group}>
        <>
          {couldStop && (
            <ActionButton
              onClick={stopAll}
              text={Locale.Chat.InputActions.Stop}
              icon={<StopIcon />}
            />
          )}
          {!props.hitBottom && (
            <ActionButton
              onClick={props.scrollToBottom}
              text={Locale.Chat.InputActions.ToBottom}
              icon={<BottomIcon />}
            />
          )}
          {props.hitBottom && (
            <ActionButton
              onClick={props.openSessionConfig}
              text={Locale.Chat.InputActions.Settings}
              icon={<SettingsIcon />}
            />
          )}

          <ActionButton
            onClick={() => chatStore.setNextOutlineDelta(session.id, 1)}
            text={Locale.Chat.InputActions.OutlineIn}
            icon={<span aria-hidden="true">↳+</span>}
            active={session.pendingOutlineDelta === 1}
            disabled={cursorLevel === undefined}
          />
          <ActionButton
            onClick={() => chatStore.setNextOutlineDelta(session.id, -1)}
            text={Locale.Chat.InputActions.OutlineOut}
            icon={<span aria-hidden="true">↰−</span>}
            active={session.pendingOutlineDelta === -1}
            disabled={cursorLevel === undefined || cursorLevel <= 1}
          />
          <ActionButton
            onClick={props.openMemory}
            text={Locale.Chat.Graph.GlobalMemory}
            icon={<BrainIcon />}
            active={session.globalMemory.enabled}
          />

          {showUploadImage && (
            <ActionButton
              onClick={props.uploadImage}
              text={Locale.Chat.InputActions.UploadImage}
              icon={props.uploading ? <LoadingButtonIcon /> : <ImageIcon />}
            />
          )}
          <ActionButton
            onClick={props.showPromptHints}
            text={Locale.Chat.InputActions.Prompt}
            icon={<PromptIcon />}
          />

          {isMobileScreen && (
            <ActionButton
              onClick={() => {
                navigate(Path.Masks);
              }}
              text={Locale.Chat.InputActions.Masks}
              icon={<MaskIcon />}
            />
          )}

          <ActionButton
            onClick={() => select(modelSelection)}
            text={currentModelName}
            icon={<RobotIcon />}
          />

          {supportsCustomSize(currentModel) && (
            <ActionButton
              onClick={() => select(imageSelection("size", currentSize, modelSizes))}
              text={currentSize}
              icon={<SizeIcon />}
            />
          )}

          {isDalle3(currentModel) && (
            <ActionButton
              onClick={() => select(imageSelection("quality", currentQuality, dalle3Qualitys))}
              text={currentQuality}
              icon={<QualityIcon />}
            />
          )}

          {isDalle3(currentModel) && (
            <ActionButton
              onClick={() => select(imageSelection("style", currentStyle, dalle3Styles))}
              text={currentStyle}
              icon={<StyleIcon />}
            />
          )}

          {showPlugins(currentProviderName, currentModel) && (
            <ActionButton
              onClick={() => {
                if (pluginStore.getAll().length == 0) {
                  navigate(Path.Plugins);
                } else {
                  select(pluginSelection);
                }
              }}
              text={Locale.Plugin.Name}
              icon={<PluginIcon />}
            />
          )}

          {!isMobileScreen && (
            <ActionButton
              onClick={props.openShortcuts}
              text={Locale.Chat.ShortcutKey.Title}
              icon={<ShortcutkeyIcon />}
            />
          )}
          {!isMobileScreen && <MCPAction />}
        </>
        {config.realtimeConfig.enable && (
          <div className={actionButtonStyles.end}>
            <ActionButton
              onClick={() => props.setShowChatSidePanel(true)}
              text={"Realtime Chat"}
              icon={<HeadphoneIcon />}
            />
          </div>
        )}
      </div>
      <SelectorDialog {...selectorProps} />
    </>
  );
}
