export * from "./permissions.js";
export * from "./models.js";
export * from "./protocol.js";

export function normalizeClanSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
}

/**
 * Extracts a clan subdomain slug from a Host header.
 * Supports:
 * - Custom domains: `cod4.tt.example.com` -> `cod4`, `admin.tt.example.com` -> `admin`
 * - Direct subdomains: `cod4.example.com` -> `cod4`
 * - sslip.io / nip.io wildcard IP domains: `cod4.20-191-152-251.sslip.io` -> `cod4`
 * - Localhost dev subdomains: `cod4.localhost:3080` -> `cod4`
 * - Raw IP / root domain: `20.191.152.251` -> `default` (or null if root)
 */
export function resolveSubdomainSlug(hostHeader: string | undefined | null, baseDomain?: string): string | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(":")[0].trim().toLowerCase();
  if (!host) return null;

  // Raw IPv4 or IPv6
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === "localhost") {
    return null;
  }

  if (baseDomain) {
    const cleanBase = baseDomain.trim().toLowerCase();
    if (host === cleanBase) return null;
    if (host.endsWith("." + cleanBase)) {
      const prefix = host.slice(0, -(cleanBase.length + 1));
      const firstLabel = prefix.split(".")[0];
      return normalizeClanSlug(firstLabel) || null;
    }
  }

  // Handle *.localhost
  if (host.endsWith(".localhost")) {
    const first = host.slice(0, -".localhost".length).split(".")[0];
    return normalizeClanSlug(first) || null;
  }

  // Handle *.sslip.io and *.nip.io: e.g. cod4.20-191-152-251.sslip.io or cod4.20.191.152.251.nip.io
  for (const suffix of [".sslip.io", ".nip.io"]) {
    if (host.endsWith(suffix)) {
      const withoutSuffix = host.slice(0, -suffix.length);
      // Strip trailing IP labels (dashed IP `20-191-152-251` or dotted IP `20.191.152.251`)
      const dashedIpMatch = withoutSuffix.match(/^(.+)\.\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}$/);
      if (dashedIpMatch) {
        return normalizeClanSlug(dashedIpMatch[1].split(".")[0]) || null;
      }
      const dottedIpMatch = withoutSuffix.match(/^(.+)\.\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
      if (dottedIpMatch) {
        return normalizeClanSlug(dottedIpMatch[1].split(".")[0]) || null;
      }
      return null;
    }
  }

  // Handle *.workers.dev / *.pages.dev (e.g. clan.my-worker.account.workers.dev or my-worker.account.workers.dev)
  if (host.endsWith(".workers.dev") || host.endsWith(".pages.dev")) {
    const parts = host.split(".");
    // Standard workers.dev has 4 labels: <worker>.<subdomain>.workers.dev
    if (parts.length >= 5) {
      return normalizeClanSlug(parts[0]) || null;
    }
    return null;
  }

  // General domain: if 3+ labels (e.g. clan1.example.com or clan1.tt.example.com), first label is slug
  const parts = host.split(".");
  if (parts.length >= 3) {
    if (parts[0] === "www") return null;
    return normalizeClanSlug(parts[0]) || null;
  }

  return null;
}
