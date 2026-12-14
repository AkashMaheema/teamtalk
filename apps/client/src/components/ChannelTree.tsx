import React, { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  HeadphoneOff,
  Lock,
  LogIn,
  Mic,
  MicOff,
  Moon,
  MoreVertical,
  Server,
  ShieldAlert,
  VolumeX,
} from "lucide-react";
import type {
  ChannelInfo,
  ClanInfo,
  ClanRole,
  ConnectedClient,
} from "@team-talk/shared";

export type SelectedNode =
  | { kind: "server" }
  | { kind: "channel"; id: string }
  | { kind: "client"; id: string };

export interface ContextMenuTarget {
  x: number;
  y: number;
  target:
    | { kind: "server" }
    | { kind: "channel"; channel: ChannelInfo }
    | { kind: "client"; client: ConnectedClient };
}

type ChannelDropZone = "before" | "inside" | "after";

interface ChannelTreeProps {
  clan: ClanInfo | null;
  channels: ChannelInfo[];
  clients: ConnectedClient[];
  roles: ClanRole[];
  selfConnectionId: string | null;
  selfChannelId: string | null;
  selected: SelectedNode;
  userVolumes: Record<string, number>;
  canMoveUsers: boolean;
  canManageChannels: boolean;
  expandAllSignal: number;
  onSelect: (node: SelectedNode) => void;
  onJoinChannel: (channel: ChannelInfo) => void;
  onMoveClient: (connectionId: string, channelId: string) => void;
  onMoveChannel: (channelId: string, newParentId: string | null, newIndex: number) => void;
  onOpenChannelFiles: (channel: ChannelInfo) => void;
  onContextMenu: (menu: ContextMenuTarget) => void;
}

