import * as mediasoupClient from "mediasoup-client";
import type { types as msClientTypes } from "mediasoup-client";
import type {
  ClientToServerMessage,
  ConnectionBenchmarkStats,
  ServerToClientMessage,
} from "@team-talk/shared";

export interface VoiceAdapterCallbacks {
  sendSignal: (msg: ClientToServerMessage) => void;
  onRemoteTrack: (peerConnectionId: string, track: MediaStreamTrack) => void;
  onRemoteTrackClosed: (peerConnectionId: string) => void;
}

export interface VoiceTransportAdapter {
  start(localAudioTrack: MediaStreamTrack): Promise<void>;
  replaceAudioTrack(newTrack: MediaStreamTrack): Promise<void>;
  handleServerMessage(msg: ServerToClientMessage): void;
  collectStats(): Promise<Partial<ConnectionBenchmarkStats>>;
  close(): void;
}

interface PendingRpc {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

// Helper to parse standard WebRTC getStats() across any RTCPeerConnection(s)
async function extractStatsFromReports(
  reports: RTCStatsReport[],
  prevState: { ts: number; bytesSent: number; bytesRecv: number }
): Promise<{
  stats: Partial<ConnectionBenchmarkStats>;
  nextState: { ts: number; bytesSent: number; bytesRecv: number };
}> {
  let rttSec = 0;
  let hasRtt = false;
  let jitterSec = 0;
  let packetsReceived = 0;
  let packetsLost = 0;
  let bytesSent = 0;
  let bytesRecv = 0;
  let candidateType = "udp";
  let codec = "Opus 48kHz";

  const localCandidates = new Map<string, string>();

  for (const report of reports) {
    report.forEach((entry: Record<string, unknown>) => {
      if (entry.type === "local-candidate" && typeof entry.id === "string") {
        localCandidates.set(entry.id, `${String(entry.candidateType ?? "host")}/${String(entry.protocol ?? "udp")}`);
      }
    });

    report.forEach((entry: Record<string, unknown>) => {
      if (entry.type === "candidate-pair" && entry.state === "succeeded") {
        if (typeof entry.currentRoundTripTime === "number") {
          rttSec = entry.currentRoundTripTime;
          hasRtt = true;
        }
        if (typeof entry.localCandidateId === "string" && localCandidates.has(entry.localCandidateId)) {
          candidateType = localCandidates.get(entry.localCandidateId)!;
        }
      } else if (entry.type === "inbound-rtp" && entry.kind === "audio") {
        if (typeof entry.jitter === "number") jitterSec = Math.max(jitterSec, entry.jitter);
        if (typeof entry.packetsReceived === "number") packetsReceived += entry.packetsReceived;
        if (typeof entry.packetsLost === "number" && entry.packetsLost > 0) packetsLost += entry.packetsLost;
        if (typeof entry.bytesReceived === "number") bytesRecv += entry.bytesReceived;
      } else if (entry.type === "outbound-rtp" && entry.kind === "audio") {
        if (typeof entry.bytesSent === "number") bytesSent += entry.bytesSent;
      } else if (entry.type === "codec" && typeof entry.mimeType === "string" && entry.mimeType.toLowerCase().includes("opus")) {
        codec = `${entry.mimeType} (${entry.clockRate ?? 48000}Hz)`;
      }
    });
  }

  const now = performance.now();
  const dtSec = Math.max(0.2, (now - prevState.ts) / 1000);
  const outKbps = prevState.ts > 0 && bytesSent >= prevState.bytesSent ? (((bytesSent - prevState.bytesSent) * 8) / 1000) / dtSec : 0;
  const inKbps = prevState.ts > 0 && bytesRecv >= prevState.bytesRecv ? (((bytesRecv - prevState.bytesRecv) * 8) / 1000) / dtSec : 0;

  const totalPkts = packetsReceived + packetsLost;
  const lossPct = totalPkts > 0 ? (packetsLost / totalPkts) * 100 : 0;

  return {
    stats: {
      webrtcRttMs: hasRtt ? Math.round(rttSec * 1000) : 0,
      jitterMs: Number((jitterSec * 1000).toFixed(1)),
      packetLossPct: Number(lossPct.toFixed(2)),
      outboundKbps: Number(outKbps.toFixed(1)),
      inboundKbps: Number(inKbps.toFixed(1)),
      codec,
      candidateType,
    },
    nextState: {
      ts: now,
      bytesSent,
      bytesRecv,
    },
  };
}

// ============================================================================
// Target A: Self-Hosted VM Mediasoup Adapter (Azure / AWS / Linux VPS)
// ============================================================================
export class MediasoupVoiceAdapter implements VoiceTransportAdapter {
  private device: msClientTypes.Device | null = null;
  private sendTransport: msClientTypes.Transport | null = null;
  private recvTransport: msClientTypes.Transport | null = null;
  private producer: msClientTypes.Producer | null = null;
  private consumers = new Map<string, { peerId: string; consumer: msClientTypes.Consumer }>();
  private pendingRpcs = new Map<string, PendingRpc>();
  private closed = false;
  private prevByteStats = { ts: 0, bytesSent: 0, bytesRecv: 0 };

