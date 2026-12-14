import React, { useEffect, useState } from "react";
import type { BackendKind } from "@team-talk/shared";
import { TeamTalkClient } from "./components/TeamTalkClient";
import { MasterAdminPanel } from "./components/MasterAdminPanel";

interface HostPublicInfo {
  mode: "admin" | "clan";
  clanSlug: string | null;
  clanExists: boolean;
  clanName: string | null;
  requiresPassword: boolean;
  backendKind: BackendKind;
  serverLabel: string;
  baseDomain: string | null;
  publicClans: Array<{
    slug: string;
    name: string;
    onlineCount: number;
    maxClients: number;
    hasPassword: boolean;
  }>;
}

export const App: React.FC = () => {
  const [hostInfo, setHostInfo] = useState<HostPublicInfo | null>(null);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<"client" | "admin">(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("admin") === "1" || window.location.hostname.startsWith("admin.")) {
      return "admin";
    }
    return "client";
  });
  const [targetClanAddress, setTargetClanAddress] = useState<string | undefined>(undefined);

  useEffect(() => {
    const qs = window.location.search || "";
    fetch(`/api/public/host-info${qs}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: HostPublicInfo | null) => {
        if (data) {
          setHostInfo(data);
          if (data.mode === "admin") {
            setView("admin");
          }
        }
      })
      .catch(() => {
        // Running standalone inside Tauri desktop app without local origin server
      })
      .finally(() => setReady(true));
  }, []);

  if (!ready) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#161920] text-[#8f9bb0] text-xs">
        Loading Team Talk (TT)...
      </div>
    );
  }

  if (view === "admin") {
    return (
      <MasterAdminPanel
        onExitToClient={(addr) => {
          setTargetClanAddress(addr);
          setView("client");
        }}
      />
    );
  }

  return (
    <TeamTalkClient
      hostInfo={hostInfo}
      initialConnectAddress={targetClanAddress}
      onOpenMasterAdmin={() => setView("admin")}
    />
  );
};
