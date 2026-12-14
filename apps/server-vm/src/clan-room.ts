import crypto from "node:crypto";
import type { WebSocket } from "ws";
import {
  Permission,
  hasPermission,
  type ChannelFileInfo,
  type ChannelInfo,
  type ChatMessage,
  type ClanRole,
  type ClientToServerMessage,
  type ConnectedClient,
  type ServerToClientMessage,
  type WhisperTarget,
} from "@team-talk/shared";
import { verifyPassword, type TeamTalkDatabase } from "./db.js";
import type { MediasoupVoiceManager } from "./sfu.js";
import type { types as msTypes } from "mediasoup";

interface LiveClientState {
  ws: WebSocket;
  ip: string | null;
  authenticated: boolean;
  info: ConnectedClient;
  whisperTarget: WhisperTarget | null;
}

interface ClanRuntime {
  slug: string;
  clients: Map<string, LiveClientState>;
  chatHistory: ChatMessage[];
}

export class ClanRoomManager {
  private runtimes = new Map<string, ClanRuntime>();

  constructor(
    private readonly db: TeamTalkDatabase,
    private readonly sfu: MediasoupVoiceManager
  ) {}

  private getRuntime(clanSlug: string): ClanRuntime {
    let rt = this.runtimes.get(clanSlug);
    if (!rt) {
      rt = {
        slug: clanSlug,
        clients: new Map(),
        chatHistory: [],
      };
      this.runtimes.set(clanSlug, rt);
    }
    return rt;
  }

  public getOnlineCount(clanSlug: string): number {
    const rt = this.runtimes.get(clanSlug);
    if (!rt) return 0;
    let count = 0;
    for (const c of rt.clients.values()) {
      if (c.authenticated) count++;
    }
    return count;
  }

  public getTotalOnlineCount(): number {
    let total = 0;
    for (const slug of this.runtimes.keys()) {
      total += this.getOnlineCount(slug);
    }
    return total;
  }

  public getAuthenticatedClient(clanSlug: string, connectionId: string): ConnectedClient | null {
    const rt = this.runtimes.get(clanSlug);
    const client = rt?.clients.get(connectionId);
    if (!client || !client.authenticated) return null;
    return client.info;
  }

  public notifyChannelFileUploaded(clanSlug: string, channelId: string, file: ChannelFileInfo): void {
    const ch = this.db.listChannels(clanSlug).find((c) => c.id === channelId);
    this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
    this.broadcast(clanSlug, {
      type: "CHANNEL_FILES_LIST",
      channelId,
      files: this.db.listChannelFiles(clanSlug, channelId),
    });
    this.broadcastServerEvent(
      clanSlug,
      `${file.uploaderNickname} uploaded "${file.name}" (${(file.sizeBytes / 1024).toFixed(1)} KB) to channel "${ch?.name ?? "Channel"}"`
    );
  }

  public disconnectClan(clanSlug: string, reason: string): void {
    const rt = this.runtimes.get(clanSlug);
    if (rt) {
      for (const client of rt.clients.values()) {
        this.send(client.ws, { type: "ERROR", code: "CLAN_CLOSED", message: reason, fatal: true });
        client.ws.close();
      }
      rt.clients.clear();
      this.runtimes.delete(clanSlug);
    }
    this.sfu.deleteClanRouter(clanSlug);
  }

  public notifyClanUpdated(clanSlug: string): void {
    const row = this.db.getClanRow(clanSlug);
    if (!row) return;
    if (row.suspended) {
      this.disconnectClan(clanSlug, "This clan virtual server has been suspended by the Master Admin.");
      return;
    }
    const info = this.db.toClanInfo(row);
    this.broadcast(clanSlug, { type: "CLAN_UPDATED", clan: info });
  }

