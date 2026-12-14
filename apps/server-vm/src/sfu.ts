import * as mediasoup from "mediasoup";
import type { types as msTypes } from "mediasoup";

export interface PeerVoiceSession {
  connectionId: string;
  clanSlug: string;
  sendTransport?: msTypes.WebRtcTransport;
  recvTransport?: msTypes.WebRtcTransport;
  producer?: msTypes.Producer;
  consumeReady: boolean;
  // speakerConnectionId -> Consumer
  consumers: Map<string, msTypes.Consumer>;
}

export interface NewConsumerNotification {
  listenerConnectionId: string;
  speakerConnectionId: string;
  consumerId: string;
  producerId: string;
  rtpParameters: msTypes.RtpParameters;
}

export interface ClosedConsumerNotification {
  listenerConnectionId: string;
  speakerConnectionId: string;
  consumerId: string;
}

export class MediasoupVoiceManager {
  private worker!: msTypes.Worker;
  private webRtcServer?: msTypes.WebRtcServer;
  private routers = new Map<string, msTypes.Router>();
  private peers = new Map<string, PeerVoiceSession>();
  private syncLocks = new Map<string, Promise<void>>();

  private readonly rtcMinPort: number;
  private readonly rtcMaxPort: number;
  private readonly rtcSinglePort: number | undefined;
  private readonly announcedIp: string | undefined;

  constructor(opts: { rtcMinPort: number; rtcMaxPort: number; rtcSinglePort?: number; announcedIp?: string }) {
    this.rtcMinPort = opts.rtcMinPort;
    this.rtcMaxPort = opts.rtcMaxPort;
    this.rtcSinglePort = opts.rtcSinglePort && opts.rtcSinglePort > 0 ? opts.rtcSinglePort : undefined;
    this.announcedIp = opts.announcedIp?.trim() || undefined;
  }

  public async init(): Promise<void> {
    this.worker = await mediasoup.createWorker({
      rtcMinPort: this.rtcMinPort,
      rtcMaxPort: this.rtcMaxPort,
      logLevel: "warn",
    });

    this.worker.on("died", () => {
      console.error("[Team Talk SFU] CRITICAL: mediasoup worker died, exiting in 2s...");
      setTimeout(() => process.exit(1), 2000);
    });

    if (this.rtcSinglePort) {
      const listenInfos: msTypes.TransportListenInfo[] = this.announcedIp
        ? [
            { protocol: "udp", ip: "0.0.0.0", announcedAddress: this.announcedIp, port: this.rtcSinglePort },
            { protocol: "tcp", ip: "0.0.0.0", announcedAddress: this.announcedIp, port: this.rtcSinglePort },
          ]
        : [
            { protocol: "udp", ip: "127.0.0.1", port: this.rtcSinglePort },
            { protocol: "tcp", ip: "127.0.0.1", port: this.rtcSinglePort },
          ];
      this.webRtcServer = await this.worker.createWebRtcServer({ listenInfos });
    }
  }

  public async getOrCreateRouter(clanSlug: string): Promise<msTypes.Router> {
    const existing = this.routers.get(clanSlug);
    if (existing && !existing.closed) return existing;

    const router = await this.worker.createRouter({
      mediaCodecs: [
        {
          kind: "audio",
          mimeType: "audio/opus",
          clockRate: 48000,
          channels: 2,
          parameters: {
            minptime: 10,
            useinbandfec: 1,
            usedtx: 1,
          },
        },
      ],
    });

    this.routers.set(clanSlug, router);
    return router;
  }

  public ensurePeer(connectionId: string, clanSlug: string): PeerVoiceSession {
    let session = this.peers.get(connectionId);
    if (!session) {
      session = {
        connectionId,
        clanSlug,
        consumeReady: false,
        consumers: new Map(),
      };
      this.peers.set(connectionId, session);
    }
    return session;
  }

