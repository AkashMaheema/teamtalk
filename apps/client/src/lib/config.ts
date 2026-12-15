/**
 * Build-time client configuration.
 *
 * Set VITE_DEFAULT_SERVER in apps/client/.env (or the shell) before building the
 * desktop/Android app so it knows which Team Talk server to pre-fill and to check
 * for updates, e.g.:
 *
 *   VITE_DEFAULT_SERVER=cod4.tt.example.com
 *
 * Leave it empty for the web build: the browser then uses whichever host served the page.
 */
const rawEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;

/** Hostname of the default clan server, e.g. "cod4.tt.example.com" (no scheme). */
export const DEFAULT_SERVER_HOST: string = (rawEnv?.VITE_DEFAULT_SERVER ?? "")
  .trim()
  .replace(/^https?:\/\//i, "")
  .replace(/\/+$/, "");

/** Hostname of the Master Admin panel, derived from the default server (first label -> "admin"). */
export const DEFAULT_ADMIN_ORIGIN: string = DEFAULT_SERVER_HOST
  ? `https://admin.${DEFAULT_SERVER_HOST.split(".").slice(1).join(".")}`
  : "";

/** Base URL used for update checks and installer downloads. */
export const DEFAULT_SERVER_ORIGIN: string = DEFAULT_SERVER_HOST ? `https://${DEFAULT_SERVER_HOST}` : "";
