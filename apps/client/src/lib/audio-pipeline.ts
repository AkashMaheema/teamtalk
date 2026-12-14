import type { AudioSettings } from "./identity";

interface RemotePeerOutput {
  stream: MediaStream;
  audioEl: HTMLAudioElement;
  source?: MediaStreamAudioSourceNode;
  gainNode?: GainNode;
  identityFingerprint: string;
}

/**
 * Handles:
 * 1. Low-latency 48 kHz Opus microphone capture + 85Hz rumble filter + compressor + VAD/PTT gate
 * 2. Real-time mic input level meter (0..100) + speaking state transitions with 240ms hold time
 * 3. Per-user output volume boost (0% to 200%) via WebAudio GainNode
 */
export class TeamTalkAudioEngine {
  private ctx: AudioContext | null = null;
  private rawMicStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private gateGain: GainNode | null = null;
  private processedDest: MediaStreamAudioDestinationNode | null = null;

  private rafId: number | null = null;
  private lastVoiceAboveTs = 0;
  private isTransmitting = false;
  private pttHeld = false;
  private whisperHeld = false;
  private micMuted = false;
  private soundMuted = false;

  private settings: AudioSettings;
  private userVolumes: Record<string, number> = {};
  private remoteOutputs = new Map<string, RemotePeerOutput>();

  public onLevelChange?: (levelPct: number, transmitting: boolean) => void;
  public onSpeakingChange?: (speaking: boolean) => void;