  public async createWebRtcTransport(
    connectionId: string,
    clanSlug: string,
    direction: "send" | "recv"
  ): Promise<{
    id: string;
    iceParameters: msTypes.IceParameters;
    iceCandidates: msTypes.IceCandidate[];
    dtlsParameters: msTypes.DtlsParameters;
  }> {
    const router = await this.getOrCreateRouter(clanSlug);
    const peer = this.ensurePeer(connectionId, clanSlug);

    const transport = this.webRtcServer
      ? await router.createWebRtcTransport({
          webRtcServer: this.webRtcServer,
          enableUdp: true,
          enableTcp: true,
          preferUdp: true,
          initialAvailableOutgoingBitrate: 256000,
        })
      : await router.createWebRtcTransport({
          listenInfos: this.announcedIp
            ? [
                { protocol: "udp", ip: "0.0.0.0", announcedAddress: this.announcedIp },
                { protocol: "tcp", ip: "0.0.0.0", announcedAddress: this.announcedIp },
              ]
            : [
                { protocol: "udp", ip: "127.0.0.1" },
                { protocol: "tcp", ip: "127.0.0.1" },
              ],
          enableUdp: true,
          enableTcp: true,
          preferUdp: true,
          initialAvailableOutgoingBitrate: 256000,
        });

    if (direction === "send") {
      peer.sendTransport?.close();
      peer.sendTransport = transport;
    } else {
      peer.recvTransport?.close();
      peer.recvTransport = transport;
    }

    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
    };
  }

  public async connectTransport(
    connectionId: string,
    transportId: string,
    dtlsParameters: msTypes.DtlsParameters
  ): Promise<void> {
    const peer = this.peers.get(connectionId);
    if (!peer) throw new Error("Voice session not found");

    const transport =
      peer.sendTransport?.id === transportId
        ? peer.sendTransport
        : peer.recvTransport?.id === transportId
          ? peer.recvTransport
          : undefined;
    if (!transport) throw new Error("WebRTC transport not found");

    await transport.connect({ dtlsParameters });
  }

  public async produceAudio(
    connectionId: string,
    transportId: string,
    rtpParameters: msTypes.RtpParameters
  ): Promise<string> {
    const peer = this.peers.get(connectionId);
    if (!peer || !peer.sendTransport || peer.sendTransport.id !== transportId) {
      throw new Error("Send transport not ready");
    }

    peer.producer?.close();
    const producer = await peer.sendTransport.produce({
      kind: "audio",
      rtpParameters,
    });
    peer.producer = producer;
    return producer.id;
  }

  public markConsumeReady(connectionId: string): void {
    const peer = this.peers.get(connectionId);
    if (peer) {
      peer.consumeReady = true;
    }
  }

  public removePeer(connectionId: string): ClosedConsumerNotification[] {
    const peer = this.peers.get(connectionId);
    const closedNotifications: ClosedConsumerNotification[] = [];
    if (!peer) return closedNotifications;

    this.peers.delete(connectionId);

    // Close any consumers on other listeners that were listening to this speaker
    for (const other of this.peers.values()) {
      if (other.clanSlug !== peer.clanSlug) continue;
      const existing = other.consumers.get(connectionId);
      if (existing) {
        other.consumers.delete(connectionId);
        if (!existing.closed) existing.close();
        closedNotifications.push({
          listenerConnectionId: other.connectionId,
          speakerConnectionId: connectionId,
          consumerId: existing.id,
        });
      }
    }

    peer.producer?.close();
    peer.sendTransport?.close();
    peer.recvTransport?.close();
    peer.consumers.clear();
    return closedNotifications;
  }

  public deleteClanRouter(clanSlug: string): void {
    const router = this.routers.get(clanSlug);
    if (router && !router.closed) {
      router.close();
    }
    this.routers.delete(clanSlug);
  }

  /**
   * Reconciles audio forwarding across an entire Clan Virtual Server in-memory.
   * Instantaneously switches channels and whisper routes without reconnecting WebRTC!
   */
  public async syncClanAudio(
    clanSlug: string,
    shouldListenerHearSpeaker: (listenerId: string, speakerId: string) => boolean,
    onNewConsumer: (ev: NewConsumerNotification) => void,
    onClosedConsumer: (ev: ClosedConsumerNotification) => void
  ): Promise<void> {
    const prev = this.syncLocks.get(clanSlug) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.runSyncClanAudio(clanSlug, shouldListenerHearSpeaker, onNewConsumer, onClosedConsumer));
    this.syncLocks.set(clanSlug, next);
    await next;
  }

  private async runSyncClanAudio(
    clanSlug: string,
    shouldListenerHearSpeaker: (listenerId: string, speakerId: string) => boolean,
    onNewConsumer: (ev: NewConsumerNotification) => void,
    onClosedConsumer: (ev: ClosedConsumerNotification) => void
  ): Promise<void> {
    const router = this.routers.get(clanSlug);
    if (!router || router.closed) return;

    const clanPeers = Array.from(this.peers.values()).filter((p) => p.clanSlug === clanSlug);

    for (const listener of clanPeers) {
      if (!listener.consumeReady || !listener.recvTransport || listener.recvTransport.closed) {
        continue;
      }

      // 1. Remove consumers that should no longer be audible
      for (const [speakerId, consumer] of Array.from(listener.consumers.entries())) {
        const speaker = this.peers.get(speakerId);
        const stillValid =
          speaker &&
          speaker.producer &&
          !speaker.producer.closed &&
          consumer.producerId === speaker.producer.id &&
          shouldListenerHearSpeaker(listener.connectionId, speakerId);

        if (!stillValid) {
          listener.consumers.delete(speakerId);
          if (!consumer.closed) consumer.close();
          onClosedConsumer({
            listenerConnectionId: listener.connectionId,
            speakerConnectionId: speakerId,
            consumerId: consumer.id,
          });
        }
      }

      // 2. Create consumers for newly audible speakers
      for (const speaker of clanPeers) {
        if (speaker.connectionId === listener.connectionId) continue;
        if (!speaker.producer || speaker.producer.closed) continue;
        if (listener.consumers.has(speaker.connectionId)) continue;
        if (!shouldListenerHearSpeaker(listener.connectionId, speaker.connectionId)) continue;

        if (!router.canConsume({ producerId: speaker.producer.id, rtpCapabilities: router.rtpCapabilities })) {
          continue;
        }

        try {
          const consumer = await listener.recvTransport.consume({
            producerId: speaker.producer.id,
            rtpCapabilities: router.rtpCapabilities,
            paused: false,
          });

          listener.consumers.set(speaker.connectionId, consumer);
          onNewConsumer({
            listenerConnectionId: listener.connectionId,
            speakerConnectionId: speaker.connectionId,
            consumerId: consumer.id,
            producerId: speaker.producer.id,
            rtpParameters: consumer.rtpParameters,
          });
        } catch (err) {
          console.warn("[Team Talk SFU] Failed to create consumer:", err);
        }
      }
    }
  }
}
