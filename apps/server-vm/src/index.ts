import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import {
  MAX_CHANNEL_FILE_BYTES,
  Permission,
  hasPermission,
  normalizeClanSlug,
  resolveSubdomainSlug,
  type ClanAdminSummary,
  type SystemSnapshot,
} from "@team-talk/shared";
import { TeamTalkDatabase } from "./db.js";
import { MediasoupVoiceManager } from "./sfu.js";
import { ClanRoomManager } from "./clan-room.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 3080);
const RTC_MIN_PORT = Number(process.env.RTC_MIN_PORT ?? 40000);
const RTC_MAX_PORT = Number(process.env.RTC_MAX_PORT ?? 40500);
const RTC_SINGLE_PORT = process.env.RTC_SINGLE_PORT ? Number(process.env.RTC_SINGLE_PORT) : 40000;
const ANNOUNCED_IP = process.env.ANNOUNCED_IP?.trim() || undefined;
const BASE_DOMAIN = process.env.BASE_DOMAIN?.trim() || undefined;
const SERVER_LABEL = process.env.SERVER_LABEL?.trim() || "Self-Hosted VM (Mediasoup)";
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(__dirname, "../data"));

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function findClientDistDir(): string | null {
  const candidates = [
    process.env.CLIENT_DIST_DIR ? path.resolve(process.env.CLIENT_DIST_DIR) : "",
    path.resolve(__dirname, "../../client/dist"),
    path.resolve(__dirname, "../../../apps/client/dist"),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 10 * 1024 * 1024) {
      throw new Error("Payload too large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  return (raw ? JSON.parse(raw) : {}) as T;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-TT-Connection-Id, X-TT-File-Name",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PATCH, PUT, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(payload));
}

async function readBinaryBodyMax(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declaredLen = Number(req.headers["content-length"] ?? 0);
  if (declaredLen > maxBytes) {
    throw Object.assign(new Error("File exceeds the 10 MB maximum upload size"), { statusCode: 413 });
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("File exceeds the 10 MB maximum upload size"), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function extractClientIp(req: http.IncomingMessage): string | null {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? null;
}

async function main(): Promise<void> {
  const dbPath = path.join(DATA_DIR, "team-talk.sqlite");
  const db = new TeamTalkDatabase(dbPath, SERVER_LABEL);
  const masterToken = db.getOrCreateMasterToken(process.env.MASTER_ADMIN_TOKEN);

  // Seed initial starter clan if DB is empty
  if (db.listClans().length === 0) {
    const seeded = db.createClan({
      slug: "cod4",
      name: "CoD4 Main Clan",
      welcomeMessage: "Welcome to Team Talk (TT) — Unlimited Low-Latency Clan Voice!",
      maxClients: 0, // Unlimited
    });
    console.log("=============================================================");
    console.log("[Team Talk] Seeded starter clan virtual server: cod4");
    console.log(`[Team Talk] Initial Clan Admin Privilege Key: ${seeded.adminPrivilegeKey}`);
    console.log("=============================================================");
  }

  const sfu = new MediasoupVoiceManager({
    rtcMinPort: RTC_MIN_PORT,
    rtcMaxPort: RTC_MAX_PORT,
    rtcSinglePort: RTC_SINGLE_PORT,
    announcedIp: ANNOUNCED_IP,
  });
  await sfu.init();

  const rooms = new ClanRoomManager(db, sfu);

  function resolveClanForRequest(req: http.IncomingMessage, url: URL): { mode: "admin" | "clan"; clanSlug: string | null } {
    const queryClan = url.searchParams.get("clan");
    if (queryClan) {
      const clean = normalizeClanSlug(queryClan);
      if (clean === "admin") return { mode: "admin", clanSlug: null };
      return { mode: "clan", clanSlug: clean };
    }

    const sub = resolveSubdomainSlug(req.headers.host, BASE_DOMAIN);
    if (sub === "admin") {
      return { mode: "admin", clanSlug: null };
    }
    if (sub) {
      return { mode: "clan", clanSlug: sub };
    }

    const firstActive = db.listClans().find((c) => !c.suspended);
    return { mode: "clan", clanSlug: firstActive?.slug ?? null };
  }

  function verifyMasterAuth(req: http.IncomingMessage): boolean {
    const auth = req.headers.authorization || "";
    const expected = `Bearer ${masterToken}`;
    return auth === expected;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-TT-Connection-Id, X-TT-File-Name",
          "Access-Control-Allow-Methods": "GET, HEAD, POST, PATCH, PUT, DELETE, OPTIONS",
        });
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

      // ---- Public Health & Host Discovery ----
      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          app: "Team Talk (TT)",
          backendKind: "vm-mediasoup",
          serverLabel: SERVER_LABEL,
          totalOnline: rooms.getTotalOnlineCount(),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/public/host-info") {
        const resolved = resolveClanForRequest(req, url);
        const clanRow = resolved.clanSlug ? db.getClanRow(resolved.clanSlug) : undefined;
        const publicClans = db
          .listClans()
          .filter((c) => !c.suspended)
          .map((c) => ({
            slug: c.slug,
            name: c.name,
            onlineCount: rooms.getOnlineCount(c.slug),
            maxClients: c.max_clients,
            hasPassword: Boolean(c.password_hash),
          }));

        sendJson(res, 200, {
          mode: resolved.mode,
          clanSlug: clanRow?.slug ?? resolved.clanSlug,
          clanExists: Boolean(clanRow && !clanRow.suspended),
          clanName: clanRow?.name ?? null,
          requiresPassword: Boolean(clanRow?.password_hash),
          backendKind: "vm-mediasoup",
          serverLabel: SERVER_LABEL,
          baseDomain: BASE_DOMAIN ?? null,
          publicClans,
        });
        return;
      }

      // ---- Master Admin API ----
      if (url.pathname.startsWith("/api/master/")) {
        if (!verifyMasterAuth(req)) {
          sendJson(res, 401, { error: "Invalid Master Admin Token" });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/master/status") {
          sendJson(res, 200, {
            backendKind: "vm-mediasoup",
            serverLabel: SERVER_LABEL,
            announcedIp: ANNOUNCED_IP ?? null,
            baseDomain: BASE_DOMAIN ?? null,
            totalClans: db.listClans().length,
            totalOnline: rooms.getTotalOnlineCount(),
          });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/master/clans") {
          const summaries: ClanAdminSummary[] = db.listClans().map((row) => ({
            ...db.toClanInfo(row),
            onlineCount: rooms.getOnlineCount(row.slug),
            channelCount: db.countChannels(row.slug),
            suspended: Boolean(row.suspended),
          }));
          sendJson(res, 200, { clans: summaries, baseDomain: BASE_DOMAIN ?? null });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/master/clans") {
          const body = await readJsonBody<{
            slug: string;
            name: string;
            welcomeMessage?: string;
            maxClients?: number;
            password?: string;
          }>(req);

          const created = db.createClan(body);
          sendJson(res, 201, created);
          return;
        }

        const clanMatch = url.pathname.match(/^\/api\/master\/clans\/([a-z0-9-]+)$/);
        if (clanMatch) {
          const slug = clanMatch[1];
          if (req.method === "PATCH") {
            const body = await readJsonBody<{
              name?: string;
              welcomeMessage?: string;
              maxClients?: number;
              password?: string | null;
              suspended?: boolean;
            }>(req);
            const updated = db.updateClan(slug, body);
            rooms.notifyClanUpdated(slug);
            sendJson(res, 200, {
              clan: {
                ...db.toClanInfo(updated),
                onlineCount: rooms.getOnlineCount(slug),
                channelCount: db.countChannels(slug),
                suspended: Boolean(updated.suspended),
              },
            });
            return;
          }

          if (req.method === "DELETE") {
            rooms.disconnectClan(slug, "This clan virtual server was deleted by the Master Admin.");
            db.deleteClan(slug);
            sendJson(res, 200, { ok: true });
            return;
          }
        }

        const keyMatch = url.pathname.match(/^\/api\/master\/clans\/([a-z0-9-]+)\/privilege-key$/);
        if (keyMatch && req.method === "POST") {
          const slug = keyMatch[1];
          const body = await readJsonBody<{ roleId?: string; description?: string }>(req);
          const key = db.createPrivilegeKey(slug, body.roleId || "clan-admin", body.description || "Master Admin Generated Key");
          sendJson(res, 201, { key });
          return;
        }

        if (url.pathname === "/api/master/snapshot") {
          if (req.method === "GET") {
            sendJson(res, 200, db.exportSystemSnapshot());
            return;
          }
          if (req.method === "POST") {
            const snap = await readJsonBody<SystemSnapshot>(req);
            if (!snap || !Array.isArray(snap.clans)) {
              sendJson(res, 400, { error: "Invalid SystemSnapshot JSON" });
              return;
            }
            for (const clanSnap of snap.clans) {
              db.importClanSnapshot(clanSnap);
            }
            sendJson(res, 200, { importedClans: snap.clans.length });
            return;
          }
        }

        sendJson(res, 404, { error: "Unknown Master API endpoint" });
        return;
      }

      // ---- Channel File Browser HTTP Upload & Download (< 10 MB per file) ----
      const uploadMatch = url.pathname.match(/^\/api\/channels\/([a-zA-Z0-9-]+)\/files$/);
      if (uploadMatch && req.method === "POST") {
        const channelId = uploadMatch[1];
        const resolved = resolveClanForRequest(req, url);
        if (!resolved.clanSlug) {
          sendJson(res, 404, { error: "Clan virtual server not found" });
          return;
        }
        const connId = String(req.headers["x-tt-connection-id"] ?? "").trim();
        const uploader = rooms.getAuthenticatedClient(resolved.clanSlug, connId);
        if (!uploader) {
          sendJson(res, 401, { error: "Must be connected to this clan server to upload files" });
          return;
        }
        if (!hasPermission(uploader.effectivePermissions, Permission.CHAT)) {
          sendJson(res, 403, { error: "Missing upload permission" });
          return;
        }

        const ch = db.listChannels(resolved.clanSlug).find((c) => c.id === channelId && !c.isSpacer);
        if (!ch) {
          sendJson(res, 404, { error: "Channel not found" });
          return;
        }
        // If channel has password, user must either be inside that channel or have JOIN_LOCKED_CHANNEL
        if (
          ch.hasPassword &&
          uploader.channelId !== ch.id &&
          !hasPermission(uploader.effectivePermissions, Permission.JOIN_LOCKED_CHANNEL)
        ) {
          sendJson(res, 403, { error: "Join the password-protected channel first to upload files into it" });
          return;
        }

        try {
          const data = await readBinaryBodyMax(req, MAX_CHANNEL_FILE_BYTES);
          if (data.byteLength === 0) {
            sendJson(res, 400, { error: "Cannot upload an empty file" });
            return;
          }
          const rawNameHeader = String(req.headers["x-tt-file-name"] ?? "file.bin");
          let fileName = "file.bin";
          try {
            fileName = decodeURIComponent(rawNameHeader);
          } catch {
            fileName = rawNameHeader;
          }
          const mimeType = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim();

          const saved = db.saveChannelFile({
            clanSlug: resolved.clanSlug,
            channelId,
            name: fileName,
            mimeType,
            data,
            uploaderNickname: uploader.nickname,
            uploaderFingerprint: uploader.identityFingerprint,
          });
          rooms.notifyChannelFileUploaded(resolved.clanSlug, channelId, saved);
          sendJson(res, 201, { file: saved });
        } catch (uploadErr) {
          const code = (uploadErr as { statusCode?: number }).statusCode ?? 400;
          sendJson(res, code, { error: uploadErr instanceof Error ? uploadErr.message : "Upload failed" });
        }
        return;
      }

      const fileDownloadMatch = url.pathname.match(/^\/api\/files\/([a-zA-Z0-9-]+)$/);
      if (fileDownloadMatch && (req.method === "GET" || req.method === "HEAD")) {
        const fileId = fileDownloadMatch[1];
        const resolved = resolveClanForRequest(req, url);
        if (!resolved.clanSlug) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const found = db.getChannelFile(resolved.clanSlug, fileId);
        if (!found) {
          res.writeHead(404);
          res.end("File Not Found");
          return;
        }
        const encodedName = encodeURIComponent(found.meta.name);
        const asciiFallback = found.meta.name.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "_");
        res.writeHead(200, {
          "Content-Type": found.meta.mimeType || "application/octet-stream",
          "Content-Length": String(found.meta.sizeBytes),
          "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
          "Access-Control-Allow-Origin": "*",
        });
        if (req.method === "HEAD") {
          res.end();
        } else {
          fs.createReadStream(found.diskPath).pipe(res);
        }
        return;
      }

      // ---- Static SPA Client & Update Feed Serving ----
      const clientDist = findClientDistDir();
      if (clientDist && (req.method === "GET" || req.method === "HEAD")) {
        const safeRel = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
        let targetFile = path.join(clientDist, safeRel);
        if (!targetFile.startsWith(clientDist)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        if (fs.existsSync(targetFile) && fs.statSync(targetFile).isDirectory()) {
          targetFile = path.join(targetFile, "index.html");
        }
        if (!fs.existsSync(targetFile)) {
          targetFile = path.join(clientDist, "index.html");
        }
        const ext = path.extname(targetFile).toLowerCase();
        const stat = fs.statSync(targetFile);
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
          "Content-Length": String(stat.size),
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": targetFile.endsWith("latest.json") ? "no-cache, no-store, must-revalidate" : "public, max-age=60",
        });
        if (req.method === "HEAD") {
          res.end();
        } else {
          fs.createReadStream(targetFile).pipe(res);
        }
        return;
      }

      sendJson(res, 200, {
        name: "Team Talk (TT) Voice Server",
        status: "running",
        hint: "Build @team-talk/client to serve the web UI here, or connect with the Team Talk Desktop App.",
      });
    } catch (err) {
      console.error("[Team Talk HTTP Error]", err);
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal Server Error" });
    }
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }

    const resolved = resolveClanForRequest(req, url);
    if (!resolved.clanSlug) {
      socket.destroy();
      return;
    }

    const clientIp = extractClientIp(req);
    wss.handleUpgrade(req, socket, head, (ws) => {
      rooms.handleConnection(ws, resolved.clanSlug!, clientIp);
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log("=============================================================");
    console.log(`  Team Talk (TT) Self-Hosted Server listening on :${PORT}`);
    console.log(
      `  Backend: vm-mediasoup (${
        RTC_SINGLE_PORT ? `Single-Port Multiplexed UDP/TCP ${RTC_SINGLE_PORT}` : `UDP/TCP ${RTC_MIN_PORT}-${RTC_MAX_PORT}`
      })`
    );
    console.log(`  Announced IP: ${ANNOUNCED_IP ?? "127.0.0.1 (local dev)"}`);
    console.log(`  Base Domain:  ${BASE_DOMAIN ?? "(auto subdomain detection)"}`);
    console.log(`  Master Admin Token: ${masterToken}`);
    console.log("=============================================================");
  });

  process.on("SIGTERM", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));
}

main().catch((err) => {
  console.error("[Team Talk Fatal Startup Error]", err);
  process.exit(1);
});
