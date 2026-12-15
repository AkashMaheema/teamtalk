import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { normalizeClanSlug, type ClanAdminSummary } from "@team-talk/shared";
import { getSavedMasterToken, saveMasterToken } from "../lib/identity";
import { DEFAULT_ADMIN_ORIGIN } from "../lib/config";

interface MasterStatus {
  backendKind: "vm-mediasoup" | "cf-realtime-sfu";
  serverLabel: string;
  announcedIp?: string | null;
  baseDomain: string | null;
  totalClans: number;
  totalOnline: number;
}

export const MasterAdminPanel: React.FC<{
  onExitToClient: (clanAddress?: string) => void;
}> = ({ onExitToClient }) => {
  const [apiHost, setApiHost] = useState<string>(() => {
    if (
      typeof window !== "undefined" &&
      (window.location.hostname === "tauri.localhost" ||
        Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__))
    ) {
      return DEFAULT_ADMIN_ORIGIN;
    }
    return "";
  });
  const [token, setToken] = useState<string>(() => getSavedMasterToken());
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [status, setStatus] = useState<MasterStatus | null>(null);
  const [clans, setClans] = useState<ClanAdminSummary[]>([]);

  // New Clan Form
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [unlimitedSlots, setUnlimitedSlots] = useState(true);
  const [customSlots, setCustomSlots] = useState(128);
  const [newPassword, setNewPassword] = useState("");

  // Newly generated key banner
  const [latestKeyBanner, setLatestKeyBanner] = useState<{
    clanSlug: string;
    clanAddress: string;
    token: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const buildApiUrl = (path: string) => {
    const cleanHost = apiHost.trim().replace(/\/+$/, "");
    if (!cleanHost) return path;
    if (/^https?:\/\//i.test(cleanHost)) return `${cleanHost}${path}`;
    return `https://${cleanHost}${path}`;
  };

  const computeClanAddress = (slug: string, baseDomain: string | null) => {
    if (baseDomain) return `${slug}.${baseDomain}`;
    const host = apiHost.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "") || window.location.host;
    if (host.startsWith("admin.")) {
      return `${slug}.${host.slice("admin.".length)}`;
    }
    return `${host}/${slug}`;
  };

  const fetchDashboard = async (overrideToken?: string) => {
    const activeToken = (overrideToken ?? token).trim();
    if (!activeToken) return;
    setLoading(true);
    setError(null);

    try {
      const headers = { Authorization: `Bearer ${activeToken}` };
      const [stRes, clRes] = await Promise.all([
        fetch(buildApiUrl("/api/master/status"), { headers }),
        fetch(buildApiUrl("/api/master/clans"), { headers }),
      ]);

      if (stRes.status === 401 || clRes.status === 401) {
        setAuthenticated(false);
        throw new Error("Invalid Master Admin Token. Check server startup console or wrangler secret.");
      }
      if (!stRes.ok || !clRes.ok) {
        throw new Error("Failed to reach Master Admin API");
      }

      const stData = (await stRes.json()) as MasterStatus;
      const clData = (await clRes.json()) as { clans: ClanAdminSummary[] };
      saveMasterToken(activeToken);
      setStatus(stData);
      setClans(clData.clans);
      setAuthenticated(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection failed");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      void fetchDashboard(token);
    }
  }, []);

  const handleCreateClan = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = normalizeClanSlug(newSlug || newName);
    if (!slug || !newName.trim()) return;
    setError(null);

    try {
      const res = await fetch(buildApiUrl("/api/master/clans"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          slug,
          name: newName.trim(),
          maxClients: unlimitedSlots ? 0 : Math.max(1, customSlots),
          password: newPassword || undefined,
        }),
      });
      const data = (await res.json()) as { adminPrivilegeKey?: string; error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to create clan");

      setLatestKeyBanner({
        clanSlug: slug,
        clanAddress: computeClanAddress(slug, status?.baseDomain ?? null),
        token: data.adminPrivilegeKey || "",
      });
      setNewName("");
      setNewSlug("");
      setNewPassword("");
      await fetchDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error creating clan");
    }
  };

  const handlePatchClan = async (slug: string, patch: Record<string, unknown>) => {
    try {
      const res = await fetch(buildApiUrl(`/api/master/clans/${slug}`), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const d = (await res.json()) as { error?: string };
        throw new Error(d.error || "Update failed");
      }
      await fetchDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  };

  const handleGenerateAdminKey = async (slug: string) => {
    try {
      const res = await fetch(buildApiUrl(`/api/master/clans/${slug}/privilege-key`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({ roleId: "clan-admin", description: "Master Panel Admin Key" }),
      });
      const data = (await res.json()) as { key?: { token: string }; error?: string };
      if (!res.ok || !data.key) throw new Error(data.error || "Failed to create key");
      setLatestKeyBanner({
        clanSlug: slug,
        clanAddress: computeClanAddress(slug, status?.baseDomain ?? null),
        token: data.key.token,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Key generation failed");
    }
  };

  const handleDeleteClan = async (slug: string) => {
    if (!window.confirm(`Permanently delete clan "${slug}" and all its channels?`)) return;
    try {
      await fetch(buildApiUrl(`/api/master/clans/${slug}`), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token.trim()}` },
      });
      await fetchDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleExportSnapshot = async () => {
    try {
      const res = await fetch(buildApiUrl("/api/master/snapshot"), {
        headers: { Authorization: `Bearer ${token.trim()}` },
      });
      if (!res.ok) throw new Error("Failed to export snapshot");
      const snap = await res.json();
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `team-talk-snapshot-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed");
    }
  };

  const handleImportSnapshot = async (file: File) => {
    try {
      const text = await file.text();
      const res = await fetch(buildApiUrl("/api/master/snapshot"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token.trim()}`,
        },
        body: text,
      });
      const data = (await res.json()) as { importedClans?: number; error?: string };
      if (!res.ok) throw new Error(data.error || "Import failed");
      await fetchDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Snapshot import failed");
    }
  };

  return (
    <div className="h-screen w-screen overflow-y-auto bg-[#12151b] text-[#e2e7f0]">
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#252c38]">
          <div className="flex items-center gap-3">
            <img
              src="/icons/logo.png"
              alt="Team Talk"
              className="w-11 h-11 object-contain drop-shadow-sm shrink-0"
            />
            <div>
              <h1 className="text-lg font-bold text-white">Team Talk — Master Clan Control Panel</h1>
              <p className="text-xs text-[#8b96a9]">
                Create separate Clan Virtual Servers with dedicated subdomains & unlimited client slots
              </p>
            </div>
          </div>

          <button
            onClick={() => onExitToClient()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#222834] hover:bg-[#2c3444] text-xs font-medium text-white border border-[#323b4c]"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Team Talk Client
          </button>
        </div>

        {error && (
          <div className="p-3 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
            {error}
          </div>
        )}

        {/* Login Box if not authenticated */}
        {!authenticated ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void fetchDashboard();
            }}
            className="max-w-md mx-auto mt-10 p-5 rounded-lg bg-[#191d25] border border-[#2b3342] space-y-4"
          >
            <div className="flex items-center gap-2 text-white font-semibold">
              <ShieldCheck className="w-5 h-5 text-sky-400" />
              <span>Master Admin Authentication</span>
            </div>
            <div>
              <label className="block text-xs text-[#95a0b4] mb-1">
                Target Host (Leave blank for current server, or enter Azure/Cloudflare URL)
              </label>
              <input
                type="text"
                value={apiHost}
                onChange={(e) => setApiHost(e.target.value)}
                placeholder="Current host (default)"
                className="w-full px-3 py-2 bg-[#11141a] border border-[#2c3444] rounded text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-[#95a0b4] mb-1">Master Admin Token</label>
              <input
                type="password"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="tt_master_..."
                className="w-full px-3 py-2 bg-[#11141a] border border-[#2c3444] rounded text-xs font-mono text-white"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold text-xs"
            >
              {loading ? "Connecting..." : "Unlock Master Panel"}
            </button>
          </form>
        ) : (
          <>
            {/* Status Cards & Snapshot Migration Bar */}
            {status && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-lg bg-[#191d25] border border-[#28303e]">
                  <div className="text-[11px] text-[#8893a6]">Hosting Engine</div>
                  <div className="font-bold text-white text-sm mt-1">{status.serverLabel}</div>
                  <div className="text-[11px] text-sky-400 mt-0.5">{status.backendKind}</div>
                </div>
                <div className="p-3.5 rounded-lg bg-[#191d25] border border-[#28303e]">
                  <div className="text-[11px] text-[#8893a6]">Active Clan Servers</div>
                  <div className="font-bold text-white text-xl mt-1">{clans.length}</div>
                </div>
                <div className="p-3.5 rounded-lg bg-[#191d25] border border-[#28303e]">
                  <div className="text-[11px] text-[#8893a6]">Total Online Clients</div>
                  <div className="font-bold text-emerald-400 text-xl mt-1">{status.totalOnline}</div>
                </div>
                <div className="p-3.5 rounded-lg bg-[#191d25] border border-[#28303e] flex flex-col justify-between gap-2">
                  <div className="text-[11px] text-[#8893a6]">Azure ↔ Cloudflare Migration</div>
                  <div className="flex gap-1.5">
                    <button
                      onClick={handleExportSnapshot}
                      className="flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#242b38] hover:bg-[#2f3848] text-[11px] text-white"
                    >
                      <Download className="w-3.5 h-3.5" /> Export
                    </button>
                    <label className="flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#242b38] hover:bg-[#2f3848] text-[11px] text-white cursor-pointer">
                      <Upload className="w-3.5 h-3.5" /> Import
                      <input
                        type="file"
                        accept="application/json"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleImportSnapshot(f);
                        }}
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* Newly Issued Clan Admin Key Banner */}
            {latestKeyBanner && (
              <div className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/40 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-300 text-sm flex items-center gap-2">
                    <KeyRound className="w-4 h-4" /> Clan Ready — Copy Invite & Admin Privilege Key
                  </span>
                  <button
                    onClick={() => setLatestKeyBanner(null)}
                    className="text-xs text-[#8e99ad] hover:text-white"
                  >
                    Dismiss
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded bg-[#11151b] border border-[#273140]">
                    <span className="text-[#8893a7]">Clan Subdomain Address: </span>
                    <span className="font-mono text-sky-300 selectable-text">{latestKeyBanner.clanAddress}</span>
                  </div>
                  <div className="p-2 rounded bg-[#11151b] border border-[#273140] flex items-center justify-between">
                    <div>
                      <span className="text-[#8893a7]">One-Time Admin Key: </span>
                      <span className="font-mono text-amber-300 selectable-text">{latestKeyBanner.token}</span>
                    </div>
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          `Team Talk Clan: ${latestKeyBanner.clanAddress}\nClan Admin Privilege Key: ${latestKeyBanner.token}`
                        );
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 1800);
                      }}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600 text-white text-[11px]"
                    >
                      {copiedKey ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedKey ? "Copied" : "Copy Both"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Create New Separate Clan Form */}
            <form
              onSubmit={handleCreateClan}
              className="p-4 rounded-lg bg-[#191d25] border border-[#28303e] space-y-3"
            >
              <div className="font-semibold text-white text-sm flex items-center gap-2">
                <Plus className="w-4 h-4 text-sky-400" /> Create New Separate Clan Virtual Server
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block text-[#939fb3] mb-1">Clan Display Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Apex Legends Clan"
                    value={newName}
                    onChange={(e) => {
                      setNewName(e.target.value);
                      if (!newSlug) setNewSlug(normalizeClanSlug(e.target.value));
                    }}
                    className="w-full px-2.5 py-1.5 bg-[#11141a] border border-[#2d3545] rounded text-white"
                  />
                </div>
                <div>
                  <label className="block text-[#939fb3] mb-1">Subdomain Slug</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. apex"
                    value={newSlug}
                    onChange={(e) => setNewSlug(normalizeClanSlug(e.target.value))}
                    className="w-full px-2.5 py-1.5 bg-[#11141a] border border-[#2d3545] rounded font-mono text-sky-300"
                  />
                  {newSlug && (
                    <div className="text-[10.5px] text-[#7a8599] mt-0.5 truncate">
                      → {computeClanAddress(newSlug, status?.baseDomain ?? null)}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[#939fb3] mb-1">Max Clients</label>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-white whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={unlimitedSlots}
                        onChange={(e) => setUnlimitedSlots(e.target.checked)}
                      />
                      Unlimited (∞)
                    </label>
                    {!unlimitedSlots && (
                      <input
                        type="number"
                        min={1}
                        value={customSlots}
                        onChange={(e) => setCustomSlots(Number(e.target.value))}
                        className="w-20 px-2 py-1.5 bg-[#11141a] border border-[#2d3545] rounded text-white"
                      />
                    )}
                  </div>
                </div>
                <div>
                  <label className="block text-[#939fb3] mb-1">Join Password (Optional)</label>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      placeholder="Open if empty"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[#11141a] border border-[#2d3545] rounded text-white"
                    />
                    <button
                      type="submit"
                      className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold shrink-0"
                    >
                      Create
                    </button>
                  </div>
                </div>
              </div>
            </form>

            {/* Existing Clans Table */}
            <div className="rounded-lg bg-[#191d25] border border-[#28303e] overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 bg-[#151820] border-b border-[#252c38]">
                <span className="font-semibold text-sm text-white flex items-center gap-2">
                  <Server className="w-4 h-4 text-emerald-400" /> Hosted Clan Virtual Servers
                </span>
                <button
                  onClick={() => void fetchDashboard()}
                  className="flex items-center gap-1 text-xs text-[#95a0b4] hover:text-white"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
                </button>
              </div>

              <div className="divide-y divide-[#232a36]">
                {clans.map((c) => {
                  const addr = computeClanAddress(c.slug, status?.baseDomain ?? null);
                  return (
                    <div
                      key={c.slug}
                      className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#1d222c]"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-white text-sm">{c.name}</span>
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono text-[11px]">
                            {addr}
                          </span>
                          {c.suspended && (
                            <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10.5px] font-semibold">
                              SUSPENDED
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#8994a7] flex items-center gap-3">
                          <span className="flex items-center gap-1 text-emerald-400">
                            <Users className="w-3.5 h-3.5" />
                            {c.onlineCount} / {c.maxClients === 0 ? "Unlimited (∞)" : c.maxClients} clients
                          </span>
                          <span>• {c.channelCount} channels</span>
                          <span>• {c.hasPassword ? "Password Protected" : "Public Join"}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          onClick={() => onExitToClient(addr)}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> Join Voice
                        </button>
                        <button
                          onClick={() => void handleGenerateAdminKey(c.slug)}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#252c39] hover:bg-[#30394a] text-amber-300"
                          title="Generate a new Clan Admin Privilege Key"
                        >
                          <KeyRound className="w-3.5 h-3.5" /> New Admin Key
                        </button>
                        <button
                          onClick={() => {
                            const raw = window.prompt(
                              `Set Maximum Clients for "${c.name}" (Enter 0 for Unlimited):`,
                              String(c.maxClients)
                            );
                            if (raw !== null) {
                              const parsed = Math.max(0, Math.floor(Number(raw) || 0));
                              void handlePatchClan(c.slug, { maxClients: parsed });
                            }
                          }}
                          className="px-2.5 py-1.5 rounded bg-[#252c39] hover:bg-[#30394a] text-[#cfd6e3]"
                        >
                          Set Slots
                        </button>
                        <button
                          onClick={() => void handlePatchClan(c.slug, { suspended: !c.suspended })}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#252c39] hover:bg-[#30394a] text-[#cfd6e3]"
                        >
                          {c.suspended ? (
                            <>
                              <PlayCircle className="w-3.5 h-3.5 text-emerald-400" /> Resume
                            </>
                          ) : (
                            <>
                              <PauseCircle className="w-3.5 h-3.5 text-amber-400" /> Suspend
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => void handleDeleteClan(c.slug)}
                          className="p-1.5 rounded bg-[#252c39] hover:bg-rose-600/30 text-rose-400"
                          title="Delete Clan"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
