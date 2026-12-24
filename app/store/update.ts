import { FETCH_COMMIT_URL, FETCH_TAG_URL, ServiceProvider, StoreKey } from "../constant";
import { getClientConfig } from "../config/client";
import { createPersistStore } from "../utils/store";
import { clientUpdate } from "../utils";
import ChatGptIcon from "../icons/chatgpt.png";
import Locale from "../locales";
import { ClientApi } from "../client/api";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

const ONE_MINUTE = 60 * 1000;
const isApp = !!getClientConfig()?.isApp;

function formatVersionDate(t: string) {
  const d = new Date(+t);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();

  return [year.toString(), month.toString().padStart(2, "0"), day.toString().padStart(2, "0")].join(
    "",
  );
}

type VersionType = "date" | "tag";

async function getVersion(type: VersionType) {
  const response = await fetch(type === "date" ? FETCH_COMMIT_URL : FETCH_TAG_URL);
  if (!response.ok) throw Error(`Version check failed: HTTP ${response.status}`);

  const data = await response.json();
  if (!Array.isArray(data)) throw Error("Invalid version response");

  if (type === "date") {
    const date = data[0]?.commit?.author?.date;
    if (typeof date !== "string") throw Error("Invalid version response");

    return new Date(date).getTime().toString();
  }

  const tag = data[0]?.name;
  if (typeof tag !== "string") throw Error("Invalid version response");

  return tag;
}

export const useUpdateStore = createPersistStore(
  {
    versionType: "tag" as VersionType,
    lastUpdate: 0,
    version: "unknown",
    remoteVersion: "",
    used: 0,
    subscription: 0,

    lastUpdateUsage: 0,
  },
  (set, get) => ({
    formatVersion(version: string) {
      if (get().versionType === "date") {
        version = formatVersionDate(version);
      }
      return version;
    },

    async getLatestVersion(force = false) {
      const versionType = get().versionType;
      let version =
        versionType === "date" ? getClientConfig()?.commitDate : getClientConfig()?.version;

      set(() => ({ version }));

      const shouldCheck = Date.now() - get().lastUpdate > 2 * 60 * ONE_MINUTE;
      if (!force && !shouldCheck) return;

      set(() => ({
        lastUpdate: Date.now(),
      }));

      try {
        const remoteId = await getVersion(versionType);
        set(() => ({
          remoteVersion: remoteId,
        }));
        if (window.__TAURI__ && isApp) {
          let granted = await isPermissionGranted();
          if (!granted) {
            granted = (await requestPermission()) === "granted";
          }
          if (granted) {
            const isLatest = version === remoteId;
            sendNotification({
              title: "NextChat",
              body: isLatest
                ? Locale.Settings.Update.IsLatest
                : Locale.Settings.Update.FoundUpdate(`${remoteId}`),
              icon: `${ChatGptIcon.src}`,
              sound: "Default",
            });
            if (!isLatest) clientUpdate();
          }
        }
        console.log("[Got Upstream] ", remoteId);
      } catch (error) {
        console.error("[Fetch Upstream Commit Id]", error);
      }
    },

    async updateUsage(force = false) {
      // only support openai for now
      const overOneMinute = Date.now() - get().lastUpdateUsage >= ONE_MINUTE;
      if (!overOneMinute && !force) return;

      set(() => ({
        lastUpdateUsage: Date.now(),
      }));

      try {
        const api = new ClientApi(ServiceProvider.OpenAI);
        const usage = await api.llm.usage();

        if (usage) {
          set(() => ({
            used: usage.used,
            subscription: usage.total,
          }));
        }
      } catch (e) {
        console.error((e as Error).message);
      }
    },
  }),
  {
    name: StoreKey.Update,
    version: 1,
  },
);