  constructor(private readonly cb: VoiceAdapterCallbacks) {}

  private rpc<T>(build: (requestId: string) => ClientToServerMessage): Promise<T> {
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error("Mediasoup signaling timeout"));
      }, 10000);

      this.pendingRpcs.set(requestId, {
        resolve: (data) => {
          clearTimeout(timer);
          resolve(data as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.cb.sendSignal(build(requestId));
    });
  }

  public async start(localAudioTrack: MediaStreamTrack): Promise<void> {
    const routerRtpCapabilities = await this.rpc<msClientTypes.RtpCapabilities>((requestId) => ({
      type: "MS_GET_ROUTER_CAPABILITIES",
      requestId,
    }));

    if (this.closed) return;
    this.device = new mediasoupClient.Device();
    await this.device.load({ routerRtpCapabilities });

    // 1. Send Transport
    const sendParams = await this.rpc<msClientTypes.TransportOptions>((requestId) => ({
      type: "MS_CREATE_WEBRTC_TRANSPORT",
      requestId,
      direction: "send",
    }));

    this.sendTransport = this.device.createSendTransport(sendParams);
    this.sendTransport.on("connect", ({ dtlsParameters }, callback, errback) => {
      this.rpc((requestId) => ({
        type: "MS_CONNECT_WEBRTC_TRANSPORT",
        requestId,
        transportId: sendParams.id,
        dtlsParameters,
      }))
        .then(() => callback())
        .catch((err) => errback(err instanceof Error ? err : new Error(String(err))));
    });

    this.sendTransport.on("produce", ({ kind, rtpParameters }, callback, errback) => {
      this.rpc<{ producerId: string }>((requestId) => ({
        type: "MS_PRODUCE",
        requestId,
        transportId: sendParams.id,
        kind: kind as "audio",
        rtpParameters,
      }))
        .then(({ producerId }) => callback({ id: producerId }))
        .catch((err) => errback(err instanceof Error ? err : new Error(String(err))));
    });

    // 2. Recv Transport
    const recvParams = await this.rpc<msClientTypes.TransportOptions>((requestId) => ({
      type: "MS_CREATE_WEBRTC_TRANSPORT",
      requestId,
      direction: "recv",
    }));

    this.recvTransport = this.device.createRecvTransport(recvParams);
    this.recvTransport.on("connect", ({ dtlsParameters }, callback, errback) => {
      this.rpc((requestId) => ({
        type: "MS_CONNECT_WEBRTC_TRANSPORT",
        requestId,
        transportId: recvParams.id,
        dtlsParameters,
      }))
        .then(() => callback())
        .catch((err) => errback(err instanceof Error ? err : new Error(String(err))));
    });

    // 3. Produce gated Opus voice stream
    this.producer = await this.sendTransport.produce({
      track: localAudioTrack,
      codecOptions: {
        opusStereo: false,
        opusFec: true,
        opusDtx: true,
        opusMaxPlaybackRate: 48000,
      },
    });

    // 4. Tell server we are ready to consume speakers in our channel
    this.cb.sendSignal({ type: "MS_CONSUME_READY" });
  }

  public async replaceAudioTrack(newTrack: MediaStreamTrack): Promise<void> {
    if (this.producer && !this.producer.closed) {
      await this.producer.replaceTrack({ track: newTrack });
    }
  }

  public handleServerMessage(msg: ServerToClientMessage): void {
    if (msg.type === "MS_RESPONSE") {
      const pending = this.pendingRpcs.get(msg.requestId);
      if (!pending) return;
      this.pendingRpcs.delete(msg.requestId);
      if (msg.ok) {
        pending.resolve(msg.data);
      } else {
        pending.reject(new Error(msg.error || "Mediasoup request failed"));
      }
      return;
    }

    if (msg.type === "MS_NEW_CONSUMER") {
      if (!this.recvTransport || this.closed) return;
      void this.recvTransport
        .consume({
          id: msg.consumerId,
          producerId: msg.producerId,
          kind: "audio",
          rtpParameters: msg.rtpParameters as msClientTypes.RtpParameters,
        })
        .then((consumer) => {
          this.consumers.set(msg.consumerId, { peerId: msg.peerConnectionId, consumer });
          this.cb.onRemoteTrack(msg.peerConnectionId, consumer.track);
        })
        .catch((err) => console.warn("[TT Voice] Failed to consume track:", err));
      return;
    }

    if (msg.type === "MS_CONSUMER_CLOSED") {
      const found = this.consumers.get(msg.consumerId);
      if (found) {
        this.consumers.delete(msg.consumerId);
        found.consumer.close();
      }
      this.cb.onRemoteTrackClosed(msg.peerConnectionId);
    }
  }

  public async collectStats(): Promise<Partial<ConnectionBenchmarkStats>> {
    const reports: RTCStatsReport[] = [];
    if (this.sendTransport && !this.sendTransport.closed) {
      try {
        reports.push(await this.sendTransport.getStats());
      } catch {
        // ignore
      }
    }
    if (this.recvTransport && !this.recvTransport.closed) {
      try {
        reports.push(await this.recvTransport.getStats());
      } catch {
        // ignore
      }
    }
    const { stats, nextState } = await extractStatsFromReports(reports, this.prevByteStats);
    this.prevByteStats = nextState;
    return {
      ...stats,
      activePeers: this.consumers.size,
    };
  }

  public close(): void {
    this.closed = true;
    for (const { consumer } of this.consumers.values()) consumer.close();
    this.consumers.clear();
    this.producer?.close();
    this.sendTransport?.close();
    this.recvTransport?.close();
    for (const p of this.pendingRpcs.values()) {
      p.reject(new Error("Adapter closed"));
    }
    this.pendingRpcs.clear();
  }
}

