import { DEFAULT_SERVER_ORIGIN } from "./config";

export const APP_VERSION = "3.6.3";
export const DEFAULT_UPDATE_SERVER = DEFAULT_SERVER_ORIGIN;
const AUTO_UPDATE_KEY = "tt_auto_update_v1";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    (window.location.hostname === "tauri.localhost" ||
      Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__))
  );
}

export function getAutoUpdatePref(): boolean {
  const raw = localStorage.getItem(AUTO_UPDATE_KEY);
  return raw === null ? true : raw === "1";
}

export function setAutoUpdatePref(enabled: boolean): void {
  localStorage.setItem(AUTO_UPDATE_KEY, enabled ? "1" : "0");
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => Number(n) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return 1;
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return -1;
  }
  return 0;
}

export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  notes: string;
  downloadUrl?: string;
  isNativeUpdater: boolean;
  installAndRestart: (onProgress: (pct: number, statusText: string) => void) => Promise<void>;
}

export async function checkForTeamTalkUpdate(apiOrigin?: string): Promise<UpdateCheckResult> {
  if (isTauriRuntime()) {
    try {
      const [{ check }, { relaunch }] = await Promise.all([
        import("@tauri-apps/plugin-updater"),
        import("@tauri-apps/plugin-process"),
      ]);
      const update = await check();
      if (update) {
        return {
          available: true,
          currentVersion: update.currentVersion || APP_VERSION,
          latestVersion: update.version,
          notes: update.body || "New Team Talk release available.",
          isNativeUpdater: true,
          installAndRestart: async (onProgress) => {
            let downloaded = 0;
            let total = 0;
            await update.downloadAndInstall((event) => {
              if (event.event === "Started") {
                total = event.data.contentLength ?? 0;
                onProgress(2, "Downloading update...");
              } else if (event.event === "Progress") {
                downloaded += event.data.chunkLength;
                const pct = total > 0 ? Math.min(95, Math.round((downloaded / total) * 95)) : 50;
                onProgress(pct, `Downloading (${(downloaded / 1024 / 1024).toFixed(2)} MB)...`);
              } else if (event.event === "Finished") {
                onProgress(98, "Installing & restarting Team Talk...");
              }
            });
            onProgress(100, "Relaunching...");
            await relaunch();
          },
        };
      }
      return {
        available: false,
        currentVersion: APP_VERSION,
        latestVersion: APP_VERSION,
        notes: "You are running the latest version of Team Talk.",
        isNativeUpdater: true,
        installAndRestart: async () => {},
      };
    } catch (err) {
      // Fallback to JSON manifest check if updater endpoint isn't reachable yet
      console.warn("[Team Talk Updater] Native check fallback:", err);
    }
  }

  // Web / PWA / Fallback JSON manifest check
  const base = (apiOrigin && /^https?:\/\//i.test(apiOrigin) ? apiOrigin : "") || (isTauriRuntime() ? DEFAULT_UPDATE_SERVER : "");
  const manifestUrl = `${base}/downloads/latest.json?t=${Date.now()}`;
  const res = await fetch(manifestUrl);
  if (!res.ok) {
    return {
      available: false,
      currentVersion: APP_VERSION,
      latestVersion: APP_VERSION,
      notes: "You are running the latest version of Team Talk.",
      isNativeUpdater: false,
      installAndRestart: async () => {},
    };
  }

  const json = (await res.json()) as {
    version?: string;
    notes?: string;
    platforms?: Record<string, { url?: string }>;
  };
  const latest = json.version || APP_VERSION;
  const hasNewer = compareSemver(latest, APP_VERSION) > 0;
  const winUrl = json.platforms?.["windows-x86_64"]?.url || `${base}/downloads/Team-Talk-Windows.msi`;

  return {
    available: hasNewer,
    currentVersion: APP_VERSION,
    latestVersion: latest,
    notes: json.notes || "Latest Team Talk update.",
    downloadUrl: winUrl,
    isNativeUpdater: false,
    installAndRestart: async (onProgress) => {
      if (isTauriRuntime()) {
        window.open(winUrl, "_blank");
        return;
      }
      onProgress(40, "Refreshing Service Worker cache...");
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.update();
      }
      onProgress(100, "Reloading app...");
      window.location.reload();
    },
  };
}
