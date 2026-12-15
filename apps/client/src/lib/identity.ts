export interface StoredIdentity {
  publicKeyB64: string;
  privateKeyJwk: JsonWebKey;
  fingerprint: string;
  createdAt: number;
}

export interface BookmarkEntry {
  id: string;
  label: string;
  address: string;
  nickname: string;
  password?: string;
}

export type TransmitMode = "vad" | "ptt";
export type SoundPackMode = "voice_and_tones" | "tones_only" | "off";

export interface AudioSettings {
  inputDeviceId: string;
  outputDeviceId: string;
  transmitMode: TransmitMode;
  pttKey: string; // e.g. "KeyV" or "Mouse4" or "ControlLeft"
  whisperKey: string; // e.g. "KeyB"
  vadThreshold: number; // 0..100 (default 16)
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  soundPack: SoundPackMode;
}

const IDENTITY_KEY = "tt_identity_v1";
const NICKNAME_KEY = "tt_nickname_v1";
const BOOKMARKS_KEY = "tt_bookmarks_v1";
const USER_VOLUMES_KEY = "tt_user_volumes_v1";
const AUDIO_SETTINGS_KEY = "tt_audio_settings_v1";
const MASTER_TOKEN_KEY = "tt_master_token_v1";

function bufferToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function bufferToBase64(buf: ArrayBuffer): string {
  let bin = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export async function getOrCreateIdentity(): Promise<StoredIdentity> {
  const raw = localStorage.getItem(IDENTITY_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredIdentity;
      if (parsed.fingerprint && parsed.publicKeyB64) {
        return parsed;
      }
    } catch {
      // Regenerate below
    }
  }

  if (globalThis.crypto?.subtle) {
    const keyPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"]
    );
    const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
    const privateKeyJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
    const digest = await crypto.subtle.digest("SHA-256", spki);
    const hex = bufferToHex(digest).slice(0, 24).toUpperCase();
    const fingerprint = `TT-${hex.slice(0, 6)}-${hex.slice(6, 12)}-${hex.slice(12, 18)}-${hex.slice(18, 24)}`;

    const stored: StoredIdentity = {
      publicKeyB64: bufferToBase64(spki),
      privateKeyJwk,
      fingerprint,
      createdAt: Date.now(),
    };
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(stored));
    return stored;
  }

  // Fallback on insecure non-HTTPS plain IP testing contexts where crypto.subtle is disabled by Chromium
  const rand = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16))
    .join("")
    .toUpperCase();
  const fallback: StoredIdentity = {
    publicKeyB64: btoa(rand),
    privateKeyJwk: {},
    fingerprint: `TT-${rand.slice(0, 6)}-${rand.slice(6, 12)}-${rand.slice(12, 18)}-${rand.slice(18, 24)}`,
    createdAt: Date.now(),
  };
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(fallback));
  return fallback;
}

export function importIdentityJson(rawJson: string): StoredIdentity {
  const parsed = JSON.parse(rawJson) as StoredIdentity;
  if (!parsed.fingerprint || !parsed.publicKeyB64) {
    throw new Error("Invalid Team Talk Identity JSON");
  }
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(parsed));
  return parsed;
}

export function getSavedNickname(): string {
  return localStorage.getItem(NICKNAME_KEY) || `Soldier_${Math.floor(100 + Math.random() * 899)}`;
}

export function saveNickname(nick: string): void {
  localStorage.setItem(NICKNAME_KEY, nick.trim().slice(0, 32));
}

import { DEFAULT_SERVER_HOST } from "./config";

const DEFAULT_STARTER_BOOKMARKS: BookmarkEntry[] = DEFAULT_SERVER_HOST
  ? [
      {
        id: "default-server",
        label: DEFAULT_SERVER_HOST,
        address: DEFAULT_SERVER_HOST,
        nickname: "Player",
      },
    ]
  : [];

export function getBookmarks(): BookmarkEntry[] {
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    if (!raw) return DEFAULT_STARTER_BOOKMARKS;
    return JSON.parse(raw) as BookmarkEntry[];
  } catch {
    return DEFAULT_STARTER_BOOKMARKS;
  }
}

export function saveBookmarks(list: BookmarkEntry[]): void {
  localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list));
}

