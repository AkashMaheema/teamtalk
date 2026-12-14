import {
  normalizeClanSlug,
  resolveSubdomainSlug,
  type ClanAdminSummary,
  type ClanSnapshot,
  type SystemSnapshot,
} from "@team-talk/shared";
import { MasterRegistryDO } from "./master-do";
import { ClanDurableObject } from "./clan-do";

export { MasterRegistryDO, ClanDurableObject };

export interface WorkerEnv {
  MASTER_REGISTRY: DurableObjectNamespace<MasterRegistryDO>;
  CLAN_DO: DurableObjectNamespace<ClanDurableObject>;
  ASSETS: Fetcher;
  SERVER_LABEL: string;
  BASE_DOMAIN?: string;
  CALLS_APP_ID: string;
  CALLS_APP_SECRET: string;
  MASTER_ADMIN_TOKEN: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-TT-Connection-Id, X-TT-File-Name",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, PATCH, PUT, DELETE, OPTIONS",
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const registry = env.MASTER_REGISTRY.getByName("global-master-registry");
    const baseDomain = env.BASE_DOMAIN?.trim() || undefined;
    const serverLabel = env.SERVER_LABEL || "Cloudflare Serverless Edge (Realtime SFU)";

    // Seed starter clan `cod4` if registry is brand new
    let registeredClans = await registry.listClans();
    if (registeredClans.length === 0) {
      const starterStub = env.CLAN_DO.getByName("cod4");
      const created = await starterStub.initClan({
        slug: "cod4",
        name: "CoD4 Main Clan",
        maxClients: 0,
      });
      await registry.upsertClan({
        slug: created.clan.slug,
        name: created.clan.name,
        maxClients: created.clan.maxClients,
        hasPassword: created.clan.hasPassword,
        suspended: false,
        createdAt: created.clan.createdAt,
      });
      registeredClans = await registry.listClans();
    }

    const resolveTarget = (): { mode: "admin" | "clan"; clanSlug: string | null } => {
      const qClan = url.searchParams.get("clan");
      if (qClan) {
        const clean = normalizeClanSlug(qClan);
        if (clean === "admin") return { mode: "admin", clanSlug: null };
        return { mode: "clan", clanSlug: clean };
      }
      const sub = resolveSubdomainSlug(request.headers.get("Host"), baseDomain);
      if (sub === "admin") return { mode: "admin", clanSlug: null };
      if (sub) return { mode: "clan", clanSlug: sub };
      const first = registeredClans.find((c) => !c.suspended);
      return { mode: "clan", clanSlug: first?.slug ?? null };
    };

    // ---- WebSocket Upgrade & Channel File Browser HTTP Forwarding to ClanDurableObject ----
    if (
      url.pathname === "/ws" ||
      /^\/api\/channels\/[a-zA-Z0-9-]+\/files$/.test(url.pathname) ||
      /^\/api\/files\/[a-zA-Z0-9-]+$/.test(url.pathname)
    ) {
      const target = resolveTarget();
      if (!target.clanSlug) {
        return jsonResponse({ error: "No clan subdomain specified" }, 404);
      }
      const stub = env.CLAN_DO.getByName(target.clanSlug);
      return stub.fetch(request);
    }

