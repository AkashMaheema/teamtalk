import type {
  BackendKind,
  BanRecord,
  ChannelFileInfo,
  ChannelInfo,
  ChatMessage,
  ChatScope,
  ClanInfo,
  ClanRole,
  ConnectedClient,
  PrivilegeKeyInfo,
} from "./models.js";

export type WhisperTarget =
  | { kind: "channels"; channelIds: string[] }
  | { kind: "clients"; connectionIds: string[] };

// ---------------- Client -> Server Messages ----------------

export type ClientToServerMessage =
  | {
      type: "AUTH";
      nickname: string;
      identityPublicKey: string;
      identityFingerprint: string;
      serverPassword?: string;
      defaultChannelId?: string;
    }
  | {
      type: "PING";
      clientTs: number;
      measuredRttMs?: number;
    }
  | {
      type: "JOIN_CHANNEL";
      channelId: string;
      password?: string;
    }
  | {
      type: "UPDATE_SELF_STATE";
      nickname?: string;
      micMuted?: boolean;
      soundMuted?: boolean;
      away?: boolean;
      awayMessage?: string;
      speaking?: boolean;
    }
  | {
      type: "WHISPER_START";
      target: WhisperTarget;
    }
  | {
      type: "WHISPER_STOP";
    }
  | {
      type: "SEND_CHAT";
      scope: ChatScope;
      content: string;
      targetConnectionId?: string;
    }
  | {
      type: "POKE_USER";
      targetConnectionId: string;
      message: string;
    }
  | {
      type: "USE_PRIVILEGE_KEY";
      token: string;
    }
  | {
      type: "CREATE_PRIVILEGE_KEY";
      roleId: string;
      description?: string;
    }
  | {
      type: "LIST_PRIVILEGE_KEYS";
    }
  | {
      type: "DELETE_PRIVILEGE_KEY";
      token: string;
    }
  | {
      type: "SET_USER_ROLE";
      targetConnectionId: string;
      roleId: string;
      enabled: boolean;
    }
  | {
      type: "SET_TALK_POWER";
      targetConnectionId: string;
      granted: boolean;
    }
  | {
      type: "MOVE_USER";
      targetConnectionId: string;
      channelId: string;
    }
  | {
      type: "KICK_USER";
      targetConnectionId: string;
      scope: "channel" | "server";
      reason?: string;
    }
  | {
      type: "BAN_USER";
      targetConnectionId: string;
      durationSeconds: number | null; // null = permanent
      reason?: string;
    }
  | {
      type: "LIST_BANS";
    }
  | {
      type: "REMOVE_BAN";
      banId: string;
    }
  | {
      type: "CREATE_CHANNEL";
      parentId: string | null;
      name: string;
      topic?: string;
      password?: string;
      maxClients?: number;
      isPermanent?: boolean;
      isModerated?: boolean;
      isSpacer?: boolean;
      bitrate?: number;
    }
  | {
      type: "UPDATE_CHANNEL";
      channelId: string;
      name?: string;
      topic?: string;
      password?: string | null; // null clears password
      maxClients?: number;
      isDefault?: boolean;
      isPermanent?: boolean;
      isModerated?: boolean;
      bitrate?: number;
      position?: number;
    }
  | {
      type: "DELETE_CHANNEL";
      channelId: string;
    }
  | {
      type: "MOVE_CHANNEL";
      channelId: string;
      newParentId: string | null;
      newIndex: number;
    }
  | {
      type: "LIST_CHANNEL_FILES";
      channelId: string;
    }
  | {
      type: "DELETE_CHANNEL_FILE";
      channelId: string;
      fileId: string;
    }
  | {
      type: "UPDATE_CLAN_SETTINGS";
      name?: string;
      welcomeMessage?: string;
      password?: string | null;
      maxClients?: number;
    }
  // ---- Mediasoup VM Voice Signaling ----
  | {
      type: "MS_GET_ROUTER_CAPABILITIES";
      requestId: string;
    }
  | {
      type: "MS_CREATE_WEBRTC_TRANSPORT";
      requestId: string;
      direction: "send" | "recv";
    }
  | {
      type: "MS_CONNECT_WEBRTC_TRANSPORT";
      requestId: string;
      transportId: string;
      dtlsParameters: unknown;
    }
  | {
      type: "MS_PRODUCE";
      requestId: string;
      transportId: string;
      kind: "audio";
      rtpParameters: unknown;
    }
  | {
      type: "MS_CONSUME_READY";
    }
  // ---- Cloudflare Realtime SFU Signaling ----
  | {
      type: "CF_CREATE_SESSION";
      requestId: string;
    }
  | {
      type: "CF_PUBLISH_AUDIO";
      requestId: string;
      sessionId: string;
      sdpOffer: string;
      trackName: string;
    }
  | {
      type: "CF_SUBSCRIBE_TRACKS";
      requestId: string;
      sessionId: string;
      remoteTracks: Array<{ sessionId: string; trackName: string; ownerConnectionId: string }>;
    }
  | {
      type: "CF_RENEGOTIATE";
      requestId: string;
      sessionId: string;
      sdpAnswer: string;
    };

