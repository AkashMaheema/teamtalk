import { DurableObject } from "cloudflare:workers";
import { normalizeClanSlug } from "@team-talk/shared";
import type { WorkerEnv } from "./index";

export interface MasterClanEntry {
  slug: string;
  name: string;
  maxClients: number;
  hasPassword: boolean;
  suspended: boolean;
  createdAt: number;
}

/**
 * SQLite-backed Durable Object acting as the strongly-consistent Master Clan Registry
 * on Cloudflare's Free Tier (eliminating any manual D1 setup steps).
 */
export class MasterRegistryDO extends DurableObject<WorkerEnv> {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
    });
  }

  private migrate(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
        id INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    const current = this.ctx.storage.sql
      .exec<{ version: number }>("SELECT COALESCE(MAX(id), 0) as version FROM _sql_schema_migrations")
      .one().version;

    if (current < 1) {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS clans (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          max_clients INTEGER NOT NULL DEFAULT 0,
          has_password INTEGER NOT NULL DEFAULT 0,
          suspended INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        INSERT INTO _sql_schema_migrations (id) VALUES (1);
      `);
    }
  }

  public async listClans(): Promise<MasterClanEntry[]> {
    const rows = this.ctx.storage.sql
      .exec<{
        slug: string;
        name: string;
        max_clients: number;
        has_password: number;
        suspended: number;
        created_at: number;
      }>("SELECT * FROM clans ORDER BY created_at ASC")
      .toArray();

    return rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      maxClients: Number(r.max_clients),
      hasPassword: Boolean(r.has_password),
      suspended: Boolean(r.suspended),
      createdAt: Number(r.created_at),
    }));
  }

  public async getClan(slug: string): Promise<MasterClanEntry | null> {
    const rows = this.ctx.storage.sql
      .exec<{
        slug: string;
        name: string;
        max_clients: number;
        has_password: number;
        suspended: number;
        created_at: number;
      }>("SELECT * FROM clans WHERE slug = ?", slug)
      .toArray();

    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      slug: r.slug,
      name: r.name,
      maxClients: Number(r.max_clients),
      hasPassword: Boolean(r.has_password),
      suspended: Boolean(r.suspended),
      createdAt: Number(r.created_at),
    };
  }

  public async upsertClan(entry: MasterClanEntry): Promise<void> {
    const slug = normalizeClanSlug(entry.slug);
    this.ctx.storage.sql.exec(
      `INSERT INTO clans (slug, name, max_clients, has_password, suspended, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         max_clients = excluded.max_clients,
         has_password = excluded.has_password,
         suspended = excluded.suspended`,
      slug,
      entry.name,
      entry.maxClients,
      entry.hasPassword ? 1 : 0,
      entry.suspended ? 1 : 0,
      entry.createdAt
    );
  }

  public async removeClan(slug: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM clans WHERE slug = ?", slug);
  }
}