    // ---- Public Endpoints ----
    if (request.method === "GET" && url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        app: "Team Talk (TT)",
        backendKind: "cf-realtime-sfu",
        serverLabel,
      });
    }

    if (request.method === "GET" && url.pathname === "/api/public/host-info") {
      const target = resolveTarget();
      const summaries = await Promise.all(
        registeredClans
          .filter((c) => !c.suspended)
          .map(async (c) => {
            const s = await env.CLAN_DO.getByName(c.slug).getAdminSummary();
            return {
              slug: c.slug,
              name: c.name,
              onlineCount: s?.onlineCount ?? 0,
              maxClients: c.maxClients,
              hasPassword: c.hasPassword,
            };
          })
      );
      const matched = registeredClans.find((c) => c.slug === target.clanSlug);

      return jsonResponse({
        mode: target.mode,
        clanSlug: target.clanSlug,
        clanExists: Boolean(matched && !matched.suspended),
        clanName: matched?.name ?? null,
        requiresPassword: Boolean(matched?.hasPassword),
        backendKind: "cf-realtime-sfu",
        serverLabel,
        baseDomain: baseDomain ?? null,
        publicClans: summaries,
      });
    }

    // ---- Master Admin API ----
    if (url.pathname.startsWith("/api/master/")) {
      const expectedToken = env.MASTER_ADMIN_TOKEN?.trim();
      if (!expectedToken || request.headers.get("Authorization") !== `Bearer ${expectedToken}`) {
        return jsonResponse({ error: "Invalid Master Admin Token" }, 401);
      }

      const summaries = (
        await Promise.all(
          registeredClans.map((c) => env.CLAN_DO.getByName(c.slug).getAdminSummary())
        )
      ).filter((s): s is ClanAdminSummary => Boolean(s));

      if (request.method === "GET" && url.pathname === "/api/master/status") {
        const totalOnline = summaries.reduce((acc, s) => acc + s.onlineCount, 0);
        return jsonResponse({
          backendKind: "cf-realtime-sfu",
          serverLabel,
          baseDomain: baseDomain ?? null,
          totalClans: summaries.length,
          totalOnline,
        });
      }

      if (request.method === "GET" && url.pathname === "/api/master/clans") {
        return jsonResponse({ clans: summaries, baseDomain: baseDomain ?? null });
      }

      if (request.method === "POST" && url.pathname === "/api/master/clans") {
        const body = (await request.json()) as {
          slug: string;
          name: string;
          welcomeMessage?: string;
          maxClients?: number;
          password?: string;
        };
        const slug = normalizeClanSlug(body.slug);
        if (!slug || slug === "admin" || slug === "www") {
          return jsonResponse({ error: "Invalid or reserved clan slug" }, 400);
        }
        if (await registry.getClan(slug)) {
          return jsonResponse({ error: `Clan "${slug}" already exists` }, 409);
        }
        const created = await env.CLAN_DO.getByName(slug).initClan({ ...body, slug });
        await registry.upsertClan({
          slug,
          name: created.clan.name,
          maxClients: created.clan.maxClients,
          hasPassword: created.clan.hasPassword,
          suspended: false,
          createdAt: created.clan.createdAt,
        });
        return jsonResponse(created, 201);
      }

      const clanMatch = url.pathname.match(/^\/api\/master\/clans\/([a-z0-9-]+)$/);
      if (clanMatch) {
        const slug = clanMatch[1];
        if (request.method === "PATCH") {
          const patch = (await request.json()) as {
            name?: string;
            welcomeMessage?: string;
            maxClients?: number;
            password?: string | null;
            suspended?: boolean;
          };
          const updated = await env.CLAN_DO.getByName(slug).updateClanSettings(patch);
          await registry.upsertClan({
            slug: updated.slug,
            name: updated.name,
            maxClients: updated.maxClients,
            hasPassword: updated.hasPassword,
            suspended: updated.suspended,
            createdAt: updated.createdAt,
          });
          return jsonResponse({ clan: updated });
        }

        if (request.method === "DELETE") {
          await env.CLAN_DO.getByName(slug).destroyClan();
          await registry.removeClan(slug);
          return jsonResponse({ ok: true });
        }
      }

      const keyMatch = url.pathname.match(/^\/api\/master\/clans\/([a-z0-9-]+)\/privilege-key$/);
      if (keyMatch && request.method === "POST") {
        const slug = keyMatch[1];
        const body = (await request.json()) as { roleId?: string; description?: string };
        const key = await env.CLAN_DO.getByName(slug).createPrivilegeKeyRpc(
          body.roleId || "clan-admin",
          body.description || "Master Admin Key"
        );
        return jsonResponse({ key }, 201);
      }

      if (url.pathname === "/api/master/snapshot") {
        if (request.method === "GET") {
          const clanSnaps = (
            await Promise.all(
              registeredClans.map((c) => env.CLAN_DO.getByName(c.slug).exportSnapshot())
            )
          ).filter((s): s is ClanSnapshot => Boolean(s));

          const sys: SystemSnapshot = {
            version: 1,
            exportedAt: Date.now(),
            clans: clanSnaps,
          };
          return jsonResponse(sys);
        }

        if (request.method === "POST") {
          const sys = (await request.json()) as SystemSnapshot;
          if (!sys || !Array.isArray(sys.clans)) {
            return jsonResponse({ error: "Invalid SystemSnapshot JSON" }, 400);
          }
          for (const snap of sys.clans) {
            const slug = normalizeClanSlug(snap.clan.slug);
            if (!slug) continue;
            await env.CLAN_DO.getByName(slug).importSnapshot(snap);
            await registry.upsertClan({
              slug,
              name: snap.clan.name,
              maxClients: snap.clan.maxClients,
              hasPassword: Boolean(snap.clan.passwordHash),
              suspended: snap.clan.suspended,
              createdAt: snap.clan.createdAt,
            });
          }
          return jsonResponse({ importedClans: sys.clans.length });
        }
      }

      return jsonResponse({ error: "Unknown Master endpoint" }, 404);
    }

    // Fallback to static SPA assets
    return env.ASSETS.fetch(request);
  },
};