// ---------------- Server -> Client Messages ----------------

export type ServerToClientMessage =
  | {
      type: "HELLO";
      backendKind: BackendKind;
      serverLabel: string;
      clanSlug: string;
      clanName: string;
      requiresPassword: boolean;
    }
  | {
      type: "WELCOME";
      selfConnectionId: string;
      clan: ClanInfo;
      channels: ChannelInfo[];
      roles: ClanRole[];
      clients: ConnectedClient[];
      chatHistory: ChatMessage[];
      iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    }
  | {
      type: "PONG";
      clientTs: number;
      serverTs: number;
    }
  | {
      type: "ERROR";
      code: string;
      message: string;
      fatal?: boolean;
    }
  | {
      type: "CLAN_UPDATED";
      clan: ClanInfo;
    }
  | {
      type: "CHANNELS_SYNC";
      channels: ChannelInfo[];
    }
  | {
      type: "ROLES_SYNC";
      roles: ClanRole[];
    }
  | {
      type: "CLIENT_JOINED";
      client: ConnectedClient;
    }
  | {
      type: "CLIENT_UPDATED";
      client: ConnectedClient;
    }
  | {
      type: "CLIENT_LEFT";
      connectionId: string;
      reason?: string;
    }
  | {
      type: "CHAT_MESSAGE";
      message: ChatMessage;
    }
  | {
      type: "POKED";
      fromConnectionId: string;
      fromNickname: string;
      message: string;
      timestamp: number;
    }
  | {
      type: "KICKED";
      scope: "channel" | "server";
      byNickname: string;
      reason: string;
    }
  | {
      type: "PRIVILEGE_KEY_APPLIED";
      roleName: string;
    }
  | {
      type: "PRIVILEGE_KEYS_LIST";
      keys: PrivilegeKeyInfo[];
    }
  | {
      type: "BANS_LIST";
      bans: BanRecord[];
    }
  | {
      type: "CHANNEL_FILES_LIST";
      channelId: string;
      files: ChannelFileInfo[];
    }
  | {
      type: "SERVER_EVENT";
      text: string;
      timestamp: number;
    }
  // ---- Mediasoup VM Voice Responses & Push Events ----
  | {
      type: "MS_RESPONSE";
      requestId: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  | {
      type: "MS_NEW_CONSUMER";
      consumerId: string;
      producerId: string;
      peerConnectionId: string;
      kind: "audio";
      rtpParameters: unknown;
    }
  | {
      type: "MS_CONSUMER_CLOSED";
      consumerId: string;
      peerConnectionId: string;
    }
  // ---- Cloudflare Realtime SFU Responses & Push Events ----
  | {
      type: "CF_RESPONSE";
      requestId: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  | {
      type: "CF_ACTIVE_AUDIO_PEERS";
      peers: Array<{
        connectionId: string;
        sessionId: string;
        trackName: string;
      }>;
    };