  constructor(initialSettings: AudioSettings, initialVolumes: Record<string, number>) {
    this.settings = initialSettings;
    this.userVolumes = { ...initialVolumes };
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ sampleRate: 48000, latencyHint: "interactive" });
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public async startMicrophone(): Promise<MediaStreamTrack> {
    this.stopMicrophone();
    const ctx = this.ensureContext();

    const constraints: MediaStreamConstraints = {
      audio: {
        deviceId:
          this.settings.inputDeviceId && this.settings.inputDeviceId !== "default"
            ? { ideal: this.settings.inputDeviceId }
            : undefined,
        echoCancellation: this.settings.echoCancellation,
        noiseSuppression: this.settings.noiseSuppression,
        autoGainControl: this.settings.autoGainControl,
        sampleRate: 48000,
        channelCount: 1,
      },
      video: false,
    };

    this.rawMicStream = await navigator.mediaDevices.getUserMedia(constraints);
    this.micSource = ctx.createMediaStreamSource(this.rawMicStream);

    // 85 Hz High-pass filter removes desk bumps & low fan rumble
    const highpass = ctx.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 85;

    // Gentle voice compressor keeps teammates balanced
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -22;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.15;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.55;

    this.gateGain = ctx.createGain();
    this.gateGain.gain.value = 0;

    this.processedDest = ctx.createMediaStreamDestination();

    this.micSource.connect(highpass);
    highpass.connect(compressor);
    compressor.connect(this.analyser);
    compressor.connect(this.gateGain);
    this.gateGain.connect(this.processedDest);

    this.startMeterLoop();
    return this.processedDest.stream.getAudioTracks()[0];
  }

  private startMeterLoop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    const buf = new Uint8Array(this.analyser ? this.analyser.fftSize : 512);

    const tick = () => {
      if (!this.analyser || !this.gateGain || !this.ctx) return;
      this.analyser.getByteTimeDomainData(buf);

      let sumSq = 0;
      for (let i = 0; i < buf.length; i++) {
        const norm = (buf[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / buf.length);
      const levelPct = Math.min(100, Math.round(rms * 280));

      const now = performance.now();
      let shouldOpenGate = false;

      if (!this.micMuted && !this.soundMuted) {
        if (this.whisperHeld || this.pttHeld) {
          shouldOpenGate = true;
        } else if (this.settings.transmitMode === "vad") {
          if (levelPct >= this.settings.vadThreshold) {
            this.lastVoiceAboveTs = now;
            shouldOpenGate = true;
          } else if (now - this.lastVoiceAboveTs < 260) {
            // 260ms hold-time prevents choppy syllables
            shouldOpenGate = true;
          }
        }
      }

      const targetGain = shouldOpenGate ? 1.0 : 0.0;
      this.gateGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.008);

      if (shouldOpenGate !== this.isTransmitting) {
        this.isTransmitting = shouldOpenGate;
        this.onSpeakingChange?.(shouldOpenGate);
      }

      this.onLevelChange?.(levelPct, shouldOpenGate);
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public updateSettings(next: AudioSettings): boolean {
    const needMicRestart =
      next.inputDeviceId !== this.settings.inputDeviceId ||
      next.noiseSuppression !== this.settings.noiseSuppression ||
      next.echoCancellation !== this.settings.echoCancellation ||
      next.autoGainControl !== this.settings.autoGainControl;

    const sinkChanged = next.outputDeviceId !== this.settings.outputDeviceId;
    this.settings = next;

    if (sinkChanged) {
      for (const peer of this.remoteOutputs.values()) {
        this.applySinkId(peer.audioEl);
      }
    }
    return needMicRestart;
  }

  public setMuteState(micMuted: boolean, soundMuted: boolean): void {
    this.micMuted = micMuted;
    this.soundMuted = soundMuted;
    this.refreshAllRemoteGains();
  }

  public setPttHeld(held: boolean): void {
    this.pttHeld = held;
  }

  public setWhisperHeld(held: boolean): void {
    this.whisperHeld = held;
  }

  public attachRemotePeerTrack(
    peerConnectionId: string,
    identityFingerprint: string,
    track: MediaStreamTrack
  ): void {
    this.detachRemotePeer(peerConnectionId);
    const ctx = this.ensureContext();

    const stream = new MediaStream([track]);
    // Hidden HTMLAudioElement is required in Chromium to pump WebRTC MediaStream into WebAudio
    const audioEl = new Audio();
    audioEl.srcObject = stream;
    audioEl.autoplay = true;
    audioEl.muted = true; // Muted directly so WebAudio GainNode handles 0-200% output without double playback!
    void audioEl.play().catch(() => {});

    const source = ctx.createMediaStreamSource(stream);
    const gainNode = ctx.createGain();
    const pct = this.userVolumes[identityFingerprint] ?? 100;
    gainNode.gain.value = this.soundMuted ? 0 : pct / 100;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    this.applySinkId(audioEl);

    this.remoteOutputs.set(peerConnectionId, {
      stream,
      audioEl,
      source,
      gainNode,
      identityFingerprint,
    });
  }

  public setPeerVolume(identityFingerprint: string, volumePct: number): void {
    this.userVolumes[identityFingerprint] = Math.max(0, Math.min(200, Math.round(volumePct)));
    this.refreshAllRemoteGains();
  }

  private refreshAllRemoteGains(): void {
    if (!this.ctx) return;
    for (const peer of this.remoteOutputs.values()) {
      if (peer.gainNode) {
        const pct = this.userVolumes[peer.identityFingerprint] ?? 100;
        const target = this.soundMuted ? 0 : pct / 100;
        peer.gainNode.gain.setTargetAtTime(target, this.ctx.currentTime, 0.01);
      }
    }
  }

  private applySinkId(el: HTMLAudioElement): void {
    const anyCtx = this.ctx as unknown as { setSinkId?: (id: string) => Promise<void> };
    const sinkId = this.settings.outputDeviceId === "default" ? "" : this.settings.outputDeviceId;
    if (anyCtx && typeof anyCtx.setSinkId === "function") {
      void anyCtx.setSinkId(sinkId).catch(() => {});
    } else {
      const anyEl = el as unknown as { setSinkId?: (id: string) => Promise<void> };
      if (typeof anyEl.setSinkId === "function") {
        void anyEl.setSinkId(sinkId).catch(() => {});
      }
    }
  }

  public detachRemotePeer(peerConnectionId: string): void {
    const existing = this.remoteOutputs.get(peerConnectionId);
    if (!existing) return;
    this.remoteOutputs.delete(peerConnectionId);
    existing.source?.disconnect();
    existing.gainNode?.disconnect();
    existing.audioEl.pause();
    existing.audioEl.srcObject = null;
  }

  public detachAllRemotePeers(): void {
    for (const id of Array.from(this.remoteOutputs.keys())) {
      this.detachRemotePeer(id);
    }
  }

  public stopMicrophone(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.micSource?.disconnect();
    this.micSource = null;
    if (this.rawMicStream) {
      for (const t of this.rawMicStream.getTracks()) t.stop();
      this.rawMicStream = null;
    }
    if (this.isTransmitting) {
      this.isTransmitting = false;
      this.onSpeakingChange?.(false);
    }
  }

  public destroy(): void {
    this.stopMicrophone();
    this.detachAllRemotePeers();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
