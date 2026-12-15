import { Injectable, computed, inject, signal } from "@angular/core";
import { AudioEngineService } from "../services/audio-engine.service";
import { MidiInputBusService } from "../services/midi-input-bus.service";
import { setMidiInputHandler } from "../services/midi-input-chain";

const CLOCK_MIDI_HANDLER = Symbol("smuve-midi-clock");

/** MIDI beat clock resolution: 24 pulses per quarter note. */
export const MIDI_CLOCK_PPQN = 24;

/**
 * Turns a stream of MIDI clock pulses into a tempo estimate.
 *
 * Kept free of Angular and Web MIDI so it can be reasoned about (and tested)
 * on its own: `pulse()` takes a millisecond timestamp and returns the BPM once
 * enough consecutive pulses have arrived. A gap longer than `RESET_AFTER_MS`
 * means the source stopped or skipped, so the window is dropped instead of
 * reporting a tempo halfway between two unrelated runs.
 */
export class MidiClockTracker {
  /** Pulses needed before an estimate is trustworthy (~1/3 beat). */
  static readonly LOCK_PULSES = 8;
  private static readonly RESET_AFTER_MS = 250;

  private timestamps: number[] = [];
  private smoothedIntervalMs: number | null = null;
  private locked = false;

  pulse(nowMs: number): number | null {
    const previous = this.timestamps[this.timestamps.length - 1];
    if (previous !== undefined) {
      const interval = nowMs - previous;
      if (interval <= 0) return this.currentBpm();
      if (interval > MidiClockTracker.RESET_AFTER_MS) {
        this.timestamps = [nowMs];
        this.smoothedIntervalMs = null;
        this.locked = false;
        return null;
      }
      this.smoothedIntervalMs =
        this.smoothedIntervalMs === null
          ? interval
          : this.smoothedIntervalMs * 0.82 + interval * 0.18;
    }

    this.timestamps.push(nowMs);
    if (this.timestamps.length > MIDI_CLOCK_PPQN * 2) {
      this.timestamps.shift();
    }

    if (this.timestamps.length >= MidiClockTracker.LOCK_PULSES) {
      this.locked = true;
    }
    return this.locked ? this.currentBpm() : null;
  }

  reset(): void {
    this.timestamps = [];
    this.smoothedIntervalMs = null;
    this.locked = false;
  }

  isLocked(): boolean {
    return this.locked;
  }

  private currentBpm(): number | null {
    if (this.smoothedIntervalMs === null || this.smoothedIntervalMs <= 0) {
      return null;
    }
    const bpm = 60000 / (this.smoothedIntervalMs * MIDI_CLOCK_PPQN);
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) return null;
    return Math.round(bpm * 10) / 10;
  }
}

export type MidiClockStatus = "off" | "waiting" | "locked" | "unsupported";

/**
 * External MIDI clock sync (follow).
 *
 * The DJ deck could *send* MIDI clock but the studio could not follow an
 * external one, so a hardware sequencer, drum machine or another DAW could not
 * drive playback — the gap Cubasis and FL Mobile close with clock-in.
 *
 * This follows tempo and transport (start / continue / stop). It deliberately
 * does not reschedule audio on every pulse: the engine's own scheduler still
 * owns step timing, and phase is aligned by starting on the clock's START.
 */
@Injectable({ providedIn: "root" })
export class MidiClockSyncService {
  private readonly engine = inject(AudioEngineService);
  private readonly midiBus = inject(MidiInputBusService);

  readonly enabled = signal(false);
  readonly status = signal<MidiClockStatus>("off");
  readonly bpm = signal<number | null>(null);
  readonly pulseCount = signal(0);

  /** Beat phase within the current quarter note, 0-100, for UI meters. */
  readonly beatPhasePercent = computed(() => {
    if (!this.enabled() || this.status() !== "locked") return 0;
    const phase = (this.pulseCount() % MIDI_CLOCK_PPQN) / MIDI_CLOCK_PPQN;
    return Math.round(phase * 100);
  });

