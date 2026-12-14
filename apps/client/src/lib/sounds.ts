import type { SoundPackMode } from "./identity";

export type SoundCue =
  | "connected"
  | "disconnected"
  | "channel_switched"
  | "user_joined"
  | "user_left"
  | "mic_muted"
  | "mic_unmuted"
  | "sound_muted"
  | "sound_unmuted"
  | "poked"
  | "ptt_on"
  | "ptt_off";

const VOICE_PHRASES: Partial<Record<SoundCue, string>> = {
  connected: "Connected",
  disconnected: "Disconnected",
  channel_switched: "Channel switched",
  user_joined: "User joined your channel",
  user_left: "User left your channel",
  mic_muted: "Microphone muted",
  mic_unmuted: "Microphone activated",
  sound_muted: "Sound muted",
  sound_unmuted: "Sound resumed",
  poked: "Hey, wake up! You were poked.",
};

class SoundPackPlayer {
  private ctx: AudioContext | null = null;

  private getCtx(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctor) this.ctx = new Ctor();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playToneSequence(notes: Array<{ freq: number; dur: number; delay: number; gain?: number; type?: OscillatorType }>): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = n.type ?? "sine";
      osc.frequency.setValueAtTime(n.freq, now + n.delay);
      g.gain.setValueAtTime(0.0001, now + n.delay);
      g.gain.exponentialRampToValueAtTime(n.gain ?? 0.08, now + n.delay + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, now + n.delay + n.dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + n.delay);
      osc.stop(now + n.delay + n.dur + 0.02);
    }
  }

  public play(cue: SoundCue, mode: SoundPackMode): void {
    if (mode === "off") return;

    switch (cue) {
      case "connected":
        this.playToneSequence([
          { freq: 523.25, dur: 0.09, delay: 0 },
          { freq: 659.25, dur: 0.14, delay: 0.09 },
        ]);
        break;
      case "disconnected":
        this.playToneSequence([
          { freq: 587.33, dur: 0.09, delay: 0 },
          { freq: 392.0, dur: 0.16, delay: 0.09 },
        ]);
        break;
      case "channel_switched":
        this.playToneSequence([{ freq: 740, dur: 0.06, delay: 0, gain: 0.05 }]);
        break;
      case "user_joined":
        this.playToneSequence([
          { freq: 587.33, dur: 0.06, delay: 0, gain: 0.05 },
          { freq: 783.99, dur: 0.08, delay: 0.06, gain: 0.05 },
        ]);
        break;
      case "user_left":
        this.playToneSequence([
          { freq: 659.25, dur: 0.06, delay: 0, gain: 0.05 },
          { freq: 493.88, dur: 0.08, delay: 0.06, gain: 0.05 },
        ]);
        break;
      case "mic_muted":
      case "sound_muted":
        this.playToneSequence([{ freq: 330, dur: 0.08, delay: 0, gain: 0.06 }]);
        break;
      case "mic_unmuted":
      case "sound_unmuted":
        this.playToneSequence([{ freq: 660, dur: 0.07, delay: 0, gain: 0.06 }]);
        break;
      case "ptt_on":
        this.playToneSequence([{ freq: 880, dur: 0.035, delay: 0, gain: 0.03 }]);
        break;
      case "ptt_off":
        this.playToneSequence([{ freq: 540, dur: 0.035, delay: 0, gain: 0.025 }]);
        break;
      case "poked":
        this.playToneSequence([
          { freq: 880, dur: 0.09, delay: 0, gain: 0.12, type: "triangle" },
          { freq: 1174.66, dur: 0.11, delay: 0.1, gain: 0.12, type: "triangle" },
          { freq: 880, dur: 0.12, delay: 0.22, gain: 0.12, type: "triangle" },
        ]);
        break;
    }

    if (mode === "voice_and_tones" && VOICE_PHRASES[cue] && typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(VOICE_PHRASES[cue]!);
        utter.rate = 1.15;
        utter.pitch = 1.0;
        utter.volume = 0.65;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore TTS unsupported environments
      }
    }
  }
}

export const soundPack = new SoundPackPlayer();
