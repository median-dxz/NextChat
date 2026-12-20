import React, { useEffect, useMemo, useRef, useState } from "react";

import type { LLMModel } from "../client/api";
import Locale from "../locales";
import { useAccessStore } from "../store";
import type { CustomProviderProfile, ModelReference } from "../types/model";
import { modelKey, toModelReference } from "../utils/model";
import { sameModel } from "../utils/model-list";
import { Modal } from "./ui-lib";
import styles from "./model-selector.module.scss";

type ModelSelectorRow =
  | { kind: "automatic" }
  | { kind: "unavailable"; reference: ModelReference; reason: string }
  | { kind: "model"; model: LLMModel };

export interface ModelSelectorDialogProps {
  models: LLMModel[];
  value: ModelReference | null;
  onSelect: (reference: ModelReference | null, model?: LLMModel) => void;
  onClose: () => void;
  automatic?: boolean;
  automaticLabel?: string;
  title?: string;
}

export interface ModelSelectorButtonProps extends Omit<ModelSelectorDialogProps, "onClose"> {
  className?: string;
}

function sameReference(
  left: Pick<ModelReference, "model" | "providerId"> | null,
  right: Pick<ModelReference, "model" | "providerId"> | null,
) {
  if (!left || !right) return left === right;
  return sameModel(modelKey(left), modelKey(right));
}

function getUnavailableReason(
  reference: ModelReference,
  models: LLMModel[],
  profiles: CustomProviderProfile[],
) {
  if (reference.providerId.startsWith("custom:")) {
    const profile = profiles.find((item) => item.id === reference.providerId);
    if (!profile) return Locale.Settings.ModelSelector.ProviderMissing;
    if (!profile.enabled) return Locale.Settings.ModelSelector.ProviderDisabled;
  }
  const model = models.find((item) => sameReference(toModelReference(item), reference));
  return model
    ? Locale.Settings.ModelSelector.ModelUnavailable
    : Locale.Settings.ModelSelector.CurrentUnavailable;
}

function ModelRow(props: {
  row: ModelSelectorRow;
  current: boolean;
  automaticLabel: string;
  index: number;
  setRef: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onClick: () => void;
}) {
  const { row } = props;
  const model = row.kind === "model" ? row.model : undefined;
  const name =
    row.kind === "automatic"
      ? props.automaticLabel
      : row.kind === "unavailable"
        ? row.reference.model
        : model?.displayName || model?.name;
  const providerName =
    row.kind === "unavailable"
      ? row.reference.providerName || row.reference.providerId
      : model?.provider.providerName;

  return (
    <button
      ref={props.setRef}
      type="button"
      className={`${styles.row} ${row.kind === "unavailable" ? styles.unavailable : ""}`}
      aria-current={props.current ? "true" : undefined}
      aria-disabled={row.kind === "unavailable" || undefined}
      onFocus={props.onFocus}
      onKeyDown={props.onKeyDown}
      onClick={props.onClick}
    >
      <span className={styles["row-copy"]}>
        <span className={styles["row-name"]}>{name}</span>
        {providerName && <span className={styles["row-provider"]}>{providerName}</span>}
        {row.kind === "unavailable" && <span className={styles["row-warning"]}>{row.reason}</span>}
      </span>
      {props.current && (
        <span className={styles.current}>
          <span aria-hidden="true">✓</span>
          {Locale.Settings.ModelSelector.Current}
        </span>
      )}
    </button>
  );
}

