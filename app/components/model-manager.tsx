"use client";

import { FormEvent, useId, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";

import type { LLMModel, LLMModelProvider } from "../client/api";
import { createCustomProviderClient } from "../client/api";
import { useAccessStore, useAppConfig } from "../store";
import type { CustomProviderProfile, ModelOverride, ModelOverrideConfig } from "../types/model";
import {
  getCustomProviderProfileErrors,
  mergeDiscoveredProviderModels,
  normalizeOpenAICompatibleBaseUrl,
} from "../utils/custom-provider";
import { applyModelOverrides, collectModelTable, resolveLegacyProviderId } from "../utils/model";
import Locale from "../locales";
import { Modal, PasswordInput } from "./ui-lib";

import styles from "./model-manager.module.scss";

type ProfileField = "name" | "baseUrl" | "models" | "fetch";
type ProfileErrors = Partial<Record<ProfileField, string>>;

interface ManagedBuiltinModel {
  model: string;
  displayName: string;
  enabled: boolean;
  manual: boolean;
  locked: boolean;
  provider: LLMModelProvider;
}

function cloneOverrides(config: ModelOverrideConfig): ModelOverrideConfig {
  return {
    defaultAvailable: config.defaultAvailable,
    models: config.models.map((model) => ({ ...model })),
  };
}

function cloneProfiles(profiles: readonly CustomProviderProfile[]) {
  return profiles.map((profile) => ({
    ...profile,
    models: profile.models.map((model) => ({ ...model })),
  }));
}

function providerModelIdentity(model: Pick<LLMModel, "name" | "displayName" | "provider">) {
  return model.provider.id === "bytedance" && model.displayName ? model.displayName : model.name;
}

function findOverride(overrides: readonly ModelOverride[], model: string, providerId: string) {
  return (
    overrides.find((override) => override.model === model && override.providerId === providerId) ??
    overrides.find(
      (override) =>
        override.model === model &&
        !override.providerId &&
        (!override.providerName || resolveLegacyProviderId(override.providerName) === providerId),
    )
  );
}

function formatFetchError(error: unknown) {
  const requestError = error as { code?: string; message?: string };
  switch (requestError.code) {
    case "authentication":
      return Locale.Settings.ProviderModelManager.FetchErrorAuthentication;
    case "network":
      return Locale.Settings.ProviderModelManager.FetchErrorNetwork;
    case "response":
      return Locale.Settings.ProviderModelManager.FetchErrorResponse;
    case "http": {
      const status = requestError.message?.match(/HTTP\s+\d+/i)?.[0];
      return `${Locale.Settings.ProviderModelManager.FetchErrorHttp}${
        status ? ` (${status})` : ""
      }`;
    }
    default:
      return Locale.Settings.ProviderModelManager.FetchErrorNetwork;
  }
}

export function ModelManagerModal(props: { onClose: () => void }) {
  const configStore = useAppConfig();
  const accessStore = useAccessStore();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);

  const builtinProviders = useMemo(() => {
    const providers = new Map<string, LLMModelProvider>();
    configStore.models.forEach((model) => {
      if (!model.provider.id.startsWith("custom:")) {
        providers.set(model.provider.id, model.provider);
      }
    });
    return Array.from(providers.values()).sort((left, right) => left.sorted - right.sorted);
  }, [configStore.models]);

  const [overrides, setOverrides] = useState(() => cloneOverrides(configStore.customModels));
  const [profiles, setProfiles] = useState(() => cloneProfiles(accessStore.customProviders));
  const [selectedProviderId, setSelectedProviderId] = useState(
    builtinProviders[0]?.id ?? accessStore.customProviders[0]?.id ?? "",
  );
  const [search, setSearch] = useState("");
  const [newModelId, setNewModelId] = useState("");
  const [newModelError, setNewModelError] = useState("");
  const [profileErrors, setProfileErrors] = useState<Record<string, ProfileErrors>>({});
  const [fetchingProviderId, setFetchingProviderId] = useState("");
  const [deleteProviderId, setDeleteProviderId] = useState("");

  const selectedBuiltin = builtinProviders.find((provider) => provider.id === selectedProviderId);
  const selectedProfile = profiles.find((profile) => profile.id === selectedProviderId);
  const deleteProfile = profiles.find((profile) => profile.id === deleteProviderId);

  const builtinModels = useMemo(() => {
    if (!selectedBuiltin) return [];
    const baseModelIds = new Set(
      configStore.models
        .filter((model) => model.provider.id === selectedBuiltin.id)
        .map((model) => model.name),
    );
    return collectModelTable(
      applyModelOverrides(configStore.models, overrides),
      accessStore.customModels,
    )
      .filter((model) => model.provider.id === selectedBuiltin.id)
      .map((model): ManagedBuiltinModel => {
        const modelId = providerModelIdentity(model);
        return {
          model: modelId,
          displayName: model.displayName ?? modelId,
          enabled: model.available,
          manual: !baseModelIds.has(modelId),
          locked: !!model.serverControlled,
          provider: model.provider,
        };
      });
  }, [configStore.models, overrides, selectedBuiltin, accessStore.customModels]);

  const filteredBuiltinModels = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return builtinModels;
    return builtinModels.filter((model) =>
      [model.model, model.displayName, model.provider.providerName].some((value) =>
        value.toLocaleLowerCase().includes(query),
      ),
    );
  }, [builtinModels, search]);

  const filteredProfileModels = useMemo(() => {
    if (!selectedProfile) return [];
    const query = search.trim().toLocaleLowerCase();
    if (!query) return selectedProfile.models;
    return selectedProfile.models.filter((model) =>
      [model.model, model.displayName ?? "", selectedProfile.name].some((value) =>
        value.toLocaleLowerCase().includes(query),
      ),
    );
  }, [search, selectedProfile]);

  const selectProvider = (providerId: string) => {
    setSelectedProviderId(providerId);
    setSearch("");
    setNewModelId("");
    setNewModelError("");
  };

  const updateProfile = (profileId: string, updater: (profile: CustomProviderProfile) => void) => {
    setProfiles((current) =>
      current.map((profile) => {
        if (profile.id !== profileId) return profile;
        const next = {
          ...profile,
          models: profile.models.map((model) => ({ ...model })),
        };
        updater(next);
        return next;
      }),
    );
  };

  const clearProfileError = (profileId: string, field: ProfileField) => {
    setProfileErrors((current) => ({
      ...current,
      [profileId]: { ...current[profileId], [field]: undefined },
    }));
  };

  const validateProfile = (profile: CustomProviderProfile) => {
    const rawErrors = getCustomProviderProfileErrors(profile, profiles);
    const errors: ProfileErrors = {};
    if (rawErrors.name) {
      errors.name = profile.name.trim()
        ? Locale.Settings.ProviderModelManager.NameUniqueError
        : Locale.Settings.ProviderModelManager.NameRequiredError;
    }
    if (rawErrors.baseUrl) {
      errors.baseUrl = Locale.Settings.ProviderModelManager.BaseUrlError;
    }
    if (rawErrors.models) {
      errors.models = Locale.Settings.ProviderModelManager.ModelsError;
    }
    return errors;
  };

  const validateProfileField = (profile: CustomProviderProfile, field: "name" | "baseUrl") => {
    const errors = validateProfile(profile);
    setProfileErrors((current) => ({
      ...current,
      [profile.id]: { ...current[profile.id], [field]: errors[field] },
    }));
  };

  const updateOverride = (
    provider: LLMModelProvider,
    model: string,
    patch: Partial<Pick<ModelOverride, "available" | "displayName">>,
  ) => {
    setOverrides((current) => {
      const index = current.models.findIndex(
        (override) => override.model === model && override.providerId === provider.id,
      );
      const nextModels = current.models.map((override) => ({ ...override }));
      const next: ModelOverride = {
        ...(index >= 0 ? nextModels[index] : {}),
        model,
        providerId: provider.id,
        providerName: provider.providerName,
        ...patch,
      };
      if (next.displayName === "") delete next.displayName;
      if (index >= 0) nextModels[index] = next;
      else nextModels.push(next);
      return { ...current, models: nextModels };
    });
  };

  const removeBuiltinManualModel = (providerId: string, model: string) => {
    setOverrides((current) => ({
      ...current,
      models: current.models.filter(
        (override) => !(override.model === model && override.providerId === providerId),
      ),
    }));
  };

  const addModel = () => {
    const model = newModelId.trim();
    if (!model) {
      setNewModelError(Locale.Settings.ProviderModelManager.ModelRequiredError);
      return;
    }
    if (selectedBuiltin) {
      if (builtinModels.some((item) => item.model === model)) {
        setNewModelError(Locale.Settings.ProviderModelManager.DuplicateModelError);
        return;
      }
      updateOverride(selectedBuiltin, model, { available: true });
    } else if (selectedProfile) {
      if (selectedProfile.models.some((item) => item.model === model)) {
        setNewModelError(Locale.Settings.ProviderModelManager.DuplicateModelError);
        return;
      }
      updateProfile(selectedProfile.id, (profile) => {
        profile.models.push({
          model,
          enabled: true,
          source: "manual",
        });
      });
      clearProfileError(selectedProfile.id, "models");
    }
    setNewModelId("");
    setNewModelError("");
  };

  const addProvider = () => {
    const profile: CustomProviderProfile = {
      id: `custom:${nanoid()}`,
      name: "",
      baseUrl: "",
      apiKey: "",
      enabled: true,
      models: [],
    };
    setProfiles((current) => [...current, profile]);
    selectProvider(profile.id);
  };

  const fetchModels = async (profile: CustomProviderProfile) => {
    const validation = validateProfile(profile);
    if (validation.name || validation.baseUrl) {
      setProfileErrors((current) => ({
        ...current,
        [profile.id]: { ...current[profile.id], ...validation },
      }));
      formRef.current
        ?.querySelector<HTMLElement>(
          `[data-profile-id="${profile.id}"][data-field="${validation.name ? "name" : "baseUrl"}"]`,
        )
        ?.focus();
      return;
    }
    setFetchingProviderId(profile.id);
    clearProfileError(profile.id, "fetch");
    try {
      const models = await createCustomProviderClient(profile).llm.models();
      updateProfile(profile.id, (draft) => {
        draft.models = mergeDiscoveredProviderModels(
          draft.models,
          models.map((model) => model.name),
        );
        draft.lastFetchedAt = Date.now();
      });
    } catch (error) {
      setProfileErrors((current) => ({
        ...current,
        [profile.id]: {
          ...current[profile.id],
          fetch: formatFetchError(error),
        },
      }));
    } finally {
      setFetchingProviderId("");
    }
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = Object.fromEntries(
      profiles
        .map((profile) => [profile.id, validateProfile(profile)] as const)
        .filter(([, profileError]) => Object.keys(profileError).length > 0),
    );
    if (Object.keys(errors).length > 0) {
      setProfileErrors((current) => ({ ...current, ...errors }));
      window.requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
      });
      return;
    }

    const savedProfiles = profiles.map((profile) => ({
      ...profile,
      name: profile.name.trim(),
      baseUrl: normalizeOpenAICompatibleBaseUrl(profile.baseUrl),
      models: profile.models.map((model) => ({
        ...model,
        model: model.model.trim(),
        displayName: model.displayName?.trim() || undefined,
      })),
    }));
    configStore.update((config) => {
      config.customModels = cloneOverrides(overrides);
    });
    accessStore.update((access) => {
      access.customProviders = cloneProfiles(savedProfiles);
    });
    props.onClose();
  };

  const confirmDelete = () => {
    if (!deleteProfile) return;
    setProfiles((current) => current.filter((profile) => profile.id !== deleteProfile.id));
    setProfileErrors((current) => {
      const next = { ...current };
      delete next[deleteProfile.id];
      return next;
    });
    if (selectedProviderId === deleteProfile.id) {
      selectProvider(builtinProviders[0]?.id ?? "");
    }
    setDeleteProviderId("");
  };

  return (
    <>
      <Modal
        title={Locale.Settings.ProviderModelManager.Title}
        onClose={props.onClose}
        className={styles["manager-modal"]}
        contentClassName={styles["manager-content"]}
        actions={[
          <button
            key="cancel"
            type="button"
            className={styles["secondary-button"]}
            onClick={props.onClose}
          >
            {Locale.Settings.ProviderModelManager.Cancel}
          </button>,
          <button key="save" type="submit" form={formId} className={styles["primary-button"]}>
            {Locale.Settings.ProviderModelManager.Save}
          </button>,
        ]}
      >
        <form id={formId} ref={formRef} onSubmit={save} className={styles.manager}>
          <aside
            className={styles.sidebar}
            aria-label={Locale.Settings.ProviderModelManager.ProviderNavigation}
          >
            <div className={styles["provider-list"]}>
              {builtinProviders.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  className={
                    selectedProviderId === provider.id ? styles["provider-active"] : styles.provider
                  }
                  onClick={() => selectProvider(provider.id)}
                >
                  <span>{provider.providerName}</span>
                  <small>{Locale.Settings.ProviderModelManager.BuiltIn}</small>
                </button>
              ))}
              {profiles.map((profile) => (
                <button
                  key={profile.id}
                  type="button"
                  className={
                    selectedProviderId === profile.id ? styles["provider-active"] : styles.provider
                  }
                  onClick={() => selectProvider(profile.id)}
                >
                  <span>{profile.name || Locale.Settings.ProviderModelManager.NewProvider}</span>
                  <small>
                    {profile.enabled
                      ? Locale.Settings.ProviderModelManager.Custom
                      : Locale.Settings.ProviderModelManager.Disabled}
                  </small>
                </button>
              ))}
            </div>
            <button type="button" className={styles["add-provider"]} onClick={addProvider}>
              {Locale.Settings.ProviderModelManager.AddProvider}
            </button>
          </aside>

          <div className={styles["mobile-provider"]}>
            <label htmlFor={`${formId}-provider`}>
              {Locale.Settings.ProviderModelManager.ProviderNavigation}
            </label>
            <div className={styles["mobile-provider-controls"]}>
              <select
                id={`${formId}-provider`}
                value={selectedProviderId}
                onChange={(event) => selectProvider(event.currentTarget.value)}
              >
                {builtinProviders.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.providerName} · {Locale.Settings.ProviderModelManager.BuiltIn}
                  </option>
                ))}
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name || Locale.Settings.ProviderModelManager.NewProvider}
                    {!profile.enabled ? ` · ${Locale.Settings.ProviderModelManager.Disabled}` : ""}
                  </option>
                ))}
              </select>
              <button type="button" onClick={addProvider}>
                {Locale.Settings.ProviderModelManager.AddProvider}
              </button>
            </div>
          </div>

          <main className={styles.details}>
            {selectedBuiltin && (
              <section aria-labelledby={`${formId}-provider-title`}>
                <header className={styles["details-header"]}>
                  <div>
                    <h2 id={`${formId}-provider-title`}>{selectedBuiltin.providerName}</h2>
                    <p>{Locale.Settings.ProviderModelManager.BuiltInDescription}</p>
                  </div>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={overrides.defaultAvailable}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setOverrides((current) => ({
                          ...current,
                          defaultAvailable: checked,
                        }));
                      }}
                    />
                    <span>{Locale.Settings.ProviderModelManager.DefaultAvailable}</span>
                  </label>
                </header>

                <ModelTools
                  formId={formId}
                  search={search}
                  setSearch={setSearch}
                  newModelId={newModelId}
                  setNewModelId={setNewModelId}
                  newModelError={newModelError}
                  clearNewModelError={() => setNewModelError("")}
                  addModel={addModel}
                />

                <div className={styles["model-list"]}>
                  {filteredBuiltinModels.length === 0 ? (
                    <p className={styles.empty}>{Locale.Settings.ProviderModelManager.NoModels}</p>
                  ) : (
                    filteredBuiltinModels.map((model) => {
                      const localOverride = findOverride(
                        overrides.models,
                        model.model,
                        selectedBuiltin.id,
                      );
                      const locked = model.locked;
                      return (
                        <div key={model.model} className={styles["model-row"]}>
                          <div className={styles["model-identity"]}>
                            <strong>{model.model}</strong>
                            <small>
                              {model.manual
                                ? Locale.Settings.ProviderModelManager.Manual
                                : Locale.Settings.ProviderModelManager.BuiltIn}
                              {locked
                                ? ` · ${Locale.Settings.ProviderModelManager.ServerControlled}`
                                : ""}
                            </small>
                          </div>
                          <label className={styles["alias-field"]}>
                            <span>{Locale.Settings.ProviderModelManager.Alias}</span>
                            <input
                              type="text"
                              value={localOverride?.displayName ?? ""}
                              placeholder={model.displayName}
                              onChange={(event) =>
                                updateOverride(selectedBuiltin, model.model, {
                                  displayName: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                          <label className={styles["enabled-field"]}>
                            <input
                              type="checkbox"
                              checked={model.enabled}
                              disabled={locked}
                              onChange={(event) =>
                                updateOverride(selectedBuiltin, model.model, {
                                  available: event.currentTarget.checked,
                                })
                              }
                            />
                            <span>{Locale.Settings.ProviderModelManager.Enabled}</span>
                          </label>
                          {model.manual && !locked && (
                            <button
                              type="button"
                              className={styles["remove-model"]}
                              onClick={() =>
                                removeBuiltinManualModel(selectedBuiltin.id, model.model)
                              }
                            >
                              {Locale.Settings.ProviderModelManager.Remove}
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            )}

            {selectedProfile && (
              <section aria-labelledby={`${formId}-profile-title`}>
                <header className={styles["details-header"]}>
                  <div>
                    <h2 id={`${formId}-profile-title`}>
                      {selectedProfile.name || Locale.Settings.ProviderModelManager.NewProvider}
                    </h2>
                    <p>{Locale.Settings.ProviderModelManager.CustomDescription}</p>
                  </div>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={selectedProfile.enabled}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        updateProfile(selectedProfile.id, (profile) => {
                          profile.enabled = checked;
                        });
                      }}
                    />
                    <span>{Locale.Settings.ProviderModelManager.Enabled}</span>
                  </label>
                </header>

                <div className={styles["profile-fields"]}>
                  <label className={styles.field}>
                    <span>{Locale.Settings.ProviderModelManager.ProfileName}</span>
                    <input
                      type="text"
                      required
                      value={selectedProfile.name}
                      data-profile-id={selectedProfile.id}
                      data-field="name"
                      aria-invalid={!!profileErrors[selectedProfile.id]?.name}
                      aria-describedby={`${formId}-${selectedProfile.id}-name-error`}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        clearProfileError(selectedProfile.id, "name");
                        updateProfile(selectedProfile.id, (profile) => {
                          profile.name = value;
                        });
                      }}
                      onBlur={() => validateProfileField(selectedProfile, "name")}
                    />
                    {profileErrors[selectedProfile.id]?.name && (
                      <small
                        id={`${formId}-${selectedProfile.id}-name-error`}
                        className={styles.error}
                      >
                        {profileErrors[selectedProfile.id]?.name}
                      </small>
                    )}
                  </label>
                  <label className={styles.field}>
                    <span>{Locale.Settings.ProviderModelManager.BaseUrl}</span>
                    <input
                      type="url"
                      required
                      value={selectedProfile.baseUrl}
                      placeholder="https://example.com/v1"
                      data-profile-id={selectedProfile.id}
                      data-field="baseUrl"
                      aria-invalid={!!profileErrors[selectedProfile.id]?.baseUrl}
                      aria-describedby={`${formId}-${selectedProfile.id}-url-error`}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        clearProfileError(selectedProfile.id, "baseUrl");
                        updateProfile(selectedProfile.id, (profile) => {
                          profile.baseUrl = value;
                        });
                      }}
                      onBlur={() => validateProfileField(selectedProfile, "baseUrl")}
                    />
                    {profileErrors[selectedProfile.id]?.baseUrl && (
                      <small
                        id={`${formId}-${selectedProfile.id}-url-error`}
                        className={styles.error}
                      >
                        {profileErrors[selectedProfile.id]?.baseUrl}
                      </small>
                    )}
                  </label>
                  <div className={styles.field}>
                    <label htmlFor={`${formId}-${selectedProfile.id}-api-key`}>
                      {Locale.Settings.ProviderModelManager.ApiKey}
                    </label>
                    <PasswordInput
                      id={`${formId}-${selectedProfile.id}-api-key`}
                      aria={Locale.Settings.ProviderModelManager.ApiKey}
                      value={selectedProfile.apiKey}
                      autoComplete="new-password"
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        updateProfile(selectedProfile.id, (profile) => {
                          profile.apiKey = value;
                        });
                      }}
                    />
                  </div>
                </div>

                <div className={styles["profile-actions"]}>
                  <button
                    type="button"
                    className={styles["secondary-button"]}
                    disabled={fetchingProviderId === selectedProfile.id}
                    onClick={() => void fetchModels(selectedProfile)}
                  >
                    {fetchingProviderId === selectedProfile.id
                      ? Locale.Settings.ProviderModelManager.Fetching
                      : Locale.Settings.ProviderModelManager.FetchModels}
                  </button>
                  <span>
                    {selectedProfile.lastFetchedAt
                      ? `${Locale.Settings.ProviderModelManager.LastFetched}: ${new Date(
                          selectedProfile.lastFetchedAt,
                        ).toLocaleString()}`
                      : Locale.Settings.ProviderModelManager.NeverFetched}
                  </span>
                  <button
                    type="button"
                    className={styles["danger-button"]}
                    onClick={() => setDeleteProviderId(selectedProfile.id)}
                  >
                    {Locale.Settings.ProviderModelManager.DeleteProvider}
                  </button>
                </div>
                {profileErrors[selectedProfile.id]?.fetch && (
                  <p className={styles.error} role="alert">
                    {profileErrors[selectedProfile.id]?.fetch}
                  </p>
                )}
                {profileErrors[selectedProfile.id]?.models && (
                  <p className={styles.error} role="alert">
                    {profileErrors[selectedProfile.id]?.models}
                  </p>
                )}

                <ModelTools
                  formId={formId}
                  search={search}
                  setSearch={setSearch}
                  newModelId={newModelId}
                  setNewModelId={setNewModelId}
                  newModelError={newModelError}
                  clearNewModelError={() => setNewModelError("")}
                  addModel={addModel}
                />

                <div className={styles["model-list"]}>
                  {filteredProfileModels.length === 0 ? (
                    <p className={styles.empty}>{Locale.Settings.ProviderModelManager.NoModels}</p>
                  ) : (
                    filteredProfileModels.map((model) => (
                      <div key={model.model} className={styles["model-row"]}>
                        <div className={styles["model-identity"]}>
                          <strong>{model.model}</strong>
                          <small>
                            {model.source === "manual"
                              ? Locale.Settings.ProviderModelManager.Manual
                              : Locale.Settings.ProviderModelManager.Remote}
                          </small>
                        </div>
                        <label className={styles["alias-field"]}>
                          <span>{Locale.Settings.ProviderModelManager.Alias}</span>
                          <input
                            type="text"
                            value={model.displayName ?? ""}
                            onChange={(event) => {
                              const value = event.currentTarget.value;
                              updateProfile(selectedProfile.id, (profile) => {
                                const target = profile.models.find(
                                  (item) => item.model === model.model,
                                );
                                if (target) {
                                  target.displayName = value || undefined;
                                }
                              });
                            }}
                          />
                        </label>
                        <label className={styles["enabled-field"]}>
                          <input
                            type="checkbox"
                            checked={model.enabled}
                            onChange={(event) => {
                              const checked = event.currentTarget.checked;
                              updateProfile(selectedProfile.id, (profile) => {
                                const target = profile.models.find(
                                  (item) => item.model === model.model,
                                );
                                if (target) {
                                  target.enabled = checked;
                                }
                              });
                            }}
                          />
                          <span>{Locale.Settings.ProviderModelManager.Enabled}</span>
                        </label>
                        <button
                          type="button"
                          className={styles["remove-model"]}
                          onClick={() =>
                            updateProfile(selectedProfile.id, (profile) => {
                              profile.models = profile.models.filter(
                                (item) => item.model !== model.model,
                              );
                            })
                          }
                        >
                          {Locale.Settings.ProviderModelManager.Remove}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}
          </main>
        </form>
      </Modal>

      {deleteProfile && (
        <Modal
          title={Locale.Settings.ProviderModelManager.DeleteTitle}
          onClose={() => setDeleteProviderId("")}
          showMaximize={false}
          actions={[
            <button
              key="cancel"
              type="button"
              className={styles["secondary-button"]}
              onClick={() => setDeleteProviderId("")}
            >
              {Locale.Settings.ProviderModelManager.Cancel}
            </button>,
            <button
              key="delete"
              type="button"
              className={styles["danger-button"]}
              onClick={confirmDelete}
            >
              {Locale.Settings.ProviderModelManager.DeleteProvider}
            </button>,
          ]}
        >
          <p>{Locale.Settings.ProviderModelManager.DeleteDescription}</p>
        </Modal>
      )}
    </>
  );
}

function ModelTools(props: {
  formId: string;
  search: string;
  setSearch: (value: string) => void;
  newModelId: string;
  setNewModelId: (value: string) => void;
  newModelError: string;
  clearNewModelError: () => void;
  addModel: () => void;
}) {
  return (
    <div className={styles.tools}>
      <label className={styles["search-field"]}>
        <span>{Locale.Settings.ProviderModelManager.Search}</span>
        <input
          type="search"
          value={props.search}
          onChange={(event) => props.setSearch(event.currentTarget.value)}
        />
      </label>
      <div className={styles["add-model-field"]}>
        <label htmlFor={`${props.formId}-new-model`}>
          {Locale.Settings.ProviderModelManager.ModelId}
        </label>
        <div>
          <input
            id={`${props.formId}-new-model`}
            type="text"
            value={props.newModelId}
            aria-invalid={!!props.newModelError}
            aria-describedby={`${props.formId}-new-model-error`}
            onChange={(event) => {
              props.clearNewModelError();
              props.setNewModelId(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                props.addModel();
              }
            }}
          />
          <button type="button" onClick={props.addModel}>
            {Locale.Settings.ProviderModelManager.AddModel}
          </button>
        </div>
        {props.newModelError && (
          <small id={`${props.formId}-new-model-error`} className={styles.error}>
            {props.newModelError}
          </small>
        )}
      </div>
    </div>
  );
}
