import { DurableObject } from "cloudflare:workers";
import {
  DEFAULT_CLAN_ROLES,
  MAX_CHANNEL_FILE_BYTES,
  Permission,
  hasPermission,
  type BanRecord,
  type ChannelFileInfo,
  type ChannelInfo,
  type ChatMessage,
  type ClanAdminSummary,
  type ClanInfo,
  type ClanRole,
  type ClanSnapshot,
  type ClientToServerMessage,
  type ConnectedClient,
  type PrivilegeKeyInfo,
  type ServerToClientMessage,
  type WhisperTarget,
} from "@team-talk/shared";
import {
  cfCreateSession,
  cfGenerateTurnIceServers,
  cfPublishAudioTrack,
  cfRenegotiateSession,
  cfSubscribeRemoteTracks,
} from "./calls-api";
import type { WorkerEnv } from "./index";

interface WsSessionAttachment {
  ip: string | null;
  authenticated: boolean;
  info: ConnectedClient;
  whisperTarget: WhisperTarget | null;
}

async function hashPasswordSha256(plain: string): Promise<string> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = Array.from(saltBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const enc = new TextEncoder().encode(`${saltHex}:${plain}`);
  const digest = await crypto.subtle.digest("SHA-256", enc);
  const hashHex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256$${saltHex}$${hashHex}`;
}

async function verifyPasswordSha256(plain: string, stored: string | null): Promise<boolean> {
  if (!stored) return true;
  if (stored.startsWith("sha256$")) {
    const [, saltHex, expectedHex] = stored.split("$");
    const enc = new TextEncoder().encode(`${saltHex}:${plain}`);
    const digest = await crypto.subtle.digest("SHA-256", enc);
    const actualHex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return actualHex === expectedHex;
  }
  return false;
}

function generatePrivilegeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let raw = "";
  for (let i = 0; i < 16; i++) {
    raw += chars[bytes[i % bytes.length] % chars.length];
  }
  return `TT-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export class ClanDurableObject extends DurableObject<WorkerEnv> {
  private sessions = new Map<WebSocket, WsSessionAttachment>();
  private chatHistory: ChatMessage[] = [];

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      // Restore hibernated WebSockets if DO woke up from hibernation
      for (const ws of this.ctx.getWebSockets()) {
        const att = ws.deserializeAttachment() as WsSessionAttachment | null;
        if (att) {
          this.sessions.set(ws, att);
        }
      }
    });
  }

  private migrate(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
        id INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    const version = this.ctx.storage.sql
      .exec<{ version: number }>("SELECT COALESCE(MAX(id), 0) as version FROM _sql_schema_migrations")
      .one().version;

    if (version < 1) {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS clan_meta (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          welcome_message TEXT NOT NULL,
          max_clients INTEGER NOT NULL DEFAULT 0,
          password_hash TEXT,
          suspended INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS channels (
          id TEXT PRIMARY KEY,
          parent_id TEXT,
          name TEXT NOT NULL,
          topic TEXT NOT NULL DEFAULT '',
          position INTEGER NOT NULL DEFAULT 0,
          password_plain TEXT,
          max_clients INTEGER NOT NULL DEFAULT 0,
          is_default INTEGER NOT NULL DEFAULT 0,
          is_permanent INTEGER NOT NULL DEFAULT 1,
          is_moderated INTEGER NOT NULL DEFAULT 0,
          is_spacer INTEGER NOT NULL DEFAULT 0,
          bitrate INTEGER NOT NULL DEFAULT 64000
        );

        CREATE TABLE IF NOT EXISTS roles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          badge TEXT NOT NULL,
          color TEXT NOT NULL,
          priority INTEGER NOT NULL,
          permissions INTEGER NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          is_admin INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS member_roles (
          identity_fingerprint TEXT NOT NULL,
          role_id TEXT NOT NULL,
          PRIMARY KEY (identity_fingerprint, role_id)
        );

        CREATE TABLE IF NOT EXISTS privilege_keys (
          token TEXT PRIMARY KEY,
          role_id TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS bans (
          id TEXT PRIMARY KEY,
          identity_fingerprint TEXT,
          ip TEXT,
          nickname TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          banned_by TEXT NOT NULL,
          expires_at INTEGER,
          created_at INTEGER NOT NULL
        );

        INSERT INTO _sql_schema_migrations (id) VALUES (1);
      `);
    }

    if (version < 2) {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS channel_files (
          id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          size_bytes INTEGER NOT NULL,
          uploader_nickname TEXT NOT NULL,
          uploader_fingerprint TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS channel_file_chunks (
          file_id TEXT NOT NULL,
          chunk_idx INTEGER NOT NULL,
          data BLOB NOT NULL,
          PRIMARY KEY (file_id, chunk_idx)
        );

        INSERT INTO _sql_schema_migrations (id) VALUES (2);
      `);
    }
  }

  private getMetaRow(): {
    slug: string;
    name: string;
    welcome_message: string;
    max_clients: number;
    password_hash: string | null;
    suspended: number;
    created_at: number;
  } | null {
    const rows = this.ctx.storage.sql
      .exec<{
        slug: string;
        name: string;
        welcome_message: string;
        max_clients: number;
        password_hash: string | null;
        suspended: number;
        created_at: number;
      }>("SELECT * FROM clan_meta LIMIT 1")
      .toArray();
    return rows[0] ?? null;
  }

  private toClanInfo(meta: NonNullable<ReturnType<ClanDurableObject["getMetaRow"]>>): ClanInfo {
    return {
      slug: meta.slug,
      name: meta.name,
      welcomeMessage: meta.welcome_message,
      maxClients: Number(meta.max_clients),
      hasPassword: Boolean(meta.password_hash),
      createdAt: Number(meta.created_at),
      backendKind: "cf-realtime-sfu",
      serverLabel: this.env.SERVER_LABEL || "Cloudflare Serverless Edge",
    };
  }

  // ---- RPC Methods called by Master Worker ----

  public async initClan(params: {
    slug: string;
    name: string;
    welcomeMessage?: string;
    maxClients?: number;
    password?: string;
  }): Promise<{ clan: ClanInfo; adminPrivilegeKey: string }> {
    const existing = this.getMetaRow();
    if (existing) {
      throw new Error(`Clan "${params.slug}" already initialized`);
    }

    const now = Date.now();
    const pwdHash = params.password ? await hashPasswordSha256(params.password) : null;
    const maxClients = Math.max(0, Math.floor(params.maxClients ?? 0));
    const welcome = params.welcomeMessage?.trim() || `Welcome to ${params.name} on Team Talk (Cloudflare Edge)!`;

    this.ctx.storage.sql.exec(
      "INSERT INTO clan_meta (slug, name, welcome_message, max_clients, password_hash, suspended, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
      params.slug,
      params.name.trim(),
      welcome,
      maxClients,
      pwdHash,
      now
    );

    for (const r of DEFAULT_CLAN_ROLES) {
      this.ctx.storage.sql.exec(
        "INSERT INTO roles (id, name, badge, color, priority, permissions, is_default, is_admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        r.id,
        r.name,
        r.badge,
        r.color,
        r.priority,
        r.permissions,
        r.isDefault ? 1 : 0,
        r.isAdmin ? 1 : 0
      );
    }

    const lobbyId = crypto.randomUUID();
    const matchParentId = crypto.randomUUID();
    const insCh = (
      id: string,
      parentId: string | null,
      name: string,
      topic: string,
      pos: number,
      isDef: number,
      isMod: number,
      isSpc: number
    ) => {
      this.ctx.storage.sql.exec(
        `INSERT INTO channels (id, parent_id, name, topic, position, password_plain, max_clients, is_default, is_permanent, is_moderated, is_spacer, bitrate)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?, 1, ?, ?, 64000)`,
        id,
        parentId,
        name,
        topic,
        pos,
        isDef,
        isMod,
        isSpc
      );
    };

    insCh(lobbyId, null, "Lobby", "Main Entrance & Hangout", 0, 1, 0, 0);
    insCh(matchParentId, null, "Match Rooms", "Competitive Squad Channels", 1, 0, 0, 0);
    insCh(crypto.randomUUID(), matchParentId, "Squad Alpha", "Team 1 Voice", 0, 0, 0, 0);
    insCh(crypto.randomUUID(), matchParentId, "Squad Bravo", "Team 2 Voice", 1, 0, 0, 0);
    insCh(crypto.randomUUID(), null, "─── Staff & AFK ───", "", 2, 0, 0, 1);
    insCh(crypto.randomUUID(), null, "Clan Leaders", "Moderated Briefing Room", 3, 0, 1, 0);
    insCh(crypto.randomUUID(), null, "AFK / Muted", "Away From Keyboard", 4, 0, 1, 0);

    const key = await this.createPrivilegeKeyRpc("clan-admin", "Initial Clan Admin Key");
    return {
      clan: this.toClanInfo(this.getMetaRow()!),
      adminPrivilegeKey: key.token,
    };
  }

  public async getAdminSummary(): Promise<ClanAdminSummary | null> {
    const meta = this.getMetaRow();
    if (!meta) return null;
    const chCount = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM channels")
      .one().cnt;

    let onlineCount = 0;
    for (const s of this.sessions.values()) {
      if (s.authenticated) onlineCount++;
    }

    return {
      ...this.toClanInfo(meta),
      onlineCount,
      channelCount: Number(chCount),
      suspended: Boolean(meta.suspended),
    };
  }

  public async updateClanSettings(patch: {
    name?: string;
    welcomeMessage?: string;
    maxClients?: number;
    password?: string | null;
    suspended?: boolean;
  }): Promise<ClanAdminSummary> {
    const meta = this.getMetaRow();
    if (!meta) throw new Error("Clan not initialized");

    const name = patch.name !== undefined ? patch.name.trim() || meta.name : meta.name;
    const welcome = patch.welcomeMessage !== undefined ? patch.welcomeMessage : meta.welcome_message;
    const maxClients = patch.maxClients !== undefined ? Math.max(0, Math.floor(patch.maxClients)) : meta.max_clients;
    const pwdHash =
      patch.password === undefined
        ? meta.password_hash
        : patch.password === null || patch.password === ""
          ? null
          : await hashPasswordSha256(patch.password);
    const suspended = patch.suspended !== undefined ? (patch.suspended ? 1 : 0) : meta.suspended;

    this.ctx.storage.sql.exec(
      "UPDATE clan_meta SET name = ?, welcome_message = ?, max_clients = ?, password_hash = ?, suspended = ?",
      name,
      welcome,
      maxClients,
      pwdHash,
      suspended
    );

    const updated = this.getMetaRow()!;
    if (updated.suspended) {
      for (const [ws] of this.sessions) {
        this.send(ws, {
          type: "ERROR",
          code: "CLAN_SUSPENDED",
          message: "This clan server was suspended by the Master Admin.",
          fatal: true,
        });
        ws.close();
      }
      this.sessions.clear();
    } else {
      this.broadcast({ type: "CLAN_UPDATED", clan: this.toClanInfo(updated) });
    }

    return (await this.getAdminSummary())!;
  }

  public async createPrivilegeKeyRpc(roleId: string, description = ""): Promise<PrivilegeKeyInfo> {
    const roles = this.listRoles();
    const role = roles.find((r) => r.id === roleId);
    if (!role) throw new Error(`Role "${roleId}" not found`);

    const token = generatePrivilegeToken();
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "INSERT INTO privilege_keys (token, role_id, description, created_at) VALUES (?, ?, ?, ?)",
      token,
      roleId,
      description,
      now
    );
    return { token, roleId, roleName: role.name, description, createdAt: now };
  }

  public async exportSnapshot(): Promise<ClanSnapshot | null> {
    const meta = this.getMetaRow();
    if (!meta) return null;

    const chRows = this.ctx.storage.sql.exec<Record<string, SqlStorageValue>>("SELECT * FROM channels ORDER BY position ASC").toArray();
    const mrRows = this.ctx.storage.sql
      .exec<{ identity_fingerprint: string; role_id: string }>("SELECT * FROM member_roles")
      .toArray();
    const keyRows = this.ctx.storage.sql
      .exec<{ token: string; role_id: string; description: string; created_at: number }>("SELECT * FROM privilege_keys")
      .toArray();

    return {
      version: 1,
      exportedAt: Date.now(),
      clan: {
        slug: meta.slug,
        name: meta.name,
        welcomeMessage: meta.welcome_message,
        maxClients: Number(meta.max_clients),
        passwordHash: meta.password_hash,
        suspended: Boolean(meta.suspended),
        createdAt: Number(meta.created_at),
      },
      channels: chRows.map((r) => ({
        id: String(r.id),
        parentId: r.parent_id ? String(r.parent_id) : null,
        name: String(r.name),
        topic: String(r.topic ?? ""),
        position: Number(r.position ?? 0),
        hasPassword: Boolean(r.password_plain),
        passwordPlain: r.password_plain ? String(r.password_plain) : null,
        maxClients: Number(r.max_clients ?? 0),
        isDefault: Boolean(r.is_default),
        isPermanent: Boolean(r.is_permanent),
        isModerated: Boolean(r.is_moderated),
        isSpacer: Boolean(r.is_spacer),
        bitrate: Number(r.bitrate ?? 64000),
      })),
      roles: this.listRoles(),
      memberRoles: mrRows.map((m) => ({
        identityFingerprint: m.identity_fingerprint,
        roleId: m.role_id,
      })),
      privilegeKeys: keyRows.map((k) => ({
        token: k.token,
        roleId: k.role_id,
        description: k.description,
        createdAt: Number(k.created_at),
      })),
      bans: this.listBans(),
    };
  }

  public async importSnapshot(snap: ClanSnapshot): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM clan_meta");
    this.ctx.storage.sql.exec("DELETE FROM channels");
    this.ctx.storage.sql.exec("DELETE FROM roles");
    this.ctx.storage.sql.exec("DELETE FROM member_roles");
    this.ctx.storage.sql.exec("DELETE FROM privilege_keys");
    this.ctx.storage.sql.exec("DELETE FROM bans");

    this.ctx.storage.sql.exec(
      "INSERT INTO clan_meta (slug, name, welcome_message, max_clients, password_hash, suspended, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      snap.clan.slug,
      snap.clan.name,
      snap.clan.welcomeMessage,
      snap.clan.maxClients,
      snap.clan.passwordHash?.startsWith("sha256$") ? snap.clan.passwordHash : null,
      snap.clan.suspended ? 1 : 0,
      snap.clan.createdAt
    );

    for (const r of snap.roles) {
      this.ctx.storage.sql.exec(
        "INSERT INTO roles (id, name, badge, color, priority, permissions, is_default, is_admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        r.id,
        r.name,
        r.badge,
        r.color,
        r.priority,
        r.permissions,
        r.isDefault ? 1 : 0,
        r.isAdmin ? 1 : 0
      );
    }

    for (const c of snap.channels) {
      this.ctx.storage.sql.exec(
        `INSERT INTO channels (id, parent_id, name, topic, position, password_plain, max_clients, is_default, is_permanent, is_moderated, is_spacer, bitrate)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c.id,
        c.parentId,
        c.name,
        c.topic,
        c.position,
        c.passwordPlain ?? null,
        c.maxClients,
        c.isDefault ? 1 : 0,
        c.isPermanent ? 1 : 0,
        c.isModerated ? 1 : 0,
        c.isSpacer ? 1 : 0,
        c.bitrate
      );
    }

    for (const mr of snap.memberRoles) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO member_roles (identity_fingerprint, role_id) VALUES (?, ?)",
        mr.identityFingerprint,
        mr.roleId
      );
    }

    for (const k of snap.privilegeKeys) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO privilege_keys (token, role_id, description, created_at) VALUES (?, ?, ?, ?)",
        k.token,
        k.roleId,
        k.description,
        k.createdAt
      );
    }

    for (const b of snap.bans) {
      this.ctx.storage.sql.exec(
        `INSERT INTO bans (id, identity_fingerprint, ip, nickname, reason, banned_by, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        b.id,
        b.identityFingerprint,
        b.ip,
        b.nickname,
        b.reason,
        b.bannedBy,
        b.expiresAt,
        b.createdAt
      );
    }
  }

  public async destroyClan(): Promise<void> {
    for (const [ws] of this.sessions) {
      this.send(ws, { type: "ERROR", code: "CLAN_DELETED", message: "Clan deleted by Master Admin", fatal: true });
      ws.close();
    }
    this.sessions.clear();
    await this.ctx.storage.deleteAll();
  }

  // ---- WebSocket Upgrade, Hibernation & Channel File Browser HTTP Handlers ----

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-TT-Connection-Id, X-TT-File-Name",
    };

    const uploadMatch = url.pathname.match(/^\/api\/channels\/([a-zA-Z0-9-]+)\/files$/);
    if (uploadMatch && request.method === "POST") {
      const channelId = uploadMatch[1];
      const connId = (request.headers.get("X-TT-Connection-Id") ?? "").trim();
      let uploader: ConnectedClient | null = null;
      for (const s of this.sessions.values()) {
        if (s.authenticated && s.info.connectionId === connId) {
          uploader = s.info;
          break;
        }
      }
      if (!uploader) {
        return Response.json({ error: "Must be connected to upload files" }, { status: 401, headers: cors });
      }
      if (!hasPermission(uploader.effectivePermissions, Permission.CHAT)) {
        return Response.json({ error: "Missing upload permission" }, { status: 403, headers: cors });
      }
      const ch = this.listChannels().find((c) => c.id === channelId && !c.isSpacer);
      if (!ch) {
        return Response.json({ error: "Channel not found" }, { status: 404, headers: cors });
      }
      if (
        ch.hasPassword &&
        uploader.channelId !== ch.id &&
        !hasPermission(uploader.effectivePermissions, Permission.JOIN_LOCKED_CHANNEL)
      ) {
        return Response.json({ error: "Join locked channel first" }, { status: 403, headers: cors });
      }

      const declaredLen = Number(request.headers.get("Content-Length") ?? 0);
      if (declaredLen > MAX_CHANNEL_FILE_BYTES) {
        return Response.json({ error: "File exceeds the 10 MB maximum upload size" }, { status: 413, headers: cors });
      }
      const ab = await request.arrayBuffer();
      if (ab.byteLength === 0 || ab.byteLength > MAX_CHANNEL_FILE_BYTES) {
        return Response.json(
          { error: ab.byteLength === 0 ? "Cannot upload empty file" : "File exceeds the 10 MB maximum upload size" },
          { status: ab.byteLength === 0 ? 400 : 413, headers: cors }
        );
      }

      const rawName = request.headers.get("X-TT-File-Name") ?? "file.bin";
      let fileName = "file.bin";
      try {
        fileName = decodeURIComponent(rawName);
      } catch {
        fileName = rawName;
      }
      const safeName = fileName.replace(/[/\\\r\n"]/g, "_").slice(0, 140) || "file.bin";
      const mimeType = (request.headers.get("Content-Type") || "application/octet-stream").split(";")[0].trim();
      const fileId = crypto.randomUUID();
      const now = Date.now();

      this.ctx.storage.sql.exec(
        `INSERT INTO channel_files (id, channel_id, name, mime_type, size_bytes, uploader_nickname, uploader_fingerprint, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        fileId,
        channelId,
        safeName,
        mimeType,
        ab.byteLength,
        uploader.nickname,
        uploader.identityFingerprint,
        now
      );

      // Store in 128 KB chunks (well below DO SQLite's 2 MB row limit)
      const bytes = new Uint8Array(ab);
      const CHUNK = 128 * 1024;
      let idx = 0;
      for (let off = 0; off < bytes.byteLength; off += CHUNK) {
        const slice = bytes.slice(off, Math.min(bytes.byteLength, off + CHUNK));
        this.ctx.storage.sql.exec(
          "INSERT INTO channel_file_chunks (file_id, chunk_idx, data) VALUES (?, ?, ?)",
          fileId,
          idx++,
          slice.buffer
        );
      }

      const saved: ChannelFileInfo = {
        id: fileId,
        channelId,
        name: safeName,
        sizeBytes: ab.byteLength,
        mimeType,
        uploaderNickname: uploader.nickname,
        uploaderFingerprint: uploader.identityFingerprint,
        createdAt: now,
      };

      this.broadcast({ type: "CHANNELS_SYNC", channels: this.listChannels() });
      this.broadcast({ type: "CHANNEL_FILES_LIST", channelId, files: this.listChannelFiles(channelId) });
      this.broadcast({
        type: "SERVER_EVENT",
        text: `${uploader.nickname} uploaded "${safeName}" (${(ab.byteLength / 1024).toFixed(1)} KB) to channel "${ch.name}"`,
        timestamp: now,
      });

      return Response.json({ file: saved }, { status: 201, headers: cors });
    }

    const dlMatch = url.pathname.match(/^\/api\/files\/([a-zA-Z0-9-]+)$/);
    if (dlMatch && (request.method === "GET" || request.method === "HEAD")) {
      const fileId = dlMatch[1];
      const metaRows = this.ctx.storage.sql
        .exec<Record<string, SqlStorageValue>>("SELECT * FROM channel_files WHERE id = ?", fileId)
        .toArray();
      if (metaRows.length === 0) {
        return new Response("File Not Found", { status: 404, headers: cors });
      }
      const meta = metaRows[0];
      const name = String(meta.name);
      const sizeBytes = Number(meta.size_bytes);
      const mimeType = String(meta.mime_type || "application/octet-stream");
      const asciiName = name.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "_");
      const headers: Record<string, string> = {
        ...cors,
        "Content-Type": mimeType,
        "Content-Length": String(sizeBytes),
        "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      };
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      const chunkRows = this.ctx.storage.sql
        .exec<{ data: ArrayBuffer }>("SELECT data FROM channel_file_chunks WHERE file_id = ? ORDER BY chunk_idx ASC", fileId)
        .toArray();
      const merged = new Uint8Array(sizeBytes);
      let offset = 0;
      for (const r of chunkRows) {
        const part = new Uint8Array(r.data);
        merged.set(part, offset);
        offset += part.byteLength;
      }
      return new Response(merged, { status: 200, headers });
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const meta = this.getMetaRow();
    const pair = new WebSocketPair();
    const [clientWs, serverWs] = Object.values(pair);

    this.ctx.acceptWebSocket(serverWs);

    if (!meta || meta.suspended) {
      serverWs.send(
        JSON.stringify({
          type: "ERROR",
          code: meta ? "CLAN_SUSPENDED" : "CLAN_NOT_FOUND",
          message: meta ? "This clan server is suspended." : "Clan virtual server does not exist.",
          fatal: true,
        } satisfies ServerToClientMessage)
      );
      serverWs.close();
      return new Response(null, { status: 101, webSocket: clientWs });
    }

    const connectionId = crypto.randomUUID();
    const ip = request.headers.get("CF-Connecting-IP");
    const att: WsSessionAttachment = {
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

    serverWs.serializeAttachment(att);
    this.sessions.set(serverWs, att);

    this.send(serverWs, {
      type: "HELLO",
      backendKind: "cf-realtime-sfu",
      serverLabel: this.env.SERVER_LABEL || "Cloudflare Serverless Edge",
      clanSlug: meta.slug,
      clanName: meta.name,
      requiresPassword: Boolean(meta.password_hash),
    });

    return new Response(null, { status: 101, webSocket: clientWs });
  }

  public async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const client = this.sessions.get(ws);
    if (!client) return;

    let msg: ClientToServerMessage;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as ClientToServerMessage;
    } catch {
      return;
    }

    const meta = this.getMetaRow();
    if (!meta) return;

    if (msg.type === "PING") {
      if (typeof msg.measuredRttMs === "number" && client.authenticated) {
        const rounded = Math.round(msg.measuredRttMs);
        if (Math.abs(client.info.pingMs - rounded) >= 3) {
          client.info.pingMs = rounded;
          ws.serializeAttachment(client);
          this.broadcast({ type: "CLIENT_UPDATED", client: client.info });
        }
      }
      this.send(ws, { type: "PONG", clientTs: msg.clientTs, serverTs: Date.now() });
      return;
    }

    if (msg.type === "AUTH") {
      if (client.authenticated) return;
      const fp = (msg.identityFingerprint || "").trim().slice(0, 64) || crypto.randomUUID();
      const ban = this.checkActiveBan(fp, client.ip);
      if (ban) {
        this.send(ws, { type: "ERROR", code: "BANNED", message: `Banned: ${ban.reason}`, fatal: true });
        ws.close();
        return;
      }

      const roles = this.listRoles();
      const roleIds = this.getMemberRoleIds(fp);
      const { mask } = this.computePermissions(roles, roleIds);
      const isAdmin = hasPermission(mask, Permission.MANAGE_SERVER);

      if (!isAdmin && meta.password_hash && !(await verifyPasswordSha256(msg.serverPassword ?? "", meta.password_hash))) {
        this.send(ws, { type: "ERROR", code: "INVALID_PASSWORD", message: "Invalid server password", fatal: true });
        ws.close();
        return;
      }

      let online = 0;
      for (const s of this.sessions.values()) if (s.authenticated) online++;
      if (meta.max_clients > 0 && online >= meta.max_clients && !isAdmin) {
        this.send(ws, { type: "ERROR", code: "SERVER_FULL", message: "Server is full", fatal: true });
        ws.close();
        return;
      }

      const channels = this.listChannels();
      const defaultCh = channels.find((c) => c.isDefault && !c.isSpacer) ?? channels.find((c) => !c.isSpacer)!;

      let nick = (msg.nickname || "Player").trim().slice(0, 32) || "Player";
      const taken = new Set(
        Array.from(this.sessions.values())
          .filter((s) => s.authenticated)
          .map((s) => s.info.nickname.toLowerCase())
      );
      if (taken.has(nick.toLowerCase())) {
        let i = 1;
        while (taken.has(`${nick} (${i})`.toLowerCase())) i++;
        nick = `${nick} (${i})`;
      }

      client.authenticated = true;
      client.info = {
        ...client.info,
        identityFingerprint: fp,
        nickname: nick,
        channelId: defaultCh.id,
        roleIds,
        effectivePermissions: mask,
        hasTalkPower: hasPermission(mask, Permission.BYPASS_MODERATED),
      };
      ws.serializeAttachment(client);

      const iceServers = await cfGenerateTurnIceServers(this.env);
      const onlineClients = Array.from(this.sessions.values())
        .filter((s) => s.authenticated)
        .map((s) => s.info);

      this.send(ws, {
        type: "WELCOME",
        selfConnectionId: client.info.connectionId,
        clan: this.toClanInfo(meta),
        channels,
        roles,
        clients: onlineClients,
        chatHistory: this.chatHistory.slice(-100),
        iceServers,
      });

      this.broadcast({ type: "CLIENT_JOINED", client: client.info }, client.info.connectionId);
      this.broadcast({ type: "SERVER_EVENT", text: `${nick} connected to ${meta.name}`, timestamp: Date.now() });
      return;
    }

    if (!client.authenticated) return;

    switch (msg.type) {
      case "JOIN_CHANNEL": {
        const ch = this.listChannels().find((c) => c.id === msg.channelId);
        if (!ch || ch.isSpacer || ch.id === client.info.channelId) return;
        const canBypass = hasPermission(client.info.effectivePermissions, Permission.JOIN_LOCKED_CHANNEL);
        if (ch.hasPassword && !canBypass && !this.checkChannelPassword(ch.id, msg.password)) {
          this.send(ws, { type: "ERROR", code: "CHANNEL_PASSWORD", message: "Incorrect channel password" });
          return;
        }
        if (ch.maxClients > 0 && !canBypass) {
          const inCh = Array.from(this.sessions.values()).filter((s) => s.authenticated && s.info.channelId === ch.id).length;
          if (inCh >= ch.maxClients) {
            this.send(ws, { type: "ERROR", code: "CHANNEL_FULL", message: "Channel is full" });
            return;
          }
        }
        client.info.channelId = ch.id;
        client.info.speaking = false;
        client.info.hasTalkPower = hasPermission(client.info.effectivePermissions, Permission.BYPASS_MODERATED);
        ws.serializeAttachment(client);
        this.broadcast({ type: "CLIENT_UPDATED", client: client.info });
        this.syncCloudflareAudioPeers();
        return;
      }

      case "UPDATE_SELF_STATE": {
        let syncAudio = false;
        if (msg.nickname !== undefined) {
          const clean = msg.nickname.trim().slice(0, 32);
          if (clean) client.info.nickname = clean;
        }
        if (msg.micMuted !== undefined) client.info.micMuted = msg.micMuted;
        if (msg.soundMuted !== undefined && msg.soundMuted !== client.info.soundMuted) {
          client.info.soundMuted = msg.soundMuted;
          syncAudio = true;
        }
        if (msg.away !== undefined) client.info.away = msg.away;
        if (msg.awayMessage !== undefined) client.info.awayMessage = msg.awayMessage.slice(0, 80);
        if (msg.speaking !== undefined) client.info.speaking = msg.speaking;
        ws.serializeAttachment(client);
        this.broadcast({ type: "CLIENT_UPDATED", client: client.info });
        if (syncAudio) this.syncCloudflareAudioPeers();
        return;
      }

      case "WHISPER_START": {
        if (!hasPermission(client.info.effectivePermissions, Permission.WHISPER)) return;
        client.whisperTarget = msg.target;
        client.info.whispering = true;
        ws.serializeAttachment(client);
        this.broadcast({ type: "CLIENT_UPDATED", client: client.info });
        this.syncCloudflareAudioPeers();
        return;
      }

      case "WHISPER_STOP": {
        client.whisperTarget = null;
        client.info.whispering = false;
        ws.serializeAttachment(client);
        this.broadcast({ type: "CLIENT_UPDATED", client: client.info });
        this.syncCloudflareAudioPeers();
        return;
      }

      case "SEND_CHAT": {
        if (!hasPermission(client.info.effectivePermissions, Permission.CHAT)) return;
        const content = msg.content.trim().slice(0, 1000);
        if (!content) return;
        const chatMsg: ChatMessage = {
          id: crypto.randomUUID(),
          scope: msg.scope,
          channelId: msg.scope === "channel" ? client.info.channelId : undefined,
          targetConnectionId: msg.scope === "direct" ? msg.targetConnectionId : undefined,
          senderConnectionId: client.info.connectionId,
          senderNickname: client.info.nickname,
          content,
          timestamp: Date.now(),
        };
        if (msg.scope === "server") {
          this.chatHistory.push(chatMsg);
          if (this.chatHistory.length > 150) this.chatHistory.shift();
          this.broadcast({ type: "CHAT_MESSAGE", message: chatMsg });
        } else if (msg.scope === "channel") {
          for (const [peerWs, s] of this.sessions) {
            if (s.authenticated && s.info.channelId === client.info.channelId) {
              this.send(peerWs, { type: "CHAT_MESSAGE", message: chatMsg });
            }
          }
        } else if (msg.scope === "direct" && msg.targetConnectionId) {
          this.send(ws, { type: "CHAT_MESSAGE", message: chatMsg });
          for (const [peerWs, s] of this.sessions) {
            if (s.authenticated && s.info.connectionId === msg.targetConnectionId && peerWs !== ws) {
              this.send(peerWs, { type: "CHAT_MESSAGE", message: chatMsg });
            }
          }
        }
        return;
      }

      case "POKE_USER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.POKE)) return;
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.connectionId === msg.targetConnectionId) {
            this.send(peerWs, {
              type: "POKED",
              fromConnectionId: client.info.connectionId,
              fromNickname: client.info.nickname,
              message: msg.message.slice(0, 200) || "Hey!",
              timestamp: Date.now(),
            });
          }
        }
        return;
      }

      case "USE_PRIVILEGE_KEY": {
        const clean = msg.token.trim();
        const rows = this.ctx.storage.sql
          .exec<{ token: string; role_id: string }>("SELECT token, role_id FROM privilege_keys WHERE token = ?", clean)
          .toArray();
        if (rows.length === 0) {
          this.send(ws, { type: "ERROR", code: "INVALID_KEY", message: "Invalid or already used Privilege Key" });
          return;
        }
        const roleId = rows[0].role_id;
        this.ctx.storage.sql.exec("DELETE FROM privilege_keys WHERE token = ?", clean);
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO member_roles (identity_fingerprint, role_id) VALUES (?, ?)",
          client.info.identityFingerprint,
          roleId
        );
        const roles = this.listRoles();
        const roleIds = this.getMemberRoleIds(client.info.identityFingerprint);
        const { mask } = this.computePermissions(roles, roleIds);
        client.info.roleIds = roleIds;
        client.info.effectivePermissions = mask;
        client.info.hasTalkPower = client.info.hasTalkPower || hasPermission(mask, Permission.BYPASS_MODERATED);
        ws.serializeAttachment(client);
        const roleName = roles.find((r) => r.id === roleId)?.name ?? roleId;
        this.send(ws, { type: "PRIVILEGE_KEY_APPLIED", roleName });
        this.broadcast({ type: "CLIENT_UPDATED", client: client.info });
        this.syncCloudflareAudioPeers();
        return;
      }

      case "CREATE_PRIVILEGE_KEY": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) return;
        await this.createPrivilegeKeyRpc(msg.roleId, msg.description ?? "");
        this.send(ws, { type: "PRIVILEGE_KEYS_LIST", keys: this.listPrivilegeKeys() });
        return;
      }

      case "LIST_PRIVILEGE_KEYS": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) return;
        this.send(ws, { type: "PRIVILEGE_KEYS_LIST", keys: this.listPrivilegeKeys() });
        return;
      }

      case "DELETE_PRIVILEGE_KEY": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) return;
        this.ctx.storage.sql.exec("DELETE FROM privilege_keys WHERE token = ?", msg.token);
        this.send(ws, { type: "PRIVILEGE_KEYS_LIST", keys: this.listPrivilegeKeys() });
        return;
      }

      case "SET_USER_ROLE": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_ROLES)) return;
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.connectionId === msg.targetConnectionId) {
            if (msg.enabled) {
              this.ctx.storage.sql.exec(
                "INSERT OR IGNORE INTO member_roles (identity_fingerprint, role_id) VALUES (?, ?)",
                s.info.identityFingerprint,
                msg.roleId
              );
            } else {
              this.ctx.storage.sql.exec(
                "DELETE FROM member_roles WHERE identity_fingerprint = ? AND role_id = ?",
                s.info.identityFingerprint,
                msg.roleId
              );
            }
            const roles = this.listRoles();
            const roleIds = this.getMemberRoleIds(s.info.identityFingerprint);
            s.info.roleIds = roleIds;
            s.info.effectivePermissions = this.computePermissions(roles, roleIds).mask;
            peerWs.serializeAttachment(s);
            this.broadcast({ type: "CLIENT_UPDATED", client: s.info });
            this.syncCloudflareAudioPeers();
            break;
          }
        }
        return;
      }

      case "SET_TALK_POWER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.GRANT_TALK_POWER)) return;
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.connectionId === msg.targetConnectionId) {
            s.info.hasTalkPower = msg.granted;
            peerWs.serializeAttachment(s);
            this.broadcast({ type: "CLIENT_UPDATED", client: s.info });
            this.syncCloudflareAudioPeers();
            break;
          }
        }
        return;
      }

      case "MOVE_USER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MOVE_USER)) return;
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.connectionId === msg.targetConnectionId) {
            s.info.channelId = msg.channelId;
            peerWs.serializeAttachment(s);
            this.broadcast({ type: "CLIENT_UPDATED", client: s.info });
            this.syncCloudflareAudioPeers();
            break;
          }
        }
        return;
      }

      case "KICK_USER": {
        const perm = msg.scope === "server" ? Permission.KICK_SERVER : Permission.KICK_CHANNEL;
        if (!hasPermission(client.info.effectivePermissions, perm)) return;
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.connectionId === msg.targetConnectionId) {
            this.send(peerWs, {
              type: "KICKED",
              scope: msg.scope,
              byNickname: client.info.nickname,
              reason: msg.reason || "Kicked",
            });
            if (msg.scope === "server") {
              peerWs.close();
            } else {
              const def = this.listChannels().find((c) => c.isDefault && !c.isSpacer);
              if (def) {
                s.info.channelId = def.id;
                peerWs.serializeAttachment(s);
                this.broadcast({ type: "CLIENT_UPDATED", client: s.info });
                this.syncCloudflareAudioPeers();
              }
            }
            break;
          }
        }
        return;
      }

      case "BAN_USER": {
        if (!hasPermission(client.info.effectivePermissions, Permission.BAN_USER)) return;
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.connectionId === msg.targetConnectionId) {
            const now = Date.now();
            const exp = msg.durationSeconds && msg.durationSeconds > 0 ? now + msg.durationSeconds * 1000 : null;
            this.ctx.storage.sql.exec(
              `INSERT INTO bans (id, identity_fingerprint, ip, nickname, reason, banned_by, expires_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              crypto.randomUUID(),
              s.info.identityFingerprint,
              s.ip,
              s.info.nickname,
              msg.reason || "Banned",
              client.info.nickname,
              exp,
              now
            );
            this.send(peerWs, { type: "ERROR", code: "BANNED", message: msg.reason || "Banned", fatal: true });
            peerWs.close();
            break;
          }
        }
        return;
      }

      case "LIST_BANS": {
        if (!hasPermission(client.info.effectivePermissions, Permission.BAN_USER)) return;
        this.send(ws, { type: "BANS_LIST", bans: this.listBans() });
        return;
      }

      case "REMOVE_BAN": {
        if (!hasPermission(client.info.effectivePermissions, Permission.BAN_USER)) return;
        this.ctx.storage.sql.exec("DELETE FROM bans WHERE id = ?", msg.banId);
        this.send(ws, { type: "BANS_LIST", bans: this.listBans() });
        return;
      }

      case "CREATE_CHANNEL": {
        const isPerm = msg.isPermanent !== false;
        if (isPerm && !hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) return;
        const id = crypto.randomUUID();
        this.ctx.storage.sql.exec(
          `INSERT INTO channels (id, parent_id, name, topic, position, password_plain, max_clients, is_default, is_permanent, is_moderated, is_spacer, bitrate)
           VALUES (?, ?, ?, ?, 99, ?, ?, 0, ?, ?, ?, ?)`,
          id,
          msg.parentId,
          msg.name.trim().slice(0, 64) || "Channel",
          msg.topic ?? "",
          msg.password ?? null,
          msg.maxClients ?? 0,
          isPerm ? 1 : 0,
          msg.isModerated ? 1 : 0,
          msg.isSpacer ? 1 : 0,
          msg.bitrate ?? 64000
        );
        this.broadcast({ type: "CHANNELS_SYNC", channels: this.listChannels() });
        return;
      }

      case "UPDATE_CHANNEL": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) return;
        if (msg.isDefault) {
          this.ctx.storage.sql.exec("UPDATE channels SET is_default = 0");
        }
        this.ctx.storage.sql.exec(
          `UPDATE channels SET
             name = COALESCE(?, name),
             topic = COALESCE(?, topic),
             max_clients = COALESCE(?, max_clients),
             is_default = COALESCE(?, is_default),
             is_permanent = COALESCE(?, is_permanent),
             is_moderated = COALESCE(?, is_moderated),
             bitrate = COALESCE(?, bitrate)
           WHERE id = ?`,
          msg.name ?? null,
          msg.topic ?? null,
          msg.maxClients ?? null,
          msg.isDefault !== undefined ? (msg.isDefault ? 1 : 0) : null,
          msg.isPermanent !== undefined ? (msg.isPermanent ? 1 : 0) : null,
          msg.isModerated !== undefined ? (msg.isModerated ? 1 : 0) : null,
          msg.bitrate ?? null,
          msg.channelId
        );
        if (msg.password !== undefined) {
          this.ctx.storage.sql.exec("UPDATE channels SET password_plain = ? WHERE id = ?", msg.password || null, msg.channelId);
        }
        this.broadcast({ type: "CHANNELS_SYNC", channels: this.listChannels() });
        this.syncCloudflareAudioPeers();
        return;
      }

      case "DELETE_CHANNEL": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) return;
        const chs = this.listChannels();
        const def = chs.find((c) => c.isDefault && c.id !== msg.channelId);
        if (!def) return;
        const oldFiles = this.listChannelFiles(msg.channelId);
        for (const f of oldFiles) {
          this.ctx.storage.sql.exec("DELETE FROM channel_file_chunks WHERE file_id = ?", f.id);
        }
        this.ctx.storage.sql.exec("DELETE FROM channel_files WHERE channel_id = ?", msg.channelId);
        this.ctx.storage.sql.exec("DELETE FROM channels WHERE id = ?", msg.channelId);
        for (const [peerWs, s] of this.sessions) {
          if (s.authenticated && s.info.channelId === msg.channelId) {
            s.info.channelId = def.id;
            peerWs.serializeAttachment(s);
            this.broadcast({ type: "CLIENT_UPDATED", client: s.info });
          }
        }
        this.broadcast({ type: "CHANNELS_SYNC", channels: this.listChannels() });
        this.syncCloudflareAudioPeers();
        return;
      }

      case "MOVE_CHANNEL": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS)) return;
        const all = this.listChannels();
        const byId = new Map(all.map((c) => [c.id, c]));
        const moving = byId.get(msg.channelId);
        if (!moving) return;

        const targetParentId = moving.isSpacer ? null : msg.newParentId;
        if (targetParentId) {
          const parent = byId.get(targetParentId);
          if (!parent || parent.isSpacer) return;
          let cur: string | null = targetParentId;
          while (cur) {
            if (cur === msg.channelId) return;
            cur = byId.get(cur)?.parentId ?? null;
          }
        }

        const oldParentId = moving.parentId;
        const siblings = all
          .filter((c) => c.parentId === targetParentId && c.id !== msg.channelId)
          .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

        const clampedIdx = Math.max(0, Math.min(siblings.length, Math.floor(msg.newIndex)));
        siblings.splice(clampedIdx, 0, moving);

        siblings.forEach((ch, idx) => {
          this.ctx.storage.sql.exec("UPDATE channels SET parent_id = ?, position = ? WHERE id = ?", targetParentId, idx, ch.id);
        });

        if (oldParentId !== targetParentId) {
          const oldSibs = all
            .filter((c) => c.parentId === oldParentId && c.id !== msg.channelId)
            .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
          oldSibs.forEach((ch, idx) => {
            this.ctx.storage.sql.exec("UPDATE channels SET parent_id = ?, position = ? WHERE id = ?", oldParentId, idx, ch.id);
          });
        }

        this.broadcast({ type: "CHANNELS_SYNC", channels: this.listChannels() });
        return;
      }

      case "LIST_CHANNEL_FILES": {
        this.send(ws, {
          type: "CHANNEL_FILES_LIST",
          channelId: msg.channelId,
          files: this.listChannelFiles(msg.channelId),
        });
        return;
      }

      case "DELETE_CHANNEL_FILE": {
        const rows = this.ctx.storage.sql
          .exec<Record<string, SqlStorageValue>>("SELECT * FROM channel_files WHERE id = ?", msg.fileId)
          .toArray();
        if (rows.length === 0) return;
        const row = rows[0];
        const canManage = hasPermission(client.info.effectivePermissions, Permission.MANAGE_CHANNELS);
        const isUploader = String(row.uploader_fingerprint) === client.info.identityFingerprint;
        if (!canManage && !isUploader) {
          this.send(ws, { type: "ERROR", code: "NO_PERMISSION", message: "Cannot delete another user's file" });
          return;
        }
        const chId = String(row.channel_id);
        this.ctx.storage.sql.exec("DELETE FROM channel_file_chunks WHERE file_id = ?", msg.fileId);
        this.ctx.storage.sql.exec("DELETE FROM channel_files WHERE id = ?", msg.fileId);
        this.broadcast({ type: "CHANNELS_SYNC", channels: this.listChannels() });
        this.broadcast({ type: "CHANNEL_FILES_LIST", channelId: chId, files: this.listChannelFiles(chId) });
        return;
      }

      case "UPDATE_CLAN_SETTINGS": {
        if (!hasPermission(client.info.effectivePermissions, Permission.MANAGE_SERVER)) return;
        await this.updateClanSettings({
          name: msg.name,
          welcomeMessage: msg.welcomeMessage,
          maxClients: msg.maxClients,
          password: msg.password,
        });
        return;
      }

      // ---- Cloudflare Realtime SFU Signaling ----

      case "CF_CREATE_SESSION": {
        try {
          const created = await cfCreateSession(this.env);
          client.info.cfSessionId = created.sessionId;
          ws.serializeAttachment(client);
          this.send(ws, { type: "CF_RESPONSE", requestId: msg.requestId, ok: true, data: created });
        } catch (err) {
          this.send(ws, {
            type: "CF_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Failed to create SFU session",
          });
        }
        return;
      }

      case "CF_PUBLISH_AUDIO": {
        try {
          const pub = await cfPublishAudioTrack(this.env, msg.sessionId, msg.sdpOffer, msg.trackName);
          client.info.cfSessionId = msg.sessionId;
          client.info.cfAudioTrackName = pub.tracks[0]?.trackName ?? msg.trackName;
          ws.serializeAttachment(client);
          this.send(ws, { type: "CF_RESPONSE", requestId: msg.requestId, ok: true, data: pub });
          this.syncCloudflareAudioPeers();
        } catch (err) {
          this.send(ws, {
            type: "CF_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Failed to publish audio",
          });
        }
        return;
      }

      case "CF_SUBSCRIBE_TRACKS": {
        try {
          const sub = await cfSubscribeRemoteTracks(this.env, msg.sessionId, msg.remoteTracks);
          this.send(ws, { type: "CF_RESPONSE", requestId: msg.requestId, ok: true, data: sub });
        } catch (err) {
          this.send(ws, {
            type: "CF_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Failed to subscribe tracks",
          });
        }
        return;
      }

      case "CF_RENEGOTIATE": {
        try {
          await cfRenegotiateSession(this.env, msg.sessionId, msg.sdpAnswer);
          this.send(ws, { type: "CF_RESPONSE", requestId: msg.requestId, ok: true });
        } catch (err) {
          this.send(ws, {
            type: "CF_RESPONSE",
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : "Failed to renegotiate",
          });
        }
        return;
      }
    }
  }

  public async webSocketClose(ws: WebSocket): Promise<void> {
    const client = this.sessions.get(ws);
    this.sessions.delete(ws);
    if (client?.authenticated) {
      this.broadcast({ type: "CLIENT_LEFT", connectionId: client.info.connectionId });
      this.broadcast({
        type: "SERVER_EVENT",
        text: `${client.info.nickname} disconnected`,
        timestamp: Date.now(),
      });
      this.syncCloudflareAudioPeers();
    }
  }

  public async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private syncCloudflareAudioPeers(): void {
    const channels = new Map(this.listChannels().map((c) => [c.id, c]));
    const allClients = Array.from(this.sessions.entries()).filter(([, s]) => s.authenticated);

    for (const [listenerWs, listener] of allClients) {
      if (listener.info.soundMuted || !listener.info.cfSessionId) {
        this.send(listenerWs, { type: "CF_ACTIVE_AUDIO_PEERS", peers: [] });
        continue;
      }

      const audiblePeers: Array<{ connectionId: string; sessionId: string; trackName: string }> = [];
      for (const [, speaker] of allClients) {
        if (speaker.info.connectionId === listener.info.connectionId) continue;
        if (!speaker.info.cfSessionId || !speaker.info.cfAudioTrackName) continue;
        if (!hasPermission(speaker.info.effectivePermissions, Permission.SPEAK)) continue;

        let audible = false;
        if (speaker.whisperTarget) {
          audible =
            speaker.whisperTarget.kind === "clients"
              ? speaker.whisperTarget.connectionIds.includes(listener.info.connectionId)
              : speaker.whisperTarget.channelIds.includes(listener.info.channelId);
        } else if (speaker.info.channelId === listener.info.channelId) {
          const ch = channels.get(speaker.info.channelId);
          audible =
            !ch?.isModerated ||
            speaker.info.hasTalkPower ||
            hasPermission(speaker.info.effectivePermissions, Permission.BYPASS_MODERATED);
        }

        if (audible) {
          audiblePeers.push({
            connectionId: speaker.info.connectionId,
            sessionId: speaker.info.cfSessionId,
            trackName: speaker.info.cfAudioTrackName,
          });
        }
      }

      this.send(listenerWs, { type: "CF_ACTIVE_AUDIO_PEERS", peers: audiblePeers });
    }
  }

  // ---- SQL Helpers ----

  private listChannels(): ChannelInfo[] {
    return this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(
        `SELECT c.*,
           (SELECT COUNT(*) FROM channel_files cf WHERE cf.channel_id = c.id) AS file_count
         FROM channels c
         ORDER BY c.position ASC, c.name ASC`
      )
      .toArray()
      .map((r) => ({
        id: String(r.id),
        parentId: r.parent_id ? String(r.parent_id) : null,
        name: String(r.name),
        topic: String(r.topic ?? ""),
        position: Number(r.position ?? 0),
        hasPassword: Boolean(r.password_plain),
        maxClients: Number(r.max_clients ?? 0),
        isDefault: Boolean(r.is_default),
        isPermanent: Boolean(r.is_permanent),
        isModerated: Boolean(r.is_moderated),
        isSpacer: Boolean(r.is_spacer),
        bitrate: Number(r.bitrate ?? 64000),
        fileCount: Number(r.file_count ?? 0),
      }));
  }

  private listChannelFiles(channelId: string): ChannelFileInfo[] {
    return this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(
        "SELECT * FROM channel_files WHERE channel_id = ? ORDER BY created_at DESC",
        channelId
      )
      .toArray()
      .map((r) => ({
        id: String(r.id),
        channelId: String(r.channel_id),
        name: String(r.name),
        sizeBytes: Number(r.size_bytes),
        mimeType: String(r.mime_type),
        uploaderNickname: String(r.uploader_nickname),
        uploaderFingerprint: String(r.uploader_fingerprint),
        createdAt: Number(r.created_at),
      }));
  }

  private checkChannelPassword(channelId: string, pwd?: string): boolean {
    const rows = this.ctx.storage.sql
      .exec<{ password_plain: string | null }>("SELECT password_plain FROM channels WHERE id = ?", channelId)
      .toArray();
    if (!rows[0] || !rows[0].password_plain) return true;
    return rows[0].password_plain === (pwd ?? "");
  }

  private listRoles(): ClanRole[] {
    return this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>("SELECT * FROM roles ORDER BY priority DESC")
      .toArray()
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        badge: String(r.badge),
        color: String(r.color),
        priority: Number(r.priority),
        permissions: Number(r.permissions),
        isDefault: Boolean(r.is_default),
        isAdmin: Boolean(r.is_admin),
      }));
  }

  private getMemberRoleIds(fp: string): string[] {
    const rows = this.ctx.storage.sql
      .exec<{ role_id: string }>("SELECT role_id FROM member_roles WHERE identity_fingerprint = ?", fp)
      .toArray();
    if (rows.length > 0) return rows.map((r) => r.role_id);
    return ["guest"];
  }

  private computePermissions(roles: ClanRole[], roleIds: string[]): { mask: number } {
    let mask = 0;
    for (const r of roles) {
      if (roleIds.includes(r.id)) mask |= r.permissions;
    }
    return { mask };
  }

  private listPrivilegeKeys(): PrivilegeKeyInfo[] {
    const roleMap = new Map(this.listRoles().map((r) => [r.id, r.name]));
    return this.ctx.storage.sql
      .exec<{ token: string; role_id: string; description: string; created_at: number }>(
        "SELECT * FROM privilege_keys ORDER BY created_at DESC"
      )
      .toArray()
      .map((k) => ({
        token: k.token,
        roleId: k.role_id,
        roleName: roleMap.get(k.role_id) ?? k.role_id,
        description: k.description,
        createdAt: Number(k.created_at),
      }));
  }

  private listBans(): BanRecord[] {
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM bans WHERE expires_at IS NOT NULL AND expires_at <= ?", now);
    return this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>("SELECT * FROM bans ORDER BY created_at DESC")
      .toArray()
      .map((b) => ({
        id: String(b.id),
        identityFingerprint: b.identity_fingerprint ? String(b.identity_fingerprint) : null,
        ip: b.ip ? String(b.ip) : null,
        nickname: String(b.nickname),
        reason: String(b.reason),
        bannedBy: String(b.banned_by),
        expiresAt: b.expires_at ? Number(b.expires_at) : null,
        createdAt: Number(b.created_at),
      }));
  }

  private checkActiveBan(fp: string, ip: string | null): BanRecord | null {
    for (const b of this.listBans()) {
      if ((b.identityFingerprint && b.identityFingerprint === fp) || (ip && b.ip && b.ip === ip)) {
        return b;
      }
    }
    return null;
  }

  private broadcast(msg: ServerToClientMessage, excludeId?: string): void {
    const data = JSON.stringify(msg);
    for (const [ws, s] of this.sessions) {
      if (!s.authenticated) continue;
      if (excludeId && s.info.connectionId === excludeId) continue;
      try {
        ws.send(data);
      } catch {
        // ignore closed socket
      }
    }
  }

  private send(ws: WebSocket, msg: ServerToClientMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
  }
}