  /** Quarter-note count in the current 4/4 bar: 1-4. */
  readonly beatInBar = computed(() => {
    const pulsesPerBar = MIDI_CLOCK_PPQN * 4;
    return Math.floor((this.pulseCount() % pulsesPerBar) / MIDI_CLOCK_PPQN) + 1;
  });

  /** MIDI clock pulses in one bar, following the engine's current meter. */
  readonly pulsesPerBar = computed(() => {
    const engine = this.engine as {
      visualStep?: () => number;
      stepsPerBarAt?: (step: number) => number;
    };
    const step = engine.visualStep?.() ?? 0;
    const steps = Number(engine.stepsPerBarAt?.(step) ?? 16);
    const safeSteps = Number.isFinite(steps) && steps > 0 ? Math.round(steps) : 16;
    // 24 pulses per quarter note, four 16th-note steps per quarter.
    return safeSteps * 6;
  });

  readonly statusLabel = computed(() => {
    switch (this.status()) {
      case "off":
        return "OFF";
      case "waiting":
        return "WAITING FOR CLOCK";
      case "unsupported":
        return "NO MIDI INPUT";
      case "locked": {
        const bpm = this.bpm();
        return bpm === null ? "LOCKING…" : `${bpm} BPM`;
      }
    }
  });

  private tracker = new MidiClockTracker();
  private barWaiters = new Set<{
    pulse: number;
    bars: number;
    run: () => void;
    cancel: () => void;
  }>();
  private access: any = null;
  private inputs: any[] = [];
  /** True when clock pulses come from the native MIDI bus, not Web MIDI. */
  private usingBus = false;
  /** Tempo the artist had before external sync took over. */
  private tempoBeforeSync: number | null = null;

  constructor() {
    // Android controllers arrive through the hardware service's native bus.
    // HardwareService is the single owner of that platform callback, so the
    // clock follows the same messages instead of opening a second MIDI session
    // (which would overwrite the keyboard/learn listeners).
    this.midiBus.messages$.subscribe((message) => {
      if (!message.source.native || !this.enabled() || !this.usingBus) return;
      this.handleMessage({ data: new Uint8Array(message.data) });
    });
    this.midiBus.state$.subscribe((state) => {
      if (!this.enabled() || !this.usingBus) return;
      if (!state.available || state.inputs.length === 0) {
        this.handleSourceLost();
      }
    });
  }

  async enable(): Promise<void> {
    if (this.enabled()) return;
    const request = (navigator as any)?.requestMIDIAccess;
    if (typeof request !== "function") {
      if (!this.enableNativeFallback()) return;
      return;
    }
    this.enabled.set(true);
    this.status.set("waiting");
    try {
      this.access = await request.call(navigator, { sysex: false });
      this.access.onstatechange = () => this.attachInputs();
      this.attachInputs();
    } catch {
      this.access = null;
      if (!this.enableNativeFallback()) {
        this.enabled.set(false);
        this.status.set("unsupported");
      }
    }
  }

  /** Follow the Android bridge when Web MIDI is absent or refused. */
  private enableNativeFallback(): boolean {
    const state = this.midiBus.state();
    if (!state.available || !state.native || state.inputs.length === 0) {
      this.status.set("unsupported");
      return false;
    }
    this.usingBus = true;
    this.enabled.set(true);
    this.status.set("waiting");
    return true;
  }

  /** Pulse count of the next `bars`-bar boundary in the external clock grid. */
  nextBarPulse(bars: number): number {
    const quantum = Math.max(1, Math.round(bars));
    const pulse = Math.max(0, this.pulseCount());
    return (Math.floor(pulse / this.pulsesPerBar()) + quantum) * this.pulsesPerBar();
  }

  /**
   * Run a launch when the external clock reaches the next whole-bar boundary.
   * The returned function detaches the waiter without calling `cancel`.
   */
  waitForBar(bars: number, run: () => void, cancel: () => void): () => void {
    const quantum = Math.max(1, Math.round(bars));
    const waiter = {
      pulse: this.nextBarPulse(quantum),
      bars: quantum,
      run,
      cancel,
    };
    this.barWaiters.add(waiter);
    return () => {
      this.barWaiters.delete(waiter);
    };
  }

