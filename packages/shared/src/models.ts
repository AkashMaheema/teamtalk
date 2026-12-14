export type BackendKind = "vm-mediasoup" | "cf-realtime-sfu";

export const MAX_CHANNEL_FILE_BYTES = 10 * 1024 * 1024; // 10 MB strict limit

export interface ChannelFileInfo {
  id: string;
  channelId: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  uploaderNickname: string;
  uploaderFingerprint: string;
  createdAt: number;
}

export interface ClanInfo {
  slug: string;
  name: string;
  welcomeMessage: string;
  maxClients: number; // 0 = Unlimited
  hasPassword: boolean;
  createdAt: number;
  backendKind: BackendKind;
  serverLabel: string;
}

export interface ClanAdminSummary extends ClanInfo {
  onlineCount: number;
  channelCount: number;
  suspended: boolean;
}

export interface ChannelInfo {
  id: string;
  parentId: string | null;
  name: string;
  topic: string;
  position: number;
  hasPassword: boolean;
  maxClients: number; // 0 = Unlimited
  isDefault: boolean;
  isPermanent: boolean;
  isModerated: boolean; // Requires Talk Power or BYPASS_MODERATED
  isSpacer: boolean;
  bitrate: number; // e.g. 64000 bps Opus
  fileCount?: number;
}

export interface ClanRole {
  id: string;
  name: string;
  badge: string;
  color: string;
  priority: number;
  permissions: number;
  isDefault: boolean;
  isAdmin: boolean;
}

export interface ConnectedClient {
  connectionId: string;
  identityFingerprint: string;
  nickname: string;
  channelId: string;
  roleIds: string[];
  effectivePermissions: number;
  micMuted: boolean;
  soundMuted: boolean;
  away: boolean;
  awayMessage: string;
  speaking: boolean;
  whispering: boolean;
  hasTalkPower: boolean;
  pingMs: number;
  connectedAt: number;
  cfSessionId?: string;
  cfAudioTrackName?: string;
}

export type ChatScope = "server" | "channel" | "direct";

export interface ChatMessage {
  id: string;
  scope: ChatScope;
  channelId?: string;
  targetConnectionId?: string;
  senderConnectionId: string;
  senderNickname: string;
  content: string;
  timestamp: number;
}

export interface BanRecord {
  id: string;
  identityFingerprint: string | null;
  ip: string | null;
  nickname: string;
  reason: string;
  bannedBy: string;
  expiresAt: number | null; // null = permanent
  createdAt: number;
}

export interface PrivilegeKeyInfo {
  token: string;
  roleId: string;
  roleName: string;
  description: string;
  createdAt: number;
}

export interface ConnectionBenchmarkStats {
  backendKind: BackendKind;
  serverLabel: string;
  wsRttMs: number;
  webrtcRttMs: number;
  jitterMs: number;
  packetLossPct: number;
  outboundKbps: number;
  inboundKbps: number;
  codec: string;
  candidateType: string;
  activePeers: number;
}

export interface ClanSnapshot {
  version: 1;
  exportedAt: number;
  clan: {
    slug: string;
    name: string;
    welcomeMessage: string;
    maxClients: number;
    passwordHash: string | null;
    suspended: boolean;
    createdAt: number;
  };
  channels: Array<ChannelInfo & { passwordPlain?: string | null }>;
  roles: ClanRole[];
  memberRoles: Array<{ identityFingerprint: string; roleId: string }>;
  privilegeKeys: Array<{
    token: string;
    roleId: string;
    description: string;
    createdAt: number;
  }>;
  bans: BanRecord[];
}

export interface SystemSnapshot {
  version: 1;
  exportedAt: number;
  clans: ClanSnapshot[];
}
