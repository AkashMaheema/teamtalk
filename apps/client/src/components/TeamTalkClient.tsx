import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bookmark,
  FolderOpen,
  FolderPlus,
  HeadphoneOff,
  Headphones,
  KeyRound,
  LayoutGrid,
  MessageSquare,
  Mic,
  MicOff,
  Moon,
  Plug,
  PlugZap,
  Radio,
  Send,
  Settings,
  ShieldBan,
  Terminal,
  UserCheck,
  Volume2,
} from "lucide-react";
import {
  Permission,
  hasPermission,
  type BackendKind,
  type BanRecord,
  type ChannelFileInfo,
  type ChannelInfo,
  type ChatMessage,
  type ClanInfo,
  type ClanRole,
  type ClientToServerMessage,
  type ConnectedClient,
  type ConnectionBenchmarkStats,
  type PrivilegeKeyInfo,
  type ServerToClientMessage,
} from "@team-talk/shared";
import {
  buildHttpApiFromWsUrl,
  buildWebSocketUrl,
  getAudioSettings,
  getBookmarks,
  getOrCreateIdentity,
  getSavedNickname,
  getUserVolumes,
  importIdentityJson,
  saveAudioSettings,
  saveBookmarks,
  saveNickname,
  setUserVolumePref,
  type AudioSettings,
  type BookmarkEntry,
  type StoredIdentity,
} from "../lib/identity";
import { soundPack } from "../lib/sounds";
import { DEFAULT_SERVER_HOST } from "../lib/config";
import { TeamTalkAudioEngine } from "../lib/audio-pipeline";
import {
  CloudflareRealtimeVoiceAdapter,
  MediasoupVoiceAdapter,
  type VoiceTransportAdapter,
} from "../lib/voice-adapters";
import {
  ChannelTree,
  type ContextMenuTarget,
  type SelectedNode,
} from "./ChannelTree";
import {
  BanListModal,
  BookmarksModal,
  ChannelFormModal,
  ConnectModal,
  ConnectionBenchmarkModal,
  EditClanServerModal,
  PokeAlertModal,
  PrivilegeKeyModal,
  SettingsModal,
  AppsDownloadModal,
  ChannelFileBrowserModal,
  UpdateCheckerModal,
} from "./Modals";
import {
  APP_VERSION,
  checkForTeamTalkUpdate,
  getAutoUpdatePref,
  setAutoUpdatePref,
  type UpdateCheckResult,
} from "../lib/updater";

type BeforeInstallPromptEvent = Event & { prompt: () => Promise<void> };

const THEME_KEY = "tt_theme_v1";

interface HostPublicInfo {
  mode: "admin" | "clan";
  clanSlug: string | null;
  clanExists: boolean;
  clanName: string | null;
  requiresPassword: boolean;
  backendKind: BackendKind;
  serverLabel: string;
  baseDomain: string | null;
  publicClans: Array<{
    slug: string;
    name: string;
    onlineCount: number;
    maxClients: number;
    hasPassword: boolean;
  }>;
}

