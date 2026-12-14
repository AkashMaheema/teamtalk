import React, { useEffect, useState } from "react";
import {
  Activity,
  Bookmark,
  Check,
  Copy,
  Download,
  FileUp,
  FolderOpen,
  KeyRound,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  ShieldBan,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  MAX_CHANNEL_FILE_BYTES,
  type BanRecord,
  type ChannelFileInfo,
  type ChannelInfo,
  type ClanInfo,
  type ClanRole,
  type ConnectionBenchmarkStats,
  type PrivilegeKeyInfo,
} from "@team-talk/shared";
import type { UpdateCheckResult } from "../lib/updater";
import type {
  AudioSettings,
  BookmarkEntry,
  StoredIdentity,
} from "../lib/identity";

// Shared Modal Shell
export const ModalShell: React.FC<{
  title: string;
  onClose: () => void;
  widthClass?: string;
  children: React.ReactNode;
}> = ({ title, onClose, widthClass = "max-w-md", children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[1px] p-4">
    <div className={`w-full ${widthClass} bg-[#1c2028] border border-[#313947] rounded shadow-2xl overflow-hidden`}>
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#15181f] border-b border-[#2a313d]">
        <h3 className="font-semibold text-[13.5px] text-white">{title}</h3>
        <button onClick={onClose} className="text-[#8a95a7] hover:text-white p-0.5 rounded">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-4 max-h-[82vh] overflow-y-auto">{children}</div>
    </div>
  </div>
);

// 1. Connect Modal
export const ConnectModal: React.FC<{
  initialAddress: string;
  initialNickname: string;
  publicClans: Array<{ slug: string; name: string; onlineCount: number; maxClients: number; hasPassword: boolean }>;
  baseDomain: string | null;
  onConnect: (address: string, nickname: string, password?: string) => void;
  onClose: () => void;
}> = ({ initialAddress, initialNickname, publicClans, baseDomain, onConnect, onClose }) => {
  const [address, setAddress] = useState(initialAddress);
  const [nickname, setNickname] = useState(initialNickname);
  const [password, setPassword] = useState("");

  const pickClan = (slug: string) => {
    if (baseDomain) {
      setAddress(`${slug}.${baseDomain}`);
    } else {
      setAddress(`${window.location.host}/${slug}`);
    }
  };

  return (
    <ModalShell title="Connect to Clan Virtual Server" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConnect(address, nickname, password || undefined);
        }}
        className="space-y-3"
      >
        <div>
          <label className="block text-xs text-[#9aa5b8] mb-1">
            Clan Subdomain / Server Address
          </label>
          <input
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="e.g. cod4.tt.yourdomain.com or localhost:3080/cod4"
            className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white focus:outline-none focus:border-sky-500"
          />
          <p className="text-[11px] text-[#788396] mt-1">
            Leave blank to connect to the current browser host subdomain.
          </p>
        </div>

        {publicClans.length > 0 && (
          <div>
            <label className="block text-xs text-[#9aa5b8] mb-1">
              Available Clans on This Host (Click to Fill)
            </label>
            <div className="grid grid-cols-1 gap-1 max-h-32 overflow-y-auto bg-[#13161c] p-1.5 rounded border border-[#282f3c]">
              {publicClans.map((c) => (
                <button
                  type="button"
                  key={c.slug}
                  onClick={() => pickClan(c.slug)}
                  className="flex items-center justify-between px-2 py-1 text-left rounded hover:bg-[#232936] text-xs"
                >
                  <span className="font-medium text-sky-300">
                    {c.name} <span className="text-[#7c8799]">({c.slug})</span>
                  </span>
                  <span className="text-[#8e99ac]">
                    {c.onlineCount}/{c.maxClients === 0 ? "∞" : c.maxClients}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-[#9aa5b8] mb-1">Nickname</label>
            <input
              type="text"
              required
              maxLength={32}
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white focus:outline-none focus:border-sky-500"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9aa5b8] mb-1">Server Password (Optional)</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Leave empty if none"
              className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded bg-[#272d38] hover:bg-[#323a48] text-xs"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium text-xs"
          >
            Connect
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// 2. Bookmarks Modal
export const BookmarksModal: React.FC<{
  bookmarks: BookmarkEntry[];
  currentAddress: string;
  currentNickname: string;
  onSave: (list: BookmarkEntry[]) => void;
  onConnectBookmark: (b: BookmarkEntry) => void;
  onClose: () => void;
}> = ({ bookmarks, currentAddress, currentNickname, onSave, onConnectBookmark, onClose }) => {
  const [list, setList] = useState<BookmarkEntry[]>(bookmarks);
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState(currentAddress);
  const [nickname, setNickname] = useState(currentNickname);
  const [password, setPassword] = useState("");

  const addEntry = (e: React.FormEvent) => {
    e.preventDefault();
    if (!address.trim()) return;
    const next: BookmarkEntry[] = [
      ...list,
      {
        id: crypto.randomUUID(),
        label: label.trim() || address.trim(),
        address: address.trim(),
        nickname: nickname.trim() || "Player",
        password: password || undefined,
      },
    ];
    setList(next);
    onSave(next);
    setLabel("");
  };

  const removeEntry = (id: string) => {
    const next = list.filter((x) => x.id !== id);
    setList(next);
    onSave(next);
  };

  return (
    <ModalShell title="Clan Bookmarks" onClose={onClose} widthClass="max-w-lg">
      <div className="space-y-4">
        {list.length === 0 ? (
          <p className="text-xs text-[#8490a3] text-center py-3">
            No saved clan bookmarks yet. Add your favorite clan subdomains below.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-52 overflow-y-auto">
            {list.map((b) => (
              <div
                key={b.id}
                className="flex items-center justify-between px-3 py-2 rounded bg-[#14171d] border border-[#282f3c]"
              >
                <div className="min-w-0">
                  <div className="font-medium text-white truncate flex items-center gap-1.5">
                    <Bookmark className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>{b.label}</span>
                  </div>
                  <div className="text-[11px] text-[#838fa3] truncate">
                    {b.address} • as {b.nickname}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 ml-3">
                  <button
                    onClick={() => onConnectBookmark(b)}
                    className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                  >
                    Connect
                  </button>
                  <button
                    onClick={() => removeEntry(b.id)}
                    className="p-1 rounded text-[#8590a3] hover:text-rose-400 hover:bg-[#232934]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={addEntry} className="border-t border-[#2a313d] pt-3 space-y-2.5">
          <div className="text-xs font-semibold text-[#b8c2d3]">Add Bookmark</div>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              placeholder="Clan Name (e.g. CoD4 Main)"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-xs text-white"
            />
            <input
              type="text"
              required
              placeholder="Subdomain (cod4.tt.domain.com)"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-xs text-white"
            />
            <input
              type="text"
              placeholder="Nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              className="px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-xs text-white"
            />
            <input
              type="password"
              placeholder="Password (Optional)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-xs text-white"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
            >
              <Plus className="w-3.5 h-3.5" /> Save Bookmark
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};

// 3. Privilege Keys Modal (Redeem + Admin Key Generator)
export const PrivilegeKeyModal: React.FC<{
  canManageKeys: boolean;
  roles: ClanRole[];
  existingKeys: PrivilegeKeyInfo[];
  onRedeem: (token: string) => void;
  onCreateKey: (roleId: string, description: string) => void;
  onDeleteKey: (token: string) => void;
  onRequestList: () => void;
  onClose: () => void;
}> = ({
  canManageKeys,
  roles,
  existingKeys,
  onRedeem,
  onCreateKey,
  onDeleteKey,
  onRequestList,
  onClose,
}) => {
  const [token, setToken] = useState("");
  const [roleId, setRoleId] = useState(roles[0]?.id ?? "clan-admin");
  const [desc, setDesc] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (canManageKeys) onRequestList();
  }, [canManageKeys]);

  return (
    <ModalShell title="Privilege Keys (Server Admin / Roles)" onClose={onClose} widthClass="max-w-lg">
      <div className="space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!token.trim()) return;
            onRedeem(token.trim());
            setToken("");
          }}
          className="space-y-2"
        >
          <label className="block text-xs text-[#9aa5b8]">
            Use Privilege Key (Paste one-time token to claim Clan Admin or Role)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="TT-XXXX-XXXX-XXXX-XXXX"
              className="flex-1 px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded font-mono text-xs text-white"
            />
            <button
              type="submit"
              className="px-3.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
            >
              Redeem
            </button>
          </div>
        </form>

        {canManageKeys && (
          <div className="border-t border-[#2a313d] pt-3 space-y-3">
            <div className="text-xs font-semibold text-[#c5cee0] flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-amber-400" />
              Generate New Privilege Key
            </div>
            <div className="flex gap-2">
              <select
                value={roleId}
                onChange={(e) => setRoleId(e.target.value)}
                className="px-2 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-xs text-white"
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} [{r.badge}]
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Note (e.g. Co-Leader token)"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                className="flex-1 px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-xs text-white"
              />
              <button
                type="button"
                onClick={() => {
                  onCreateKey(roleId, desc);
                  setDesc("");
                }}
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
              >
                Create
              </button>
            </div>

            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {existingKeys.length === 0 ? (
                <p className="text-xs text-[#798497]">No unused privilege keys.</p>
              ) : (
                existingKeys.map((k) => (
                  <div
                    key={k.token}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#13161c] border border-[#272e3b] text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-amber-300 selectable-text">{k.token}</div>
                      <div className="text-[11px] text-[#838fa3]">
                        {k.roleName} {k.description ? `• ${k.description}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => {
                          void navigator.clipboard.writeText(k.token);
                          setCopied(k.token);
                          setTimeout(() => setCopied(null), 1500);
                        }}
                        className="p-1 text-[#8f9bb0] hover:text-white"
                        title="Copy Token"
                      >
                        {copied === k.token ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        onClick={() => onDeleteKey(k.token)}
                        className="p-1 text-[#8f9bb0] hover:text-rose-400"
                        title="Delete Key"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
};

// 4. Create / Edit Channel Modal
export const ChannelFormModal: React.FC<{
  mode: "create" | "edit";
  parentId: string | null;
  initial?: ChannelInfo;
  canManagePermanent: boolean;
  onSubmit: (data: {
    parentId: string | null;
    name: string;
    topic: string;
    password?: string | null;
    maxClients: number;
    isPermanent: boolean;
    isModerated: boolean;
    isSpacer: boolean;
    isDefault?: boolean;
    bitrate: number;
  }) => void;
  onClose: () => void;
}> = ({ mode, parentId, initial, canManagePermanent, onSubmit, onClose }) => {
  const [name, setName] = useState(initial?.name ?? "");
  const [topic, setTopic] = useState(initial?.topic ?? "");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [maxClients, setMaxClients] = useState(initial?.maxClients ?? 0);
  const [isPermanent, setIsPermanent] = useState(initial ? initial.isPermanent : canManagePermanent);
  const [isModerated, setIsModerated] = useState(initial?.isModerated ?? false);
  const [isSpacer, setIsSpacer] = useState(initial?.isSpacer ?? false);
  const [isDefault, setIsDefault] = useState(initial?.isDefault ?? false);
  const [bitrate, setBitrate] = useState(initial?.bitrate ?? 64000);

  return (
    <ModalShell title={mode === "create" ? "Create Channel" : `Edit Channel: ${initial?.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit({
            parentId,
            name,
            topic,
            password: clearPassword ? null : password ? password : undefined,
            maxClients,
            isPermanent: canManagePermanent ? isPermanent : false,
            isModerated,
            isSpacer,
            isDefault,
            bitrate,
          });
        }}
        className="space-y-3"
      >
        <div>
          <label className="block text-xs text-[#9aa5b8] mb-1">Channel Name</label>
          <input
            type="text"
            required
            maxLength={64}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isSpacer ? "─── Section Divider ───" : "e.g. Match Room 1"}
            className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
          />
        </div>

        {!isSpacer && (
          <>
            <div>
              <label className="block text-xs text-[#9aa5b8] mb-1">Topic / Description</label>
              <input
                type="text"
                maxLength={200}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#9aa5b8] mb-1">
                  Channel Password {initial?.hasPassword ? "(Set)" : ""}
                </label>
                <input
                  type="password"
                  disabled={clearPassword}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === "edit" ? "Unchanged if blank" : "Optional"}
                  className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
                />
                {mode === "edit" && initial?.hasPassword && (
                  <label className="flex items-center gap-1.5 text-[11px] text-rose-300 mt-1">
                    <input
                      type="checkbox"
                      checked={clearPassword}
                      onChange={(e) => setClearPassword(e.target.checked)}
                    />
                    Remove channel password
                  </label>
                )}
              </div>
              <div>
                <label className="block text-xs text-[#9aa5b8] mb-1">Max Clients (0 = Unlimited)</label>
                <input
                  type="number"
                  min={0}
                  value={maxClients}
                  onChange={(e) => setMaxClients(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-[#9aa5b8] mb-1">Opus Voice Quality (Bitrate)</label>
              <select
                value={bitrate}
                onChange={(e) => setBitrate(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
              >
                <option value={32000}>32 kbps — Low Bandwidth Gaming</option>
                <option value={64000}>64 kbps — HD TeamSpeak Voice (Recommended)</option>
                <option value={96000}>96 kbps — Studio / Music Bot Quality</option>
              </select>
            </div>
          </>
        )}

        <div className="grid grid-cols-2 gap-2 pt-1 text-xs text-[#c7d0e0]">
          {canManagePermanent && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={isPermanent}
                onChange={(e) => setIsPermanent(e.target.checked)}
              />
              Permanent Channel
            </label>
          )}
          {!isSpacer && canManagePermanent && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={isModerated}
                onChange={(e) => setIsModerated(e.target.checked)}
              />
              Moderated (Talk Power)
            </label>
          )}
          {mode === "create" && canManagePermanent && parentId === null && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={isSpacer}
                onChange={(e) => setIsSpacer(e.target.checked)}
              />
              Visual Divider Spacer
            </label>
          )}
          {mode === "edit" && !isSpacer && canManagePermanent && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
              />
              Default Lobby Channel
            </label>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded bg-[#272d38] text-xs">
            Cancel
          </button>
          <button type="submit" className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium text-xs">
            {mode === "create" ? "Create Channel" : "Save Changes"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// 5. Edit Virtual Server Modal (Clan Settings)
export const EditClanServerModal: React.FC<{
  clan: ClanInfo;
  onSave: (patch: { name: string; welcomeMessage: string; maxClients: number; password?: string | null }) => void;
  onClose: () => void;
}> = ({ clan, onSave, onClose }) => {
  const [name, setName] = useState(clan.name);
  const [welcomeMessage, setWelcomeMessage] = useState(clan.welcomeMessage);
  const [maxClients, setMaxClients] = useState(clan.maxClients);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);

  return (
    <ModalShell title={`Edit Virtual Server — ${clan.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            name,
            welcomeMessage,
            maxClients,
            password: clearPassword ? null : password ? password : undefined,
          });
        }}
        className="space-y-3"
      >
        <div>
          <label className="block text-xs text-[#9aa5b8] mb-1">Clan Server Name</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
          />
        </div>
        <div>
          <label className="block text-xs text-[#9aa5b8] mb-1">Welcome Message</label>
          <textarea
            rows={2}
            value={welcomeMessage}
            onChange={(e) => setWelcomeMessage(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-[#9aa5b8] mb-1">Maximum Clients (0 = Unlimited)</label>
            <input
              type="number"
              min={0}
              value={maxClients}
              onChange={(e) => setMaxClients(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9aa5b8] mb-1">
              Server Password {clan.hasPassword ? "(Active)" : ""}
            </label>
            <input
              type="password"
              disabled={clearPassword}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Unchanged if blank"
              className="w-full px-2.5 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
            />
            {clan.hasPassword && (
              <label className="flex items-center gap-1.5 text-[11px] text-rose-300 mt-1">
                <input
                  type="checkbox"
                  checked={clearPassword}
                  onChange={(e) => setClearPassword(e.target.checked)}
                />
                Remove password
              </label>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded bg-[#272d38] text-xs">
            Cancel
          </button>
          <button type="submit" className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium text-xs">
            Apply
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// 6. Audio, Push-to-Talk, Whisper & Identity Settings Modal
export const SettingsModal: React.FC<{
  settings: AudioSettings;
  micLevelPct: number;
  micTransmitting: boolean;
  channels: ChannelInfo[];
  whisperChannelIds: string[];
  identity: StoredIdentity | null;
  onUpdateSettings: (next: AudioSettings) => void;
  onUpdateWhisperChannels: (ids: string[]) => void;
  onImportIdentity: (rawJson: string) => void;
  onClose: () => void;
}> = ({
  settings,
  micLevelPct,
  micTransmitting,
  channels,
  whisperChannelIds,
  identity,
  onUpdateSettings,
  onUpdateWhisperChannels,
  onImportIdentity,
  onClose,
}) => {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [recordingKey, setRecordingKey] = useState<"ptt" | "whisper" | null>(null);
  const [identityImportText, setIdentityImportText] = useState("");
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((devs) => {
        setInputs(devs.filter((d) => d.kind === "audioinput"));
        setOutputs(devs.filter((d) => d.kind === "audiooutput"));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!recordingKey) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (recordingKey === "ptt") {
        onUpdateSettings({ ...settings, pttKey: e.code });
      } else {
        onUpdateSettings({ ...settings, whisperKey: e.code });
      }
      setRecordingKey(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingKey, settings]);

  return (
    <ModalShell title="Team Talk — Options & Voice Setup" onClose={onClose} widthClass="max-w-xl">
      <div className="space-y-4 text-xs">
        {/* Devices */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[#9aa5b8] mb-1">Capture Device (Microphone)</label>
            <select
              value={settings.inputDeviceId}
              onChange={(e) => onUpdateSettings({ ...settings, inputDeviceId: e.target.value })}
              className="w-full px-2 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
            >
              <option value="default">Default System Microphone</option>
              {inputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Microphone (${d.deviceId.slice(0, 6)})`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[#9aa5b8] mb-1">Playback Device (Headset / Speakers)</label>
            <select
              value={settings.outputDeviceId}
              onChange={(e) => onUpdateSettings({ ...settings, outputDeviceId: e.target.value })}
              className="w-full px-2 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
            >
              <option value="default">Default System Output</option>
              {outputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Speaker (${d.deviceId.slice(0, 6)})`}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Transmit Mode: VAD vs PTT */}
        <div className="p-3 rounded bg-[#14181f] border border-[#28303d] space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-white flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5 text-sky-400" /> Voice Transmission Mode
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onUpdateSettings({ ...settings, transmitMode: "vad" })}
                className={`px-2.5 py-1 rounded ${
                  settings.transmitMode === "vad" ? "bg-sky-600 text-white" : "bg-[#222834] text-[#9aa5b8]"
                }`}
              >
                Voice Activity (VAD)
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ ...settings, transmitMode: "ptt" })}
                className={`px-2.5 py-1 rounded ${
                  settings.transmitMode === "ptt" ? "bg-sky-600 text-white" : "bg-[#222834] text-[#9aa5b8]"
                }`}
              >
                Push-To-Talk (PTT)
              </button>
            </div>
          </div>

          {/* Live Mic Test Bar */}
          <div>
            <div className="flex justify-between text-[11px] text-[#8d98ab] mb-1">
              <span>Live Microphone Input Level</span>
              <span className={micTransmitting ? "text-cyan-400 font-semibold" : ""}>
                {micTransmitting ? "TRANSMITTING" : "Gated (Silent)"} • {micLevelPct}%
              </span>
            </div>
            <div className="relative h-3 bg-[#0e1015] rounded overflow-hidden border border-[#272e3b]">
              <div
                style={{ width: `${micLevelPct}%` }}
                className={`h-full transition-all duration-75 ${
                  micTransmitting ? "bg-cyan-400" : "bg-slate-600"
                }`}
              />
              {settings.transmitMode === "vad" && (
                <div
                  style={{ left: `${settings.vadThreshold}%` }}
                  className="absolute top-0 bottom-0 w-0.5 bg-amber-400"
                  title={`VAD Gate: ${settings.vadThreshold}%`}
                />
              )}
            </div>
          </div>

          {settings.transmitMode === "vad" ? (
            <div>
              <label className="flex justify-between text-[11px] text-[#9aa5b8] mb-1">
                <span>Voice Activation Threshold</span>
                <span>{settings.vadThreshold}%</span>
              </label>
              <input
                type="range"
                min={2}
                max={75}
                value={settings.vadThreshold}
                onChange={(e) => onUpdateSettings({ ...settings, vadThreshold: Number(e.target.value) })}
                className="w-full accent-sky-500"
              />
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <span className="text-[#b8c2d3]">Push-To-Talk Hotkey:</span>
              <button
                type="button"
                onClick={() => setRecordingKey("ptt")}
                className="px-3 py-1 rounded bg-[#232a36] border border-[#3a4559] font-mono text-amber-300 hover:border-sky-400"
              >
                {recordingKey === "ptt" ? "Press any key..." : settings.pttKey}
              </button>
            </div>
          )}

          {/* Whisper Key & Channels */}
          <div className="border-t border-[#242b37] pt-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#b8c2d3]">Whisper List Hotkey (Cross-Channel Voice):</span>
              <button
                type="button"
                onClick={() => setRecordingKey("whisper")}
                className="px-3 py-1 rounded bg-[#232a36] border border-[#3a4559] font-mono text-amber-300 hover:border-sky-400"
              >
                {recordingKey === "whisper" ? "Press any key..." : settings.whisperKey}
              </button>
            </div>
            {channels.filter((c) => !c.isSpacer).length > 0 && (
              <div>
                <div className="text-[11px] text-[#8590a3] mb-1">Whisper Target Channels (when connected):</div>
                <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
                  {channels
                    .filter((c) => !c.isSpacer)
                    .map((c) => {
                      const active = whisperChannelIds.includes(c.id);
                      return (
                        <button
                          type="button"
                          key={c.id}
                          onClick={() =>
                            onUpdateWhisperChannels(
                              active ? whisperChannelIds.filter((x) => x !== c.id) : [...whisperChannelIds, c.id]
                            )
                          }
                          className={`px-2 py-0.5 rounded text-[11px] border ${
                            active
                              ? "bg-amber-500/20 border-amber-400 text-amber-200"
                              : "bg-[#191d25] border-[#2c3442] text-[#8d98ab]"
                          }`}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* DSP & Sound Pack */}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-[#cfd6e3]">
              <input
                type="checkbox"
                checked={settings.noiseSuppression}
                onChange={(e) => onUpdateSettings({ ...settings, noiseSuppression: e.target.checked })}
              />
              AI Background Noise Suppression
            </label>
            <label className="flex items-center gap-2 text-[#cfd6e3]">
              <input
                type="checkbox"
                checked={settings.echoCancellation}
                onChange={(e) => onUpdateSettings({ ...settings, echoCancellation: e.target.checked })}
              />
              Acoustic Echo Cancellation
            </label>
            <label className="flex items-center gap-2 text-[#cfd6e3]">
              <input
                type="checkbox"
                checked={settings.autoGainControl}
                onChange={(e) => onUpdateSettings({ ...settings, autoGainControl: e.target.checked })}
              />
              Automatic Mic Gain Control
            </label>
          </div>
          <div>
            <label className="block text-[#9aa5b8] mb-1">Team Talk Sound Pack</label>
            <select
              value={settings.soundPack}
              onChange={(e) =>
                onUpdateSettings({ ...settings, soundPack: e.target.value as AudioSettings["soundPack"] })
              }
              className="w-full px-2 py-1.5 bg-[#12151a] border border-[#2f3746] rounded text-white"
            >
              <option value="voice_and_tones">Female/System Voice + Chimes (Classic TS)</option>
              <option value="tones_only">Crisp Audio Chimes Only</option>
              <option value="off">Deactivated (Silent)</option>
            </select>
          </div>
        </div>

        {/* Cryptographic Identity Backup */}
        {identity && (
          <div className="p-3 rounded bg-[#14181f] border border-[#28303d] space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white flex items-center gap-1.5">
                <Settings className="w-3.5 h-3.5 text-emerald-400" /> Your Team Talk Cryptographic Identity
              </span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(JSON.stringify(identity));
                  setCopiedId(true);
                  setTimeout(() => setCopiedId(false), 1800);
                }}
                className="flex items-center gap-1 px-2 py-1 rounded bg-[#232a36] hover:bg-[#2d3646] text-[11px]"
              >
                {copiedId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                {copiedId ? "Copied Backup JSON" : "Export Identity JSON"}
              </button>
            </div>
            <div className="font-mono text-[11px] text-sky-300 selectable-text">{identity.fingerprint}</div>
            <div className="flex gap-2 pt-1">
              <input
                type="text"
                placeholder="Paste exported Identity JSON here to restore admin roles on another device..."
                value={identityImportText}
                onChange={(e) => setIdentityImportText(e.target.value)}
                className="flex-1 px-2 py-1 bg-[#101318] border border-[#2b3342] rounded text-[11px]"
              />
              {identityImportText.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    onImportIdentity(identityImportText.trim());
                    setIdentityImportText("");
                  }}
                  className="px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px]"
                >
                  Import
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
};

// 7. Connection Info Benchmark Modal (Compare Azure VM vs Cloudflare Serverless!)
export const ConnectionBenchmarkModal: React.FC<{
  stats: ConnectionBenchmarkStats;
  clanName: string;
  address: string;
  onClose: () => void;
}> = ({ stats, clanName, address, onClose }) => {
  const isCf = stats.backendKind === "cf-realtime-sfu";
  return (
    <ModalShell title="Connection Info & Voice Benchmark" onClose={onClose} widthClass="max-w-md">
      <div className="space-y-3 text-xs">
        <div className="p-3 rounded bg-[#13171e] border border-[#28303e] flex items-center justify-between">
          <div>
            <div className="text-[#8a95a7] text-[11px]">Active Hosting Engine</div>
            <div className="font-semibold text-white text-sm mt-0.5">{stats.serverLabel}</div>
            <div className="text-[11px] text-[#838fa3] mt-0.5">
              {clanName} • {address}
            </div>
          </div>
          <span
            className={`px-2.5 py-1 rounded font-semibold text-[11px] ${
              isCf
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                : "bg-sky-500/20 text-sky-300 border border-sky-500/40"
            }`}
          >
            {isCf ? "Cloudflare Edge SFU" : "Self-Hosted VM SFU"}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="p-2.5 rounded bg-[#14181f] border border-[#262d3a]">
            <div className="text-[11px] text-[#8590a3]">Voice RTT Ping</div>
            <div className="text-lg font-bold text-emerald-400 mt-0.5">
              {stats.webrtcRttMs || stats.wsRttMs} <span className="text-xs font-normal">ms</span>
            </div>
          </div>
          <div className="p-2.5 rounded bg-[#14181f] border border-[#262d3a]">
            <div className="text-[11px] text-[#8590a3]">Audio Jitter</div>
            <div className="text-lg font-bold text-sky-300 mt-0.5">
              {stats.jitterMs} <span className="text-xs font-normal">ms</span>
            </div>
          </div>
          <div className="p-2.5 rounded bg-[#14181f] border border-[#262d3a]">
            <div className="text-[11px] text-[#8590a3]">Packet Loss</div>
            <div
              className={`text-lg font-bold mt-0.5 ${
                stats.packetLossPct > 2 ? "text-rose-400" : "text-emerald-400"
              }`}
            >
              {stats.packetLossPct}
              <span className="text-xs font-normal">%</span>
            </div>
          </div>
        </div>

        <div className="p-3 rounded bg-[#14181f] border border-[#262d3a] space-y-1.5">
          <div className="flex justify-between">
            <span className="text-[#8a95a7]">Signaling WebSocket Ping:</span>
            <span className="text-white font-mono">{stats.wsRttMs} ms</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#8a95a7]">Voice Codec:</span>
            <span className="text-white font-mono">{stats.codec}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#8a95a7]">ICE Transport Path:</span>
            <span className="text-white font-mono">{stats.candidateType}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#8a95a7]">Outbound / Inbound Bitrate:</span>
            <span className="text-white font-mono">
              ↑ {stats.outboundKbps} kbps / ↓ {stats.inboundKbps} kbps
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#8a95a7]">Active Subscribed Speakers:</span>
            <span className="text-white font-mono">{stats.activePeers}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-[#7c8799]">
          <Activity className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span>Metrics update live every second from real WebRTC RTP transport statistics.</span>
        </div>
      </div>
    </ModalShell>
  );
};

// 8. Ban List Manager Modal
export const BanListModal: React.FC<{
  bans: BanRecord[];
  onRemoveBan: (banId: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}> = ({ bans, onRemoveBan, onRefresh, onClose }) => {
  useEffect(() => {
    onRefresh();
  }, []);

  return (
    <ModalShell title="Clan Ban List" onClose={onClose} widthClass="max-w-lg">
      {bans.length === 0 ? (
        <div className="py-6 text-center text-xs text-[#8490a3]">
          <ShieldBan className="w-7 h-7 mx-auto mb-1.5 opacity-40" />
          No active bans on this clan virtual server.
        </div>
      ) : (
        <div className="space-y-1.5 max-h-72 overflow-y-auto text-xs">
          {bans.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between px-3 py-2 rounded bg-[#14171d] border border-[#282f3c]"
            >
              <div className="min-w-0">
                <div className="font-semibold text-white">{b.nickname}</div>
                <div className="text-[11px] text-[#8a95a7]">
                  Reason: {b.reason || "None"} • By {b.bannedBy}
                </div>
                <div className="text-[10.5px] text-[#6d7788] font-mono truncate">
                  {b.expiresAt ? `Expires: ${new Date(b.expiresAt).toLocaleString()}` : "Permanent"}
                  {b.ip ? ` • IP: ${b.ip}` : ""}
                </div>
              </div>
              <button
                onClick={() => onRemoveBan(b.id)}
                className="px-2.5 py-1 rounded bg-rose-600/20 text-rose-300 hover:bg-rose-600/40 text-xs shrink-0 ml-2"
              >
                Unban
              </button>
            </div>
          ))}
        </div>
      )}
    </ModalShell>
  );
};

// 9. Incoming Poke Alert Popup
export const PokeAlertModal: React.FC<{
  pokes: Array<{ fromNickname: string; message: string; timestamp: number }>;
  onClear: () => void;
}> = ({ pokes, onClear }) => {
  if (pokes.length === 0) return null;
  return (
    <ModalShell title="You Were Poked!" onClose={onClear}>
      <div className="space-y-2.5 text-xs">
        {pokes.map((p, idx) => (
          <div key={idx} className="p-2.5 rounded bg-amber-500/10 border border-amber-500/30">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-amber-300 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" /> {p.fromNickname} poked you:
              </span>
              <span className="text-[10.5px] text-[#8b96a8]">
                {new Date(p.timestamp).toLocaleTimeString()}
              </span>
            </div>
            <p className="text-white mt-1 selectable-text">{p.message}</p>
          </div>
        ))}
        <div className="flex justify-end pt-1">
          <button
            onClick={onClear}
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium"
          >
            OK
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// 10. Multi-Platform Client Apps Modal (Windows, macOS, Linux & Android)
export const AppsDownloadModal: React.FC<{
  canPromptPwaInstall: boolean;
  onTriggerPwaInstall: () => void;
  onClose: () => void;
}> = ({ canPromptPwaInstall, onTriggerPwaInstall, onClose }) => (
  <ModalShell
    title="Team Talk 3 Client — Windows, macOS, Linux & Android"
    onClose={onClose}
    widthClass="max-w-lg"
  >
    <div className="space-y-3.5 text-xs text-[#cfd7e6]">
      <p className="text-[#9ba6b9]">
        Team Talk 3 runs natively across all four platforms using the shared Tauri v2 + WebRTC Opus engine:
      </p>

      {canPromptPwaInstall && (
        <div className="p-3 rounded bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-emerald-300">Instant 1-Click App Install Ready</div>
            <div className="text-[11px] text-[#b4c0d4]">
              Install Team Talk directly onto this device (Android Home Screen / Desktop Standalone App).
            </div>
          </div>
          <button
            onClick={onTriggerPwaInstall}
            className="px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shrink-0"
          >
            Install App Now
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="p-2.5 rounded bg-[#13171e] border border-[#2a3240]">
          <div className="font-bold text-white">Windows (.exe / .msi)</div>
          <div className="text-[11px] text-[#8d98ac] mt-0.5">
            Lightweight ~10 MB native Tauri v2 client with global in-game Push-To-Talk (<code className="text-amber-300">Alt+V</code>) & Mic Mute (<code className="text-amber-300">Alt+M</code>).
          </div>
          <div className="font-mono text-[10.5px] text-sky-300 mt-1.5 selectable-text">
            pnpm --filter @team-talk/client tauri:build
          </div>
        </div>

        <div className="p-2.5 rounded bg-[#13171e] border border-[#2a3240]">
          <div className="font-bold text-white">macOS (.dmg Universal)</div>
          <div className="text-[11px] text-[#8d98ac] mt-0.5">
            Apple Silicon (M1–M4) + Intel universal binary with native CoreAudio & global PTT shortcuts.
          </div>
          <div className="font-mono text-[10.5px] text-sky-300 mt-1.5 selectable-text">
            tauri build --target universal-apple-darwin
          </div>
        </div>

        <div className="p-2.5 rounded bg-[#13171e] border border-[#2a3240]">
          <div className="font-bold text-white">Linux (.AppImage / .deb / .rpm)</div>
          <div className="text-[11px] text-[#8d98ac] mt-0.5">
            Native WebKitGTK desktop package for Ubuntu, Debian, Fedora, and Arch Linux.
          </div>
          <div className="font-mono text-[10.5px] text-sky-300 mt-1.5 selectable-text">
            pnpm --filter @team-talk/client tauri:build
          </div>
        </div>

        <div className="p-2.5 rounded bg-[#13171e] border border-[#2a3240]">
          <div className="font-bold text-white">Android (.apk + Instant PWA)</div>
          <div className="text-[11px] text-[#8d98ac] mt-0.5">
            Native Android APK via Tauri Mobile + Chrome/Android <em>"Install App / Add to Home Screen"</em> with touch PTT & WakeLock.
          </div>
          <div className="font-mono text-[10.5px] text-sky-300 mt-1.5 selectable-text">
            pnpm --filter @team-talk/client tauri:android:build
          </div>
        </div>
      </div>

      <div className="p-2.5 rounded bg-[#141820] border border-[#272f3d] text-[11px] text-[#8f9bb0]">
        <strong>Automated Cloud Builds:</strong> GitHub Actions workflow{" "}
        <code className="text-sky-300">.github/workflows/build-clients.yml</code> compiles installers for all 4 operating systems automatically whenever pushed to GitHub.
      </div>
    </div>
  </ModalShell>
);

// 11. Authentic TS3 Channel File Browser Modal (< 10 MB per file)
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ChannelFileBrowserModal: React.FC<{
  channel: ChannelInfo;
  files: ChannelFileInfo[];
  selfConnectionId: string | null;
  selfFingerprint: string;
  canManageChannels: boolean;
  apiOrigin: string;
  clanQuery: string;
  onRefreshFiles: () => void;
  onDeleteFile: (fileId: string) => void;
  onClose: () => void;
}> = ({
  channel,
  files,
  selfConnectionId,
  selfFingerprint,
  canManageChannels,
  apiOrigin,
  clanQuery,
  onRefreshFiles,
  onDeleteFile,
  onClose,
}) => {
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    onRefreshFiles();
  }, [channel.id]);

  const uploadSingleFile = (file: File) => {
    setError(null);
    if (file.size === 0) {
      setError("Cannot upload an empty file (0 bytes).");
      return;
    }
    if (file.size > MAX_CHANNEL_FILE_BYTES) {
      setError(
        `"${file.name}" is ${formatBytes(file.size)} — only files below 10 MB can be uploaded to channels.`
      );
      return;
    }
    if (!selfConnectionId) {
      setError("You must be connected to upload files.");
      return;
    }

    setUploading(true);
    setUploadPct(1);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${apiOrigin}/api/channels/${encodeURIComponent(channel.id)}/files${clanQuery}`);
    xhr.setRequestHeader("X-TT-Connection-Id", selfConnectionId);
    xhr.setRequestHeader("X-TT-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        setUploadPct(Math.max(1, Math.min(99, Math.round((ev.loaded / ev.total) * 100))));
      }
    };

    xhr.onload = () => {
      setUploading(false);
      setUploadPct(0);
      if (xhr.status >= 200 && xhr.status < 300) {
        onRefreshFiles();
      } else {
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          setError(parsed.error || `Upload failed (HTTP ${xhr.status})`);
        } catch {
          setError(`Upload failed (HTTP ${xhr.status})`);
        }
      }
    };

    xhr.onerror = () => {
      setUploading(false);
      setUploadPct(0);
      setError("Network error while uploading file.");
    };

    xhr.send(file);
  };

  return (
    <ModalShell
      title={`File Browser — Channel "${channel.name}"`}
      onClose={onClose}
      widthClass="max-w-2xl"
    >
      <div className="space-y-3 text-xs text-[#dce3ef]">
        {/* Dropzone & Upload Button */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) uploadSingleFile(f);
          }}
          className={`p-3.5 rounded border border-dashed flex flex-wrap items-center justify-between gap-3 transition-colors ${
            dragOver
              ? "bg-sky-500/20 border-sky-400"
              : "bg-[#13171e] border-[#313b4d]"
          }`}
        >
          <div className="flex items-center gap-2.5">
            <FolderOpen className="w-5 h-5 text-amber-400 shrink-0" />
            <div>
              <div className="font-semibold text-white">
                Drag & drop a file here or click Upload
              </div>
              <div className="text-[11px] text-[#8d98ac]">
                Maximum size: <strong>10 MB</strong> per file (configs, screenshots, demos, docs)
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshFiles}
              className="p-1.5 rounded bg-[#222936] hover:bg-[#2d3647] text-[#b8c3d6]"
              title="Refresh File List"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <label
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium cursor-pointer ${
                uploading ? "opacity-50 pointer-events-none" : ""
              }`}
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>{uploading ? `Uploading ${uploadPct}%...` : "Upload File (<10 MB)"}</span>
              <input
                type="file"
                disabled={uploading}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) uploadSingleFile(f);
                  e.currentTarget.value = "";
                }}
              />
            </label>
          </div>
        </div>

        {/* Upload Progress Bar */}
        {uploading && (
          <div className="h-2 bg-[#101318] rounded overflow-hidden border border-[#283140]">
            <div
              style={{ width: `${uploadPct}%` }}
              className="h-full bg-sky-400 transition-all duration-100"
            />
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
            {error}
          </div>
        )}

        {/* Files Table */}
        <div className="rounded border border-[#2a3240] bg-[#12151c] overflow-hidden">
          <div className="grid grid-cols-12 px-3 py-1.5 bg-[#181c25] border-b border-[#272f3d] text-[11px] font-semibold text-[#9aa6ba]">
            <div className="col-span-5">Filename</div>
            <div className="col-span-2">Size</div>
            <div className="col-span-3">Uploaded By</div>
            <div className="col-span-2 text-right">Actions</div>
          </div>

          {files.length === 0 ? (
            <div className="py-8 text-center text-[#7d889b]">
              No files uploaded to <strong>{channel.name}</strong> yet.
            </div>
          ) : (
            <div className="divide-y divide-[#1f2632] max-h-64 overflow-y-auto">
              {files.map((f) => {
                const canDelete = canManageChannels || f.uploaderFingerprint === selfFingerprint;
                const downloadHref = `${apiOrigin}/api/files/${encodeURIComponent(f.id)}${clanQuery}`;
                return (
                  <div
                    key={f.id}
                    className="grid grid-cols-12 items-center px-3 py-2 hover:bg-[#191e28]"
                  >
                    <div className="col-span-5 pr-2 truncate font-medium text-white" title={f.name}>
                      {f.name}
                    </div>
                    <div className="col-span-2 font-mono text-[11px] text-[#9aa6ba]">
                      {formatBytes(f.sizeBytes)}
                    </div>
                    <div className="col-span-3 truncate text-[11px] text-[#9aa6ba]">
                      {f.uploaderNickname}
                      <div className="text-[10px] text-[#6d788c]">
                        {new Date(f.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="col-span-2 flex items-center justify-end gap-1.5">
                      <a
                        href={downloadHref}
                        target="_blank"
                        rel="noreferrer"
                        download={f.name}
                        className="p-1.5 rounded bg-sky-600/25 hover:bg-sky-600/45 text-sky-300"
                        title="Download File"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => onDeleteFile(f.id)}
                          className="p-1.5 rounded bg-rose-600/20 hover:bg-rose-600/40 text-rose-300"
                          title="Delete File"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
};

// 12. Software Update Checker & Auto-Update Modal
export const UpdateCheckerModal: React.FC<{
  checking: boolean;
  result: UpdateCheckResult | null;
  error: string | null;
  autoUpdateEnabled: boolean;
  onToggleAutoUpdate: (enabled: boolean) => void;
  onRecheck: () => void;
  onClose: () => void;
}> = ({
  checking,
  result,
  error,
  autoUpdateEnabled,
  onToggleAutoUpdate,
  onRecheck,
  onClose,
}) => {
  const [installing, setInstalling] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [statusText, setStatusText] = useState("");
  const [installError, setInstallError] = useState<string | null>(null);

  const triggerInstall = async () => {
    if (!result) return;
    setInstalling(true);
    setInstallError(null);
    setProgressPct(2);
    setStatusText("Starting update...");
    try {
      await result.installAndRestart((pct, txt) => {
        setProgressPct(pct);
        setStatusText(txt);
      });
    } catch (err) {
      setInstalling(false);
      setInstallError(err instanceof Error ? err.message : "Failed to install update");
    }
  };

  return (
    <ModalShell title="Team Talk — Software Update & Auto-Updater" onClose={onClose}>
      <div className="space-y-3.5 text-xs text-[#dce3ef]">
        <div className="p-3 rounded bg-[#13171e] border border-[#283140] flex items-center justify-between">
          <div>
            <div className="text-[11px] text-[#8d98ac]">Installed Version</div>
            <div className="font-bold text-white text-sm mt-0.5">
              Team Talk v{result?.currentVersion ?? "3.6.3"}
            </div>
          </div>
          <button
            type="button"
            disabled={checking || installing}
            onClick={onRecheck}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#232a38] hover:bg-[#2e3748] text-white font-medium disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
            <span>{checking ? "Checking..." : "Check Now"}</span>
          </button>
        </div>

        {(error || installError) && (
          <div className="p-2.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200">
            {installError || error}
          </div>
        )}

        {!checking && result && (
          <div
            className={`p-3 rounded border space-y-2 ${
              result.available
                ? "bg-emerald-500/10 border-emerald-500/40"
                : "bg-[#141820] border-[#28303e]"
            }`}
          >
            {result.available ? (
              <>
                <div className="font-bold text-emerald-300 text-sm">
                  New Update Available: v{result.latestVersion}
                </div>
                <p className="text-[#c5cfe0] whitespace-pre-line">{result.notes}</p>

                {installing ? (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex justify-between text-[11px] text-sky-300">
                      <span>{statusText}</span>
                      <span>{progressPct}%</span>
                    </div>
                    <div className="h-2 bg-[#0f1218] rounded overflow-hidden border border-[#2a3342]">
                      <div
                        style={{ width: `${progressPct}%` }}
                        className="h-full bg-emerald-400 transition-all duration-150"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void triggerInstall()}
                      className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                    >
                      {result.isNativeUpdater ? "Update & Restart Now" : "Apply Update Now"}
                    </button>
                    {result.downloadUrl && (
                      <a
                        href={result.downloadUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="px-3 py-1.5 rounded bg-[#232a37] hover:bg-[#2f3849] text-sky-300"
                      >
                        Direct .msi Download
                      </a>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2 text-emerald-300 font-medium">
                <Check className="w-4 h-4 shrink-0" />
                <span>Team Talk is up to date (v{result.currentVersion}).</span>
              </div>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 pt-1 text-[#c5cfe0] cursor-pointer">
          <input
            type="checkbox"
            checked={autoUpdateEnabled}
            onChange={(e) => onToggleAutoUpdate(e.target.checked)}
          />
          <span>Automatically check for updates when Team Talk starts</span>
        </label>
      </div>
    </ModalShell>
  );
};