export function getUserVolumes(): Record<string, number> {
  try {
    const raw = localStorage.getItem(USER_VOLUMES_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function setUserVolumePref(identityFingerprint: string, volumePct: number): Record<string, number> {
  const all = getUserVolumes();
  all[identityFingerprint] = Math.max(0, Math.min(200, Math.round(volumePct)));
  localStorage.setItem(USER_VOLUMES_KEY, JSON.stringify(all));
  return all;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  inputDeviceId: "default",
  outputDeviceId: "default",
  transmitMode: "vad",
  pttKey: "KeyV",
  whisperKey: "KeyB",
  vadThreshold: 14,
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  soundPack: "voice_and_tones",
};

export function getAudioSettings(): AudioSettings {
  try {
    const raw = localStorage.getItem(AUDIO_SETTINGS_KEY);
    if (!raw) return DEFAULT_AUDIO_SETTINGS;
    return { ...DEFAULT_AUDIO_SETTINGS, ...(JSON.parse(raw) as Partial<AudioSettings>) };
  } catch {
    return DEFAULT_AUDIO_SETTINGS;
  }
}

export function saveAudioSettings(settings: AudioSettings): void {
  localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(settings));
}

export function getSavedMasterToken(): string {
  return localStorage.getItem(MASTER_TOKEN_KEY) || "";
}

export function saveMasterToken(token: string): void {
  localStorage.setItem(MASTER_TOKEN_KEY, token.trim());
}

/**
 * Converts user-friendly Team Talk server addresses into a WebSocket endpoint.
 * Examples:
 * - `cod4.tt.example.com` -> `wss://cod4.tt.example.com/ws`
 * - `cod4.20-191-152-251.sslip.io` -> `wss://cod4.20-191-152-251.sslip.io/ws`
 * - `20.191.152.251:3080/cod4` -> `ws://20.191.152.251:3080/ws?clan=cod4`
 * - `localhost:3080` -> `ws://localhost:3080/ws`
 */
export function buildWebSocketUrl(rawAddress: string): { wsUrl: string; displayHost: string } {
  let input = rawAddress.trim().replace(/^tt:\/\//i, "");
  if (!input) {
    const loc = window.location;
    const proto = loc.protocol === "https:" ? "wss:" : "ws:";
    const clanParam = new URLSearchParams(loc.search).get("clan");
    const qs = clanParam ? `?clan=${encodeURIComponent(clanParam)}` : "";
    return {
      wsUrl: `${proto}//${loc.host}/ws${qs}`,
      displayHost: loc.host,
    };
  }

  let explicitProto: "ws:" | "wss:" | null = null;
  if (/^wss?:\/\//i.test(input)) {
    const u = new URL(input);
    explicitProto = u.protocol.toLowerCase() as "ws:" | "wss:";
    input = `${u.host}${u.pathname}${u.search}`;
  } else if (/^https?:\/\//i.test(input)) {
    const u = new URL(input);
    explicitProto = u.protocol.toLowerCase() === "https:" ? "wss:" : "ws:";
    input = `${u.host}${u.pathname}${u.search}`;
  }

  const [hostAndPath, existingQuery] = input.split("?");
  const slashIdx = hostAndPath.indexOf("/");
  const host = slashIdx >= 0 ? hostAndPath.slice(0, slashIdx) : hostAndPath;
  const pathPart = slashIdx >= 0 ? hostAndPath.slice(slashIdx + 1).replace(/^\/+|\/+$/g, "") : "";

  const isLocalOrIp =
    host.startsWith("localhost") ||
    host.endsWith(".localhost") ||
    host.includes(":3080") ||
    host.includes(":5173") ||
    host.includes(":8787") ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(host);

  const proto = explicitProto ?? (isLocalOrIp && window.location.protocol !== "https:" ? "ws:" : isLocalOrIp ? "ws:" : "wss:");

  const params = new URLSearchParams(existingQuery || "");
  if (pathPart && pathPart !== "ws" && !params.has("clan")) {
    params.set("clan", pathPart);
  }
  const qs = params.toString() ? `?${params.toString()}` : "";
  return {
    wsUrl: `${proto}//${host}/ws${qs}`,
    displayHost: params.get("clan") ? `${host} (${params.get("clan")})` : host,
  };
}

export function buildHttpApiFromWsUrl(wsUrl: string): { origin: string; clanQuery: string } {
  const u = new URL(wsUrl);
  const httpProto = u.protocol === "wss:" ? "https:" : "http:";
  const clan = u.searchParams.get("clan");
  return {
    origin: `${httpProto}//${u.host}`,
    clanQuery: clan ? `?clan=${encodeURIComponent(clan)}` : "",
  };
}