export const ChannelTree: React.FC<ChannelTreeProps> = ({
  clan,
  channels,
  clients,
  roles,
  selfConnectionId,
  selfChannelId,
  selected,
  userVolumes,
  canMoveUsers,
  canManageChannels,
  expandAllSignal,
  onSelect,
  onJoinChannel,
  onMoveClient,
  onMoveChannel,
  onOpenChannelFiles,
  onContextMenu,
}) => {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [draggingClientId, setDraggingClientId] = useState<string | null>(null);
  const [draggingChannelId, setDraggingChannelId] = useState<string | null>(null);
  const [dragOverClientChannelId, setDragOverClientChannelId] = useState<string | null>(null);
  const [channelDropHint, setChannelDropHint] = useState<{
    targetId: string; // "__root__" or channel.id
    zone: ChannelDropZone;
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (expandAllSignal > 0) {
      setCollapsed({});
    }
  }, [expandAllSignal]);

  const roleMap = new Map(roles.map((r) => [r.id, r]));
  const channelMap = new Map(channels.map((c) => [c.id, c]));

  const isDescendantOrSelf = (candidateTargetId: string | null, draggedId: string): boolean => {
    let cur = candidateTargetId;
    while (cur) {
      if (cur === draggedId) return true;
      cur = channelMap.get(cur)?.parentId ?? null;
    }
    return false;
  };

  const clearDragStates = () => {
    setDraggingClientId(null);
    setDraggingChannelId(null);
    setDragOverClientChannelId(null);
    setChannelDropHint(null);
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const bindTouchLongPress = (
    onTrigger: (x: number, y: number) => void
  ): {
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchEnd: () => void;
    onTouchMove: () => void;
  } => ({
    onTouchStart: (e) => {
      clearLongPress();
      const t = e.touches[0];
      if (!t) return;
      const x = t.clientX;
      const y = t.clientY;
      longPressTimerRef.current = window.setTimeout(() => {
        if (navigator.vibrate) navigator.vibrate(18);
        onTrigger(x, y);
      }, 450);
    },
    onTouchEnd: clearLongPress,
    onTouchMove: clearLongPress,
  });

  if (!clan) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center text-[var(--ts-text-muted)]">
        <Server className="w-8 h-8 mb-2 opacity-45" />
        <p className="font-semibold text-[var(--ts-text)]">No Server Connection</p>
        <p className="text-[11px] mt-1">
          Use <strong>Connections → Connect</strong> (or tap Connect) to join a Clan Virtual Server.
        </p>
      </div>
    );
  }

  const toggleCollapse = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const getChildren = (parentId: string | null) =>
    channels
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

  const executeChannelDrop = (dragId: string, targetCh: ChannelInfo, zone: ChannelDropZone) => {
    const dragged = channelMap.get(dragId);
    if (!dragged || dragId === targetCh.id) return;

    if (zone === "inside" && !targetCh.isSpacer && !dragged.isSpacer) {
      if (isDescendantOrSelf(targetCh.id, dragId)) return;
      const children = getChildren(targetCh.id).filter((c) => c.id !== dragId);
      setCollapsed((prev) => ({ ...prev, [targetCh.id]: false }));
      onMoveChannel(dragId, targetCh.id, children.length);
      return;
    }

    const newParentId = dragged.isSpacer ? null : targetCh.parentId;
    if (isDescendantOrSelf(newParentId, dragId)) return;

    const siblings = getChildren(newParentId).filter((c) => c.id !== dragId);
    const targetIdxInFiltered = siblings.findIndex((c) => c.id === targetCh.id);
    const insertIdx =
      targetIdxInFiltered < 0
        ? siblings.length
        : zone === "before"
          ? targetIdxInFiltered
          : targetIdxInFiltered + 1;

    onMoveChannel(dragId, newParentId, insertIdx);
  };

  const renderClientRow = (client: ConnectedClient, depth: number) => {
    const isSelf = client.connectionId === selfConnectionId;
    const isSelected = selected.kind === "client" && selected.id === client.connectionId;
    const localVol = userVolumes[client.identityFingerprint] ?? 100;
    const isLocallyMuted = !isSelf && localVol === 0;

    const assignedRoles = client.roleIds
      .map((id) => roleMap.get(id))
      .filter((r): r is ClanRole => Boolean(r))
      .sort((a, b) => b.priority - a.priority);

    const openClientMenu = (x: number, y: number) => {
      onSelect({ kind: "client", id: client.connectionId });
      onContextMenu({ x, y, target: { kind: "client", client } });
    };

    return (
      <div
        key={client.connectionId}
        draggable={canMoveUsers || isSelf}
        onDragStart={(e) => {
          e.stopPropagation();
          setDraggingClientId(client.connectionId);
          setDraggingChannelId(null);
          e.dataTransfer.setData("text/tt-client-id", client.connectionId);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={clearDragStates}
        onClick={() => onSelect({ kind: "client", id: client.connectionId })}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openClientMenu(e.clientX, e.clientY);
        }}
        {...bindTouchLongPress(openClientMenu)}
        style={{ paddingLeft: `${depth * 16 + 20}px` }}
        className={`group flex items-center justify-between pr-1.5 py-[2.5px] cursor-pointer border ${
          isSelected
            ? "bg-[var(--ts-row-selected)] border-[var(--ts-row-selected-border)]"
            : "border-transparent hover:bg-[var(--ts-row-hover)]"
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-2.5 border-b border-l border-[var(--ts-tree-line)] h-2.5 -mt-1.5 shrink-0" />
          {client.away ? (
            <Moon className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          ) : client.soundMuted ? (
            <HeadphoneOff className="w-3.5 h-3.5 text-red-500 shrink-0" />
          ) : client.micMuted ? (
            <MicOff className="w-3.5 h-3.5 text-red-500 shrink-0" />
          ) : isLocallyMuted ? (
            <VolumeX className="w-3.5 h-3.5 text-orange-500 shrink-0" />
          ) : (
            <span
              className={`w-[12px] h-[12px] rounded-full shrink-0 ${
                client.whispering
                  ? "ts3-orb-whisper"
                  : client.speaking
                    ? "ts3-orb-speaking"
                    : "ts3-orb-idle"
              }`}
            />
          )}

          <span className={`truncate text-[12px] ${isSelf ? "font-bold" : ""}`}>
            {client.nickname}
          </span>

          {client.away && client.awayMessage && (
            <span className="text-[11px] text-[var(--ts-text-muted)] truncate">
              [{client.awayMessage}]
            </span>
          )}

          {!isSelf && localVol !== 100 && (
            <span className="text-[10px] px-1 rounded bg-amber-500/20 text-amber-600 dark:text-amber-300 font-semibold">
              {localVol}%
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0 ml-1.5">
          {client.hasTalkPower && (
            <span title="Talk Power Granted">
              <Mic className="w-3 h-3 text-emerald-600" />
            </span>
          )}
          {assignedRoles.map((role) => (
            <span
              key={role.id}
              title={role.name}
              style={{ backgroundColor: role.color }}
              className="text-[9.5px] font-bold text-white leading-none px-1 py-[1.5px] rounded-[2px] shadow-xs"
            >
              {role.badge}
            </span>
          ))}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              openClientMenu(rect.left, rect.bottom);
            }}
            className="p-0.5 rounded opacity-60 md:opacity-0 md:group-hover:opacity-100 hover:bg-black/10"
            title="Client Actions"
          >
            <MoreVertical className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const renderChannelNode = (ch: ChannelInfo, depth: number): React.ReactNode => {
    const openChannelMenu = (x: number, y: number) => {
      onSelect({ kind: "channel", id: ch.id });
      onContextMenu({ x, y, target: { kind: "channel", channel: ch } });
    };

    const activeDropZone = channelDropHint?.targetId === ch.id ? channelDropHint.zone : null;

    const handleChannelRowDragOver = (e: React.DragEvent<HTMLDivElement>) => {
      const draggedChId = draggingChannelId;
      if (draggedChId) {
        if (!canManageChannels || draggedChId === ch.id) return;
        const draggedObj = channelMap.get(draggedChId);
        if (!draggedObj) return;
        // Spacers can only reorder at root level
        if (draggedObj.isSpacer && ch.parentId !== null) return;
        if (isDescendantOrSelf(ch.id, draggedChId)) return;

        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        const relY = (e.clientY - rect.top) / Math.max(1, rect.height);

        let zone: ChannelDropZone;
        if (ch.isSpacer || draggedObj.isSpacer) {
          zone = relY < 0.5 ? "before" : "after";
        } else if (relY < 0.27) {
          zone = "before";
        } else if (relY > 0.73) {
          zone = "after";
        } else {
          zone = "inside";
        }
        setChannelDropHint({ targetId: ch.id, zone });
        return;
      }

      if (!ch.isSpacer) {
        e.preventDefault();
        setDragOverClientChannelId(ch.id);
      }
    };

    const handleChannelRowDrop = (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const droppedChId = e.dataTransfer.getData("text/tt-channel-id") || draggingChannelId;
      if (droppedChId && canManageChannels) {
        const zone = channelDropHint?.targetId === ch.id ? channelDropHint.zone : "after";
        clearDragStates();
        executeChannelDrop(droppedChId, ch, zone);
        return;
      }

      const draggedUser = e.dataTransfer.getData("text/tt-client-id") || draggingClientId;
      clearDragStates();
      if (!draggedUser || ch.isSpacer) return;
      if (draggedUser === selfConnectionId) {
        onJoinChannel(ch);
      } else if (canMoveUsers) {
        onMoveClient(draggedUser, ch.id);
      }
    };

    if (ch.isSpacer) {
      return (
        <div
          key={ch.id}
          draggable={canManageChannels}
          onDragStart={(e) => {
            setDraggingChannelId(ch.id);
            setDraggingClientId(null);
            e.dataTransfer.setData("text/tt-channel-id", ch.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={clearDragStates}
          onDragOver={handleChannelRowDragOver}
          onDrop={handleChannelRowDrop}
          onClick={() => onSelect({ kind: "channel", id: ch.id })}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openChannelMenu(e.clientX, e.clientY);
          }}
          {...bindTouchLongPress(openChannelMenu)}
          className={`relative py-0.5 px-2 text-center text-[11px] tracking-wider text-[var(--ts-text-subtle)] select-none border-b border-dashed border-[var(--ts-border-soft)] my-0.5 ${
            canManageChannels ? "cursor-grab active:cursor-grabbing" : "cursor-default"
          } ${activeDropZone === "before" ? "border-t-2 border-t-sky-500" : ""} ${
            activeDropZone === "after" ? "border-b-2 border-b-sky-500" : ""
          }`}
        >
          {ch.name}
        </div>
      );
    }

    const subChannels = getChildren(ch.id);
    const channelClients = clients
      .filter((u) => u.channelId === ch.id)
      .sort((a, b) => a.nickname.localeCompare(b.nickname));

    const isCollapsed = Boolean(collapsed[ch.id]);
    const hasNested = subChannels.length > 0 || channelClients.length > 0;
    const isSelected = selected.kind === "channel" && selected.id === ch.id;
    const isMyChannel = selfChannelId === ch.id;
    const isClientDragTarget = dragOverClientChannelId === ch.id;

    return (
      <div key={ch.id}>
        <div
          draggable={canManageChannels}
          onDragStart={(e) => {
            setDraggingChannelId(ch.id);
            setDraggingClientId(null);
            e.dataTransfer.setData("text/tt-channel-id", ch.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={clearDragStates}
          onDragOver={handleChannelRowDragOver}
          onDragLeave={() => {
            if (dragOverClientChannelId === ch.id) setDragOverClientChannelId(null);
          }}
          onDrop={handleChannelRowDrop}
          onClick={() => onSelect({ kind: "channel", id: ch.id })}
          onDoubleClick={() => onJoinChannel(ch)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openChannelMenu(e.clientX, e.clientY);
          }}
          {...bindTouchLongPress(openChannelMenu)}
          style={{ paddingLeft: `${depth * 16 + 4}px` }}
          className={`relative group flex items-center justify-between pr-1.5 py-[2.5px] cursor-pointer border ${
            isClientDragTarget || activeDropZone === "inside"
              ? "bg-emerald-500/25 border-emerald-500"
              : isSelected
                ? "bg-[var(--ts-row-selected)] border-[var(--ts-row-selected-border)]"
                : "border-transparent hover:bg-[var(--ts-row-hover)]"
          } ${draggingChannelId === ch.id ? "opacity-45" : ""}`}
        >
          {/* Crisp TS3 Drop Insertion Lines (Above / Below) */}
          {activeDropZone === "before" && (
            <div className="pointer-events-none absolute left-0 right-0 -top-[1.5px] h-[2.5px] bg-sky-500 z-20 shadow-[0_0_4px_#0ea5e9]" />
          )}
          {activeDropZone === "after" && (
            <div className="pointer-events-none absolute left-0 right-0 -bottom-[1.5px] h-[2.5px] bg-sky-500 z-20 shadow-[0_0_4px_#0ea5e9]" />
          )}

          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={(e) => hasNested && toggleCollapse(ch.id, e)}
              className={`w-4 h-4 flex items-center justify-center text-[var(--ts-text-muted)] ${
                hasNested ? "hover:text-[var(--ts-text)]" : "opacity-0 pointer-events-none"
              }`}
            >
              {isCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            <Folder
              className={`w-3.5 h-3.5 shrink-0 ${
                ch.hasPassword
                  ? "text-amber-600 fill-amber-400/60"
                  : ch.isDefault
                    ? "text-sky-600 fill-sky-400/50"
                    : "text-amber-500 fill-amber-300/60"
              }`}
            />
            <span className={`truncate text-[12px] ${isMyChannel ? "font-bold" : ""}`}>
              {ch.name}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0 ml-1.5 text-[var(--ts-text-muted)]">
            {!isMyChannel && isSelected && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJoinChannel(ch);
                }}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-semibold"
              >
                <LogIn className="w-2.5 h-2.5" /> Join
              </button>
            )}
            {(ch.fileCount ?? 0) > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChannelFiles(ch);
                }}
                className="flex items-center gap-0.5 px-1 py-[1px] rounded bg-sky-500/15 hover:bg-sky-500/30 text-sky-600 dark:text-sky-300 text-[10px] font-semibold"
                title={`Open Channel File Browser (${ch.fileCount} file${ch.fileCount === 1 ? "" : "s"})`}
              >
                <FileText className="w-2.5 h-2.5" />
                <span>{ch.fileCount}</span>
              </button>
            )}
            {ch.isDefault && (
              <span
                className="text-[9.5px] font-bold px-1 rounded bg-sky-500/15 text-sky-600"
                title="Default Channel"
              >
                D
              </span>
            )}
            {ch.isModerated && (
              <span title="Moderated Channel (Talk Power Required)">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
              </span>
            )}
            {ch.hasPassword && (
              <span title="Password Protected">
                <Lock className="w-3 h-3 text-rose-500" />
              </span>
            )}
            {ch.maxClients > 0 && (
              <span className="text-[10.5px]">
                ({channelClients.length}/{ch.maxClients})
              </span>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                openChannelMenu(rect.left, rect.bottom);
              }}
              className="p-0.5 rounded opacity-60 md:opacity-0 md:group-hover:opacity-100 hover:bg-black/10"
              title="Channel Actions"
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {!isCollapsed && (
          <div>
            {channelClients.map((u) => renderClientRow(u, depth + 1))}
            {subChannels.map((sub) => renderChannelNode(sub, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const rootChannels = getChildren(null);
  const isServerSelected = selected.kind === "server";
  const isRootDropActive = channelDropHint?.targetId === "__root__";

  const openServerMenu = (x: number, y: number) => {
    onSelect({ kind: "server" });
    onContextMenu({ x, y, target: { kind: "server" } });
  };

  return (
    <div className="h-full overflow-y-auto p-1 select-none bg-[var(--ts-pane-bg)]">
      {/* Root Virtual Server Node (Also accepts dropping a sub-channel to move it back to top-level!) */}
      <div
        onClick={() => onSelect({ kind: "server" })}
        onContextMenu={(e) => {
          e.preventDefault();
          openServerMenu(e.clientX, e.clientY);
        }}
        onDragOver={(e) => {
          if (draggingChannelId && canManageChannels) {
            e.preventDefault();
            setChannelDropHint({ targetId: "__root__", zone: "inside" });
          }
        }}
        onDragLeave={() => {
          if (channelDropHint?.targetId === "__root__") setChannelDropHint(null);
        }}
        onDrop={(e) => {
          const droppedChId = e.dataTransfer.getData("text/tt-channel-id") || draggingChannelId;
          clearDragStates();
          if (droppedChId && canManageChannels) {
            e.preventDefault();
            const topSiblings = getChildren(null).filter((c) => c.id !== droppedChId);
            onMoveChannel(droppedChId, null, topSiblings.length);
          }
        }}
        {...bindTouchLongPress(openServerMenu)}
        className={`group flex items-center justify-between px-2 py-1 cursor-pointer border mb-0.5 ${
          isRootDropActive
            ? "bg-emerald-500/25 border-emerald-500"
            : isServerSelected
              ? "bg-[var(--ts-row-selected)] border-[var(--ts-row-selected-border)]"
              : "border-transparent hover:bg-[var(--ts-row-hover)]"
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Server className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="font-bold text-[12.5px] truncate">{clan.name}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0 ml-2">
          <span className="text-[11px] text-[var(--ts-text-muted)]">
            ({clients.length}/{clan.maxClients === 0 ? "∞" : clan.maxClients})
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              openServerMenu(rect.left, rect.bottom);
            }}
            className="p-0.5 rounded opacity-60 md:opacity-0 md:group-hover:opacity-100 hover:bg-black/10"
          >
            <MoreVertical className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Hierarchical Channel Tree */}
      <div>{rootChannels.map((ch) => renderChannelNode(ch, 0))}</div>
    </div>
  );
};