  public handleConnection(ws: WebSocket, clanSlug: string, ip: string | null): void {
    const clanRow = this.db.getClanRow(clanSlug);
    if (!clanRow) {
      this.send(ws, {
        type: "ERROR",
        code: "CLAN_NOT_FOUND",
        message: `Clan virtual server "${clanSlug}" does not exist on this Team Talk host.`,
        fatal: true,
      });
      ws.close();
      return;
    }

    if (clanRow.suspended) {
      this.send(ws, {
        type: "ERROR",
        code: "CLAN_SUSPENDED",
        message: `Clan virtual server "${clanRow.name}" is currently suspended.`,
        fatal: true,
      });
      ws.close();
      return;
    }

    const connectionId = crypto.randomUUID();
    const rt = this.getRuntime(clanSlug);

    const placeholder: LiveClientState = {
      ws,
      ip,
      authenticated: false,
      whisperTarget: null,
      info: {
        connectionId,
        identityFingerprint: "",
        nickname: "Connecting...",
        channelId: "",
        roleIds: [],
        effectivePermissions: 0,
        micMuted: false,
        soundMuted: false,
        away: false,
        awayMessage: "",
        speaking: false,
        whispering: false,
        hasTalkPower: false,
        pingMs: 0,
        connectedAt: Date.now(),
      },
    };

    rt.clients.set(connectionId, placeholder);

    this.send(ws, {
      type: "HELLO",
      backendKind: "vm-mediasoup",
      serverLabel: this.db.serverLabel,
      clanSlug: clanRow.slug,
      clanName: clanRow.name,
      requiresPassword: Boolean(clanRow.password_hash),
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as ClientToServerMessage;
        void this.handleMessage(clanSlug, connectionId, msg);
      } catch (err) {
        this.send(ws, {
          type: "ERROR",
          code: "BAD_MESSAGE",
          message: err instanceof Error ? err.message : "Malformed message",
        });
      }
    });