  private resolveBarWaiters(): void {
    if (this.barWaiters.size === 0) return;
    const pulse = this.pulseCount();
    for (const waiter of Array.from(this.barWaiters)) {
      if (pulse < waiter.pulse) continue;
      this.barWaiters.delete(waiter);
      waiter.run();
    }
  }

  private cancelBarWaiters(): void {
    if (this.barWaiters.size === 0) return;
    const waiters = Array.from(this.barWaiters);
    this.barWaiters.clear();
    for (const waiter of waiters) waiter.cancel();
  }

  private rebaseBarWaiters(): void {
    for (const waiter of this.barWaiters) {
      waiter.pulse = this.nextBarPulse(waiter.bars);
    }
  }

  disable(): void {
    if (!this.enabled() && this.status() === "off") return;
    this.cancelBarWaiters();
    this.detachInputs();
    this.usingBus = false;
    this.tracker.reset();
    this.enabled.set(false);
    this.status.set("off");
    this.bpm.set(null);
    this.pulseCount.set(0);
    if (this.tempoBeforeSync !== null) {
      this.engine.tempo.set(this.tempoBeforeSync);
      this.tempoBeforeSync = null;
    }
  }

  toggle(): void {
    if (this.enabled()) this.disable();
    else void this.enable();
  }

  private attachInputs(): void {
    this.detachInputs();
    if (!this.access?.inputs) {
      this.handleSourceLost();
      return;
    }
    this.inputs = Array.from(this.access.inputs.values());
    for (const input of this.inputs) {
      setMidiInputHandler(
        input,
        CLOCK_MIDI_HANDLER,
        (event: { data: Uint8Array }) => this.handleMessage(event),
      );
    }
    if (this.inputs.length === 0) this.handleSourceLost();
  }

  /**
   * The clock source is gone (unplugged, disabled, or MIDI access dropped).
   *
   * The last measured tempo is not a live lock, and the engine must not stay
   * pinned to a tempo nobody is sending. Reset to waiting and hand the artist's
   * own tempo back; a returning clock re-locks from fresh pulses.
   */
  private handleSourceLost(): void {
    this.cancelBarWaiters();
    this.tracker.reset();
    this.pulseCount.set(0);
    this.bpm.set(null);
    if (this.tempoBeforeSync !== null) {
      this.engine.tempo.set(this.tempoBeforeSync);
      this.tempoBeforeSync = null;
    }
    this.status.set(this.enabled() ? "waiting" : "off");
  }

  private detachInputs(): void {
    for (const input of this.inputs) {
      setMidiInputHandler(input, CLOCK_MIDI_HANDLER, null);
    }
    this.inputs = [];
  }

  /** Web MIDI status byte handling for clock + transport. */
  private handleMessage(event: { data?: Uint8Array }): void {
    const data = event?.data;
    if (!data || data.length === 0) return;
    const status = data[0];

    if (status === 0xf8) {
      this.pulseCount.update((count) => count + 1);
      this.resolveBarWaiters();
      const estimate = this.tracker.pulse(this.now());
      if (estimate === null) {
        if (this.status() !== "waiting") this.status.set("waiting");
        return;
      }
      this.bpm.set(estimate);
      this.status.set("locked");
      if (this.tempoBeforeSync === null) {
        this.tempoBeforeSync = this.engine.tempo();
      }
      if (this.engine.tempo() !== estimate) {
        this.engine.tempo.set(estimate);
      }
      return;
    }

    if (status === 0xfa) {
      // START begins at the top, so the phase meter resets to beat 1.
      this.pulseCount.set(0);
      this.rebaseBarWaiters();
      this.engine.start();
      return;
    }

    if (status === 0xfb) {
      // CONTINUE keeps the phase already tracked from the clock.
      this.engine.start();
      return;
    }

    if (status === 0xfc) {
      this.cancelBarWaiters();
      this.engine.stop();
    }
  }

  private now(): number {
    return typeof performance !== "undefined" && performance.now
      ? performance.now()
      : Date.now();
  }
}
