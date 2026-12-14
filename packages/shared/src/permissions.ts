export const Permission = {
  SPEAK: 1 << 0,
  CHAT: 1 << 1,
  POKE: 1 << 2,
  WHISPER: 1 << 3,
  JOIN_LOCKED_CHANNEL: 1 << 4,
  BYPASS_MODERATED: 1 << 5,
  GRANT_TALK_POWER: 1 << 6,
  MOVE_USER: 1 << 7,
  KICK_CHANNEL: 1 << 8,
  KICK_SERVER: 1 << 9,
  BAN_USER: 1 << 10,
  MANAGE_CHANNELS: 1 << 11,
  MANAGE_ROLES: 1 << 12,
  MANAGE_SERVER: 1 << 13,
} as const;

export type PermissionFlag = (typeof Permission)[keyof typeof Permission];

export const ALL_PERMISSIONS =
  Permission.SPEAK |
  Permission.CHAT |
  Permission.POKE |
  Permission.WHISPER |
  Permission.JOIN_LOCKED_CHANNEL |
  Permission.BYPASS_MODERATED |
  Permission.GRANT_TALK_POWER |
  Permission.MOVE_USER |
  Permission.KICK_CHANNEL |
  Permission.KICK_SERVER |
  Permission.BAN_USER |
  Permission.MANAGE_CHANNELS |
  Permission.MANAGE_ROLES |
  Permission.MANAGE_SERVER;

export const MODERATOR_PERMISSIONS =
  Permission.SPEAK |
  Permission.CHAT |
  Permission.POKE |
  Permission.WHISPER |
  Permission.BYPASS_MODERATED |
  Permission.GRANT_TALK_POWER |
  Permission.MOVE_USER |
  Permission.KICK_CHANNEL |
  Permission.KICK_SERVER |
  Permission.MANAGE_CHANNELS;

export const MEMBER_PERMISSIONS =
  Permission.SPEAK |
  Permission.CHAT |
  Permission.POKE |
  Permission.WHISPER;

export const GUEST_PERMISSIONS =
  Permission.SPEAK |
  Permission.CHAT |
  Permission.POKE;

export function hasPermission(mask: number, flag: number): boolean {
  return (mask & flag) === flag;
}

export interface DefaultRoleTemplate {
  id: string;
  name: string;
  badge: string;
  color: string;
  priority: number;
  permissions: number;
  isDefault?: boolean;
  isAdmin?: boolean;
}

export const DEFAULT_CLAN_ROLES: DefaultRoleTemplate[] = [
  {
    id: "clan-admin",
    name: "Clan Admin",
    badge: "S",
    color: "#ef4444",
    priority: 100,
    permissions: ALL_PERMISSIONS,
    isAdmin: true,
  },
  {
    id: "moderator",
    name: "Moderator",
    badge: "M",
    color: "#3b82f6",
    priority: 70,
    permissions: MODERATOR_PERMISSIONS,
  },
  {
    id: "member",
    name: "Member",
    badge: "C",
    color: "#10b981",
    priority: 40,
    permissions: MEMBER_PERMISSIONS,
  },
  {
    id: "guest",
    name: "Guest",
    badge: "G",
    color: "#9ca3af",
    priority: 10,
    permissions: GUEST_PERMISSIONS,
    isDefault: true,
  },
];
