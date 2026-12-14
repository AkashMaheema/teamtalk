import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_CLAN_ROLES,
  normalizeClanSlug,
  type BanRecord,
  type ChannelFileInfo,
  type ChannelInfo,
  type ClanInfo,
  type ClanRole,
  type ClanSnapshot,
  type PrivilegeKeyInfo,
  type SystemSnapshot,
} from "@team-talk/shared";

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.createHash("sha256").update(`${salt}:${plain}`).digest("hex");
  return `sha256$${salt}$${hash}`;
}

export function verifyPassword(plain: string, storedHash: string | null): boolean {
  if (!storedHash) return true;
  if (storedHash.startsWith("sha256$")) {
    const [, salt, expectedHex] = storedHash.split("$");
    if (!salt || !expectedHex) return false;
    const actualHex = crypto.createHash("sha256").update(`${salt}:${plain}`).digest("hex");
    return actualHex === expectedHex;
  }
  const [salt, expectedHex] = storedHash.split(":");
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(plain, salt, 32);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function generatePrivilegeToken(): string {
  // TeamSpeak-like readable token e.g. TT-XXXX-XXXX-XXXX-XXXX
  const raw = crypto.randomBytes(12).toString("base64url").replace(/[^a-zA-Z0-9]/g, "A").slice(0, 16).toUpperCase();
  return `TT-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export interface StoredClanRow {
  slug: string;
  name: string;
  welcome_message: string;
  max_clients: number;
  password_hash: string | null;
  suspended: number;
  created_at: number;
}

export class TeamTalkDatabase {
  public readonly db: DatabaseSync;
  public readonly serverLabel: string;
  public readonly filesRootDir: string;

  constructor(dbFilePath: string, serverLabel: string) {
    const baseDir = path.dirname(dbFilePath);
    fs.mkdirSync(baseDir, { recursive: true });
    this.filesRootDir = path.join(baseDir, "files");
    fs.mkdirSync(this.filesRootDir, { recursive: true });
    this.db = new DatabaseSync(dbFilePath);
    this.serverLabel = serverLabel;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS clans (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        welcome_message TEXT NOT NULL DEFAULT 'Welcome to Team Talk!',
        max_clients INTEGER NOT NULL DEFAULT 0,
        password_hash TEXT,
        suspended INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        clan_slug TEXT NOT NULL REFERENCES clans(slug) ON DELETE CASCADE,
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

      CREATE INDEX IF NOT EXISTS idx_channels_clan ON channels(clan_slug, position);

      CREATE TABLE IF NOT EXISTS roles (
        clan_slug TEXT NOT NULL REFERENCES clans(slug) ON DELETE CASCADE,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        badge TEXT NOT NULL,
        color TEXT NOT NULL,
        priority INTEGER NOT NULL,
        permissions INTEGER NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        is_admin INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (clan_slug, id)
      );

      CREATE TABLE IF NOT EXISTS member_roles (
        clan_slug TEXT NOT NULL REFERENCES clans(slug) ON DELETE CASCADE,
        identity_fingerprint TEXT NOT NULL,
        role_id TEXT NOT NULL,
        PRIMARY KEY (clan_slug, identity_fingerprint, role_id)
      );

      CREATE TABLE IF NOT EXISTS privilege_keys (
        token TEXT PRIMARY KEY,
        clan_slug TEXT NOT NULL REFERENCES clans(slug) ON DELETE CASCADE,
        role_id TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bans (
        id TEXT PRIMARY KEY,
        clan_slug TEXT NOT NULL REFERENCES clans(slug) ON DELETE CASCADE,
        identity_fingerprint TEXT,
        ip TEXT,
        nickname TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        banned_by TEXT NOT NULL,
        expires_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channel_files (
        id TEXT PRIMARY KEY,
        clan_slug TEXT NOT NULL REFERENCES clans(slug) ON DELETE CASCADE,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        size_bytes INTEGER NOT NULL,
        uploader_nickname TEXT NOT NULL,
        uploader_fingerprint TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_channel_files_ch ON channel_files(clan_slug, channel_id, created_at DESC);
    `);
  }

  public getOrCreateMasterToken(envToken?: string): string {
    if (envToken && envToken.trim()) {
      this.db
        .prepare("INSERT INTO settings (key, value) VALUES ('master_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(envToken.trim());
      return envToken.trim();
    }
    const existing = this.db.prepare("SELECT value FROM settings WHERE key = 'master_token'").get() as { value: string } | undefined;
    if (existing?.value) return existing.value;
    const generated = `tt_master_${crypto.randomBytes(18).toString("base64url")}`;
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('master_token', ?)").run(generated);
    return generated;
  }

  public listClans(): StoredClanRow[] {
    return this.db.prepare("SELECT * FROM clans ORDER BY created_at ASC").all() as unknown as StoredClanRow[];
  }

  public getClanRow(slug: string): StoredClanRow | undefined {
    return this.db.prepare("SELECT * FROM clans WHERE slug = ?").get(slug) as unknown as StoredClanRow | undefined;
  }

  public toClanInfo(row: StoredClanRow): ClanInfo {
    return {
      slug: row.slug,
      name: row.name,
      welcomeMessage: row.welcome_message,
      maxClients: row.max_clients,
      hasPassword: Boolean(row.password_hash),
      createdAt: row.created_at,
      backendKind: "vm-mediasoup",
      serverLabel: this.serverLabel,
    };
  }

  public createClan(params: {
    slug: string;
    name: string;
    welcomeMessage?: string;
    maxClients?: number;
    password?: string;
  }): { clan: ClanInfo; adminPrivilegeKey: string } {
    const slug = normalizeClanSlug(params.slug);
    if (!slug || slug === "admin" || slug === "www" || slug === "api") {
      throw new Error(`Invalid or reserved clan subdomain slug: "${params.slug}"`);
    }
    if (this.getClanRow(slug)) {
      throw new Error(`Clan subdomain "${slug}" already exists`);
    }

    const now = Date.now();
    const passwordHash = params.password ? hashPassword(params.password) : null;
    const maxClients = Math.max(0, Math.floor(params.maxClients ?? 0));
    const welcome = params.welcomeMessage?.trim() || `Welcome to ${params.name} on Team Talk (TT)!`;

    this.db
      .prepare(
        "INSERT INTO clans (slug, name, welcome_message, max_clients, password_hash, suspended, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
      )
      .run(slug, params.name.trim(), welcome, maxClients, passwordHash, now);

    // Seed default roles
    const insertRole = this.db.prepare(
      "INSERT INTO roles (clan_slug, id, name, badge, color, priority, permissions, is_default, is_admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const r of DEFAULT_CLAN_ROLES) {
      insertRole.run(slug, r.id, r.name, r.badge, r.color, r.priority, r.permissions, r.isDefault ? 1 : 0, r.isAdmin ? 1 : 0);
    }

    // Seed classic TeamSpeak-style default channel hierarchy
    const insertChannel = this.db.prepare(
      `INSERT INTO channels (id, clan_slug, parent_id, name, topic, position, password_plain, max_clients, is_default, is_permanent, is_moderated, is_spacer, bitrate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    );
    const lobbyId = crypto.randomUUID();
    const matchParentId = crypto.randomUUID();
    insertChannel.run(lobbyId, slug, null, "Lobby", "Main Entrance & Hangout", 0, null, 0, 1, 0, 0, 64000);
    insertChannel.run(matchParentId, slug, null, "Match Rooms", "Competitive Squad Channels", 1, null, 0, 0, 0, 0, 64000);
    insertChannel.run(crypto.randomUUID(), slug, matchParentId, "Squad Alpha", "Team 1 Voice", 0, null, 0, 0, 0, 0, 64000);
    insertChannel.run(crypto.randomUUID(), slug, matchParentId, "Squad Bravo", "Team 2 Voice", 1, null, 0, 0, 0, 0, 64000);
    insertChannel.run(crypto.randomUUID(), slug, null, "─── Staff & AFK ───", "", 2, null, 0, 0, 0, 1, 64000);
    insertChannel.run(crypto.randomUUID(), slug, null, "Clan Leaders", "Moderated Briefing Room", 3, null, 0, 0, 1, 0, 64000);
    insertChannel.run(crypto.randomUUID(), slug, null, "AFK / Muted", "Away From Keyboard", 4, null, 0, 0, 1, 0, 32000);

    const adminKey = this.createPrivilegeKey(slug, "clan-admin", "Initial Clan Admin Key");
    const row = this.getClanRow(slug)!;
    return { clan: this.toClanInfo(row), adminPrivilegeKey: adminKey.token };
  }

  public updateClan(
    slug: string,
    patch: {
      name?: string;
      welcomeMessage?: string;
      maxClients?: number;
      password?: string | null;
      suspended?: boolean;
    }
  ): StoredClanRow {
    const existing = this.getClanRow(slug);
    if (!existing) throw new Error(`Clan "${slug}" not found`);

    const name = patch.name !== undefined ? patch.name.trim() || existing.name : existing.name;
    const welcome = patch.welcomeMessage !== undefined ? patch.welcomeMessage : existing.welcome_message;
    const maxClients = patch.maxClients !== undefined ? Math.max(0, Math.floor(patch.maxClients)) : existing.max_clients;
    const passwordHash =
      patch.password === undefined ? existing.password_hash : patch.password === null || patch.password === "" ? null : hashPassword(patch.password);
    const suspended = patch.suspended !== undefined ? (patch.suspended ? 1 : 0) : existing.suspended;

    this.db
      .prepare(
        "UPDATE clans SET name = ?, welcome_message = ?, max_clients = ?, password_hash = ?, suspended = ? WHERE slug = ?"
      )
      .run(name, welcome, maxClients, passwordHash, suspended, slug);

    return this.getClanRow(slug)!;
  }

  public deleteClan(slug: string): void {
    this.db.prepare("DELETE FROM clans WHERE slug = ?").run(slug);
    const clanDir = path.join(this.filesRootDir, slug);
    fs.rmSync(clanDir, { recursive: true, force: true });
  }

  // ---- Channels ----

  public listChannels(clanSlug: string): ChannelInfo[] {
    const rows = this.db
      .prepare(
        `SELECT c.*,
           (SELECT COUNT(*) FROM channel_files cf WHERE cf.channel_id = c.id) AS file_count
         FROM channels c
         WHERE c.clan_slug = ?
         ORDER BY c.position ASC, c.name ASC`
      )
      .all(clanSlug) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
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

  public countChannels(clanSlug: string): number {
    const row = this.db.prepare("SELECT COUNT(*) as cnt FROM channels WHERE clan_slug = ?").get(clanSlug) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  public checkChannelPassword(clanSlug: string, channelId: string, provided?: string): boolean {
    const row = this.db
      .prepare("SELECT password_plain FROM channels WHERE clan_slug = ? AND id = ?")
      .get(clanSlug, channelId) as { password_plain: string | null } | undefined;
    if (!row || !row.password_plain) return true;
    return row.password_plain === (provided ?? "");
  }

  public createChannel(
    clanSlug: string,
    input: {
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
  ): ChannelInfo {
    const id = crypto.randomUUID();
    const maxPosRow = this.db
      .prepare("SELECT COALESCE(MAX(position), -1) as maxPos FROM channels WHERE clan_slug = ? AND COALESCE(parent_id, '') = ?")
      .get(clanSlug, input.parentId ?? "") as { maxPos: number };
    const pos = Number(maxPosRow?.maxPos ?? -1) + 1;

    this.db
      .prepare(
        `INSERT INTO channels (id, clan_slug, parent_id, name, topic, position, password_plain, max_clients, is_default, is_permanent, is_moderated, is_spacer, bitrate)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(
        id,
        clanSlug,
        input.parentId,
        input.name.trim().slice(0, 64) || "New Channel",
        (input.topic ?? "").slice(0, 256),
        pos,
        input.password ? input.password : null,
        Math.max(0, Math.floor(input.maxClients ?? 0)),
        input.isPermanent !== false ? 1 : 0,
        input.isModerated ? 1 : 0,
        input.isSpacer ? 1 : 0,
        input.bitrate ?? 64000
      );

    return this.listChannels(clanSlug).find((c) => c.id === id)!;
  }

  public updateChannel(
    clanSlug: string,
    channelId: string,
    patch: {
      name?: string;
      topic?: string;
      password?: string | null;
      maxClients?: number;
      isDefault?: boolean;
      isPermanent?: boolean;
      isModerated?: boolean;
      bitrate?: number;
      position?: number;
    }
  ): void {
    const row = this.db
      .prepare("SELECT * FROM channels WHERE clan_slug = ? AND id = ?")
      .get(clanSlug, channelId) as Record<string, unknown> | undefined;
    if (!row) throw new Error("Channel not found");

    if (patch.isDefault) {
      this.db.prepare("UPDATE channels SET is_default = 0 WHERE clan_slug = ?").run(clanSlug);
    }

    const name = patch.name !== undefined ? patch.name.trim() || String(row.name) : String(row.name);
    const topic = patch.topic !== undefined ? patch.topic : String(row.topic ?? "");
    const password =
      patch.password === undefined ? (row.password_plain as string | null) : patch.password ? patch.password : null;
    const maxClients = patch.maxClients !== undefined ? Math.max(0, Math.floor(patch.maxClients)) : Number(row.max_clients);
    const isDefault = patch.isDefault !== undefined ? (patch.isDefault ? 1 : 0) : Number(row.is_default);
    const isPermanent = patch.isPermanent !== undefined ? (patch.isPermanent ? 1 : 0) : Number(row.is_permanent);
    const isModerated = patch.isModerated !== undefined ? (patch.isModerated ? 1 : 0) : Number(row.is_moderated);
    const bitrate = patch.bitrate !== undefined ? patch.bitrate : Number(row.bitrate);
    const position = patch.position !== undefined ? patch.position : Number(row.position);

    this.db
      .prepare(
        `UPDATE channels
         SET name = ?, topic = ?, password_plain = ?, max_clients = ?, is_default = ?, is_permanent = ?, is_moderated = ?, bitrate = ?, position = ?
         WHERE clan_slug = ? AND id = ?`
      )
      .run(name, topic, password, maxClients, isDefault, isPermanent, isModerated, bitrate, position, clanSlug, channelId);
  }

  public deleteChannel(clanSlug: string, channelId: string): string {
    const channels = this.listChannels(clanSlug);
    const target = channels.find((c) => c.id === channelId);
    if (!target) throw new Error("Channel not found");
    if (target.isDefault) throw new Error("Cannot delete the default channel");

    const fallback = channels.find((c) => c.isDefault && c.id !== channelId) ?? channels.find((c) => c.id !== channelId && !c.isSpacer);
    if (!fallback) throw new Error("Cannot delete the last channel");

    const toDeleteFiles = this.listChannelFiles(clanSlug, channelId);
    for (const f of toDeleteFiles) {
      fs.rmSync(path.join(this.filesRootDir, clanSlug, f.id), { force: true });
    }
    this.db.prepare("UPDATE channels SET parent_id = NULL WHERE clan_slug = ? AND parent_id = ?").run(clanSlug, channelId);
    this.db.prepare("DELETE FROM channels WHERE clan_slug = ? AND id = ?").run(clanSlug, channelId);
    return fallback.id;
  }

  // ---- Channel File Browser (< 10 MB per file) ----

  public saveChannelFile(params: {
    clanSlug: string;
    channelId: string;
    name: string;
    mimeType: string;
    data: Buffer;
    uploaderNickname: string;
    uploaderFingerprint: string;
  }): ChannelFileInfo {
    const ch = this.listChannels(params.clanSlug).find((c) => c.id === params.channelId && !c.isSpacer);
    if (!ch) throw new Error("Channel not found");

    const id = crypto.randomUUID();
    const safeName = path.basename(params.name.trim() || "file.bin").replace(/[\r\n"]/g, "_").slice(0, 140);
    const now = Date.now();
    const clanDir = path.join(this.filesRootDir, params.clanSlug);
    fs.mkdirSync(clanDir, { recursive: true });
    fs.writeFileSync(path.join(clanDir, id), params.data);

    this.db
      .prepare(
        `INSERT INTO channel_files (id, clan_slug, channel_id, name, mime_type, size_bytes, uploader_nickname, uploader_fingerprint, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.clanSlug,
        params.channelId,
        safeName,
        params.mimeType || "application/octet-stream",
        params.data.byteLength,
        params.uploaderNickname,
        params.uploaderFingerprint,
        now
      );

    return {
      id,
      channelId: params.channelId,
      name: safeName,
      sizeBytes: params.data.byteLength,
      mimeType: params.mimeType || "application/octet-stream",
      uploaderNickname: params.uploaderNickname,
      uploaderFingerprint: params.uploaderFingerprint,
      createdAt: now,
    };
  }

  public listChannelFiles(clanSlug: string, channelId: string): ChannelFileInfo[] {
    const rows = this.db
      .prepare("SELECT * FROM channel_files WHERE clan_slug = ? AND channel_id = ? ORDER BY created_at DESC")
      .all(clanSlug, channelId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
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

  public getChannelFile(
    clanSlug: string,
    fileId: string
  ): { meta: ChannelFileInfo; diskPath: string } | null {
    const row = this.db
      .prepare("SELECT * FROM channel_files WHERE clan_slug = ? AND id = ?")
      .get(clanSlug, fileId) as Record<string, unknown> | undefined;
    if (!row) return null;

    const diskPath = path.join(this.filesRootDir, clanSlug, String(row.id));
    if (!fs.existsSync(diskPath)) return null;

    return {
      meta: {
        id: String(row.id),
        channelId: String(row.channel_id),
        name: String(row.name),
        sizeBytes: Number(row.size_bytes),
        mimeType: String(row.mime_type),
        uploaderNickname: String(row.uploader_nickname),
        uploaderFingerprint: String(row.uploader_fingerprint),
        createdAt: Number(row.created_at),
      },
      diskPath,
    };
  }

  public deleteChannelFile(clanSlug: string, fileId: string): ChannelFileInfo | null {
    const found = this.getChannelFile(clanSlug, fileId);
    if (!found) return null;
    this.db.prepare("DELETE FROM channel_files WHERE clan_slug = ? AND id = ?").run(clanSlug, fileId);
    fs.rmSync(found.diskPath, { force: true });
    return found.meta;
  }

  public moveChannel(clanSlug: string, channelId: string, newParentId: string | null, newIndex: number): void {
    const all = this.listChannels(clanSlug);
    const byId = new Map(all.map((c) => [c.id, c]));
    const moving = byId.get(channelId);
    if (!moving) throw new Error("Channel not found");

    const targetParentId = moving.isSpacer ? null : newParentId;
    if (targetParentId) {
      const parent = byId.get(targetParentId);
      if (!parent) throw new Error("Target parent channel not found");
      if (parent.isSpacer) throw new Error("Cannot nest a channel inside a spacer");

      // Prevent cycle (moving a channel into itself or its own descendant)
      let cur: string | null = targetParentId;
      while (cur) {
        if (cur === channelId) throw new Error("Cannot move a channel into its own sub-channel");
        cur = byId.get(cur)?.parentId ?? null;
      }
    }

    const oldParentId = moving.parentId;
    const siblings = all
      .filter((c) => c.parentId === targetParentId && c.id !== channelId)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

    const clampedIdx = Math.max(0, Math.min(siblings.length, Math.floor(newIndex)));
    siblings.splice(clampedIdx, 0, moving);

    const upd = this.db.prepare("UPDATE channels SET parent_id = ?, position = ? WHERE clan_slug = ? AND id = ?");
    siblings.forEach((ch, idx) => {
      upd.run(targetParentId, idx, clanSlug, ch.id);
    });

    if (oldParentId !== targetParentId) {
      const oldSiblings = all
        .filter((c) => c.parentId === oldParentId && c.id !== channelId)
        .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
      oldSiblings.forEach((ch, idx) => {
        upd.run(oldParentId, idx, clanSlug, ch.id);
      });
    }
  }

  // ---- Roles & Privilege Keys ----

  public listRoles(clanSlug: string): ClanRole[] {
    const rows = this.db
      .prepare("SELECT * FROM roles WHERE clan_slug = ? ORDER BY priority DESC")
      .all(clanSlug) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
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

  public getMemberRoleIds(clanSlug: string, identityFingerprint: string): string[] {
    const rows = this.db
      .prepare("SELECT role_id FROM member_roles WHERE clan_slug = ? AND identity_fingerprint = ?")
      .all(clanSlug, identityFingerprint) as Array<{ role_id: string }>;
    const saved = rows.map((r) => r.role_id);
    if (saved.length > 0) return saved;
    const def = this.listRoles(clanSlug).find((r) => r.isDefault);
    return def ? [def.id] : ["guest"];
  }

  public setMemberRole(clanSlug: string, identityFingerprint: string, roleId: string, enabled: boolean): string[] {
    if (enabled) {
      this.db
        .prepare("INSERT OR IGNORE INTO member_roles (clan_slug, identity_fingerprint, role_id) VALUES (?, ?, ?)")
        .run(clanSlug, identityFingerprint, roleId);
    } else {
      this.db
        .prepare("DELETE FROM member_roles WHERE clan_slug = ? AND identity_fingerprint = ? AND role_id = ?")
        .run(clanSlug, identityFingerprint, roleId);
    }
    return this.getMemberRoleIds(clanSlug, identityFingerprint);
  }

  public createPrivilegeKey(clanSlug: string, roleId: string, description = ""): PrivilegeKeyInfo {
    const roles = this.listRoles(clanSlug);
    const role = roles.find((r) => r.id === roleId);
    if (!role) throw new Error(`Role "${roleId}" does not exist`);

    const token = generatePrivilegeToken();
    const now = Date.now();
    this.db
      .prepare("INSERT INTO privilege_keys (token, clan_slug, role_id, description, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(token, clanSlug, roleId, description, now);

    return {
      token,
      roleId,
      roleName: role.name,
      description,
      createdAt: now,
    };
  }

  public listPrivilegeKeys(clanSlug: string): PrivilegeKeyInfo[] {
    const roles = new Map(this.listRoles(clanSlug).map((r) => [r.id, r.name]));
    const rows = this.db
      .prepare("SELECT * FROM privilege_keys WHERE clan_slug = ? ORDER BY created_at DESC")
      .all(clanSlug) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      token: String(r.token),
      roleId: String(r.role_id),
      roleName: roles.get(String(r.role_id)) ?? String(r.role_id),
      description: String(r.description ?? ""),
      createdAt: Number(r.created_at),
    }));
  }

  public deletePrivilegeKey(clanSlug: string, token: string): void {
    this.db.prepare("DELETE FROM privilege_keys WHERE clan_slug = ? AND token = ?").run(clanSlug, token);
  }

  public redeemPrivilegeKey(clanSlug: string, token: string, identityFingerprint: string): ClanRole {
    const clean = token.trim();
    const row = this.db
      .prepare("SELECT * FROM privilege_keys WHERE clan_slug = ? AND token = ?")
      .get(clanSlug, clean) as { token: string; role_id: string } | undefined;
    if (!row) {
      throw new Error("Invalid or already used Privilege Key");
    }
    const role = this.listRoles(clanSlug).find((r) => r.id === row.role_id);
    if (!role) {
      throw new Error("Role linked to Privilege Key no longer exists");
    }
    this.db.prepare("DELETE FROM privilege_keys WHERE token = ?").run(clean);
    this.setMemberRole(clanSlug, identityFingerprint, role.id, true);
    return role;
  }

  // ---- Bans ----

  public checkActiveBan(clanSlug: string, identityFingerprint: string, ip: string | null): BanRecord | null {
    const now = Date.now();
    this.db.prepare("DELETE FROM bans WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now);

    const rows = this.db
      .prepare("SELECT * FROM bans WHERE clan_slug = ?")
      .all(clanSlug) as Array<Record<string, unknown>>;

    for (const r of rows) {
      const matchFp = r.identity_fingerprint && String(r.identity_fingerprint) === identityFingerprint;
      const matchIp = ip && r.ip && String(r.ip) === ip;
      if (matchFp || matchIp) {
        return {
          id: String(r.id),
          identityFingerprint: r.identity_fingerprint ? String(r.identity_fingerprint) : null,
          ip: r.ip ? String(r.ip) : null,
          nickname: String(r.nickname),
          reason: String(r.reason),
          bannedBy: String(r.banned_by),
          expiresAt: r.expires_at ? Number(r.expires_at) : null,
          createdAt: Number(r.created_at),
        };
      }
    }
    return null;
  }

  public createBan(params: {
    clanSlug: string;
    identityFingerprint: string | null;
    ip: string | null;
    nickname: string;
    reason: string;
    bannedBy: string;
    durationSeconds: number | null;
  }): BanRecord {
    const now = Date.now();
    const expiresAt = params.durationSeconds && params.durationSeconds > 0 ? now + params.durationSeconds * 1000 : null;
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO bans (id, clan_slug, identity_fingerprint, ip, nickname, reason, banned_by, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, params.clanSlug, params.identityFingerprint, params.ip, params.nickname, params.reason, params.bannedBy, expiresAt, now);

    return {
      id,
      identityFingerprint: params.identityFingerprint,
      ip: params.ip,
      nickname: params.nickname,
      reason: params.reason,
      bannedBy: params.bannedBy,
      expiresAt,
      createdAt: now,
    };
  }

  public listBans(clanSlug: string): BanRecord[] {
    const now = Date.now();
    this.db.prepare("DELETE FROM bans WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now);
    const rows = this.db
      .prepare("SELECT * FROM bans WHERE clan_slug = ? ORDER BY created_at DESC")
      .all(clanSlug) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      identityFingerprint: r.identity_fingerprint ? String(r.identity_fingerprint) : null,
      ip: r.ip ? String(r.ip) : null,
      nickname: String(r.nickname),
      reason: String(r.reason),
      bannedBy: String(r.banned_by),
      expiresAt: r.expires_at ? Number(r.expires_at) : null,
      createdAt: Number(r.created_at),
    }));
  }

  public removeBan(clanSlug: string, banId: string): void {
    this.db.prepare("DELETE FROM bans WHERE clan_slug = ? AND id = ?").run(clanSlug, banId);
  }

  // ---- Snapshot Export / Import (Azure VM <-> Cloudflare Migration) ----

  public exportClanSnapshot(clanSlug: string): ClanSnapshot {
    const row = this.getClanRow(clanSlug);
    if (!row) throw new Error(`Clan "${clanSlug}" not found`);

    const rawChannels = this.db
      .prepare("SELECT * FROM channels WHERE clan_slug = ? ORDER BY position ASC")
      .all(clanSlug) as Array<Record<string, unknown>>;

    const memberRoles = this.db
      .prepare("SELECT identity_fingerprint, role_id FROM member_roles WHERE clan_slug = ?")
      .all(clanSlug) as Array<{ identity_fingerprint: string; role_id: string }>;

    const keys = this.db
      .prepare("SELECT token, role_id, description, created_at FROM privilege_keys WHERE clan_slug = ?")
      .all(clanSlug) as Array<{ token: string; role_id: string; description: string; created_at: number }>;

    return {
      version: 1,
      exportedAt: Date.now(),
      clan: {
        slug: row.slug,
        name: row.name,
        welcomeMessage: row.welcome_message,
        maxClients: row.max_clients,
        passwordHash: row.password_hash,
        suspended: Boolean(row.suspended),
        createdAt: row.created_at,
      },
      channels: rawChannels.map((r) => ({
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
      roles: this.listRoles(clanSlug),
      memberRoles: memberRoles.map((m) => ({
        identityFingerprint: m.identity_fingerprint,
        roleId: m.role_id,
      })),
      privilegeKeys: keys.map((k) => ({
        token: k.token,
        roleId: k.role_id,
        description: k.description,
        createdAt: k.created_at,
      })),
      bans: this.listBans(clanSlug),
    };
  }

  public exportSystemSnapshot(): SystemSnapshot {
    return {
      version: 1,
      exportedAt: Date.now(),
      clans: this.listClans().map((c) => this.exportClanSnapshot(c.slug)),
    };
  }

  public importClanSnapshot(snap: ClanSnapshot): void {
    const slug = normalizeClanSlug(snap.clan.slug);
    if (!slug) throw new Error("Invalid clan slug in snapshot");

    this.db.prepare("DELETE FROM clans WHERE slug = ?").run(slug);
    this.db
      .prepare(
        "INSERT INTO clans (slug, name, welcome_message, max_clients, password_hash, suspended, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        slug,
        snap.clan.name,
        snap.clan.welcomeMessage,
        snap.clan.maxClients,
        snap.clan.passwordHash,
        snap.clan.suspended ? 1 : 0,
        snap.clan.createdAt
      );

    const insRole = this.db.prepare(
      "INSERT INTO roles (clan_slug, id, name, badge, color, priority, permissions, is_default, is_admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const r of snap.roles) {
      insRole.run(slug, r.id, r.name, r.badge, r.color, r.priority, r.permissions, r.isDefault ? 1 : 0, r.isAdmin ? 1 : 0);
    }

    const insCh = this.db.prepare(
      `INSERT INTO channels (id, clan_slug, parent_id, name, topic, position, password_plain, max_clients, is_default, is_permanent, is_moderated, is_spacer, bitrate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of snap.channels) {
      insCh.run(
        c.id,
        slug,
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

    const insMr = this.db.prepare(
      "INSERT OR IGNORE INTO member_roles (clan_slug, identity_fingerprint, role_id) VALUES (?, ?, ?)"
    );
    for (const mr of snap.memberRoles) {
      insMr.run(slug, mr.identityFingerprint, mr.roleId);
    }

    const insKey = this.db.prepare(
      "INSERT OR IGNORE INTO privilege_keys (token, clan_slug, role_id, description, created_at) VALUES (?, ?, ?, ?, ?)"
    );
    for (const k of snap.privilegeKeys) {
      insKey.run(k.token, slug, k.roleId, k.description, k.createdAt);
    }

    const insBan = this.db.prepare(
      `INSERT INTO bans (id, clan_slug, identity_fingerprint, ip, nickname, reason, banned_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const b of snap.bans) {
      insBan.run(b.id, slug, b.identityFingerprint, b.ip, b.nickname, b.reason, b.bannedBy, b.expiresAt, b.createdAt);
    }
  }
}