// ============================================================================
// Target B: Cloudflare 100% Serverless Realtime SFU Adapter (310+ Edge Cities)
// ============================================================================
export class CloudflareRealtimeVoiceAdapter implements VoiceTransportAdapter {
  private pc: RTCPeerConnection | null = null;
  private sender: RTCRtpSender | null = null;
  private sessionId: string | null = null;
  private pendingRpcs = new Map<string, PendingRpc>();
  private subscribedPeers = new Map<string, { sessionId: string; trackName: string; mid?: string }>();
  private midToPeerId = new Map<string, string>();
  private pendingTrackQueue: string[] = [];
  private activePeerTracks = new Map<string, MediaStreamTrack>();
  private negotiationQueue: Promise<void> = Promise.resolve();
  private closed = false;
  private prevByteStats = { ts: 0, bytesSent: 0, bytesRecv: 0 };

  constructor(
    private readonly cb: VoiceAdapterCallbacks,
    private readonly iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>
  ) {}

  private rpc<T>(build: (requestId: string) => ClientToServerMessage): Promise<T> {
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error("Cloudflare Realtime signaling timeout"));
      }, 12000);

      this.pendingRpcs.set(requestId, {
        resolve: (data) => {
          clearTimeout(timer);
          resolve(data as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.cb.sendSignal(build(requestId));
    });
  }

  public async start(localAudioTrack: MediaStreamTrack): Promise<void> {
    const sessionResp = await this.rpc<{ sessionId: string }>((requestId) => ({
      type: "CF_CREATE_SESSION",
      requestId,
    }));
    if (this.closed) return;
    this.sessionId = sessionResp.sessionId;

    this.pc = new RTCPeerConnection({
      iceServers: this.iceServers?.length
        ? this.iceServers
        : [{ urls: "stun:stun.cloudflare.com:3478" }],
      bundlePolicy: "max-bundle",
    });

    this.pc.ontrack = (event) => {
      const mid = event.transceiver?.mid ?? undefined;
      const peerId = (mid && this.midToPeerId.get(mid)) || this.pendingTrackQueue.shift();
      if (peerId) {
        this.activePeerTracks.set(peerId, event.track);
        this.cb.onRemoteTrack(peerId, event.track);
      }
    };

    const transceiver = this.pc.addTransceiver(localAudioTrack, {
      direction: "sendonly",
    });
    this.sender = transceiver.sender;

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    const pubResp = await this.rpc<{
      sessionDescription: RTCSessionDescriptionInit;
    }>((requestId) => ({
      type: "CF_PUBLISH_AUDIO",
      requestId,
      sessionId: this.sessionId!,
      sdpOffer: offer.sdp!,
      trackName: "tt-voice",
    }));

    if (this.closed || !this.pc) return;
    await this.pc.setRemoteDescription(pubResp.sessionDescription);
  }

  public async replaceAudioTrack(newTrack: MediaStreamTrack): Promise<void> {
    if (this.sender) {
      await this.sender.replaceTrack(newTrack);
    }
  }

  public handleServerMessage(msg: ServerToClientMessage): void {
    if (msg.type === "CF_RESPONSE") {
      const pending = this.pendingRpcs.get(msg.requestId);
      if (!pending) return;
      this.pendingRpcs.delete(msg.requestId);
      if (msg.ok) {
        pending.resolve(msg.data);
      } else {
        pending.reject(new Error(msg.error || "Cloudflare Realtime error"));
      }
      return;
    }

    if (msg.type === "CF_ACTIVE_AUDIO_PEERS") {
      this.negotiationQueue = this.negotiationQueue
        .catch(() => {})
        .then(() => this.reconcilePeers(msg.peers));
    }
  }

  private async reconcilePeers(
    desiredPeers: Array<{ connectionId: string; sessionId: string; trackName: string }>
  ): Promise<void> {
    if (this.closed || !this.pc || !this.sessionId) return;

    const desiredIds = new Set(desiredPeers.map((p) => p.connectionId));

    // Detach local playback immediately for peers no longer in our channel/whisper
    for (const existingPeerId of Array.from(this.activePeerTracks.keys())) {
      if (!desiredIds.has(existingPeerId)) {
        this.activePeerTracks.delete(existingPeerId);
        this.cb.onRemoteTrackClosed(existingPeerId);
      }
    }

    // Re-attach already-subscribed peers if they returned to our channel!
    for (const p of desiredPeers) {
      const sub = this.subscribedPeers.get(p.connectionId);
      if (sub && sub.sessionId === p.sessionId && !this.activePeerTracks.has(p.connectionId) && sub.mid) {
        const tr = this.pc.getTransceivers().find((t) => t.mid === sub.mid);
        if (tr?.receiver?.track && tr.receiver.track.readyState === "live") {
          this.activePeerTracks.set(p.connectionId, tr.receiver.track);
          this.cb.onRemoteTrack(p.connectionId, tr.receiver.track);
        }
      }
    }

    // Subscribe to brand-new peers not yet pulled into our Cloudflare session
    const toSubscribe = desiredPeers.filter((p) => {
      const prev = this.subscribedPeers.get(p.connectionId);
      return !prev || prev.sessionId !== p.sessionId || prev.trackName !== p.trackName;
    });

    if (toSubscribe.length === 0) return;

    for (const p of toSubscribe) {
      this.pendingTrackQueue.push(p.connectionId);
    }

    const subResp = await this.rpc<{
      sessionDescription?: RTCSessionDescriptionInit;
      tracks?: Array<{ mid?: string; trackName: string; sessionId?: string; ownerConnectionId?: string }>;
    }>((requestId) => ({
      type: "CF_SUBSCRIBE_TRACKS",
      requestId,
      sessionId: this.sessionId!,
      remoteTracks: toSubscribe.map((p) => ({
        sessionId: p.sessionId,
        trackName: p.trackName,
        ownerConnectionId: p.connectionId,
      })),
    }));

    if (this.closed || !this.pc) return;

    if (subResp.tracks) {
      subResp.tracks.forEach((t, idx) => {
        const ownerId = t.ownerConnectionId || toSubscribe[idx]?.connectionId;
        if (ownerId) {
          this.subscribedPeers.set(ownerId, {
            sessionId: t.sessionId || toSubscribe[idx]?.sessionId || "",
            trackName: t.trackName,
            mid: t.mid,
          });
          if (t.mid) {
            this.midToPeerId.set(t.mid, ownerId);
          }
        }
      });
    }

    if (subResp.sessionDescription) {
      await this.pc.setRemoteDescription(subResp.sessionDescription);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);

      await this.rpc((requestId) => ({
        type: "CF_RENEGOTIATE",
        requestId,
        sessionId: this.sessionId!,
        sdpAnswer: answer.sdp!,
      }));
    }
  }

  public async collectStats(): Promise<Partial<ConnectionBenchmarkStats>> {
    const reports: RTCStatsReport[] = [];
    if (this.pc) {
      try {
        reports.push(await this.pc.getStats());
      } catch {
        // ignore
      }
    }
    const { stats, nextState } = await extractStatsFromReports(reports, this.prevByteStats);
    this.prevByteStats = nextState;
    return {
      ...stats,
      activePeers: this.activePeerTracks.size,
    };
  }

  public close(): void {
    this.closed = true;
    this.pc?.close();
    this.pc = null;
    this.subscribedPeers.clear();
    this.activePeerTracks.clear();
    for (const p of this.pendingRpcs.values()) {
      p.reject(new Error("Adapter closed"));
    }
    this.pendingRpcs.clear();
  }
}