export function ModelSelectorDialog(props: ModelSelectorDialogProps) {
  const accessStore = useAccessStore();
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const availableModels = useMemo(
    () => props.models.filter((model) => model.available),
    [props.models],
  );
  const normalizedSearch = search.trim().toLowerCase();
  const matchingModels = useMemo(
    () =>
      availableModels.filter((model) =>
        [model.name, model.displayName ?? "", model.provider.providerName].some((value) =>
          value.toLowerCase().includes(normalizedSearch),
        ),
      ),
    [availableModels, normalizedSearch],
  );
  const currentAvailable = props.value
    ? availableModels.some((model) => sameReference(toModelReference(model), props.value))
    : props.automatic;
  const unavailableRow =
    props.value && !currentAvailable
      ? {
          kind: "unavailable" as const,
          reference: props.value,
          reason: getUnavailableReason(props.value, props.models, accessStore.customProviders),
        }
      : undefined;
  const groups = useMemo(() => {
    const grouped = new Map<string, { providerName: string; models: LLMModel[] }>();
    matchingModels.forEach((model) => {
      const group = grouped.get(model.provider.id) ?? {
        providerName: model.provider.providerName,
        models: [],
      };
      group.models.push(model);
      grouped.set(model.provider.id, group);
    });
    return Array.from(grouped.entries());
  }, [matchingModels]);
  const rows: ModelSelectorRow[] = [
    ...(props.automatic ? ([{ kind: "automatic" }] as const) : []),
    ...(unavailableRow ? [unavailableRow] : []),
    ...groups
      .flatMap(([, group]) => group.models)
      .map((model) => ({ kind: "model" as const, model })),
  ];

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
    rowRefs.current
      .find((element) => element?.getAttribute("aria-current") === "true")
      ?.scrollIntoView?.({ block: "center" });
  }, []);

  const focusRow = (index: number) => {
    if (rows.length === 0) return;
    const nextIndex = Math.max(0, Math.min(rows.length - 1, index));
    setActiveIndex(nextIndex);
    rowRefs.current[nextIndex]?.focus();
  };
  const selectRow = (row: ModelSelectorRow) => {
    if (row.kind === "unavailable") return;
    if (row.kind === "automatic") props.onSelect(null);
    if (row.kind === "model") props.onSelect(toModelReference(row.model), row.model);
    props.onClose();
  };
  const renderRow = (row: ModelSelectorRow, index: number) => {
    const reference =
      row.kind === "model"
        ? toModelReference(row.model)
        : row.kind === "unavailable"
          ? row.reference
          : null;
    return (
      <ModelRow
        key={row.kind === "model" ? row.model.name : row.kind}
        row={row}
        current={sameReference(reference, props.value)}
        automaticLabel={props.automaticLabel || Locale.Settings.AutomaticModel}
        index={index}
        setRef={(element) => {
          rowRefs.current[index] = element;
        }}
        onFocus={() => setActiveIndex(index)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            focusRow(index + 1);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (index === 0) {
              setActiveIndex(-1);
              searchRef.current?.focus();
            } else {
              focusRow(index - 1);
            }
          }
        }}
        onClick={() => selectRow(row)}
      />
    );
  };
  let rowIndex = 0;

  return (
    <Modal
      title={props.title ?? Locale.Settings.ModelSelector.Title}
      onClose={props.onClose}
      showMaximize={false}
      className={styles.dialog}
      contentClassName={styles.content}
    >
      <div className={styles.search}>
        <label htmlFor="model-selector-search">{Locale.Settings.ModelSelector.Search}</label>
        <input
          ref={searchRef}
          id="model-selector-search"
          type="search"
          value={search}
          placeholder={Locale.Settings.ModelSelector.SearchPlaceholder}
          onChange={(event) => {
            setSearch(event.currentTarget.value);
            setActiveIndex(-1);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              const first = rows.findIndex((row) => row.kind === "model");
              focusRow(search && first >= 0 ? first : 0);
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (search && matchingModels.length === 1)
                selectRow({ kind: "model", model: matchingModels[0] });
            }
          }}
        />
      </div>

      <div className={styles.results}>
        {props.automatic && renderRow(rows[rowIndex], rowIndex++)}
        {unavailableRow && renderRow(rows[rowIndex], rowIndex++)}
        {groups.map(([providerId, group]) => (
          <section className={styles.group} key={providerId}>
            <h3>{group.providerName}</h3>
            {group.models.map(() => renderRow(rows[rowIndex], rowIndex++))}
          </section>
        ))}
        {matchingModels.length === 0 && (
          <p className={styles.empty} role="status">
            {Locale.Settings.ModelSelector.NoResults}
          </p>
        )}
      </div>
      <span className={styles["keyboard-status"]} aria-live="polite">
        {activeIndex >= 0
          ? Locale.Settings.ModelSelector.ResultPosition(activeIndex + 1, rows.length)
          : ""}
      </span>
    </Modal>
  );
}

export function ModelSelectorButton(props: ModelSelectorButtonProps) {
  const [open, setOpen] = useState(false);
  const currentModel = props.value
    ? props.models.find((model) => sameReference(toModelReference(model), props.value))
    : undefined;
  const unavailable = !!props.value && !currentModel?.available;
  const label = props.value
    ? currentModel?.displayName || currentModel?.name || props.value.model
    : props.automaticLabel || Locale.Settings.AutomaticModel;
  const providerName = props.value
    ? currentModel?.provider.providerName || props.value.providerName || props.value.providerId
    : "";

  return (
    <>
      <button
        type="button"
        className={`${styles.trigger} ${unavailable ? styles["trigger-warning"] : ""} ${props.className ?? ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className={styles["trigger-copy"]}>
          <span className={styles["trigger-model"]}>{label}</span>
          {providerName && <span className={styles["trigger-provider"]}>{providerName}</span>}
        </span>
        {unavailable && <span aria-hidden="true">⚠</span>}
        <span aria-hidden="true">⌄</span>
      </button>
      {open && <ModelSelectorDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