export const TeamTalkClient: React.FC<{
  hostInfo: HostPublicInfo | null;
  initialConnectAddress?: string;
  onOpenMasterAdmin: () => void;
}> = ({ hostInfo, initialConnectAddress, onOpenMasterAdmin }) => {
  // Local persistent user state
  const [identity, setIdentity] = useState<StoredIdentity | null>(null);
  const [nickname, setNickname] = useState<string>(() => getSavedNickname());
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>(() => getBookmarks());
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() => getAudioSettings());
  const [userVolumes, setUserVolumes] = useState<Record<string, number>>(() => getUserVolumes());

  // Connection & Clan state
  const isTauriDesktop =
    typeof window !== "undefined" &&
    (window.location.hostname === "tauri.localhost" ||
      Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__));
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [currentAddress, setCurrentAddress] = useState<string>(
    initialConnectAddress ?? (isTauriDesktop ? DEFAULT_SERVER_HOST : "")
  );
  const [selfConnectionId, setSelfConnectionId] = useState<string | null>(null);
  const [clan, setClan] = useState<ClanInfo | null>(null);
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [roles, setRoles] = useState<ClanRole[]>([]);
  const [clients, setClients] = useState<ConnectedClient[]>([]);
  const [privilegeKeys, setPrivilegeKeys] = useState<PrivilegeKeyInfo[]>([]);
  const [bans, setBans] = useState<BanRecord[]>([]);

  // Self toggles
  const [micMuted, setMicMuted] = useState(false);
  const [soundMuted, setSoundMuted] = useState(false);
  const [away, setAway] = useState(false);
  const [micLevelPct, setMicLevelPct] = useState(0);
  const [micTransmitting, setMicTransmitting] = useState(false);
  const [whisperChannelIds, setWhisperChannelIds] = useState<string[]>([]);
  const [whisperActive, setWhisperActive] = useState(false);

  // UI Selection, Context Menu & Tabs
  const [selected, setSelected] = useState<SelectedNode>({ kind: "server" });
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  const [activeBottomTab, setActiveBottomTab] = useState<"log" | "channel" | "server" | string>("log");
  const [openDmClientIds, setOpenDmClientIds] = useState<string[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [serverLogs, setServerLogs] = useState<Array<{ ts: number; text: string }>>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [incomingPokes, setIncomingPokes] = useState<
    Array<{ fromNickname: string; message: string; timestamp: number }>
  >([]);

  // TS3 look & multi-platform state
  const [theme, setTheme] = useState<"classic" | "dark">(
    () => (localStorage.getItem(THEME_KEY) as "classic" | "dark") || "classic"
  );
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"tree" | "info" | "chat">("tree");
  const [expandAllSignal, setExpandAllSignal] = useState(0);
  const [showApps, setShowApps] = useState(false);
  const [pwaPrompt, setPwaPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [mobilePttHeld, setMobilePttHeld] = useState(false);

  // Channel File Browser (<10 MB) & Auto-Update state
  const [activeWsUrl, setActiveWsUrl] = useState<string>("");
  const [channelFilesMap, setChannelFilesMap] = useState<Record<string, ChannelFileInfo[]>>({});
  const [fileBrowserChannelId, setFileBrowserChannelId] = useState<string | null>(null);

  const [showUpdater, setShowUpdater] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState<boolean>(() => getAutoUpdatePref());

  // Resizable TS3 QSplitter Pane Sizes (persisted in localStorage)
  const [treeWidthPct, setTreeWidthPct] = useState<number>(() => {
    const saved = Number(localStorage.getItem("tt_tree_width_pct_v1"));
    return Number.isFinite(saved) && saved >= 15 && saved <= 100 ? saved : 58;
  });
  const [chatHeightPx, setChatHeightPx] = useState<number>(() => {
    const saved = Number(localStorage.getItem("tt_chat_height_px_v1"));
    return Number.isFinite(saved) && saved >= 28 && saved <= 560 ? saved : 176;
  });
  const [resizingAxis, setResizingAxis] = useState<"col" | "row" | null>(null);
  const splitWorkspaceRef = useRef<HTMLDivElement | null>(null);
  const rootFrameRef = useRef<HTMLDivElement | null>(null);

  // Modals
  const [showConnect, setShowConnect] = useState(false);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [showPrivKeys, setShowPrivKeys] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showBenchmark, setShowBenchmark] = useState(false);
  const [showBans, setShowBans] = useState(false);
  const [showEditClan, setShowEditClan] = useState(false);
  const [channelModal, setChannelModal] = useState<{
    mode: "create" | "edit";
    parentId: string | null;
    initial?: ChannelInfo;
  } | null>(null);

  // Live Benchmark Stats
  const [benchmark, setBenchmark] = useState<ConnectionBenchmarkStats>({
    backendKind: hostInfo?.backendKind ?? "vm-mediasoup",
    serverLabel: hostInfo?.serverLabel ?? "Disconnected",
    wsRttMs: 0,
    webrtcRttMs: 0,
    jitterMs: 0,
    packetLossPct: 0,
    outboundKbps: 0,
    inboundKbps: 0,
    codec: "Opus 48kHz",
    candidateType: "udp",
    activePeers: 0,
  });

  // Refs for real-time callbacks
  const wsRef = useRef<WebSocket | null>(null);
  const audioEngineRef = useRef<TeamTalkAudioEngine | null>(null);
  const voiceAdapterRef = useRef<VoiceTransportAdapter | null>(null);
  const clientsRef = useRef<ConnectedClient[]>([]);
  const selfIdRef = useRef<string | null>(null);
  const audioSettingsRef = useRef<AudioSettings>(audioSettings);
  const wsRttRef = useRef<number>(0);

  clientsRef.current = clients;
  selfIdRef.current = selfConnectionId;
  audioSettingsRef.current = audioSettings;

  const addLog = (text: string) => {
    setServerLogs((prev) => [...prev.slice(-250), { ts: Date.now(), text }]);
  };

  const sendWs = (msg: ClientToServerMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  // Initialize cryptographic identity & audio engine
  useEffect(() => {
    const engine = new TeamTalkAudioEngine(audioSettings, userVolumes);
    engine.onLevelChange = (lvl, tx) => {
      setMicLevelPct(lvl);
      setMicTransmitting(tx);
    };
    engine.onSpeakingChange = (speaking) => {
      sendWs({ type: "UPDATE_SELF_STATE", speaking });
    };
    audioEngineRef.current = engine;

    void getOrCreateIdentity().then((id) => {
      setIdentity(id);
    });

    return () => {
      voiceAdapterRef.current?.close();
      wsRef.current?.close();
      engine.destroy();
    };
  }, []);

  // Auto-connect if launched with an explicit address or on an open clan subdomain
  useEffect(() => {
    if (!identity) return;
    if (initialConnectAddress) {
      void connectToClan(initialConnectAddress, nickname);
    } else if (hostInfo && hostInfo.mode === "clan" && hostInfo.clanExists) {
      if (hostInfo.requiresPassword) {
        setShowConnect(true);
      } else {
        void connectToClan("", nickname);
      }
    }
  }, [identity, initialConnectAddress]);

  const runUpdateCheck = async (manual: boolean) => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const apiOrigin = activeWsUrl ? buildHttpApiFromWsUrl(activeWsUrl).origin : undefined;
      const res = await checkForTeamTalkUpdate(apiOrigin);
      setUpdateResult(res);
      if (res.available && !manual) {
        addLog(`Software Update Available: Team Talk v${res.latestVersion} (Help → Check for Updates)`);
        setShowUpdater(true);
      }
    } catch (err) {
      if (manual) {
        setUpdateError(err instanceof Error ? err.message : "Could not reach update server");
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    if (!autoUpdateEnabled) return;
    const timer = window.setTimeout(() => {
      void runUpdateCheck(false);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  // Android / desktop PWA install prompt
  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPwaPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  // Keep phone screen/CPU awake while connected to voice (Android)
  useEffect(() => {
    if (!connected) return;
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as unknown as {
      wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> };
    };
    const acquire = () => {
      nav.wakeLock
        ?.request("screen")
        .then((l) => {
          lock = l;
        })
        .catch(() => {});
    };
    acquire();
    const onVis = () => {
      if (document.visibilityState === "visible") acquire();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      void lock?.release().catch(() => {});
    };
  }, [connected]);

  // Close context menu & menubar on outside click
  useEffect(() => {
    const closeMenu = () => {
      setContextMenu(null);
      setOpenMenu(null);
    };
    window.addEventListener("click", closeMenu);
    return () => window.removeEventListener("click", closeMenu);
  }, []);

  // Periodic WebSocket Ping + WebRTC RTP Benchmark Stats Collector
  useEffect(() => {
    if (!connected) return;
    const interval = setInterval(async () => {
      sendWs({
        type: "PING",
        clientTs: Date.now(),
        measuredRttMs: wsRttRef.current,
      });

      if (voiceAdapterRef.current) {
        const rtcStats = await voiceAdapterRef.current.collectStats();
        setBenchmark((prev) => ({
          ...prev,
          ...rtcStats,
          wsRttMs: wsRttRef.current,
        }));
      }
    }, 1500);
    return () => clearInterval(interval);
  }, [connected]);

  // Keyboard + Tauri Global Shortcut Push-to-Talk & Whisper Listeners
  useEffect(() => {
    const isTypingInInput = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || isTypingInInput(e.target)) return;
      const cfg = audioSettingsRef.current;

      if (cfg.transmitMode === "ptt" && e.code === cfg.pttKey) {
        audioEngineRef.current?.setPttHeld(true);
      } else if (e.code === cfg.whisperKey && whisperChannelIds.length > 0) {
        setWhisperActive(true);
        audioEngineRef.current?.setWhisperHeld(true);
        sendWs({ type: "WHISPER_START", target: { kind: "channels", channelIds: whisperChannelIds } });
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const cfg = audioSettingsRef.current;
      if (e.code === cfg.pttKey) {
        audioEngineRef.current?.setPttHeld(false);
      } else if (e.code === cfg.whisperKey) {
        setWhisperActive(false);
        audioEngineRef.current?.setWhisperHeld(false);
        sendWs({ type: "WHISPER_STOP" });
      }
    };

    // Custom events dispatched by Tauri v2 global OS shortcut plugin while gaming in fullscreen
    const onTauriPttDown = () => audioEngineRef.current?.setPttHeld(true);
    const onTauriPttUp = () => audioEngineRef.current?.setPttHeld(false);
    const onTauriToggleMic = () => toggleMicMute();

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("tt-global-ptt-down", onTauriPttDown);
    window.addEventListener("tt-global-ptt-up", onTauriPttUp);
    window.addEventListener("tt-global-toggle-mic", onTauriToggleMic);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("tt-global-ptt-down", onTauriPttDown);
      window.removeEventListener("tt-global-ptt-up", onTauriPttUp);
      window.removeEventListener("tt-global-toggle-mic", onTauriToggleMic);
    };
  }, [whisperChannelIds, micMuted, soundMuted]);

  const disconnectFromClan = (silent = false) => {
    voiceAdapterRef.current?.close();
    voiceAdapterRef.current = null;
    audioEngineRef.current?.stopMicrophone();
    audioEngineRef.current?.detachAllRemotePeers();
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }
    if (connected && !silent) {
      soundPack.play("disconnected", audioSettingsRef.current.soundPack);
      addLog("Disconnected from server.");
    }
    setConnected(false);
    setConnecting(false);
    setClan(null);
    setChannels([]);
    setClients([]);
    setRoles([]);
    setSelfConnectionId(null);
  };

  const connectToClan = async (rawAddress: string, chosenNick: string, serverPassword?: string) => {
    const id = identity ?? (await getOrCreateIdentity());
    disconnectFromClan(true);

    const cleanNick = chosenNick.trim() || "Player";
    setNickname(cleanNick);
    saveNickname(cleanNick);
    setShowConnect(false);
    setConnecting(true);

    const { wsUrl, displayHost } = buildWebSocketUrl(rawAddress);
    setActiveWsUrl(wsUrl);
    setCurrentAddress(displayHost);
    addLog(`Connecting to ${displayHost}...`);

    let detectedBackend: BackendKind = "vm-mediasoup";
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = async (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerToClientMessage;

      // Forward voice signaling messages to active SFU adapter
      if (
        msg.type === "MS_RESPONSE" ||
        msg.type === "MS_NEW_CONSUMER" ||
        msg.type === "MS_CONSUMER_CLOSED" ||
        msg.type === "CF_RESPONSE" ||
        msg.type === "CF_ACTIVE_AUDIO_PEERS"
      ) {
        voiceAdapterRef.current?.handleServerMessage(msg);
        return;
      }

      switch (msg.type) {
        case "HELLO": {
          detectedBackend = msg.backendKind;
          setBenchmark((prev) => ({
            ...prev,
            backendKind: msg.backendKind,
            serverLabel: msg.serverLabel,
          }));
          sendWs({
            type: "AUTH",
            nickname: cleanNick,
            identityPublicKey: id.publicKeyB64,
            identityFingerprint: id.fingerprint,
            serverPassword,
          });
          break;
        }

        case "WELCOME": {
          setConnecting(false);
          setConnected(true);
          setSelfConnectionId(msg.selfConnectionId);
          setClan(msg.clan);
          setChannels(msg.channels);
          setRoles(msg.roles);
          setClients(msg.clients);
          setMessages(msg.chatHistory);
          setSelected({ kind: "server" });
          soundPack.play("connected", audioSettingsRef.current.soundPack);
          addLog(`Connected to "${msg.clan.name}" [${msg.clan.serverLabel}]`);
          if (msg.clan.welcomeMessage) {
            addLog(`Welcome Message: ${msg.clan.welcomeMessage}`);
          }

          // Start microphone & initialize matching Voice SFU Adapter (VM Mediasoup or Cloudflare Realtime SFU)
          try {
            const engine = audioEngineRef.current!;
            engine.setMuteState(micMuted, soundMuted);
            const micTrack = await engine.startMicrophone();

            const callbacks = {
              sendSignal: (signal: ClientToServerMessage) => sendWs(signal),
              onRemoteTrack: (peerConnectionId: string, track: MediaStreamTrack) => {
                const peer = clientsRef.current.find((c) => c.connectionId === peerConnectionId);
                engine.attachRemotePeerTrack(
                  peerConnectionId,
                  peer?.identityFingerprint ?? peerConnectionId,
                  track
                );
              },
              onRemoteTrackClosed: (peerConnectionId: string) => {
                engine.detachRemotePeer(peerConnectionId);
              },
            };

            const adapter: VoiceTransportAdapter =
              detectedBackend === "cf-realtime-sfu"
                ? new CloudflareRealtimeVoiceAdapter(callbacks, msg.iceServers)
                : new MediasoupVoiceAdapter(callbacks);

            voiceAdapterRef.current = adapter;
            await adapter.start(micTrack);
            addLog(
              `Opus 48kHz voice transport active (${
                detectedBackend === "cf-realtime-sfu" ? "Cloudflare Edge SFU" : "Mediasoup UDP SFU"
              })`
            );
          } catch (micErr) {
            addLog(
              `Microphone access unavailable (${
                micErr instanceof Error ? micErr.message : "check browser mic permission"
              }) — connected in listen/chat mode.`
            );
          }
          break;
        }

        case "PONG": {
          wsRttRef.current = Math.max(1, Date.now() - msg.clientTs);
          break;
        }

        case "ERROR": {
          addLog(`Error [${msg.code}]: ${msg.message}`);
          if (msg.code === "INVALID_PASSWORD") {
            setShowConnect(true);
          }
          if (msg.fatal) {
            disconnectFromClan(true);
          }
          break;
        }

        case "CLAN_UPDATED": {
          setClan(msg.clan);
          break;
        }

        case "CHANNELS_SYNC": {
          setChannels(msg.channels);
          break;
        }

        case "ROLES_SYNC": {
          setRoles(msg.roles);
          break;
        }

        case "CLIENT_JOINED": {
          setClients((prev) => {
            const filtered = prev.filter((c) => c.connectionId !== msg.client.connectionId);
            return [...filtered, msg.client];
          });
          const me = clientsRef.current.find((c) => c.connectionId === selfIdRef.current);
          if (me && msg.client.channelId === me.channelId && msg.client.connectionId !== me.connectionId) {
            soundPack.play("user_joined", audioSettingsRef.current.soundPack);
          }
          break;
        }

        case "CLIENT_UPDATED": {
          const prevClients = clientsRef.current;
          const oldPeer = prevClients.find((c) => c.connectionId === msg.client.connectionId);
          const me = prevClients.find((c) => c.connectionId === selfIdRef.current);

          if (me && oldPeer && oldPeer.channelId !== msg.client.channelId) {
            if (msg.client.connectionId === me.connectionId) {
              soundPack.play("channel_switched", audioSettingsRef.current.soundPack);
            } else if (msg.client.channelId === me.channelId) {
              soundPack.play("user_joined", audioSettingsRef.current.soundPack);
            } else if (oldPeer.channelId === me.channelId) {
              soundPack.play("user_left", audioSettingsRef.current.soundPack);
            }
          }

          setClients((prev) =>
            prev.map((c) => (c.connectionId === msg.client.connectionId ? msg.client : c))
          );
          break;
        }

        case "CLIENT_LEFT": {
          const prevClients = clientsRef.current;
          const leaving = prevClients.find((c) => c.connectionId === msg.connectionId);
          const me = prevClients.find((c) => c.connectionId === selfIdRef.current);
          if (me && leaving && leaving.channelId === me.channelId && leaving.connectionId !== me.connectionId) {
            soundPack.play("user_left", audioSettingsRef.current.soundPack);
          }
          audioEngineRef.current?.detachRemotePeer(msg.connectionId);
          setClients((prev) => prev.filter((c) => c.connectionId !== msg.connectionId));
          break;
        }

        case "CHAT_MESSAGE": {
          setMessages((prev) => [...prev.slice(-300), msg.message]);
          if (msg.message.scope === "direct" && msg.message.senderConnectionId !== selfIdRef.current) {
            const partnerId = msg.message.senderConnectionId;
            setOpenDmClientIds((prev) => (prev.includes(partnerId) ? prev : [...prev, partnerId]));
          }
          break;
        }

        case "POKED": {
          soundPack.play("poked", audioSettingsRef.current.soundPack);
          setIncomingPokes((prev) => [
            ...prev,
            {
              fromNickname: msg.fromNickname,
              message: msg.message,
              timestamp: msg.timestamp,
            },
          ]);
          addLog(`You were poked by ${msg.fromNickname}: "${msg.message}"`);
          break;
        }

        case "KICKED": {
          addLog(`You were kicked (${msg.scope}) by ${msg.byNickname}: ${msg.reason}`);
          break;
        }

        case "PRIVILEGE_KEY_APPLIED": {
          addLog(`Privilege Key accepted! Granted server group: ${msg.roleName}`);
          break;
        }

        case "PRIVILEGE_KEYS_LIST": {
          setPrivilegeKeys(msg.keys);
          break;
        }

        case "BANS_LIST": {
          setBans(msg.bans);
          break;
        }

        case "CHANNEL_FILES_LIST": {
          setChannelFilesMap((prev) => ({ ...prev, [msg.channelId]: msg.files }));
          break;
        }

        case "SERVER_EVENT": {
          addLog(msg.text);
          break;
        }
      }
    };

    ws.onerror = () => {
      addLog(`Connection error while reaching ${displayHost}`);
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        disconnectFromClan(false);
      }
    };
  };

  // Self Computed Permissions
  const selfClient = useMemo(
    () => clients.find((c) => c.connectionId === selfConnectionId) ?? null,
    [clients, selfConnectionId]
  );
  const perms = selfClient?.effectivePermissions ?? 0;
  const canManageServer = hasPermission(perms, Permission.MANAGE_SERVER);
  const canManageChannels = hasPermission(perms, Permission.MANAGE_CHANNELS);
  const canManageRoles = hasPermission(perms, Permission.MANAGE_ROLES);
  const canMoveUsers = hasPermission(perms, Permission.MOVE_USER);
  const canKickChannel = hasPermission(perms, Permission.KICK_CHANNEL);
  const canKickServer = hasPermission(perms, Permission.KICK_SERVER);
  const canBan = hasPermission(perms, Permission.BAN_USER);
  const canGrantTalkPower = hasPermission(perms, Permission.GRANT_TALK_POWER);

  // Toolbar Actions
  const toggleMicMute = () => {
    const next = !micMuted;
    setMicMuted(next);
    audioEngineRef.current?.setMuteState(next, soundMuted);
    soundPack.play(next ? "mic_muted" : "mic_unmuted", audioSettings.soundPack);
    sendWs({ type: "UPDATE_SELF_STATE", micMuted: next, speaking: false });
  };

  const toggleSoundMute = () => {
    const next = !soundMuted;
    setSoundMuted(next);
    audioEngineRef.current?.setMuteState(micMuted, next);
    soundPack.play(next ? "sound_muted" : "sound_unmuted", audioSettings.soundPack);
    sendWs({ type: "UPDATE_SELF_STATE", soundMuted: next, speaking: false });
  };

  const toggleAway = () => {
    const next = !away;
    let awayMessage = "";
    if (next) {
      awayMessage = window.prompt("Away message (optional):", "AFK") ?? "AFK";
    }
    setAway(next);
    sendWs({ type: "UPDATE_SELF_STATE", away: next, awayMessage });
  };

  const handleJoinChannel = (ch: ChannelInfo) => {
    if (!connected || ch.isSpacer || ch.id === selfClient?.channelId) return;
    let pwd: string | undefined;
    if (ch.hasPassword && !hasPermission(perms, Permission.JOIN_LOCKED_CHANNEL)) {
      const entered = window.prompt(`Enter password for channel "${ch.name}":`);
      if (entered === null) return;
      pwd = entered;
    }
    sendWs({ type: "JOIN_CHANNEL", channelId: ch.id, password: pwd });
  };

  const handleUpdateAudioSettings = async (next: AudioSettings) => {
    setAudioSettings(next);
    saveAudioSettings(next);
    if (audioEngineRef.current) {
      const needRestart = audioEngineRef.current.updateSettings(next);
      if (needRestart && connected && voiceAdapterRef.current) {
        try {
          const newTrack = await audioEngineRef.current.startMicrophone();
          await voiceAdapterRef.current.replaceAudioTrack(newTrack);
        } catch {
          // ignore
        }
      }
    }
  };

  const handleUserVolumeChange = (fp: string, pct: number) => {
    const updated = setUserVolumePref(fp, pct);
    setUserVolumes(updated);
    audioEngineRef.current?.setPeerVolume(fp, pct);
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!connected || !chatInput.trim()) return;

    if (activeBottomTab === "channel") {
      sendWs({ type: "SEND_CHAT", scope: "channel", content: chatInput });
    } else if (activeBottomTab === "server" || activeBottomTab === "log") {
      sendWs({ type: "SEND_CHAT", scope: "server", content: chatInput });
      if (activeBottomTab === "log") setActiveBottomTab("server");
    } else if (activeBottomTab.startsWith("dm:")) {
      const targetId = activeBottomTab.slice(3);
      sendWs({ type: "SEND_CHAT", scope: "direct", targetConnectionId: targetId, content: chatInput });
    }
    setChatInput("");
  };

  // Filtered Chat Messages for Active Tab
  const activeChatMessages = useMemo(() => {
    if (activeBottomTab === "server") {
      return messages.filter((m) => m.scope === "server");
    }
    if (activeBottomTab === "channel") {
      return messages.filter((m) => m.scope === "channel" && m.channelId === selfClient?.channelId);
    }
    if (activeBottomTab.startsWith("dm:")) {
      const partnerId = activeBottomTab.slice(3);
      return messages.filter(
        (m) =>
          m.scope === "direct" &&
          ((m.senderConnectionId === partnerId && m.targetConnectionId === selfConnectionId) ||
            (m.senderConnectionId === selfConnectionId && m.targetConnectionId === partnerId))
      );
    }
    return [];
  }, [messages, activeBottomTab, selfClient?.channelId, selfConnectionId]);

  // Right Pane Inspector Data
  const inspectedChannel =
    selected.kind === "channel" ? channels.find((c) => c.id === selected.id) ?? null : null;
  const inspectedClient =
    selected.kind === "client" ? clients.find((c) => c.connectionId === selected.id) ?? null : null;

  return (
    <div
      ref={rootFrameRef}
      className={`h-[100dvh] w-screen flex flex-col overflow-hidden bg-[var(--ts-chrome-bg)] text-[var(--ts-text)] ${
        theme === "dark" ? "theme-ts3-dark" : "theme-ts3-classic"
      } ${resizingAxis === "col" ? "cursor-col-resize" : resizingAxis === "row" ? "cursor-row-resize" : ""}`}
    >
      {/* Classic TS3 Menu Bar: Connections | Bookmarks | Self | Permissions | Tools | Help */}
      <nav
        onClick={(e) => e.stopPropagation()}
        className="h-6 px-1 flex items-center gap-0.5 bg-[var(--ts-menubar-bg)] border-b border-[var(--ts-border-soft)] text-[12px] shrink-0 relative z-40"
      >
        {(
          [
            {
              id: "connections",
              label: "Connections",
              items: [
                { label: "Connect...", action: () => setShowConnect(true) },
                { label: "Disconnect", action: () => disconnectFromClan(false), disabled: !connected },
                { label: "Server Info / Connection Info", action: () => setShowBenchmark(true), disabled: !connected },
              ],
            },
            {
              id: "bookmarks",
              label: "Bookmarks",
              items: [
                { label: "Manage Bookmarks...", action: () => setShowBookmarks(true) },
                ...bookmarks.map((b) => ({
                  label: b.label,
                  action: () => void connectToClan(b.address, b.nickname, b.password),
                })),
              ],
            },
            {
              id: "self",
              label: "Self",
              items: [
                { label: micMuted ? "Unmute Microphone" : "Mute Microphone", action: () => toggleMicMute() },
                { label: soundMuted ? "Unmute Speakers" : "Mute Speakers", action: () => toggleSoundMute() },
                { label: away ? "Back (Remove Away)" : "Set Away...", action: () => toggleAway(), disabled: !connected },
              ],
            },
            {
              id: "permissions",
              label: "Permissions",
              items: [
                { label: "Use Privilege Key...", action: () => setShowPrivKeys(true), disabled: !connected },
                { label: "Ban List...", action: () => setShowBans(true), disabled: !canBan },
                { label: "Edit Virtual Server...", action: () => setShowEditClan(true), disabled: !canManageServer },
              ],
            },
            {
              id: "tools",
              label: "Tools",
              items: [
                { label: "Options...", action: () => setShowSettings(true) },
                { label: "Expand All Channels", action: () => setExpandAllSignal((n) => n + 1) },
                {
                  label: theme === "classic" ? "Theme: Switch to Dark" : "Theme: Switch to Classic TS3",
                  action: () => setTheme(theme === "classic" ? "dark" : "classic"),
                },
                {
                  label: "Reset Section Layout",
                  action: () => {
                    setTreeWidthPct(58);
                    setChatHeightPx(176);
                    localStorage.setItem("tt_tree_width_pct_v1", "58");
                    localStorage.setItem("tt_chat_height_px_v1", "176");
                  },
                },
                { label: "Master Clan Control Panel...", action: () => onOpenMasterAdmin() },
              ],
            },
            {
              id: "help",
              label: "Help",
              items: [
                {
                  label: "Check for Updates...",
                  action: () => {
                    setShowUpdater(true);
                    void runUpdateCheck(true);
                  },
                },
                { label: "Get Apps (Windows / macOS / Linux / Android)...", action: () => setShowApps(true) },
                {
                  label: "About Team Talk 3",
                  action: () =>
                    window.alert(
                      `Team Talk 3 Client v${APP_VERSION}\nZero-cost, unlimited-slot clan voice + <10 MB channel file sharing.`
                    ),
                },
              ],
            },
          ] as Array<{ id: string; label: string; items: Array<{ label: string; action: () => void; disabled?: boolean }> }>
        ).map((menu) => (
          <div key={menu.id} className="relative">
            <button
              onClick={() => setOpenMenu(openMenu === menu.id ? null : menu.id)}
              onMouseEnter={() => openMenu && setOpenMenu(menu.id)}
              className={`px-2 py-0.5 rounded-sm ${
                openMenu === menu.id ? "bg-[var(--ts-row-selected)]" : "hover:bg-[var(--ts-row-hover)]"
              } ${menu.id === "permissions" || menu.id === "tools" ? "hidden sm:block" : ""}`}
            >
              {menu.label}
            </button>
            {openMenu === menu.id && (
              <div className="absolute left-0 top-full mt-0.5 min-w-56 py-1 rounded-sm bg-[var(--ts-pane-bg)] border border-[var(--ts-border)] shadow-xl">
                {menu.items.map((item, i) => (
                  <button
                    key={i}
                    disabled={item.disabled}
                    onClick={() => {
                      setOpenMenu(null);
                      item.action();
                    }}
                    className="w-full text-left px-4 py-1 hover:bg-[var(--ts-row-selected)] disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </nav>

      {/* Top TS3 Compact Toolbar */}
      <header className="ts3-toolbar h-10 px-2 flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1.5">
          {/* Brand Logo */}
          <div className="flex items-center gap-2 pr-2.5 mr-1 border-r border-[var(--ts-border)]">
            <img
              src="/icons/logo.png"
              alt="Team Talk"
              className="w-7 h-7 object-contain drop-shadow-xs shrink-0"
            />
            <div className="leading-tight hidden sm:block">
              <div className="font-bold text-[var(--ts-text)] text-[13px]">Team Talk</div>
              <div className="text-[10px] text-[#7f8a9e]">Clan Voice Engine</div>
            </div>
          </div>

          {/* Connect / Disconnect */}
          {!connected ? (
            <button
              onClick={() => setShowConnect(true)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium text-xs"
            >
              <Plug className="w-3.5 h-3.5" />
              <span>{connecting ? "Connecting..." : "Connect"}</span>
            </button>
          ) : (
            <button
              onClick={() => disconnectFromClan(false)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-rose-600/30 hover:text-rose-200 text-xs border border-[var(--ts-border)]"
              title="Disconnect from Current Clan"
            >
              <PlugZap className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden md:inline">Disconnect</span>
            </button>
          )}

          {/* Bookmarks */}
          <button
            onClick={() => setShowBookmarks(true)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-xs border border-[var(--ts-border)]"
            title="Saved Clan Subdomain Bookmarks"
          >
            <Bookmark className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden lg:inline">Bookmarks</span>
          </button>

          <div className="h-5 w-[1px] bg-[#262d3a] mx-0.5" />

          {/* Audio Toggles */}
          <button
            onClick={toggleMicMute}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded text-xs border ${
              micMuted
                ? "bg-rose-600/25 border-rose-500/50 text-rose-200"
                : "bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border-[var(--ts-border)]"
            }`}
            title="Toggle Microphone Mute"
          >
            {micMuted ? <MicOff className="w-3.5 h-3.5 text-rose-400" /> : <Mic className="w-3.5 h-3.5 text-cyan-400" />}
            <span className="hidden xl:inline">{micMuted ? "Unmute Mic" : "Mute Mic"}</span>
          </button>

          <button
            onClick={toggleSoundMute}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded text-xs border ${
              soundMuted
                ? "bg-rose-600/25 border-rose-500/50 text-rose-200"
                : "bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border-[var(--ts-border)]"
            }`}
            title="Toggle Speaker / Headset Mute"
          >
            {soundMuted ? (
              <HeadphoneOff className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <Headphones className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span className="hidden xl:inline">{soundMuted ? "Unmute Sound" : "Mute Sound"}</span>
          </button>

          <button
            onClick={toggleAway}
            disabled={!connected}
            className={`flex items-center gap-1 px-2 py-1.5 rounded text-xs border disabled:opacity-40 ${
              away
                ? "bg-amber-500/20 border-amber-500/50 text-amber-200"
                : "bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border-[var(--ts-border)]"
            }`}
            title="Set Away Status"
          >
            <Moon className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden xl:inline">Away</span>
          </button>

          {/* Hold-to-Whisper Button */}
          {connected && (
            <button
              onMouseDown={() => {
                const targetIds =
                  whisperChannelIds.length > 0
                    ? whisperChannelIds
                    : channels.filter((c) => !c.isSpacer).map((c) => c.id);
                setWhisperActive(true);
                audioEngineRef.current?.setWhisperHeld(true);
                sendWs({ type: "WHISPER_START", target: { kind: "channels", channelIds: targetIds } });
              }}
              onMouseUp={() => {
                setWhisperActive(false);
                audioEngineRef.current?.setWhisperHeld(false);
                sendWs({ type: "WHISPER_STOP" });
              }}
              onMouseLeave={() => {
                if (whisperActive) {
                  setWhisperActive(false);
                  audioEngineRef.current?.setWhisperHeld(false);
                  sendWs({ type: "WHISPER_STOP" });
                }
              }}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded text-xs border ${
                whisperActive
                  ? "bg-amber-500 text-black font-semibold border-amber-300"
                  : "bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border-[var(--ts-border)]"
              }`}
              title="Hold to Whisper across selected target channels (or All Channels if none configured)"
            >
              <Radio className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden lg:inline">Hold Whisper</span>
            </button>
          )}

          {connected && (
            <>
              <div className="h-5 w-[1px] bg-[#262d3a] mx-0.5" />
              <button
                onClick={() => setChannelModal({ mode: "create", parentId: null })}
                className="flex items-center gap-1 px-2 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-xs border border-[var(--ts-border)]"
                title="Create Channel"
              >
                <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden lg:inline">New Channel</span>
              </button>

              <button
                onClick={() => setShowPrivKeys(true)}
                className="flex items-center gap-1 px-2 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-xs border border-[var(--ts-border)]"
                title="Use or Generate Privilege Keys"
              >
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden md:inline">Privilege Key</span>
              </button>

              {canBan && (
                <button
                  onClick={() => setShowBans(true)}
                  className="p-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border border-[var(--ts-border)]"
                  title="Clan Ban List"
                >
                  <ShieldBan className="w-3.5 h-3.5 text-rose-400" />
                </button>
              )}
            </>
          )}
        </div>

        {/* Right Toolbar Actions: Benchmark, Settings, Master Admin Panel */}
        <div className="flex items-center gap-1.5">
          {connected && (
            <button
              onClick={() => setShowBenchmark(true)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border border-[var(--ts-border)] text-xs"
              title="Open Live Voice Benchmark (Compare Azure VM vs Cloudflare Edge)"
            >
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              <span className="font-mono text-emerald-300">
                {benchmark.webrtcRttMs || benchmark.wsRttMs || 1} ms
              </span>
              <span className="hidden md:inline text-[10.5px] px-1.5 py-0.2 rounded bg-[var(--ts-btn-bg)] text-sky-300">
                {benchmark.backendKind === "cf-realtime-sfu" ? "CF Edge" : "VM SFU"}
              </span>
            </button>
          )}

          <button
            onClick={() => setTheme(theme === "classic" ? "dark" : "classic")}
            className="px-2 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border border-[var(--ts-border)] text-xs"
            title="Switch between Classic TS3 Light and TS3 Dark themes"
          >
            {theme === "classic" ? "Dark" : "Classic"}
          </button>

          <button
            onClick={() => setShowApps(true)}
            className="px-2 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border border-[var(--ts-border)] text-xs font-medium"
            title="Download / Install on Windows, macOS, Linux & Android"
          >
            Apps
          </button>

          <button
            onClick={() => setShowSettings(true)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] border border-[var(--ts-border)] text-xs"
            title="Voice, Push-To-Talk & Identity Settings"
          >
            <Settings className="w-3.5 h-3.5 text-[var(--ts-text)]" />
            <span className="hidden md:inline">Options</span>
          </button>

          <button
            onClick={onOpenMasterAdmin}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-sky-700 hover:bg-sky-600 text-white text-xs font-medium"
            title="Master Clan Control Panel — Create Separate Clans & Subdomains"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Master Clans</span>
          </button>
        </div>
      </header>

      {/* Authentic TS3 Server Connection Tab Strip */}
      <div className="h-6 px-1.5 flex items-end gap-1 bg-[var(--ts-chrome-bg)] border-b border-[var(--ts-border)] shrink-0">
        <div
          onClick={() => setSelected({ kind: "server" })}
          className="h-5 px-2.5 flex items-center gap-1.5 rounded-t bg-[var(--ts-pane-bg)] border-t border-x border-[var(--ts-border)] text-[11.5px] font-semibold cursor-pointer -mb-[1px]"
        >
          <span className={`w-2 h-2 rounded-full ${connected ? "bg-emerald-500" : "bg-slate-400"}`} />
          <span className="truncate max-w-48">
            {connected && clan ? clan.name : "No Server Connection"}
          </span>
          {connected && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                disconnectFromClan(false);
              }}
              className="ml-1 text-[var(--ts-text-muted)] hover:text-rose-500 font-bold leading-none"
              title="Disconnect Tab"
            >
              ×
            </button>
          )}
        </div>
        <button
          onClick={() => setShowConnect(true)}
          className="h-5 px-2 flex items-center rounded-t hover:bg-[var(--ts-btn-hover)] text-[var(--ts-text-muted)] text-xs font-bold"
          title="Connect to Another Clan Server"
        >
          +
        </button>
      </div>

      {/* Main Split Workspace: Left Channel Tree + Draggable TS3 Vertical Splitter + Right Info Inspector */}
      <div
        ref={splitWorkspaceRef}
        className={`${mobilePane === "chat" ? "hidden md:flex" : "flex"} flex-1 min-h-0`}
      >
        {/* Left Pane: Clan & Channel Tree */}
        <div
          style={{ "--tt-tree-w": `${treeWidthPct}%` } as React.CSSProperties}
          className={`${
            mobilePane === "tree" ? "flex" : "hidden md:flex"
          } w-full md:w-[var(--tt-tree-w)] bg-[var(--ts-pane-bg)] flex-col min-h-0 shrink-0`}
        >
          <ChannelTree
            clan={clan}
            channels={channels}
            clients={clients}
            roles={roles}
            selfConnectionId={selfConnectionId}
            selfChannelId={selfClient?.channelId ?? null}
            expandAllSignal={expandAllSignal}
            selected={selected}
            userVolumes={userVolumes}
            canMoveUsers={canMoveUsers}
            canManageChannels={canManageChannels}
            onSelect={setSelected}
            onJoinChannel={handleJoinChannel}
            onMoveClient={(connId, chId) =>
              sendWs({ type: "MOVE_USER", targetConnectionId: connId, channelId: chId })
            }
            onMoveChannel={(chId, newParentId, newIndex) =>
              sendWs({ type: "MOVE_CHANNEL", channelId: chId, newParentId, newIndex })
            }
            onOpenChannelFiles={(ch) => setFileBrowserChannelId(ch.id)}
            onContextMenu={setContextMenu}
          />
        </div>

        {/* Draggable TS3 Vertical Splitter (Tree <-> Info Frame) */}
        <div
          title="Drag to resize sections (Double-click to collapse/restore Info pane)"
          onDoubleClick={() => {
            const next = treeWidthPct > 92 ? 58 : 100;
            setTreeWidthPct(next);
            localStorage.setItem("tt_tree_width_pct_v1", String(next));
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            const target = e.currentTarget;
            target.setPointerCapture(e.pointerId);
            setResizingAxis("col");

            const onMove = (ev: PointerEvent) => {
              const box = splitWorkspaceRef.current?.getBoundingClientRect();
              if (!box || box.width <= 0) return;
              const rawPct = ((ev.clientX - box.left) / box.width) * 100;
              const clamped = rawPct > 93 ? 100 : Math.max(18, Math.min(86, Math.round(rawPct * 10) / 10));
              setTreeWidthPct(clamped);
              localStorage.setItem("tt_tree_width_pct_v1", String(clamped));
            };

            const onUp = (ev: PointerEvent) => {
              if (target.hasPointerCapture(ev.pointerId)) {
                target.releasePointerCapture(ev.pointerId);
              }
              setResizingAxis(null);
              target.removeEventListener("pointermove", onMove);
              target.removeEventListener("pointerup", onUp);
              target.removeEventListener("pointercancel", onUp);
            };

            target.addEventListener("pointermove", onMove);
            target.addEventListener("pointerup", onUp);
            target.addEventListener("pointercancel", onUp);
          }}
          className="hidden md:flex w-[5px] shrink-0 cursor-col-resize items-center justify-center bg-[var(--ts-chrome-bg)] border-x border-[var(--ts-border)] hover:bg-sky-500/30 active:bg-sky-500/50 transition-colors select-none"
        >
          <div className="flex flex-col gap-[3px] opacity-60">
            <span className="w-[2px] h-[2px] rounded-full bg-[var(--ts-text-muted)]" />
            <span className="w-[2px] h-[2px] rounded-full bg-[var(--ts-text-muted)]" />
            <span className="w-[2px] h-[2px] rounded-full bg-[var(--ts-text-muted)]" />
          </div>
        </div>

        {/* Right Pane: Classic TS3 Inspector */}
        <div
          className={`${
            mobilePane === "info"
              ? "flex w-full"
              : treeWidthPct >= 99
                ? "hidden"
                : "hidden md:flex md:flex-1"
          } min-w-0 bg-[var(--ts-info-bg)] flex-col p-4 overflow-y-auto`}
        >
          {!clan ? (
            <div className="my-auto text-center space-y-3 text-[var(--ts-text-muted)]">
              <img
                src="/icons/logo.png"
                alt="Team Talk"
                className="w-20 h-20 mx-auto object-contain drop-shadow-md"
              />
              <div className="text-[var(--ts-text)] font-semibold text-sm">Welcome to Team Talk (TT)</div>
              <p className="text-xs max-w-xs mx-auto leading-relaxed">
                Zero-cost, unlimited-slot clan voice server with dedicated clan subdomains and dual-engine hosting (Azure/AWS VM & Cloudflare Edge).
              </p>
              <div className="flex justify-center gap-2 pt-1">
                <button
                  onClick={() => setShowConnect(true)}
                  className="px-3.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                >
                  Connect to Clan
                </button>
                <button
                  onClick={onOpenMasterAdmin}
                  className="px-3.5 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-[var(--ts-text)] text-xs"
                >
                  Create New Clan
                </button>
              </div>
            </div>
          ) : selected.kind === "server" ? (
            <div className="space-y-4 text-xs">
              <div className="border-b border-[var(--ts-border)] pb-3 flex items-start justify-between">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-sky-400 font-semibold">
                    Clan Virtual Server
                  </div>
                  <h2 className="text-base font-bold text-[var(--ts-text)] mt-0.5">{clan.name}</h2>
                  <div className="text-[11px] font-mono text-[var(--ts-text-muted)] mt-0.5 selectable-text">
                    Address: {currentAddress || window.location.host}
                  </div>
                </div>
                {canManageServer && (
                  <button
                    onClick={() => setShowEditClan(true)}
                    className="px-2.5 py-1 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-[var(--ts-text)] text-xs"
                  >
                    Edit Server
                  </button>
                )}
              </div>

              {clan.welcomeMessage && (
                <div className="p-2.5 rounded bg-[var(--ts-info-card)] border border-[var(--ts-border)] text-[var(--ts-text)] selectable-text">
                  {clan.welcomeMessage}
                </div>
              )}

              <div className="space-y-2 bg-[var(--ts-info-card)] p-3 rounded border border-[var(--ts-border)]">
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Clients Online:</span>
                  <span className="text-[var(--ts-text)] font-semibold">
                    {clients.length} / {clan.maxClients === 0 ? "Unlimited (∞)" : clan.maxClients}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Channels:</span>
                  <span className="text-[var(--ts-text)]">{channels.filter((c) => !c.isSpacer).length}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Voice Engine:</span>
                  <span className="text-sky-300 font-medium">{clan.serverLabel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Live Ping / Jitter / Loss:</span>
                  <span className="text-emerald-400 font-mono">
                    {benchmark.webrtcRttMs || benchmark.wsRttMs}ms / {benchmark.jitterMs}ms /{" "}
                    {benchmark.packetLossPct}%
                  </span>
                </div>
              </div>
            </div>
          ) : inspectedChannel ? (
            <div className="space-y-4 text-xs">
              <div className="border-b border-[var(--ts-border)] pb-3 flex items-start justify-between">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-amber-400 font-semibold">
                    Channel Info
                  </div>
                  <h2 className="text-base font-bold text-[var(--ts-text)] mt-0.5">{inspectedChannel.name}</h2>
                </div>
                <div className="flex gap-1.5">
                  {!inspectedChannel.isSpacer && inspectedChannel.id !== selfClient?.channelId && (
                    <button
                      onClick={() => handleJoinChannel(inspectedChannel)}
                      className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white"
                    >
                      Join
                    </button>
                  )}
                  {!inspectedChannel.isSpacer && (
                    <button
                      onClick={() => setFileBrowserChannelId(inspectedChannel.id)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-[var(--ts-text)] border border-[var(--ts-border)]"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-amber-500" />
                      <span>Files ({inspectedChannel.fileCount ?? 0})</span>
                    </button>
                  )}
                  {canManageChannels && (
                    <button
                      onClick={() =>
                        setChannelModal({
                          mode: "edit",
                          parentId: inspectedChannel.parentId,
                          initial: inspectedChannel,
                        })
                      }
                      className="px-2.5 py-1 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-[var(--ts-text)]"
                    >
                      Edit
                    </button>
                  )}
                </div>
              </div>

              {inspectedChannel.topic && (
                <div className="p-2.5 rounded bg-[var(--ts-info-card)] border border-[var(--ts-border)] text-[var(--ts-text)]">
                  {inspectedChannel.topic}
                </div>
              )}

              <div className="space-y-2 bg-[var(--ts-info-card)] p-3 rounded border border-[var(--ts-border)]">
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Audio Codec:</span>
                  <span className="text-[var(--ts-text)]">Opus Voice (48 kHz)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Audio Bitrate:</span>
                  <span className="text-[var(--ts-text)]">{Math.round(inspectedChannel.bitrate / 1000)} kbps</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Current Clients:</span>
                  <span className="text-[var(--ts-text)]">
                    {clients.filter((u) => u.channelId === inspectedChannel.id).length} /{" "}
                    {inspectedChannel.maxClients === 0 ? "Unlimited" : inspectedChannel.maxClients}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Channel Type:</span>
                  <span className="text-[var(--ts-text)]">
                    {inspectedChannel.isDefault
                      ? "Default Lobby"
                      : inspectedChannel.isPermanent
                        ? "Permanent"
                        : "Temporary"}
                    {inspectedChannel.isModerated ? " • Moderated" : ""}
                  </span>
                </div>
              </div>
            </div>
          ) : inspectedClient ? (
            <div className="space-y-4 text-xs">
              <div className="border-b border-[var(--ts-border)] pb-3">
                <div className="text-[11px] uppercase tracking-wider text-emerald-400 font-semibold">
                  Connected Client
                </div>
                <h2 className="text-base font-bold text-[var(--ts-text)] mt-0.5 flex items-center gap-2">
                  <span>{inspectedClient.nickname}</span>
                  {inspectedClient.connectionId === selfConnectionId && (
                    <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
                      You
                    </span>
                  )}
                </h2>
                <div className="text-[11px] font-mono text-[var(--ts-text-muted)] mt-0.5 selectable-text">
                  {inspectedClient.identityFingerprint}
                </div>
              </div>

              {/* Server Groups */}
              <div>
                <div className="text-[var(--ts-text-muted)] mb-1.5">Server Groups:</div>
                <div className="flex flex-wrap gap-1.5">
                  {roles
                    .filter((r) => inspectedClient.roleIds.includes(r.id))
                    .map((r) => (
                      <span
                        key={r.id}
                        style={{ borderColor: r.color, color: r.color }}
                        className="px-2 py-0.5 rounded border bg-[var(--ts-info-card)] font-semibold text-[11px]"
                      >
                        [{r.badge}] {r.name}
                      </span>
                    ))}
                </div>
              </div>

              <div className="space-y-1.5 bg-[var(--ts-info-card)] p-3 rounded border border-[var(--ts-border)]">
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Client Ping:</span>
                  <span className="text-emerald-400 font-mono">
                    {inspectedClient.pingMs || benchmark.wsRttMs} ms
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ts-text-muted)]">Online Since:</span>
                  <span className="text-[var(--ts-text)]">
                    {new Date(inspectedClient.connectedAt).toLocaleTimeString()}
                  </span>
                </div>
              </div>

              {/* Per-User Local Volume Boost Slider (0% - 200%) */}
              {inspectedClient.connectionId !== selfConnectionId && (
                <div className="p-3 rounded bg-[var(--ts-info-card)] border border-[var(--ts-border)] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--ts-text)] font-medium flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5 text-sky-400" /> Local Volume Boost
                    </span>
                    <span className="font-mono text-amber-300">
                      {userVolumes[inspectedClient.identityFingerprint] ?? 100}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    value={userVolumes[inspectedClient.identityFingerprint] ?? 100}
                    onChange={(e) =>
                      handleUserVolumeChange(
                        inspectedClient.identityFingerprint,
                        Number(e.target.value)
                      )
                    }
                    className="w-full accent-sky-500"
                  />
                  <div className="flex justify-between text-[10.5px] text-[var(--ts-text-muted)]">
                    <button
                      onClick={() => handleUserVolumeChange(inspectedClient.identityFingerprint, 0)}
                      className="hover:text-rose-300"
                    >
                      Mute (0%)
                    </button>
                    <button
                      onClick={() => handleUserVolumeChange(inspectedClient.identityFingerprint, 100)}
                      className="hover:text-white"
                    >
                      Reset 100%
                    </button>
                    <button
                      onClick={() => handleUserVolumeChange(inspectedClient.identityFingerprint, 200)}
                      className="hover:text-emerald-300"
                    >
                      Boost 200%
                    </button>
                  </div>
                </div>
              )}

              {/* Quick Actions */}
              {inspectedClient.connectionId !== selfConnectionId && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => {
                      const msg = window.prompt(`Poke ${inspectedClient.nickname}:`, "Hey!");
                      if (msg !== null) {
                        sendWs({
                          type: "POKE_USER",
                          targetConnectionId: inspectedClient.connectionId,
                          message: msg,
                        });
                      }
                    }}
                    className="px-2.5 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/30"
                  >
                    Poke
                  </button>
                  <button
                    onClick={() => {
                      setOpenDmClientIds((prev) =>
                        prev.includes(inspectedClient.connectionId)
                          ? prev
                          : [...prev, inspectedClient.connectionId]
                      );
                      setActiveBottomTab(`dm:${inspectedClient.connectionId}`);
                    }}
                    className="px-2.5 py-1.5 rounded bg-sky-600/25 hover:bg-sky-600/40 text-sky-200 border border-sky-500/30"
                  >
                    Direct Message
                  </button>
                  {canGrantTalkPower && (
                    <button
                      onClick={() =>
                        sendWs({
                          type: "SET_TALK_POWER",
                          targetConnectionId: inspectedClient.connectionId,
                          granted: !inspectedClient.hasTalkPower,
                        })
                      }
                      className="px-2.5 py-1.5 rounded bg-[var(--ts-btn-bg)] hover:bg-[var(--ts-btn-hover)] text-emerald-300"
                    >
                      {inspectedClient.hasTalkPower ? "Revoke Talk Power" : "Grant Talk Power"}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Draggable TS3 Horizontal Splitter (Upper Workspace <-> Bottom Chat/Log Dock) */}
      <div
        title="Drag to resize Server Log & Chat height (Double-click to collapse/restore)"
        onDoubleClick={() => {
          const next = chatHeightPx <= 36 ? 176 : 29;
          setChatHeightPx(next);
          localStorage.setItem("tt_chat_height_px_v1", String(next));
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          const target = e.currentTarget;
          target.setPointerCapture(e.pointerId);
          setResizingAxis("row");

          const onMove = (ev: PointerEvent) => {
            const rootBox = rootFrameRef.current?.getBoundingClientRect();
            if (!rootBox) return;
            // Footer status bar is 24px tall
            const rawHeight = rootBox.bottom - 24 - ev.clientY;
            const maxAllowed = Math.max(160, Math.round(rootBox.height * 0.72));
            const clamped = rawHeight < 44 ? 29 : Math.max(72, Math.min(maxAllowed, Math.round(rawHeight)));
            setChatHeightPx(clamped);
            localStorage.setItem("tt_chat_height_px_v1", String(clamped));
          };

          const onUp = (ev: PointerEvent) => {
            if (target.hasPointerCapture(ev.pointerId)) {
              target.releasePointerCapture(ev.pointerId);
            }
            setResizingAxis(null);
            target.removeEventListener("pointermove", onMove);
            target.removeEventListener("pointerup", onUp);
            target.removeEventListener("pointercancel", onUp);
          };

          target.addEventListener("pointermove", onMove);
          target.addEventListener("pointerup", onUp);
          target.addEventListener("pointercancel", onUp);
        }}
        className="hidden md:flex h-[5px] shrink-0 cursor-row-resize items-center justify-center bg-[var(--ts-chrome-bg)] border-y border-[var(--ts-border)] hover:bg-sky-500/30 active:bg-sky-500/50 transition-colors select-none"
      >
        <div className="flex items-center gap-[3px] opacity-60">
          <span className="w-[2px] h-[2px] rounded-full bg-[var(--ts-text-muted)]" />
          <span className="w-[2px] h-[2px] rounded-full bg-[var(--ts-text-muted)]" />
          <span className="w-[2px] h-[2px] rounded-full bg-[var(--ts-text-muted)]" />
        </div>
      </div>

      {/* Bottom 3-Tab Server Log & Chat Dock */}
      <div
        style={{ "--tt-chat-h": `${chatHeightPx}px` } as React.CSSProperties}
        className={`${
          mobilePane === "chat" ? "flex flex-1 min-h-0" : "hidden md:flex"
        } md:h-[var(--tt-chat-h)] md:flex-none bg-[var(--ts-log-bg)] flex-col shrink-0 overflow-hidden`}
      >
        {/* Tabs */}
        <div className="flex items-center gap-1 px-2 pt-1 bg-[var(--ts-chrome-bg)] border-b border-[var(--ts-border)] overflow-x-auto">
          <button
            onClick={() => setActiveBottomTab("log")}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-t text-xs border-t border-x ${
              activeBottomTab === "log"
                ? "bg-[var(--ts-pane-bg)] border-[var(--ts-border)] text-[var(--ts-text)] font-medium"
                : "border-transparent text-[var(--ts-text-muted)] hover:text-white"
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-sky-400" /> Server Log
          </button>
          <button
            onClick={() => setActiveBottomTab("channel")}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-t text-xs border-t border-x ${
              activeBottomTab === "channel"
                ? "bg-[var(--ts-pane-bg)] border-[var(--ts-border)] text-[var(--ts-text)] font-medium"
                : "border-transparent text-[var(--ts-text-muted)] hover:text-white"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5 text-amber-400" /> Channel Chat
          </button>
          <button
            onClick={() => setActiveBottomTab("server")}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-t text-xs border-t border-x ${
              activeBottomTab === "server"
                ? "bg-[var(--ts-pane-bg)] border-[var(--ts-border)] text-[var(--ts-text)] font-medium"
                : "border-transparent text-[var(--ts-text-muted)] hover:text-white"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5 text-emerald-400" /> Clan Chat
          </button>

          {openDmClientIds.map((dmId) => {
            const peer = clients.find((c) => c.connectionId === dmId);
            const tabKey = `dm:${dmId}`;
            return (
              <button
                key={tabKey}
                onClick={() => setActiveBottomTab(tabKey)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-t text-xs border-t border-x ${
                  activeBottomTab === tabKey
                    ? "bg-[var(--ts-pane-bg)] border-[var(--ts-border)] text-sky-300 font-medium"
                    : "border-transparent text-[var(--ts-text-muted)] hover:text-white"
                }`}
              >
                <span>@{peer?.nickname ?? "Offline"}</span>
              </button>
            );
          })}
        </div>

        {/* Log / Messages Body */}
        <div className="flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[11.5px] space-y-0.5 selectable-text">
          {activeBottomTab === "log" ? (
            serverLogs.map((l, idx) => (
              <div key={idx} className="text-[var(--ts-text)]">
                <span className="text-[var(--ts-text-muted)] mr-2">&lt;{new Date(l.ts).toLocaleTimeString()}&gt;</span>
                <span>{l.text}</span>
              </div>
            ))
          ) : activeChatMessages.length === 0 ? (
            <div className="text-[var(--ts-text-muted)] italic pt-1">No messages in this tab yet.</div>
          ) : (
            activeChatMessages.map((m) => (
              <div key={m.id}>
                <span className="text-[var(--ts-text-muted)] mr-2">
                  &lt;{new Date(m.timestamp).toLocaleTimeString()}&gt;
                </span>
                <span className="font-semibold text-sky-300 mr-1.5">{m.senderNickname}:</span>
                <span className="text-[var(--ts-text)]">{m.content}</span>
              </div>
            ))
          )}
        </div>

        {/* Chat Input */}
        <form onSubmit={handleSendChat} className="flex items-center border-t border-[var(--ts-border)] px-2 py-1 gap-2">
          <input
            type="text"
            disabled={!connected}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder={
              !connected
                ? "Connect to a Clan Virtual Server to chat..."
                : activeBottomTab === "channel"
                  ? "Send message to current channel..."
                  : activeBottomTab.startsWith("dm:")
                    ? "Send private message..."
                    : "Send message to entire clan server..."
            }
            className="flex-1 bg-transparent text-xs text-[var(--ts-text)] placeholder-[var(--ts-text-subtle)] focus:outline-none px-1"
          />
          <button
            type="submit"
            disabled={!connected || !chatInput.trim()}
            className="p-1 text-sky-400 hover:text-sky-300 disabled:opacity-30"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>

      {/* Android / Mobile Bottom Bar: Tree | Info | Chat + Big Hold-To-Talk */}
      <div className="md:hidden flex items-center gap-1.5 px-2 py-1.5 bg-[var(--ts-chrome-bg)] border-t border-[var(--ts-border)] shrink-0">
        {([
          ["tree", "Channels"],
          ["info", "Info"],
          ["chat", "Chat"],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setMobilePane(key)}
            className={`px-2.5 py-2 rounded text-[12px] font-medium border ${
              mobilePane === key
                ? "bg-[var(--ts-btn-active)] border-[var(--ts-row-selected-border)]"
                : "bg-[var(--ts-btn-bg)] border-[var(--ts-border)]"
            }`}
          >
            {label}
          </button>
        ))}
        <button
          disabled={!connected}
          onTouchStart={(e) => {
            e.preventDefault();
            setMobilePttHeld(true);
            audioEngineRef.current?.setPttHeld(true);
            if (navigator.vibrate) navigator.vibrate(15);
          }}
          onTouchEnd={() => {
            setMobilePttHeld(false);
            audioEngineRef.current?.setPttHeld(false);
          }}
          onMouseDown={() => {
            setMobilePttHeld(true);
            audioEngineRef.current?.setPttHeld(true);
          }}
          onMouseUp={() => {
            setMobilePttHeld(false);
            audioEngineRef.current?.setPttHeld(false);
          }}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-md font-bold text-[13px] text-white disabled:opacity-40 ${
            mobilePttHeld ? "bg-cyan-500 shadow-[0_0_12px_#22d3ee]" : "bg-sky-700"
          }`}
        >
          <Mic className="w-4 h-4" />
          {mobilePttHeld ? "TRANSMITTING" : "Hold to Talk"}
        </button>
      </div>

      {/* Bottom Status Bar */}
      <footer className="h-6 px-3 bg-[var(--ts-chrome-bg)] border-t border-[var(--ts-border)] flex items-center justify-between text-[11px] text-[var(--ts-text-muted)] shrink-0">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${connected ? "bg-emerald-400" : "bg-slate-600"}`} />
            {connected && clan ? `Connected: ${clan.name}` : "Offline"}
          </span>
          <span className="hidden sm:inline">
            Mode:{" "}
            <strong className="text-[var(--ts-text)]">
              {audioSettings.transmitMode === "ptt" ? `PTT [${audioSettings.pttKey}]` : "Voice Activity"}
            </strong>
          </span>
          {/* Mini Live Mic Meter */}
          <div className="w-16 h-2 bg-[var(--ts-chrome-bg)] rounded overflow-hidden border border-[var(--ts-border)]">
            <div
              style={{ width: `${micLevelPct}%` }}
              className={`h-full ${micTransmitting ? "bg-cyan-400" : "bg-slate-600"}`}
            />
          </div>
        </div>

        <div className="flex items-center gap-3 font-mono">
          {selfClient && (
            <span className="flex items-center gap-1 text-[var(--ts-text)]">
              <UserCheck className="w-3 h-3 text-sky-400" /> {selfClient.nickname}
            </span>
          )}
          {connected && (
            <span>
              Ping: {benchmark.webrtcRttMs || benchmark.wsRttMs}ms • Loss: {benchmark.packetLossPct}%
            </span>
          )}
        </div>
      </footer>

      {/* Right-Click Context Menu */}
      {contextMenu && (
        <div
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 210),
            top: Math.min(contextMenu.y, window.innerHeight - 260),
          }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-52 py-1 rounded bg-[var(--ts-info-card)] border border-[var(--ts-border)] shadow-2xl text-xs text-[var(--ts-text)]"
        >
          {contextMenu.target.kind === "server" && (
            <>
              {canManageServer && (
                <button
                  onClick={() => {
                    setContextMenu(null);
                    setShowEditClan(true);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                >
                  Edit Virtual Server
                </button>
              )}
              <button
                onClick={() => {
                  setContextMenu(null);
                  setChannelModal({ mode: "create", parentId: null });
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
              >
                Create Channel
              </button>
              <button
                onClick={() => {
                  setContextMenu(null);
                  setShowPrivKeys(true);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
              >
                Privilege Keys
              </button>
              <button
                onClick={() => {
                  setContextMenu(null);
                  setShowBenchmark(true);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
              >
                Connection Info (Benchmark)
              </button>
            </>
          )}

          {contextMenu.target.kind === "channel" && (
            <>
              {!contextMenu.target.channel.isSpacer && (
                <>
                  <button
                    onClick={() => {
                      const ch = contextMenu.target.kind === "channel" ? contextMenu.target.channel : null;
                      setContextMenu(null);
                      if (ch) handleJoinChannel(ch);
                    }}
                    className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)] font-medium text-sky-500"
                  >
                    Switch to Channel
                  </button>
                  <button
                    onClick={() => {
                      const ch = contextMenu.target.kind === "channel" ? contextMenu.target.channel : null;
                      setContextMenu(null);
                      if (ch) setFileBrowserChannelId(ch.id);
                    }}
                    className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                  >
                    Open File Browser ({contextMenu.target.channel.fileCount ?? 0})
                  </button>
                </>
              )}
              <button
                onClick={() => {
                  const ch = contextMenu.target.kind === "channel" ? contextMenu.target.channel : null;
                  setContextMenu(null);
                  if (ch) setChannelModal({ mode: "create", parentId: ch.isSpacer ? null : ch.id });
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
              >
                Create Sub-Channel
              </button>
              {canManageChannels && (() => {
                const ch = contextMenu.target.channel;
                const siblings = channels
                  .filter((c) => c.parentId === ch.parentId)
                  .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
                const idx = siblings.findIndex((c) => c.id === ch.id);

                return (
                  <>
                    <button
                      onClick={() => {
                        setContextMenu(null);
                        setChannelModal({ mode: "edit", parentId: ch.parentId, initial: ch });
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                    >
                      Edit Channel
                    </button>

                    <div className="border-t border-[var(--ts-border)] my-1 pt-1">
                      <button
                        disabled={idx <= 0}
                        onClick={() => {
                          setContextMenu(null);
                          sendWs({
                            type: "MOVE_CHANNEL",
                            channelId: ch.id,
                            newParentId: ch.parentId,
                            newIndex: Math.max(0, idx - 1),
                          });
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)] disabled:opacity-40"
                      >
                        Move Channel Up ↑
                      </button>
                      <button
                        disabled={idx < 0 || idx >= siblings.length - 1}
                        onClick={() => {
                          setContextMenu(null);
                          sendWs({
                            type: "MOVE_CHANNEL",
                            channelId: ch.id,
                            newParentId: ch.parentId,
                            newIndex: idx + 1,
                          });
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)] disabled:opacity-40"
                      >
                        Move Channel Down ↓
                      </button>
                      {ch.parentId !== null && (
                        <button
                          onClick={() => {
                            setContextMenu(null);
                            const roots = channels.filter((c) => c.parentId === null && c.id !== ch.id);
                            sendWs({
                              type: "MOVE_CHANNEL",
                              channelId: ch.id,
                              newParentId: null,
                              newIndex: roots.length,
                            });
                          }}
                          className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                        >
                          Move to Top Level
                        </button>
                      )}
                    </div>

                    {!ch.isDefault && (
                      <button
                        onClick={() => {
                          setContextMenu(null);
                          if (window.confirm(`Delete channel "${ch.name}"?`)) {
                            sendWs({ type: "DELETE_CHANNEL", channelId: ch.id });
                          }
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-rose-600/30 text-rose-400"
                      >
                        Delete Channel
                      </button>
                    )}
                  </>
                );
              })()}
            </>
          )}

          {contextMenu.target.kind === "client" && (() => {
            const targetUser = contextMenu.target.client;
            const isMe = targetUser.connectionId === selfConnectionId;
            return (
              <>
                {isMe ? (
                  <button
                    onClick={() => {
                      setContextMenu(null);
                      const next = window.prompt("Change Nickname:", targetUser.nickname);
                      if (next && next.trim()) {
                        setNickname(next.trim());
                        saveNickname(next.trim());
                        sendWs({ type: "UPDATE_SELF_STATE", nickname: next.trim() });
                      }
                    }}
                    className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                  >
                    Change Nickname
                  </button>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        setContextMenu(null);
                        const msg = window.prompt(`Poke ${targetUser.nickname}:`, "Hey!");
                        if (msg !== null) {
                          sendWs({
                            type: "POKE_USER",
                            targetConnectionId: targetUser.connectionId,
                            message: msg,
                          });
                        }
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)] text-amber-300"
                    >
                      Poke Client
                    </button>
                    <button
                      onClick={() => {
                        setContextMenu(null);
                        setOpenDmClientIds((prev) =>
                          prev.includes(targetUser.connectionId)
                            ? prev
                            : [...prev, targetUser.connectionId]
                        );
                        setActiveBottomTab(`dm:${targetUser.connectionId}`);
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                    >
                      Open Text Chat
                    </button>
                    <button
                      onClick={() => {
                        setContextMenu(null);
                        const curr = userVolumes[targetUser.identityFingerprint] ?? 100;
                        handleUserVolumeChange(targetUser.identityFingerprint, curr === 0 ? 100 : 0);
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                    >
                      {(userVolumes[targetUser.identityFingerprint] ?? 100) === 0
                        ? "Unmute Locally (100%)"
                        : "Mute Locally (0%)"}
                    </button>
                  </>
                )}

                {canGrantTalkPower && (
                  <button
                    onClick={() => {
                      setContextMenu(null);
                      sendWs({
                        type: "SET_TALK_POWER",
                        targetConnectionId: targetUser.connectionId,
                        granted: !targetUser.hasTalkPower,
                      });
                    }}
                    className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                  >
                    {targetUser.hasTalkPower ? "Revoke Talk Power" : "Grant Talk Power"}
                  </button>
                )}

                {canMoveUsers && !isMe && selfClient && targetUser.channelId !== selfClient.channelId && (
                  <button
                    onClick={() => {
                      setContextMenu(null);
                      sendWs({
                        type: "MOVE_USER",
                        targetConnectionId: targetUser.connectionId,
                        channelId: selfClient.channelId,
                      });
                    }}
                    className="w-full text-left px-3 py-1.5 hover:bg-[var(--ts-row-selected)]"
                  >
                    Move to My Channel
                  </button>
                )}

                {canManageRoles && (
                  <div className="border-t border-[var(--ts-border)] my-1 pt-1">
                    <div className="px-3 py-0.5 text-[10px] uppercase text-[var(--ts-text-muted)]">Server Groups</div>
                    {roles.map((r) => {
                      const hasRole = targetUser.roleIds.includes(r.id);
                      return (
                        <button
                          key={r.id}
                          onClick={() => {
                            setContextMenu(null);
                            sendWs({
                              type: "SET_USER_ROLE",
                              targetConnectionId: targetUser.connectionId,
                              roleId: r.id,
                              enabled: !hasRole,
                            });
                          }}
                          className="w-full flex items-center justify-between px-3 py-1 hover:bg-[var(--ts-row-selected)]"
                        >
                          <span>
                            [{r.badge}] {r.name}
                          </span>
                          <span>{hasRole ? "✓" : ""}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {!isMe && (canKickChannel || canKickServer || canBan) && (
                  <div className="border-t border-[var(--ts-border)] my-1 pt-1">
                    {canKickChannel && (
                      <button
                        onClick={() => {
                          setContextMenu(null);
                          const reason = window.prompt("Kick from channel reason:", "Moved to Lobby");
                          if (reason !== null) {
                            sendWs({
                              type: "KICK_USER",
                              targetConnectionId: targetUser.connectionId,
                              scope: "channel",
                              reason,
                            });
                          }
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-rose-600/25 text-amber-200"
                      >
                        Kick from Channel
                      </button>
                    )}
                    {canKickServer && (
                      <button
                        onClick={() => {
                          setContextMenu(null);
                          const reason = window.prompt("Kick from server reason:", "Kicked by Admin");
                          if (reason !== null) {
                            sendWs({
                              type: "KICK_USER",
                              targetConnectionId: targetUser.connectionId,
                              scope: "server",
                              reason,
                            });
                          }
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-rose-600/25 text-rose-300"
                      >
                        Kick from Server
                      </button>
                    )}
                    {canBan && (
                      <button
                        onClick={() => {
                          setContextMenu(null);
                          const reason = window.prompt(`Ban ${targetUser.nickname} — Reason:`, "Rule violation");
                          if (reason === null) return;
                          const hoursRaw = window.prompt("Ban duration in hours (Enter 0 for Permanent):", "0");
                          if (hoursRaw === null) return;
                          const hours = Number(hoursRaw);
                          sendWs({
                            type: "BAN_USER",
                            targetConnectionId: targetUser.connectionId,
                            durationSeconds: hours > 0 ? Math.round(hours * 3600) : null,
                            reason,
                          });
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-rose-600/35 text-rose-400 font-medium"
                      >
                        Ban Client...
                      </button>
                    )}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {/* Modals */}
      {showConnect && (
        <ConnectModal
          initialAddress={currentAddress}
          initialNickname={nickname}
          publicClans={hostInfo?.publicClans ?? []}
          baseDomain={hostInfo?.baseDomain ?? null}
          onConnect={(addr, nick, pwd) => void connectToClan(addr, nick, pwd)}
          onClose={() => setShowConnect(false)}
        />
      )}

      {showBookmarks && (
        <BookmarksModal
          bookmarks={bookmarks}
          currentAddress={currentAddress}
          currentNickname={nickname}
          onSave={(next) => {
            setBookmarks(next);
            saveBookmarks(next);
          }}
          onConnectBookmark={(b) => {
            setShowBookmarks(false);
            void connectToClan(b.address, b.nickname, b.password);
          }}
          onClose={() => setShowBookmarks(false)}
        />
      )}

      {showPrivKeys && (
        <PrivilegeKeyModal
          canManageKeys={canManageRoles}
          roles={roles}
          existingKeys={privilegeKeys}
          onRedeem={(tok) => sendWs({ type: "USE_PRIVILEGE_KEY", token: tok })}
          onCreateKey={(roleId, description) =>
            sendWs({ type: "CREATE_PRIVILEGE_KEY", roleId, description })
          }
          onDeleteKey={(tok) => sendWs({ type: "DELETE_PRIVILEGE_KEY", token: tok })}
          onRequestList={() => sendWs({ type: "LIST_PRIVILEGE_KEYS" })}
          onClose={() => setShowPrivKeys(false)}
        />
      )}

      {channelModal && (
        <ChannelFormModal
          mode={channelModal.mode}
          parentId={channelModal.parentId}
          initial={channelModal.initial}
          canManagePermanent={canManageChannels}
          onSubmit={(data) => {
            if (channelModal.mode === "create") {
              sendWs({
                type: "CREATE_CHANNEL",
                parentId: data.parentId,
                name: data.name,
                topic: data.topic,
                password: data.password ?? undefined,
                maxClients: data.maxClients,
                isPermanent: data.isPermanent,
                isModerated: data.isModerated,
                isSpacer: data.isSpacer,
                bitrate: data.bitrate,
              });
            } else if (channelModal.initial) {
              sendWs({
                type: "UPDATE_CHANNEL",
                channelId: channelModal.initial.id,
                name: data.name,
                topic: data.topic,
                password: data.password,
                maxClients: data.maxClients,
                isPermanent: data.isPermanent,
                isModerated: data.isModerated,
                isDefault: data.isDefault,
                bitrate: data.bitrate,
              });
            }
            setChannelModal(null);
          }}
          onClose={() => setChannelModal(null)}
        />
      )}

      {showEditClan && clan && (
        <EditClanServerModal
          clan={clan}
          onSave={(patch) => {
            sendWs({
              type: "UPDATE_CLAN_SETTINGS",
              name: patch.name,
              welcomeMessage: patch.welcomeMessage,
              maxClients: patch.maxClients,
              password: patch.password,
            });
            setShowEditClan(false);
          }}
          onClose={() => setShowEditClan(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          settings={audioSettings}
          micLevelPct={micLevelPct}
          micTransmitting={micTransmitting}
          channels={channels}
          whisperChannelIds={whisperChannelIds}
          identity={identity}
          onUpdateSettings={(next) => void handleUpdateAudioSettings(next)}
          onUpdateWhisperChannels={setWhisperChannelIds}
          onImportIdentity={(raw) => {
            try {
              const imported = importIdentityJson(raw);
              setIdentity(imported);
              addLog(`Imported identity ${imported.fingerprint}. Reconnect to apply server groups.`);
            } catch (err) {
              window.alert(err instanceof Error ? err.message : "Invalid Identity JSON");
            }
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showBenchmark && (
        <ConnectionBenchmarkModal
          stats={benchmark}
          clanName={clan?.name ?? "Disconnected"}
          address={currentAddress || window.location.host}
          onClose={() => setShowBenchmark(false)}
        />
      )}

      {showBans && (
        <BanListModal
          bans={bans}
          onRemoveBan={(banId) => sendWs({ type: "REMOVE_BAN", banId })}
          onRefresh={() => sendWs({ type: "LIST_BANS" })}
          onClose={() => setShowBans(false)}
        />
      )}

      {showApps && (
        <AppsDownloadModal
          canPromptPwaInstall={Boolean(pwaPrompt)}
          onTriggerPwaInstall={() => {
            void pwaPrompt?.prompt();
            setPwaPrompt(null);
          }}
          onClose={() => setShowApps(false)}
        />
      )}

      {fileBrowserChannelId && (() => {
        const fbCh = channels.find((c) => c.id === fileBrowserChannelId);
        if (!fbCh) return null;
        const apiInfo = activeWsUrl
          ? buildHttpApiFromWsUrl(activeWsUrl)
          : { origin: "", clanQuery: "" };
        return (
          <ChannelFileBrowserModal
            channel={fbCh}
            files={channelFilesMap[fbCh.id] ?? []}
            selfConnectionId={selfConnectionId}
            selfFingerprint={identity?.fingerprint ?? ""}
            canManageChannels={canManageChannels}
            apiOrigin={apiInfo.origin}
            clanQuery={apiInfo.clanQuery}
            onRefreshFiles={() => sendWs({ type: "LIST_CHANNEL_FILES", channelId: fbCh.id })}
            onDeleteFile={(fileId) =>
              sendWs({ type: "DELETE_CHANNEL_FILE", channelId: fbCh.id, fileId })
            }
            onClose={() => setFileBrowserChannelId(null)}
          />
        );
      })()}

      {showUpdater && (
        <UpdateCheckerModal
          checking={checkingUpdate}
          result={updateResult}
          error={updateError}
          autoUpdateEnabled={autoUpdateEnabled}
          onToggleAutoUpdate={(enabled) => {
            setAutoUpdateEnabled(enabled);
            setAutoUpdatePref(enabled);
          }}
          onRecheck={() => void runUpdateCheck(true)}
          onClose={() => setShowUpdater(false)}
        />
      )}

      <PokeAlertModal pokes={incomingPokes} onClear={() => setIncomingPokes([])} />
    </div>
  );
};
