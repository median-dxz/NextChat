import { ServiceProvider } from "@/app/constant";
import { ModalConfigValidator, ModelConfig } from "../store";

import Locale from "../locales";
import { InputRange } from "./input-range";
import { ListItem } from "./ui-lib";
import { useAllModels } from "../utils/hooks";
import { modelKey, normalizeModelReference } from "../utils/model";
import { ModelSelectorButton } from "./model-selector";
import { capabilities, selectedParameters, type ChatParameters } from "../client/chat-parameters";
import styles from "./model-selector.module.scss";

export function ModelConfigList(props: {
  modelConfig: ModelConfig;
  updateConfig: (updater: (config: ModelConfig) => void) => void;
}) {
  const allModels = useAllModels();
  const modelReference = normalizeModelReference(
    props.modelConfig.model,
    props.modelConfig.providerId,
    props.modelConfig.providerName,
  );
  const compressModelReference = props.modelConfig.compressModel
    ? normalizeModelReference(
        props.modelConfig.compressModel,
        props.modelConfig.compressProviderId,
        props.modelConfig.compressProviderName,
      )
    : null;
  const titleModelReference = props.modelConfig.titleModel
    ? normalizeModelReference(
        props.modelConfig.titleModel,
        props.modelConfig.titleProviderId,
        props.modelConfig.titleProviderName,
      )
    : null;
  const memoryModelReference = props.modelConfig.memoryModel
    ? normalizeModelReference(
        props.modelConfig.memoryModel,
        props.modelConfig.memoryProviderId,
        props.modelConfig.memoryProviderName,
      )
    : null;

  const key = modelKey(modelReference);
  const caps = capabilities(key);
  const params = selectedParameters(key, props.modelConfig.chatParameters);
  const labels = Locale.Settings.ModelSelector;
  const update = (patch: Partial<ChatParameters>) => {
    if (!caps) return;
    props.updateConfig((config) => {
      config.chatParameters = {
        ...params,
        ...patch,
        providerId: key[0],
        model: key[1],
        providerName: caps.protocol,
      };
    });
  };
  return (
    <>
      <ListItem title={Locale.Settings.Model}>
        <ModelSelectorButton
          models={allModels}
          value={modelReference}
          onSelect={(reference) => {
            if (!reference) return;
            props.updateConfig((config) => {
              config.model = ModalConfigValidator.model(reference.model);
              config.providerId = reference.providerId;
              config.providerName = reference.providerName as ServiceProvider;
            });
          }}
        />
      </ListItem>
      {caps && (
        <details className={styles.parameters}>
          <summary>
            {labels.Parameters} · {params?.reasoningEffort ?? labels.Default}
          </summary>
          {caps.efforts.length > 0 && (
            <label>
              {labels.Effort}
              <select
                value={params?.reasoningEffort ?? ""}
                onChange={(e) =>
                  update({ reasoningEffort: caps.efforts.find((v) => v === e.target.value) })
                }
              >
                <option value="">{labels.Default}</option>
                {caps.efforts.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          )}
          {(["temperature", "top_p", "presence_penalty", "frequency_penalty"] as const).map(
            (field) => (
              <label key={field}>
                {field}
                <select
                  value={params?.sampling?.[field] ?? ""}
                  onChange={(e) =>
                    update({
                      sampling: { ...params?.sampling, [field]: e.target.value || undefined },
                    })
                  }
                >
                  <option value="">{labels.Default}</option>
                  <option value="send">{labels.Send}</option>
                  <option value="omit">{labels.Omit}</option>
                </select>
              </label>
            ),
          )}
        </details>
      )}
      <ListItem
        title={Locale.Settings.Temperature.Title}
        subTitle={Locale.Settings.Temperature.SubTitle}
      >
        <InputRange
          aria={Locale.Settings.Temperature.Title}
          value={props.modelConfig.temperature?.toFixed(1)}
          min="0"
          max="1" // lets limit it to 0-1
          step="0.1"
          onChange={(e) => {
            props.updateConfig(
              (config) =>
                (config.temperature = ModalConfigValidator.temperature(
                  e.currentTarget.valueAsNumber,
                )),
            );
          }}
        ></InputRange>
      </ListItem>
      <ListItem title={Locale.Settings.TopP.Title} subTitle={Locale.Settings.TopP.SubTitle}>
        <InputRange
          aria={Locale.Settings.TopP.Title}
          value={(props.modelConfig.top_p ?? 1).toFixed(1)}
          min="0"
          max="1"
          step="0.1"
          onChange={(e) => {
            props.updateConfig(
              (config) =>
                (config.top_p = ModalConfigValidator.top_p(e.currentTarget.valueAsNumber)),
            );
          }}
        ></InputRange>
      </ListItem>
      <ListItem
        title={Locale.Settings.MaxTokens.Title}
        subTitle={Locale.Settings.MaxTokens.SubTitle}
      >
        <input
          aria-label={Locale.Settings.MaxTokens.Title}
          type="number"
          min={1024}
          max={512000}
          value={props.modelConfig.max_tokens}
          onChange={(e) =>
            props.updateConfig(
              (config) =>
                (config.max_tokens = ModalConfigValidator.max_tokens(
                  e.currentTarget.valueAsNumber,
                )),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.ContextWindow.Title}
        subTitle={Locale.Settings.ContextWindow.SubTitle}
      >
        <input
          aria-label={Locale.Settings.ContextWindow.Title}
          type="number"
          min={1024}
          max={2_000_000}
          value={props.modelConfig.contextWindowTokens}
          onChange={(e) =>
            props.updateConfig(
              (config) =>
                (config.contextWindowTokens = ModalConfigValidator.contextWindowTokens(
                  e.currentTarget.valueAsNumber,
                )),
            )
          }
        ></input>
      </ListItem>

      {props.modelConfig?.providerId === "google" ? null : (
        <>
          <ListItem
            title={Locale.Settings.PresencePenalty.Title}
            subTitle={Locale.Settings.PresencePenalty.SubTitle}
          >
            <InputRange
              aria={Locale.Settings.PresencePenalty.Title}
              value={props.modelConfig.presence_penalty?.toFixed(1)}
              min="-2"
              max="2"
              step="0.1"
              onChange={(e) => {
                props.updateConfig(
                  (config) =>
                    (config.presence_penalty = ModalConfigValidator.presence_penalty(
                      e.currentTarget.valueAsNumber,
                    )),
                );
              }}
            ></InputRange>
          </ListItem>

          <ListItem
            title={Locale.Settings.FrequencyPenalty.Title}
            subTitle={Locale.Settings.FrequencyPenalty.SubTitle}
          >
            <InputRange
              aria={Locale.Settings.FrequencyPenalty.Title}
              value={props.modelConfig.frequency_penalty?.toFixed(1)}
              min="-2"
              max="2"
              step="0.1"
              onChange={(e) => {
                props.updateConfig(
                  (config) =>
                    (config.frequency_penalty = ModalConfigValidator.frequency_penalty(
                      e.currentTarget.valueAsNumber,
                    )),
                );
              }}
            ></InputRange>
          </ListItem>

          <ListItem
            title={Locale.Settings.InjectSystemPrompts.Title}
            subTitle={Locale.Settings.InjectSystemPrompts.SubTitle}
          >
            <input
              aria-label={Locale.Settings.InjectSystemPrompts.Title}
              type="checkbox"
              checked={props.modelConfig.enableInjectSystemPrompts}
              onChange={(e) =>
                props.updateConfig(
                  (config) => (config.enableInjectSystemPrompts = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputTemplate.Title}
            subTitle={Locale.Settings.InputTemplate.SubTitle}
          >
            <input
              aria-label={Locale.Settings.InputTemplate.Title}
              type="text"
              value={props.modelConfig.template}
              onChange={(e) =>
                props.updateConfig((config) => (config.template = e.currentTarget.value))
              }
            ></input>
          </ListItem>
        </>
      )}
      <ListItem
        title={Locale.Settings.HistoryCount.Title}
        subTitle={Locale.Settings.HistoryCount.SubTitle}
      >
        <InputRange
          aria={Locale.Settings.HistoryCount.Title}
          title={props.modelConfig.recentRawNodeCount.toString()}
          value={props.modelConfig.recentRawNodeCount}
          min="0"
          max="64"
          step="1"
          onChange={(e) =>
            props.updateConfig((config) => (config.recentRawNodeCount = e.target.valueAsNumber))
          }
        ></InputRange>
      </ListItem>

      <ListItem
        title={Locale.Settings.CompressThreshold.Title}
        subTitle={Locale.Settings.CompressThreshold.SubTitle}
      >
        <input
          aria-label={Locale.Settings.CompressThreshold.Title}
          type="number"
          min={500}
          max={4000}
          value={props.modelConfig.segmentTargetSourceTokens}
          onChange={(e) =>
            props.updateConfig(
              (config) => (config.segmentTargetSourceTokens = e.currentTarget.valueAsNumber),
            )
          }
        ></input>
      </ListItem>
      <ListItem title={Locale.Memory.Title} subTitle={Locale.Memory.Send}>
        <input
          aria-label={Locale.Memory.Title}
          type="checkbox"
          checked={props.modelConfig.enableConversationSummaries}
          onChange={(e) =>
            props.updateConfig(
              (config) => (config.enableConversationSummaries = e.currentTarget.checked),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.CompressModel.Title}
        subTitle={Locale.Settings.CompressModel.SubTitle}
      >
        <ModelSelectorButton
          models={allModels}
          value={compressModelReference}
          automatic
          onSelect={(reference) => {
            props.updateConfig((config) => {
              config.compressModel = ModalConfigValidator.model(reference?.model ?? "");
              config.compressProviderId = reference?.providerId ?? "";
              config.compressProviderName = (reference?.providerName ?? "") as ServiceProvider;
            });
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.MemoryModel.Title}
        subTitle={Locale.Settings.MemoryModel.SubTitle}
      >
        <ModelSelectorButton
          models={allModels}
          value={memoryModelReference}
          automatic
          onSelect={(reference) => {
            props.updateConfig((config) => {
              config.memoryModel = ModalConfigValidator.model(reference?.model ?? "");
              config.memoryProviderId = reference?.providerId ?? "";
              config.memoryProviderName = (reference?.providerName ?? "") as ServiceProvider;
            });
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.TitleModel.Title}
        subTitle={Locale.Settings.TitleModel.SubTitle}
      >
        <ModelSelectorButton
          models={allModels}
          value={titleModelReference}
          automatic
          onSelect={(reference) => {
            props.updateConfig((config) => {
              config.titleModel = ModalConfigValidator.model(reference?.model ?? "");
              config.titleProviderId = reference?.providerId ?? "";
              config.titleProviderName = (reference?.providerName ?? "") as ServiceProvider;
            });
          }}
        />
      </ListItem>
    </>
  );
}