    ws.on("close", () => {
      this.handleDisconnect(clanSlug, connectionId);
    });
  }

  private computePermissions(roles: ClanRole[], roleIds: string[]): { mask: number; maxPriority: number } {
    let mask = 0;
    let maxPriority = 0;
    for (const r of roles) {
      if (roleIds.includes(r.id)) {
        mask |= r.permissions;
        if (r.priority > maxPriority) maxPriority = r.priority;
      }
    }
    return { mask, maxPriority };
  }

  private async handleMessage(clanSlug: string, connectionId: string, msg: ClientToServerMessage): Promise<void> {
    const rt = this.runtimes.get(clanSlug);
    const client = rt?.clients.get(connectionId);
    if (!rt || !client) return;

    if (msg.type === "PING") {
      if (typeof msg.measuredRttMs === "number" && msg.measuredRttMs >= 0 && client.authenticated) {
        const rounded = Math.round(msg.measuredRttMs);
        if (Math.abs(client.info.pingMs - rounded) >= 3) {
          client.info.pingMs = rounded;
          this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
        }
      }
      this.send(client.ws, { type: "PONG", clientTs: msg.clientTs, serverTs: Date.now() });
      return;
    }

    if (msg.type === "AUTH") {
      if (client.authenticated) return;
      const clanRow = this.db.getClanRow(clanSlug);
      if (!clanRow || clanRow.suspended) {
        this.send(client.ws, { type: "ERROR", code: "CLAN_UNAVAILABLE", message: "Clan unavailable", fatal: true });
        client.ws.close();
        return;
      }

      const fp = (msg.identityFingerprint || "").trim().slice(0, 64) || crypto.randomUUID();
      const activeBan = this.db.checkActiveBan(clanSlug, fp, client.ip);
      if (activeBan) {
        const until = activeBan.expiresAt ? `until ${new Date(activeBan.expiresAt).toLocaleString()}` : "permanently";
        this.send(client.ws, {
          type: "ERROR",
          code: "BANNED",
          message: `You are banned ${until}. Reason: ${activeBan.reason || "No reason given"}`,
          fatal: true,
        });
        client.ws.close();
        return;
      }

      const roles = this.db.listRoles(clanSlug);
      const roleIds = this.db.getMemberRoleIds(clanSlug, fp);
      const { mask } = this.computePermissions(roles, roleIds);
      const isClanAdmin = hasPermission(mask, Permission.MANAGE_SERVER);

      // Enforce virtual server password (unless Clan Admin)
      if (!isClanAdmin && clanRow.password_hash && !verifyPassword(msg.serverPassword ?? "", clanRow.password_hash)) {
        this.send(client.ws, {
          type: "ERROR",
          code: "INVALID_PASSWORD",
          message: "Invalid server password.",
          fatal: true,
        });
        client.ws.close();
        return;
      }

      // Enforce maxClients (0 = Unlimited; Clan Admins can always enter)
      const currentOnline = this.getOnlineCount(clanSlug);
      if (clanRow.max_clients > 0 && currentOnline >= clanRow.max_clients && !isClanAdmin) {
        this.send(client.ws, {
          type: "ERROR",
          code: "SERVER_FULL",
          message: `Server is full (${currentOnline}/${clanRow.max_clients} clients).`,
          fatal: true,
        });
        client.ws.close();
        return;
      }

      const channels = this.db.listChannels(clanSlug);
      const defaultCh =
        (msg.defaultChannelId && channels.find((c) => c.id === msg.defaultChannelId && !c.isSpacer && !c.hasPassword)) ||
        channels.find((c) => c.isDefault && !c.isSpacer) ||
        channels.find((c) => !c.isSpacer)!;

      let baseNick = (msg.nickname || "Player").trim().slice(0, 32) || "Player";
      const takenNicks = new Set(
        Array.from(rt.clients.values())
          .filter((c) => c.authenticated)
          .map((c) => c.info.nickname.toLowerCase())
      );
      if (takenNicks.has(baseNick.toLowerCase())) {
        let suffix = 1;
        while (takenNicks.has(`${baseNick} (${suffix})`.toLowerCase())) suffix++;
        baseNick = `${baseNick} (${suffix})`;
      }

      client.authenticated = true;
      client.info = {
        connectionId,
        identityFingerprint: fp,
        nickname: baseNick,
        channelId: defaultCh.id,
        roleIds,
        effectivePermissions: mask,
        micMuted: false,
        soundMuted: false,
        away: false,
        awayMessage: "",
        speaking: false,
        whispering: false,
        hasTalkPower: hasPermission(mask, Permission.BYPASS_MODERATED),
        pingMs: 0,
        connectedAt: Date.now(),
      };

      const onlineClients = Array.from(rt.clients.values())
        .filter((c) => c.authenticated)
        .map((c) => c.info);

      this.send(client.ws, {
        type: "WELCOME",
        selfConnectionId: connectionId,
        clan: this.db.toClanInfo(clanRow),
        channels,
        roles,
        clients: onlineClients,
        chatHistory: rt.chatHistory.slice(-100),
      });

      this.broadcast(
        clanSlug,
        { type: "CLIENT_JOINED", client: client.info },
        connectionId
      );
      this.broadcastServerEvent(clanSlug, `${client.info.nickname} connected to ${clanRow.name}`);
      return;
    }

    if (!client.authenticated) {
      this.send(client.ws, { type: "ERROR", code: "UNAUTHENTICATED", message: "Authenticate first" });
      return;
    }

    // ---- Authenticated Commands ----
    switch (msg.type) {
      case "JOIN_CHANNEL": {
        const channels = this.db.listChannels(clanSlug);
        const target = channels.find((c) => c.id === msg.channelId);
        if (!target || target.isSpacer) {
          this.send(client.ws, { type: "ERROR", code: "INVALID_CHANNEL", message: "Cannot join spacer or missing channel" });
          return;
        }
        if (target.id === client.info.channelId) return;

        const canBypass = hasPermission(client.info.effectivePermissions, Permission.JOIN_LOCKED_CHANNEL);
        if (target.hasPassword && !canBypass && !this.db.checkChannelPassword(clanSlug, target.id, msg.password)) {
          this.send(client.ws, { type: "ERROR", code: "CHANNEL_PASSWORD", message: "Incorrect channel password" });
          return;
        }

        if (target.maxClients > 0 && !canBypass) {
          const inChannel = Array.from(rt.clients.values()).filter(
            (c) => c.authenticated && c.info.channelId === target.id
          ).length;
          if (inChannel >= target.maxClients) {
            this.send(client.ws, { type: "ERROR", code: "CHANNEL_FULL", message: "Channel is full" });
            return;
          }
        }

        const prevChannelId = client.info.channelId;
        client.info.channelId = target.id;
        client.info.speaking = false;
        client.info.hasTalkPower = hasPermission(client.info.effectivePermissions, Permission.BYPASS_MODERATED);
        this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
        this.cleanupTemporaryChannelIfEmpty(clanSlug, prevChannelId);
        await this.reconcileVoice(clanSlug);
        return;
      }

      case "UPDATE_SELF_STATE": {
        let routingChanged = false;
        if (msg.nickname !== undefined) {
          const clean = msg.nickname.trim().slice(0, 32);
          if (clean && clean !== client.info.nickname) {
            const old = client.info.nickname;
            client.info.nickname = clean;
            this.broadcastServerEvent(clanSlug, `${old} is now known as ${clean}`);
          }
        }
        if (msg.micMuted !== undefined) client.info.micMuted = msg.micMuted;
        if (msg.soundMuted !== undefined && msg.soundMuted !== client.info.soundMuted) {
          client.info.soundMuted = msg.soundMuted;
          routingChanged = true;
        }
        if (msg.away !== undefined) client.info.away = msg.away;
        if (msg.awayMessage !== undefined) client.info.awayMessage = msg.awayMessage.slice(0, 80);
        if (msg.speaking !== undefined) {
          // Check moderated channel talk power
          const ch = this.db.listChannels(clanSlug).find((c) => c.id === client.info.channelId);
          const allowedToSpeak =
            hasPermission(client.info.effectivePermissions, Permission.SPEAK) &&
            (!ch?.isModerated || client.info.hasTalkPower || hasPermission(client.info.effectivePermissions, Permission.BYPASS_MODERATED));
          client.info.speaking = allowedToSpeak ? msg.speaking : false;
        }

        this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
        if (routingChanged) {
          await this.reconcileVoice(clanSlug);
        }
        return;
      }

      case "WHISPER_START": {
        if (!hasPermission(client.info.effectivePermissions, Permission.WHISPER)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Whisper permission" });
          return;
        }
        client.whisperTarget = msg.target;
        client.info.whispering = true;
        this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
        await this.reconcileVoice(clanSlug);
        return;
      }

      case "WHISPER_STOP": {
        if (client.whisperTarget || client.info.whispering) {
          client.whisperTarget = null;
          client.info.whispering = false;
          this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
          await this.reconcileVoice(clanSlug);
        }
        return;
      }

      case "SEND_CHAT": {
        if (!hasPermission(client.info.effectivePermissions, Permission.CHAT)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Chat permission" });
          return;
        }
        const content = msg.content.trim().slice(0, 1000);
        if (!content) return;

        const chatMsg: ChatMessage = {
          id: crypto.randomUUID(),
          scope: msg.scope,
          channelId: msg.scope === "channel" ? client.info.channelId : undefined,
          targetConnectionId: msg.scope === "direct" ? msg.targetConnectionId : undefined,
          senderConnectionId: connectionId,
          senderNickname: client.info.nickname,
          content,
          timestamp: Date.now(),
        };

        if (msg.scope === "server") {
          rt.chatHistory.push(chatMsg);
          if (rt.chatHistory.length > 200) rt.chatHistory.shift();
          this.broadcast(clanSlug, { type: "CHAT_MESSAGE", message: chatMsg });
        } else if (msg.scope === "channel") {
          for (const c of rt.clients.values()) {
            if (c.authenticated && c.info.channelId === client.info.channelId) {
              this.send(c.ws, { type: "CHAT_MESSAGE", message: chatMsg });
            }
          }
        } else if (msg.scope === "direct" && msg.targetConnectionId) {
          const target = rt.clients.get(msg.targetConnectionId);
          this.send(client.ws, { type: "CHAT_MESSAGE", message: chatMsg });
          if (target && target.authenticated && target.info.connectionId !== connectionId) {
            this.send(target.ws, { type: "CHAT_MESSAGE", message: chatMsg });
          }
        }
        return;
      }

      case "POKE_USER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.POKE)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Poke permission" });
          return;
        }
        const target = rt.clients.get(msg.targetConnectionId);
        if (!target || !target.authenticated) return;
        this.send(target.ws, {
          type: "POKED",
          fromConnectionId: connectionId,
          fromNickname: client.info.nickname,
          message: msg.message.trim().slice(0, 200) || "Hey!",
          timestamp: Date.now(),
        });
        return;
      }

      case "USE_PRIVILEGE_KEY": {
        try {
          const role = this.db.redeemPrivilegeKey(clanSlug, msg.token, client.info.identityFingerprint);
          const roles = this.db.listRoles(clanSlug);
          const roleIds = this.db.getMemberRoleIds(clanSlug, client.info.identityFingerprint);
          const { mask } = this.computePermissions(roles, roleIds);
          client.info.roleIds = roleIds;
          client.info.effectivePermissions = mask;
          client.info.hasTalkPower = client.info.hasTalkPower || hasPermission(mask, Permission.BYPASS_MODERATED);

          this.send(client.ws, { type: "PRIVILEGE_KEY_APPLIED", roleName: role.name });
          this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
          this.broadcastServerEvent(clanSlug, `${client.info.nickname} used a Privilege Key and gained "${role.name}"`);
          await this.reconcileVoice(clanSlug);
        } catch (err) {
          this.send(client.ws, {
            type: "ERROR",
            code: "INVALID_KEY",
            message: err instanceof Error ? err.message : "Invalid Privilege Key",
          });
        }
        return;
      }

      case "CREATE_PRIVILEGE_KEY": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Roles permission" });
          return;
        }
        try {
          this.db.createPrivilegeKey(clanSlug, msg.roleId, msg.description ?? "");
          this.send(client.ws, { type: "PRIVILEGE_KEYS_LIST", keys: this.db.listPrivilegeKeys(clanSlug) });
        } catch (err) {
          this.send(client.ws, { type: "ERROR", code: "KEY_ERROR", message: err instanceof Error ? err.message : "Failed" });
        }
        return;
      }

      case "LIST_PRIVILEGE_KEYS": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Roles permission" });
          return;
        }
        this.send(client.ws, { type: "PRIVILEGE_KEYS_LIST", keys: this.db.listPrivilegeKeys(clanSlug) });
        return;
      }

      case "DELETE_PRIVILEGE_KEY": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) return;
        this.db.deletePrivilegeKey(clanSlug, msg.token);
        this.send(client.ws, { type: "PRIVILEGE_KEYS_LIST", keys: this.db.listPrivilegeKeys(clanSlug) });
        return;
      }

      case "SET_USER_ROLE": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Roles permission" });
          return;
        }
        const target = rt.clients.get(msg.targetConnectionId);
        if (!target || !target.authenticated) return;

        const roles = this.db.listRoles(clanSlug);
        const roleIds = this.db.setMemberRole(clanSlug, target.info.identityFingerprint, msg.roleId, msg.enabled);
        const { mask } = this.computePermissions(roles, roleIds);
        target.info.roleIds = roleIds;
        target.info.effectivePermissions = mask;
        target.info.hasTalkPower = target.info.hasTalkPower || hasPermission(mask, Permission.BYPASS_MODERATED);

        this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: target.info });
        await this.reconcileVoice(clanSlug);
        return;
      }

      case "SET_TALK_POWER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.GRANT_TALK_POWER)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Grant Talk Power permission" });
          return;
        }
        const target = rt.clients.get(msg.targetConnectionId);
        if (!target || !target.authenticated) return;
        target.info.hasTalkPower = msg.granted;
        if (!msg.granted) target.info.speaking = false;
        this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: target.info });
        await this.reconcileVoice(clanSlug);
        return;
      }

      case "MOVE_USER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MOVE_USER)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Move User permission" });
          return;
        }
        const target = rt.clients.get(msg.targetConnectionId);
        const ch = this.db.listChannels(clanSlug).find((c) => c.id === msg.channelId && !c.isSpacer);
        if (!target || !target.authenticated || !ch) return;

        const prevCh = target.info.channelId;
        target.info.channelId = ch.id;
        this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: target.info });
        this.cleanupTemporaryChannelIfEmpty(clanSlug, prevCh);
        await this.reconcileVoice(clanSlug);
        return;
      }

      case "KICK_USER": {
        const perm = msg.scope === "server" ? Permission.KICK_SERVER : Permission.KICK_CHANNEL;
        if (!hasPermission(client.info.effectivePermissions, perm)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Kick permission" });
          return;
        }
        const target = rt.clients.get(msg.targetConnectionId);
        if (!target || !target.authenticated) return;

        const roles = this.db.listRoles(clanSlug);
        const actorPrio = this.computePermissions(roles, client.info.roleIds).maxPriority;
        const targetPrio = this.computePermissions(roles, target.info.roleIds).maxPriority;
        if (targetPrio > actorPrio) {
          this.send(client.ws, { type: "ERROR", code: "HIERARCHY", message: "Cannot kick a higher-ranked member" });
          return;
        }

        const reason = (msg.reason || "Kicked").slice(0, 140);
        this.send(target.ws, {
          type: "KICKED",
          scope: msg.scope,
          byNickname: client.info.nickname,
          reason,
        });

        if (msg.scope === "server") {
          this.broadcastServerEvent(clanSlug, `${target.info.nickname} was kicked from the server by ${client.info.nickname} (${reason})`);
          target.ws.close();
        } else {
          const defCh = this.db.listChannels(clanSlug).find((c) => c.isDefault && !c.isSpacer);
          if (defCh && target.info.channelId !== defCh.id) {
            const prevCh = target.info.channelId;
            target.info.channelId = defCh.id;
            this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: target.info });
            this.cleanupTemporaryChannelIfEmpty(clanSlug, prevCh);
            await this.reconcileVoice(clanSlug);
          }
        }
        return;
      }

      case "BAN_USER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.BAN_USER)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Ban permission" });
          return;
        }
        const target = rt.clients.get(msg.targetConnectionId);
        if (!target || !target.authenticated) return;

        const roles = this.db.listRoles(clanSlug);
        const actorPrio = this.computePermissions(roles, client.info.roleIds).maxPriority;
        const targetPrio = this.computePermissions(roles, target.info.roleIds).maxPriority;
        if (targetPrio >= actorPrio && actorPrio < 100) {
          this.send(client.ws, { type: "ERROR", code: "HIERARCHY", message: "Cannot ban equal or higher role" });
          return;
        }

        const reason = (msg.reason || "Banned").slice(0, 140);
        this.db.createBan({
          clanSlug,
          identityFingerprint: target.info.identityFingerprint,
          ip: target.ip,
          nickname: target.info.nickname,
          reason,
          bannedBy: client.info.nickname,
          durationSeconds: msg.durationSeconds,
        });

        this.send(target.ws, {
          type: "ERROR",
          code: "BANNED",
          message: `You were banned by ${client.info.nickname}. Reason: ${reason}`,
          fatal: true,
        });
        this.broadcastServerEvent(clanSlug, `${target.info.nickname} was banned by ${client.info.nickname} (${reason})`);
        target.ws.close();
        return;
      }

      case "LIST_BANS": {
        if (!hasPermission(client.info.effectivePermissions, Permission.BAN_USER)) return;
        this.send(client.ws, { type: "BANS_LIST", bans: this.db.listBans(clanSlug) });
        return;
      }

      case "REMOVE_BAN": {
        if (!hasPermission(client.info.effectivePermissions, Permission.BAN_USER)) return;
        this.db.removeBan(clanSlug, msg.banId);
        this.send(client.ws, { type: "BANS_LIST", bans: this.db.listBans(clanSlug) });
        return;
      }

      case "CREATE_CHANNEL": {
        const isPermanent = msg.isPermanent !== false;
        if (isPermanent && !hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Only moderators/admins can create permanent channels" });
          return;
        }
        const created = this.db.createChannel(clanSlug, msg);
        this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
        if (!isPermanent && !created.isSpacer) {
          const prev = client.info.channelId;
          client.info.channelId = created.id;
          this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: client.info });
          this.cleanupTemporaryChannelIfEmpty(clanSlug, prev);
          await this.reconcileVoice(clanSlug);
        }
        return;
      }

      case "UPDATE_CHANNEL": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Channels permission" });
          return;
        }
        try {
          this.db.updateChannel(clanSlug, msg.channelId, msg);
          this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
          await this.reconcileVoice(clanSlug);
        } catch (err) {
          this.send(client.ws, { type: "ERROR", code: "CHANNEL_ERROR", message: err instanceof Error ? err.message : "Failed" });
        }
        return;
      }

      case "DELETE_CHANNEL": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Channels permission" });
          return;
        }
        try {
          const fallbackId = this.db.deleteChannel(clanSlug, msg.channelId);
          for (const c of rt.clients.values()) {
            if (c.authenticated && c.info.channelId === msg.channelId) {
              c.info.channelId = fallbackId;
              this.broadcast(clanSlug, { type: "CLIENT_UPDATED", client: c.info });
            }
          }
          this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
          await this.reconcileVoice(clanSlug);
        } catch (err) {
          this.send(client.ws, { type: "ERROR", code: "CHANNEL_ERROR", message: err instanceof Error ? err.message : "Failed" });
        }
        return;
      }

      case "MOVE_CHANNEL": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Channels permission" });
          return;
        }
        try {
          this.db.moveChannel(clanSlug, msg.channelId, msg.newParentId, msg.newIndex);
          this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
        } catch (err) {
          this.send(client.ws, { type: "ERROR", code: "CHANNEL_ERROR", message: err instanceof Error ? err.message : "Failed" });
        }
        return;
      }

      case "LIST_CHANNEL_FILES": {
        const files = this.db.listChannelFiles(clanSlug, msg.channelId);
        this.send(client.ws, { type: "CHANNEL_FILES_LIST", channelId: msg.channelId, files });
        return;
      }

      case "DELETE_CHANNEL_FILE": {
        const found = this.db.getChannelFile(clanSlug, msg.fileId);
        if (!found) return;
        const canManage = hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS);
        const isUploader = found.meta.uploaderFingerprint === client.info.identityFingerprint;
        if (!canManage && !isUploader) {
          this.send(client.ws, {
            type: "ERROR",
            code: "NO_PERMISSION",
            message: "Only the uploader or a channel moderator/admin can delete this file",
          });
          return;
        }
        this.db.deleteChannelFile(clanSlug, msg.fileId);
        this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
        this.broadcast(clanSlug, {
          type: "CHANNEL_FILES_LIST",
          channelId: found.meta.channelId,
          files: this.db.listChannelFiles(clanSlug, found.meta.channelId),
        });
        this.broadcastServerEvent(clanSlug, `${client.info.nickname} deleted file "${found.meta.name}"`);
        return;
      }

      case "UPDATE_CLAN_SETTINGS": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_SERVER)) {
          this.send(client.ws, { type: "ERROR", code: "NO_PERMISSION", message: "Missing Manage Server permission" });
          return;
        }
        const updated = this.db.updateClan(clanSlug, {
          name: msg.name,
          welcomeMessage: msg.welcomeMessage,
          password: msg.password,
          maxClients: msg.maxClients,
        });
        this.broadcast(clanSlug, { type: "CLAN_UPDATED", clan: this.db.toClanInfo(updated) });
        return;
      }

      // ---- Mediasoup Voice Signaling ----

      case "MS_GET_ROUTER_CAPABILITIES": {
        try {
          const router = await this.sfu.getOrCreateRouter(clanSlug);
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: true,
            data: router.rtpCapabilities,
          });
        } catch (err) {
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Router error",
          });
        }
        return;
      }

      case "MS_CREATE_WEBRTC_TRANSPORT": {
        try {
          const params = await this.sfu.createWebRtcTransport(connectionId, clanSlug, msg.direction);
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: true,
            data: params,
          });
        } catch (err) {
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Transport error",
          });
        }
        return;
      }

      case "MS_CONNECT_WEBRTC_TRANSPORT": {
        try {
          await this.sfu.connectTransport(connectionId, msg.transportId, msg.dtlsParameters as msTypes.DtlsParameters);
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: true,
          });
        } catch (err) {
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Connect error",
          });
        }
        return;
      }

      case "MS_PRODUCE": {
        try {
          const producerId = await this.sfu.produceAudio(
            connectionId,
            msg.transportId,
            msg.rtpParameters as msTypes.RtpParameters
          );
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: true,
            data: { producerId },
          });
          await this.reconcileVoice(clanSlug);
        } catch (err) {
          this.send(client.ws, {
            type: "MS_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Produce error",
          });
        }
        return;
      }

      case "MS_CONSUME_READY": {
        this.sfu.markConsumeReady(connectionId);
        await this.reconcileVoice(clanSlug);
        return;
      }

      default:
        return;
    }
  }

  private async reconcileVoice(clanSlug: string): Promise<void> {
    const rt = this.runtimes.get(clanSlug);
    if (!rt) return;

    const channels = new Map<string, ChannelInfo>(
      this.db.listChannels(clanSlug).map((c) => [c.id, c])
    );

    const shouldListenerHearSpeaker = (listenerId: string, speakerId: string): boolean => {
      const listener = rt.clients.get(listenerId);
      const speaker = rt.clients.get(speakerId);
      if (!listener?.authenticated || !speaker?.authenticated) return false;
      if (listener.info.soundMuted) return false;
      if (!hasPermission(speaker.info.effectivePermissions, Permission.SPEAK)) return false;

      // Whisper override
      if (speaker.whisperTarget) {
        if (speaker.whisperTarget.kind === "clients") {
          return speaker.whisperTarget.connectionIds.includes(listenerId);
        }
        return speaker.whisperTarget.channelIds.includes(listener.info.channelId);
      }

      // Normal same-channel audio
      if (listener.info.channelId !== speaker.info.channelId) return false;

      const ch = channels.get(speaker.info.channelId);
      if (
        ch?.isModerated &&
        !speaker.info.hasTalkPower &&
        !hasPermission(speaker.info.effectivePermissions, Permission.BYPASS_MODERATED)
      ) {
        return false;
      }

      return true;
    };

    await this.sfu.syncClanAudio(
      clanSlug,
      shouldListenerHearSpeaker,
      (ev) => {
        const listener = rt.clients.get(ev.listenerConnectionId);
        if (listener) {
          this.send(listener.ws, {
            type: "MS_NEW_CONSUMER",
            consumerId: ev.consumerId,
            producerId: ev.producerId,
            peerConnectionId: ev.speakerConnectionId,
            kind: "audio",
            rtpParameters: ev.rtpParameters,
          });
        }
      },
      (ev) => {
        const listener = rt.clients.get(ev.listenerConnectionId);
        if (listener) {
          this.send(listener.ws, {
            type: "MS_CONSUMER_CLOSED",
            consumerId: ev.consumerId,
            peerConnectionId: ev.speakerConnectionId,
          });
        }
      }
    );
  }

  private cleanupTemporaryChannelIfEmpty(clanSlug: string, channelId: string): void {
    const rt = this.runtimes.get(clanSlug);
    if (!rt || !channelId) return;

    const ch = this.db.listChannels(clanSlug).find((c) => c.id === channelId);
    if (!ch || ch.isPermanent || ch.isDefault) return;

    const stillOccupied = Array.from(rt.clients.values()).some(
      (c) => c.authenticated && c.info.channelId === channelId
    );
    if (!stillOccupied) {
      try {
        this.db.deleteChannel(clanSlug, channelId);
        this.broadcast(clanSlug, { type: "CHANNELS_SYNC", channels: this.db.listChannels(clanSlug) });
      } catch {
        // Ignore if default/last channel
      }
    }
  }

  private handleDisconnect(clanSlug: string, connectionId: string): void {
    const rt = this.runtimes.get(clanSlug);
    const client = rt?.clients.get(connectionId);
    if (!rt || !client) return;

    rt.clients.delete(connectionId);
    const closedConsumers = this.sfu.removePeer(connectionId);

    for (const ev of closedConsumers) {
      const listener = rt.clients.get(ev.listenerConnectionId);
      if (listener) {
        this.send(listener.ws, {
          type: "MS_CONSUMER_CLOSED",
          consumerId: ev.consumerId,
          peerConnectionId: ev.speakerConnectionId,
        });
      }
    }

    if (client.authenticated) {
      this.broadcast(clanSlug, { type: "CLIENT_LEFT", connectionId });
      this.broadcastServerEvent(clanSlug, `${client.info.nickname} disconnected`);
      this.cleanupTemporaryChannelIfEmpty(clanSlug, client.info.channelId);
    }
  }

  private broadcastServerEvent(clanSlug: string, text: string): void {
    this.broadcast(clanSlug, {
      type: "SERVER_EVENT",
      text,
      timestamp: Date.now(),
    });
  }

  private broadcast(clanSlug: string, msg: ServerToClientMessage, excludeConnectionId?: string): void {
    const rt = this.runtimes.get(clanSlug);
    if (!rt) return;
    for (const c of rt.clients.values()) {
      if (!c.authenticated) continue;
      if (excludeConnectionId && c.info.connectionId === excludeConnectionId) continue;
      this.send(c.ws, msg);
    }
  }

  private send(ws: WebSocket, msg: ServerToClientMessage): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }
}
