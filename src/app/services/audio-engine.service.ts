import { LoggingService } from './logging.service';
import { Injectable, signal, inject, Injector, computed, effect } from '@angular/core';
import { StudioRecordingEngineService } from '../studio/studio-recording-engine.service';
import { StemSeparationService, Stems } from './stem-separation.service';
import { DynamicEffectsRack } from '../studio/effects/dynamic-effects-rack';
import { SampleStreamer } from './sample-streamer.service';
import {
  CLICK_DIVISIONS_PER_BEAT,
  TRANSPORT_PREFS_KEY,
  parseTransportPrefs,
  serializeTransportPrefs,
  type ClickOutput,
  type ClickSound,
  type ClickSubdivision,
  type CountInBars,
} from './transport-prefs';
import {
  LoudnessMeter,
  phaseCorrelation,
  truePeakDb,
} from './loudness-meter';
import type { ClipFadeCurve } from '../types/studio.types';
import {
  fadeValueAtPhase,
  normalizeFadeCurve,
  scheduleFadeSegment,
} from '../studio/clip-fade.util';
import {
  TICKS_PER_STEP,
  stepTiming,
  type StepTiming,
} from '../studio/timing/ppq';
import { saveString, deleteSaved } from './guarded-storage';
import { AutomationLaneGuardService } from './automation-lane-guard.service';
import { AuxAudioContextService } from './aux-audio-context.service';
import {
  AUX_BUS_EFFECTS,
  AUX_BUS_EFFECTS_STORAGE_KEY,
  AUX_BUS_COUNT_STORAGE_KEY,
  AUX_BUS_IDS,
  DEFAULT_AUX_BUS_COUNT,
  DEFAULT_AUX_BUS_EFFECTS,
  auxBusIdsForCount,
  isAuxBusEffect,
  isAuxBusId,
  normalizeAuxBusCount,
  normalizeAuxBusEffects,
  type AuxBusEffect,
  type AuxBusId,
} from '../utils/aux-bus-effects.util';

function readStoredAuxBusCount(): number {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_AUX_BUS_COUNT;
    const raw = localStorage.getItem(AUX_BUS_COUNT_STORAGE_KEY);
    return raw === null
      ? DEFAULT_AUX_BUS_COUNT
      : normalizeAuxBusCount(JSON.parse(raw));
  } catch {
    return DEFAULT_AUX_BUS_COUNT;
  }
}

function readStoredAuxBusEffects(): Record<AuxBusId, AuxBusEffect> {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_AUX_BUS_EFFECTS };
    }
    const raw = localStorage.getItem(AUX_BUS_EFFECTS_STORAGE_KEY);
    return raw
      ? normalizeAuxBusEffects(JSON.parse(raw))
      : { ...DEFAULT_AUX_BUS_EFFECTS };
  } catch {
    return { ...DEFAULT_AUX_BUS_EFFECTS };
  }
}

export type DeckId = 'A' | 'B';

export type CrossfaderCurve = 'linear' | 'power' | 'exp' | 'cut';

/** Centre attenuation selected for the mixer's pan law. */
export type PanLawDb = 0 | -3 | -4.5;

/**
 * Gain compensation that turns StereoPannerNode's equal-power centre response
 * into the selected pan law. The correction fades to unity at hard left/right,
 * where every law converges because only one channel is audible.
 */
export function panLawGain(pan: number, law: PanLawDb): number {
  const position = Math.max(
    0,
    Math.min(1, Number.isFinite(pan) ? Math.abs(pan) : 0)
  );
  const centreDb = law === 0 ? 3.0103 : law === -4.5 ? -1.5 : 0;
  return Math.pow(10, (centreDb * (1 - position)) / 20);
}

/** Clamp a stored stereo width to its -1..1 range. */
export function clampStereoWidth(width: number): number {
  return Math.max(-1, Math.min(1, Number.isFinite(width) ? width : 0));
}

/**
 * Map the -1..1 width control to the mid/side side gain.
 * 0 is neutral (gain 1), -1 collapses to mono (gain 0), +1 doubles the side.
 */
export function stereoWidthSideGain(width: number | undefined): number {
  return 1 + clampStereoWidth(width ?? 0);
}

/** A per-channel mid/side stereo width stage (input → matrix → output). */
export interface StereoWidthStage {
  input: AudioNode;
  output: AudioNode;
  sideL: GainNode;
  sideR: GainNode;
}

/**
 * Build an M/S width matrix: mid = (L+R)/2, side = (L−R)/2, then
 * L' = mid + side·gain and R' = mid − side·gain. Returns null when the host
 * context lacks channel splitter/merger support.
 */
export function createStereoWidthStage(
  ctx: BaseAudioContext,
  width: number | undefined = 0
): StereoWidthStage | null {
  const source = ctx as unknown as {
    createChannelSplitter?: (channels: number) => ChannelSplitterNode;
    createChannelMerger?: (channels: number) => ChannelMergerNode;
  };
  if (
    typeof source.createChannelSplitter !== 'function' ||
    typeof source.createChannelMerger !== 'function'
  ) {
    return null;
  }
  try {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const mid = ctx.createGain();
    const sidePos = ctx.createGain();
    const sideNeg = ctx.createGain();
    const sideL = ctx.createGain();
    const sideR = ctx.createGain();
    mid.gain.value = 0.5;
    sidePos.gain.value = 0.5;
    sideNeg.gain.value = -0.5;
    const sideGain = stereoWidthSideGain(width);
    sideL.gain.value = sideGain;
    sideR.gain.value = -sideGain;
    splitter.connect(mid, 0);
    splitter.connect(mid, 1);
    splitter.connect(sidePos, 0);
    splitter.connect(sideNeg, 1);
    sidePos.connect(sideL);
    sidePos.connect(sideR);
    sideNeg.connect(sideL);
    sideNeg.connect(sideR);
    mid.connect(merger, 0, 0);
    sideL.connect(merger, 0, 0);
    mid.connect(merger, 0, 1);
    sideR.connect(merger, 0, 1);
    return { input: splitter, output: merger, sideL, sideR };
  } catch {
    return null;
  }
}

/** Apply a stored width to an existing mid/side stage. */
export function setStereoWidthStageWidth(
  stage: StereoWidthStage,
  width: number | undefined,
  when?: number,
  timeConstant = 0.05
): void {
  const gain = stereoWidthSideGain(width);
  const apply = (node: GainNode, value: number) => {
    const param = node.gain;
    if (when === undefined || typeof param.setTargetAtTime !== 'function') {
      param.value = value;
      return;
    }
    // A zero time constant is a snap: cancel the old glide (for example from
    // the static width) so automation owns the stage from the first sample.
    if (!(timeConstant > 0)) {
      if (typeof param.cancelScheduledValues === 'function') {
        param.cancelScheduledValues(when);
      }
      if (typeof param.setValueAtTime === 'function') {
        param.setValueAtTime(value, when);
      } else {
        param.value = value;
      }
      return;
    }
    param.setTargetAtTime(value, when, timeConstant);
  };
  apply(stage.sideL, gain);
  apply(stage.sideR, -gain);
}

/**
 * Correlation for a stereo pair, with the edge cases a mono-compatibility
 * meter needs: silence has no verdict, and a one-sided source is already mono
 * (so it reads as +1 rather than an artificial centre-zero correlation).
 */
export function monoCompatibilityCorrelation(
  left: Float32Array,
  right: Float32Array
): number | null {
  const length = Math.min(left.length, right.length);
  if (length < 2) return null;
  let leftEnergy = 0;
  let rightEnergy = 0;
  for (let i = 0; i < length; i++) {
    leftEnergy += left[i] * left[i];
    rightEnergy += right[i] * right[i];
  }
  const louder = Math.max(leftEnergy, rightEnergy);
  const quieter = Math.min(leftEnergy, rightEnergy);
  if (louder < 1e-12) return null;
  // A channel more than ~30 dB below the other is effectively one-sided.
  if (quieter / louder < 1e-3) return 1;
  const correlation = phaseCorrelation(left, right);
  return Number.isFinite(correlation) ? correlation : null;
}

/**
 * One live plugin insert slot. `kernel` is the name the
 * `plugin-chain-processor` worklet resolves on the audio thread
 * ('compressor' | 'limiter' | 'eq' | 'saturate' | 'process'); an unknown name
 * runs the worklet's identity kernel, so a chain never mutes the track.
 */
export interface LivePluginSlot {
  id: string;
  kernel: string;
  params: Float32Array;
}

/**
 * Resolves a plugin-id chain to live slots. Called from the engine's chain
 * poller rather than from an audio callback, so an implementation may touch
 * the plugin store (read params, check which modules finished loading).
 */
export type LivePluginChainProvider = (
  ids: string[]
) => Array<LivePluginSlot | null> | null;

/** A live plugin insert hosted by the audio rendering thread. */
interface LivePluginInsert {
  node: AudioWorkletNode;
  /** 1 = mono insert (track), 2 = stereo insert (master bus). */
  channels: 1 | 2;
  ids: string[];
  provider?: LivePluginChainProvider;
  /** Last chain posted to the audio thread — the poll only sends changes. */
  signature: string;
  /** Key the worklet's per-slot meter posts are published under. */
  meterKey: string;
  /** Chain poller; stopped when the insert is removed. */
  poll: ReturnType<typeof setInterval> | null;
}

/** Destinations an LFO route can target in the modulation matrix. */
export type LfoRouteTarget = 'cutoff' | 'pitch' | 'volume' | 'pan';

/** One LFO-to-destination route with its own depth (0..1). */
export interface LfoRoute {
  target: LfoRouteTarget;
  depth: number;
}

/** Synth LFO settings (Synth view → Filter Modulation). */
export interface LfoState {
  wave: string;
  rate: number;
  depth: number;
  target: string;
  /**
   * Optional modulation matrix. When present, it replaces the legacy single
   * `target` / `depth` route, so one LFO can drive several destinations with
   * independent depths.
   */
  routes?: Partial<Record<LfoRouteTarget, number>>;
}

const DEFAULT_LFO_STATE: LfoState = {
  wave: 'sine',
  rate: 1,
  depth: 0,
  target: 'cutoff',
};

/**
 * Clamp a possibly-garbage value (undefined, NaN, a string from an input) to a
 * finite number inside [min, max], falling back to `fallback` when it is not a
 * usable number. Used by the synth/LFO controls so UI state can never push a
 * NaN into an AudioParam.
 */
export function clampFinite(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

const LFO_ROUTE_TARGETS: LfoRouteTarget[] = ['cutoff', 'pitch', 'volume', 'pan'];

/**
 * Resolve the LFO's active routes. A saved matrix wins; otherwise the legacy
 * single target/depth pair becomes one route. Depth 0 routes are omitted, so
 * an empty result means the LFO stays fully bypassed.
 */
export function resolveLfoRoutes(state?: Partial<LfoState> | null): LfoRoute[] {
  if (!state) return [];
  const routes = state.routes;
  if (routes && typeof routes === 'object' && !Array.isArray(routes)) {
    return LFO_ROUTE_TARGETS.map((target) => ({
      target,
      depth: clampFinite(routes[target], 0, 1, 0),
    })).filter((route) => route.depth > 0);
  }
  const depth = clampFinite(state.depth, 0, 1, 0);
  if (depth <= 0) return [];
  const target = LFO_ROUTE_TARGETS.includes(state.target as LfoRouteTarget)
    ? (state.target as LfoRouteTarget)
    : 'cutoff';
  return [{ target, depth }];
}

/**
 * Pure crossfader gain math. `val` is the fader position in [-1, 1]
 * (-1 = fully Deck A, +1 = fully Deck B); `curve` selects the blend law and
 * `hamster` swaps the channel orientation. Outputs are always non-negative
 * amplitude gains in [0, 1] — never phase-inverted.
 */
export function computeCrossfaderGains(
  val: number,
  curve: CrossfaderCurve = 'power',
  hamster = false
): { left: number; right: number } {
  const position = Math.max(-1, Math.min(1, Number.isFinite(val) ? val : 0));
  let v = (position + 1) / 2; // 0 = full A, 1 = full B
  if (hamster) v = 1 - v;

  let left: number;
  let right: number;
  switch (curve) {
    case 'cut': {
      // Hard switch through a narrow center band (0.48–0.52).
      const band = 0.02;
      const t = Math.max(0, Math.min(1, (v - (0.5 - band)) / (2 * band)));
      left = 1 - t;
      right = t;
      break;
    }
    case 'linear': {
      left = 1 - v;
      right = v;
      break;
    }
    case 'exp': {
      // Sharper-than-linear taper: deep dip at center for fine channel focus.
      left = Math.pow(1 - v, 1.7);
      right = Math.pow(v, 1.7);
      break;
    }
    case 'power':
    default: {
      // Equal-power blend: constant perceived loudness across the travel.
      left = Math.cos(v * 0.5 * Math.PI);
      right = Math.sin(v * 0.5 * Math.PI);
      break;
    }
  }
  return { left, right };
}

/**
 * Sprint A4 — Playback toggle for the arrangement-level transport.
 * `pattern` keeps the original loop-forever behaviour at `loopLengthSteps`.
 * `song` stops at `songLengthSteps` and raises `songEnded`.
 */
export type PlayMode = 'pattern' | 'song';

/**
 * A live synth voice the device budget tracks. `stopAt` is the absolute
 * context time at which its envelope goes silent; `cut` releases it early —
 * the voice steal `StudioAudioBudget.maxVoices` promises ("concurrent
 * voices before the oldest is stolen").
 */
interface LiveVoice {
  /** Absolute ctx time the voice starts sounding (may be scheduler-ahead). */
  start: number;
  /** Absolute ctx time the envelope has silenced it. */
  stopAt: number;
  /** Silence this voice early, click-free (budget steal). */
  cut: () => void;
  /** Optional per-pad key; voices with the same key share a local cap. */
  key?: string;
  /** Per-key cap (drum pad polyphony); 0 or missing means no local cap. */
  maxVoices?: number;
}

/**
 * One sampled MIDI controller position for a voice. Times are seconds from the
 * note start; only the lanes the track actually automates are present. The
 * same curve is built by live playback and the offline bounce, so a filter
 * sweep or expression ride sounds the same in both.
 */
export interface VoiceControlPoint {
  at: number;
  /** CC1 mod wheel, normalized 0..1. */
  modulation?: number;
  /** CC11 expression, normalized 0..1. */
  expression?: number;
  /** CC10 pan, -1..1. */
  pan?: number;
  /** CC74 cutoff in Hz. */
  cutoff?: number;
  /** Pitch bend, -1..1 (mapped to ±2 semitones). */
  pitchBend?: number;
}

/**
 * Voice ceiling before the device profile classifies. Matches
 * `STUDIO_AUDIO_BUDGETS.high.maxVoices` — the desktop budget — so playback
 * is unchanged until `StudioDeviceProfileService` pushes the classified
 * ceiling through `setVoiceBudget()`.
 */
const DEFAULT_LIVE_VOICE_BUDGET = 32;

interface DeckChannel {
  id: DeckId;
  buffer: AudioBuffer | null;
  sources: { [K in keyof Stems]?: AudioBufferSourceNode | null };
  gains: { [K in keyof Stems]: GainNode };
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  filter: BiquadFilterNode;
  pan: StereoPannerNode;
  /** Channel fader — driven by setDeckGain (per-deck level). */
  channelGain: GainNode;
  /** Crossfader gain — driven by setCrossfader (A/B balance). */
  gain: GainNode;
  sendA: GainNode;
  sendB: GainNode;
  /** Pre-fader headphone tap for CUE monitoring. */
  cueGain: GainNode;
  analyser: AnalyserNode;
  isPlaying: boolean;
  /** Audible platter monitor: a source runs while a hand holds the vinyl,
   *  distinct from transport playback so `isPlaying` stays honest. */
  scratchMonitor: boolean;
  startTime: number;
  /** Bumped on every playback start so a stopped source's `ended` callback
   *  cannot tear down the playback that replaced it. */
  playToken: number;
  pauseOffset: number;
  rate: number;
  /** Key-lock: preserve pitch while changing speed (source detune comp). */
  keyLock: boolean;
  isCueing: boolean;
  loopStart: number;
  loopEnd: number;
  /** Precomputed max-abs peak buckets for the booth waveform. */
  peaks: Float32Array;
  stems: Stems | null;
  loopEnabled: boolean;
  slipEnabled: boolean;
  slipActive: boolean;
  slipStartTime: number;
  slipStartOffset: number;
  hotCues: (number | null)[];
  /** FX insert bus (echo/chorus/phaser) spliced between filter and pan. */
  fxIn: GainNode;
  fxDry: GainNode;
  fxSum: GainNode;
  fxDelay: DelayNode;
  fxDelayFb: GainNode;
  fxDelayWet: GainNode;
  fxFlanger: DelayNode;
  fxFlangerLfo: OscillatorNode;
  fxFlangerDepth: GainNode;
  fxFlangerWet: GainNode;
  fxPhaser: BiquadFilterNode[];
  fxPhaserLfo: OscillatorNode;
  fxPhaserDepth: GainNode;
  fxPhaserWet: GainNode;
}

type AudioContextConstructor = new (options?: AudioContextOptions) => AudioContext;

const AUDIO_PARAM_PROPERTIES = new Set([
  'gain',
  'pan',
  'detune',
  'frequency',
  'Q',
  'playbackRate',
  'delayTime',
  'threshold',
  'knee',
  'ratio',
  'attack',
  'release',
  'pitch',
]);

/** Shortest loop region the DJ booth's ÷2 loop effect may shrink to (seconds). */
const MIN_LOOP_SECONDS = 0.05;

/** A small inert AudioParam used only when the browser has no Web Audio API. */
function createSilentAudioParam(initialValue = 0): AudioParam {
  let value = initialValue;
  const param = {
    get value() {
      return value;
    },
    set value(next: number) {
      value = Number.isFinite(next) ? next : initialValue;
    },
    cancelScheduledValues: () => param,
    cancelAndHoldAtTime: () => param,
    setValueAtTime: () => param,
    linearRampToValueAtTime: () => param,
    exponentialRampToValueAtTime: () => param,
    setTargetAtTime: () => param,
  };
  return param as unknown as AudioParam;
}

/**
 * Keep the shell and route components usable in embedded browsers that expose
 * no AudioContext. The graph is deliberately inert: callers still receive
 * nodes and params, but no sound is produced. This is a capability fallback,
 * not a second audio implementation.
 */
function createSilentAudioNode(): AudioNode {
  const params = new Map<string, AudioParam>();
  const port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage: () => undefined,
    close: () => undefined,
  };
  const target: Record<PropertyKey, unknown> = {
    connect: () => node,
    disconnect: () => undefined,
    start: () => undefined,
    stop: () => undefined,
    port,
    getFloatTimeDomainData: (array: Float32Array) => array.fill(0),
    getByteFrequencyData: (array: Uint8Array) => array.fill(0),
    getFloatFrequencyData: (array: Float32Array) => array.fill(0),
  };

  const node = new Proxy(target, {
    get(target, property) {
      if (property in target) return target[property];
      if (typeof property !== 'string') return undefined;
      if (AUDIO_PARAM_PROPERTIES.has(property)) {
        let param = params.get(property);
        if (!param) {
          const initialValue =
            property === 'gain' || property === 'playbackRate' ? 1 : 0;
          param = createSilentAudioParam(initialValue);
          params.set(property, param);
        }
        return param;
      }
      if (property === 'fftSize') return 2048;
      if (property === 'frequencyBinCount') return 1024;
      if (property === 'channelCount' || property === 'numberOfChannels') return 2;
      if (property === 'sampleRate') return 48000;
      if (property === 'duration') return 0;
      if (property === 'buffer') return undefined;
      if (property === 'loop') return false;
      if (property === 'type') return 'sine';
      if (property === 'stream') return { getTracks: () => [] };
      return undefined;
    },
  }) as unknown as AudioNode;
  return node;
}

function createSilentAudioContext(): AudioContext {
  const context: Record<PropertyKey, unknown> = {
    sampleRate: 48000,
    currentTime: 0,
    state: 'suspended',
    destination: createSilentAudioNode(),
    onstatechange: null,
    audioWorklet: { addModule: () => Promise.resolve() },
    createAnalyser: () => createSilentAudioNode(),
    createBiquadFilter: () => createSilentAudioNode(),
    createBuffer: (channels: number, length: number) => {
      const channelData = new Map<number, Float32Array>();
      return {
        getChannelData: (channel: number) => {
          let data = channelData.get(channel);
          if (!data) {
            data = new Float32Array(length);
            channelData.set(channel, data);
          }
          return data;
        },
        copyFromChannel: (destination: Float32Array, channel: number) => {
          const data = channelData.get(channel);
          if (data) destination.set(data.subarray(0, destination.length));
        },
        numberOfChannels: channels,
        length,
        duration: length / 48000,
        sampleRate: 48000,
      } as unknown as AudioBuffer;
    },
    createBufferSource: () => createSilentAudioNode(),
    createChannelMerger: () => createSilentAudioNode(),
    createChannelSplitter: () => createSilentAudioNode(),
    createConvolver: () => createSilentAudioNode(),
    createDelay: () => createSilentAudioNode(),
    createDynamicsCompressor: () => createSilentAudioNode(),
    createGain: () => createSilentAudioNode(),
    createMediaStreamDestination: () => createSilentAudioNode(),
    createOscillator: () => createSilentAudioNode(),
    createPeriodicWave: () => createSilentAudioNode(),
    createScriptProcessor: () => createSilentAudioNode(),
    createStereoPanner: () => createSilentAudioNode(),
    createWaveShaper: () => createSilentAudioNode(),
    resume: () => {
      context.state = 'running';
      return Promise.resolve();
    },
    close: () => {
      context.state = 'closed';
      return Promise.resolve();
    },
    setSinkId: () => Promise.resolve(),
  };
  return context as unknown as AudioContext;
}

/**
 * The Studio's primary graph. It is the one context a human plays into, so it
 * asks for `'interactive'` explicitly instead of leaving the buffer size to
 * whatever the host defaults to — the auxiliary graphs deliberately ask for
 * `'playback'` (see AuxAudioContextService), and an implicit default here could
 * hand the artist a large monitoring buffer for no reason.
 */
export function createAudioContext(): { context: AudioContext; available: boolean } {
  if (typeof window === 'undefined') {
    return { context: createSilentAudioContext(), available: false };
  }

  const AudioContextCtor =
    window.AudioContext || (window as any).webkitAudioContext;
  if (typeof AudioContextCtor !== 'function') {
    return { context: createSilentAudioContext(), available: false };
  }

  const Ctor = AudioContextCtor as AudioContextConstructor;
  // Use the device's native rate. A forced 96 kHz context doubled every
  // per-sample DSP stage (the master chain is ~200 nodes) without changing the
  // 44.1/48 kHz exports, and left only ~7% audio-thread headroom at idle on a
  // desktop. Respecting the hardware rate also avoids resampling on Bluetooth
  // and tablet outputs. Fall back to an explicit 48 kHz context if the default
  // constructor is rejected.
  try {
    return {
      context: new Ctor({ latencyHint: 'interactive' }),
      available: true,
    };
  } catch {
    // Try a standard monitoring rate before giving up on Web Audio.
  }
  try {
    return {
      context: new Ctor({ latencyHint: 'interactive', sampleRate: 48000 }),
      available: true,
    };
  } catch {
    return { context: createSilentAudioContext(), available: false };
  }
}

/**
 * Seconds covered by a linear BPM ramp over a span of sixteenth-note steps.
 *
 * Integrating 1/BPM rather than averaging the endpoints is what makes the
 * result additive: splitting a ramp at a clip or fade boundary must not
 * change the total duration of the span.
 */
export function tempoRampSeconds(
  steps: number,
  fromBpm: number,
  toBpm: number,
  stepsPerBeat = 4,
): number {
  const span = Math.max(0, steps);
  if (span === 0) return 0;
  const from = Math.max(1, fromBpm);
  const to = Math.max(1, toBpm);
  if (Math.abs(to - from) < 1e-9) {
    return (span * 60) / from / Math.max(1, stepsPerBeat);
  }
  return (
    ((span * 60) / Math.max(1, stepsPerBeat)) *
    (Math.log(to / from) / (to - from))
  );
}

@Injectable({
  providedIn: 'root',
})
export class AudioEngineService {
  private static readonly INTEGER_TRACK_ID_PATTERN = /^-?\d+$/;
  public static readonly DEFAULT_LOOKAHEAD_SECONDS = 0.1;
  public static readonly DEFAULT_SCHEDULER_INTERVAL_MS = 25;

  // ── Pro: High-Quality Audio Context with oversampling ──────
  private readonly audioContext = createAudioContext();
  public readonly ctx: AudioContext = this.audioContext.context;
  /** False only when the host has no usable Web Audio implementation. */
  public readonly audioAvailable = this.audioContext.available;

  public readonly nativeSampleRate: number = this.ctx.sampleRate;
  public readonly oversampleFactor: number =
    this.nativeSampleRate >= 96000 ? 2 : this.nativeSampleRate >= 48000 ? 4 : 8;
  public readonly effectiveSampleRate: number =
    this.nativeSampleRate * this.oversampleFactor;

  private readonly antialiasEnabled = signal(true);
  private readonly ditherEnabled = signal(true);
  private ditherNode: GainNode | null = null;
  /** Looping noise buffer feeding `ditherNode` while dithering is on. */
  private ditherNoiseSource: AudioBufferSourceNode | null = null;
  private oversampleNodes: Map<string, { up: GainNode; down: GainNode }> =
    new Map();

  public logger = inject(LoggingService);
  private injector = inject(Injector);
  private stemSeparationService = inject(StemSeparationService);
  private laneGuard = inject(AutomationLaneGuardService, { optional: true });
  private auxAudioContext = inject(AuxAudioContextService);

  private ownsMasterLane(...parameters: string[]): boolean {
    return this.laneGuard?.hasActiveMasterLane(...parameters) ?? false;
  }

  private ownsAuxLane(aux: 'reverb' | 'echo'): boolean {
    return this.laneGuard?.hasActiveAuxLane(aux) ?? false;
  }

  /** Static values saved before a lane first drives master or aux params. */
  private readonly laneFallbacks = new Map<string, number>();
  private masterFilterHz = 20000;
  private reverbWetValue = 0.1;
  private echoWetValue = 0.45;

  private fallbackKey(targetId: string, parameter: string): string {
    if (targetId !== 'master') return targetId;
    return `master:${parameter === 'gain' ? 'volume' : parameter}`;
  }

  private recordLaneFallback(targetId: string, parameter: string, value: number): void {
    if (!Number.isFinite(value)) return;
    this.laneFallbacks.set(this.fallbackKey(targetId, parameter), value);
  }

  private readMasterValue(parameter: string): number | undefined {
    switch (parameter) {
      case 'volume':
        return this.masterGainValue();
      case 'makeup':
        return this.masterMakeupDb;
      case 'compressorThreshold':
        return this.getCompressorSettings().threshold;
      case 'compressorRatio':
        return this.getCompressorSettings().ratio;
      case 'limiterThreshold':
        return this.masteringTargets.truePeak;
      case 'filterHz':
        return this.masterFilterHz;
      case 'lowShelf':
        return this.masterToneEqState.lowShelfDb;
      case 'lowMid':
        return this.masterToneEqState.lowMidDb;
      case 'highShelf':
        return this.masterToneEqState.highShelfDb;
    }
    const bandMatch = /^band([1-5])(Threshold|Ratio|Attack|Release|Knee)$/.exec(parameter);
    if (!bandMatch) return undefined;
    const id = Number(bandMatch[1]);
    const field = bandMatch[2];
    const band = (this.masteringBandsState ?? []).find((b) => b.id === id);
    if (band) {
      if (field === 'Threshold') return band.threshold;
      if (field === 'Ratio') return band.ratio;
      if (field === 'Attack') return band.attack ?? 0.01;
      if (field === 'Release') return band.release ?? 0.1;
      return band.knee ?? 6;
    }
    if (field === 'Threshold') return this.getCompressorSettings().threshold;
    if (field === 'Ratio') return this.getCompressorSettings().ratio;
    if (field === 'Attack') return 0.01;
    if (field === 'Release') return 0.1;
    return 6;
  }

  /** Snapshot the static value before an automation lane first drives it. */
  captureAutomationFallback(targetId: string, parameter: string): void {
    const key = this.fallbackKey(targetId, parameter);
    if (this.laneFallbacks.has(key)) return;
    if (targetId === 'master') {
      const value = this.readMasterValue(parameter);
      if (typeof value === 'number' && Number.isFinite(value)) {
        this.laneFallbacks.set(key, value);
      }
      return;
    }
    if (targetId === 'aux:reverb') this.laneFallbacks.set(key, this.reverbWetValue);
    else if (targetId === 'aux:echo') this.laneFallbacks.set(key, this.echoWetValue);
  }

  /** Restore the saved static value after a master or aux lane stops owning it. */
  restoreAutomationFallback(targetId: string, parameter: string): void {
    const key = this.fallbackKey(targetId, parameter);
    const value = this.laneFallbacks.get(key);
    if (value === undefined) return;
    if (targetId === 'master') {
      const owned =
        parameter === 'volume' || parameter === 'gain'
          ? this.ownsMasterLane('volume', 'gain')
          : this.ownsMasterLane(parameter);
      if (owned) return;
    } else if (targetId === 'aux:reverb') {
      if (this.ownsAuxLane('reverb')) return;
    } else if (targetId === 'aux:echo') {
      if (this.ownsAuxLane('echo')) return;
    }
    this.laneFallbacks.delete(key);
    if (targetId === 'master') {
      this.applyProductionParameter('master', parameter, value, 0.05, true);
    } else if (targetId === 'aux:reverb') {
      this.setMasterReverbWet(value);
    } else if (targetId === 'aux:echo') {
      this.setMasterEchoWet(value);
    }
  }

  public get recorder(): StudioRecordingEngineService {
    return this.injector.get(StudioRecordingEngineService);
  }

  public masterGain = this.ctx.createGain();
  /**
   * Live master-fader value, mirrored into a signal so a project restore
   * updates the mixer fader instead of leaving it showing 80% while the engine
   * is at a different gain.
   */
  public readonly masterGainValue = signal(0.8);
  /**
   * Monitor-only mute after the fader. The mixer mute must not write zero into
   * `masterGain`: project autosave captures that value, which turned a
   * temporary mute into a silent, hidden master on the next open.
   */
  public readonly masterMuteGain = this.ctx.createGain();
  public readonly masterMuted = signal(false);
  public compressor = this.ctx.createDynamicsCompressor();
  public saturationNode = this.ctx.createWaveShaper();
  public limiter = this.ctx.createDynamicsCompressor();

  /** Five-band master compressor fallback graph (built once, wired on demand). */
  private readonly masterMultibandInput = this.ctx.createGain();
  private readonly masterMultibandSum = this.ctx.createGain();
  private readonly masterMultibandCompressors: DynamicsCompressorNode[] = [];
  private masterMultibandWired = false;
  private masteringBandsState:
    | Array<{
        id: number;
        threshold: number;
        ratio: number;
        attack?: number;
        release?: number;
        knee?: number;
      }>
    | null = null;

  // ── Pro: Quantum Spectral Mastering & Metering Nodes ────────
  public quantumSaturation = this.ctx.createWaveShaper();
  public spectralExciter = this.ctx.createBiquadFilter();
  public subAtomicEnhancer = this.ctx.createGain();

  /**
   * The single master output node. Everything the artist hears passes through
   * it exactly once, and every meter reads it as a parallel dead-end tap, so
   * measurement can never change the sound.
   */
  public masterOutput = this.ctx.createGain();
  /**
   * Dedicated level-match trim for the global mixer A/B. It sits after the
   * master output and before the monitor/meter taps, so it never rewrites a
   * fader, project state or the offline bounce. Unity while matching is off.
   */
  public abMatchGain = this.ctx.createGain();
  readonly abMatchGainDb = signal(0);

  /**
   * Mono-sum monitoring. This is a listening check, not a mix change: it sits
   * between `masterOutput` and the speakers only, so meters, the export tap and
   * every send remain stereo. Phase cancellation on a club mono rig becomes
   * audible here before the file leaves the studio.
   */
  readonly monoMonitoring = signal(false);
  private readonly monoSumSplitter = this.ctx.createChannelSplitter(2);
  private readonly monoSumLeft = this.ctx.createGain();
  private readonly monoSumRight = this.ctx.createGain();
  private readonly monoSumMerger = this.ctx.createChannelMerger(2);
  private monoSumWired = false;

  /**
   * Stereo metering tap. Left and right are kept separate because BS.1770
   * sums the weighted energy of real channels; a single AnalyserNode would
   * downmix to mono and lose that ~3 LU of channel sum.
   */
  public lufsSplitter = this.ctx.createChannelSplitter(2);
  public lufsAnalyserLeft = this.ctx.createAnalyser();
  public lufsAnalyserRight = this.ctx.createAnalyser();

  public masterAnalyser = this.ctx.createAnalyser();
  public masterEQ = this.ctx.createBiquadFilter();
  public masterShelf = this.ctx.createBiquadFilter();

  // ── Pro: Master stereo-width (M/S) network ────────────────
  // Everything that feeds masterGain (tracks, decks, reverb, sends) funnels
  // through this stage before the pre-master bus, so the WIDTH macro affects
  // both the master-worklet path and the main-thread fallback chain.
  private readonly masterWidthSplitter = this.ctx.createChannelSplitter(2);
  private readonly masterWidthMid = this.ctx.createGain();
  private readonly masterWidthSidePos = this.ctx.createGain();
  private readonly masterWidthSideNeg = this.ctx.createGain();
  private readonly masterWidthSide = this.ctx.createGain();
  private readonly masterWidthSideL = this.ctx.createGain();
  private readonly masterWidthSideR = this.ctx.createGain();
  private readonly masterWidthMerger = this.ctx.createChannelMerger(2);
  /** Last applied stereo-width macro, so a project can save and restore it. */
  private masterWidthState = 1;
  private reverbConvolver = this.ctx.createConvolver();
  public reverbWet = this.ctx.createGain();

  public readonly sendAReturn = this.ctx.createGain();
  public readonly sendBReturn = this.ctx.createGain();
  /** Send C (chorus) and Send D (room reverb) returns. */
  public readonly sendCReturn = this.ctx.createGain();
  public readonly sendDReturn = this.ctx.createGain();
  /** Send E (plate reverb) and Send F (ping-pong delay) returns. */
  public readonly sendEReturn = this.ctx.createGain();
  public readonly sendFReturn = this.ctx.createGain();
  /** Send G (flanger) and Send H (spring reverb) returns. */
  public readonly sendGReturn = this.ctx.createGain();
  public readonly sendHReturn = this.ctx.createGain();

  /** Per-bus effect choices, persisted for the next launch. */
  public readonly auxBusEffects = signal<Record<AuxBusId, AuxBusEffect>>(
    readStoredAuxBusEffects(),
  );
  /** User-defined count of active aux buses (1-16), persisted. */
  public readonly auxBusCount = signal<number>(readStoredAuxBusCount());
  public readonly auxBusIds = computed(() =>
    auxBusIdsForCount(this.auxBusCount()),
  );
  /** Returns for buses I-P; A-H keep their public fixed return nodes. */
  private extraAuxReturns = new Map<string, GainNode>();
  private auxBusGates: Partial<
    Record<AuxBusId, Partial<Record<AuxBusEffect, GainNode>>>
  > = {};

  /** Send B's processor (tempo-synced echo) and its wet return trim. */
  private readonly echoDelay = this.ctx.createDelay(2);
  private readonly echoFeedback = this.ctx.createGain();
  private readonly echoDamp = this.ctx.createBiquadFilter();
  public readonly echoWet = this.ctx.createGain();

  /** Send C's LFO-modulated delay (chorus) and wet trim. */
  private readonly auxChorusDelay = this.ctx.createDelay(0.1);
  private readonly auxChorusLfo = this.ctx.createOscillator();
  private readonly auxChorusDepth = this.ctx.createGain();
  public readonly auxChorusWet = this.ctx.createGain();
  /** Send D's short room reverb and wet trim. */
  private readonly auxDRoomConvolver = this.ctx.createConvolver();
  public readonly auxDRoomWet = this.ctx.createGain();

  /** Send E's bright plate reverb and wet trim. */
  private readonly auxEPlateConvolver = this.ctx.createConvolver();
  public readonly auxEPlateWet = this.ctx.createGain();
  /** Send F's tempo-synced ping-pong delay: two alternating stereo taps. */
  private readonly auxFPingPongSplitter = this.ctx.createChannelSplitter(2);
  private readonly auxFPingPongMerger = this.ctx.createChannelMerger(2);
  private readonly auxFPingPongDelayL = this.ctx.createDelay(2);
  private readonly auxFPingPongDelayR = this.ctx.createDelay(2);
  private readonly auxFPingPongDamp = this.ctx.createBiquadFilter();
  private readonly auxFPingPongFeedbackL = this.ctx.createGain();
  private readonly auxFPingPongFeedbackR = this.ctx.createGain();
  public readonly auxFPingPongWet = this.ctx.createGain();
  /** Send G's short modulated delay (flanger) and wet trim. */
  private readonly auxGFlangerDelay = this.ctx.createDelay(0.05);
  private readonly auxGFlangerLfo = this.ctx.createOscillator();
  private readonly auxGFlangerDepth = this.ctx.createGain();
  private readonly auxGFlangerFeedback = this.ctx.createGain();
  public readonly auxGFlangerWet = this.ctx.createGain();
  /** Send H's spring reverb and wet trim. */
  private readonly auxHSpringConvolver = this.ctx.createConvolver();
  public readonly auxHSpringWet = this.ctx.createGain();

  // ── Pro: DAW Routing & Bus Logic ────────────────────────────
  public auxBuses = new Map<
    string,
    { gain: GainNode; analyser: AnalyserNode }
  >();
  private trackSendAGains = new Map<string, GainNode>();
  private trackSendCGains = new Map<string, GainNode>();
  private trackSendDGains = new Map<string, GainNode>();
  private trackSendEGains = new Map<string, GainNode>();
  private trackSendFGains = new Map<string, GainNode>();
  private trackSendGGains = new Map<string, GainNode>();
  private trackSendHGains = new Map<string, GainNode>();
  /** Extra aux send gains for buses I-P, keyed by track id then bus id. */
  private trackExtraSendGains = new Map<string, Map<string, GainNode>>();
  /** Dead-end analyser per track id, feeding the Channel Rack's level meters. */
  private trackAnalysers = new Map<string, AnalyserNode>();
  /** Per-strip send taps, used to include wet returns in A/B matching. */
  private trackSendAnalysers = new Map<
    string,
    {
      a: AnalyserNode;
      b: AnalyserNode;
      c: AnalyserNode;
      d: AnalyserNode;
      e: AnalyserNode;
      f: AnalyserNode;
      g: AnalyserNode;
      h: AnalyserNode;
    }
  >();
  /** Temporary isolated wet-return chains used only during strip A/B calibration. */
  private trackIsolatedReturns = new Map<
    string,
    {
      reverb: ConvolverNode;
      reverbWet: GainNode;
      reverbMeter: AnalyserNode;
      echoDelay: DelayNode;
      echoDamp: BiquadFilterNode;
      echoFeedback: GainNode;
      echoWet: GainNode;
      echoMeter: AnalyserNode;
      sink: GainNode;
    }
  >();
  /** Dead-end L/R taps for per-track mono-compatibility monitoring. */
  private trackCorrelationTaps = new Map<
    string,
    {
      source: AudioNode;
      splitter: ChannelSplitterNode;
      left: AnalyserNode;
      right: AnalyserNode;
      leftBuffer: Float32Array<ArrayBuffer>;
      rightBuffer: Float32Array<ArrayBuffer>;
    }
  >();
  private _trackMeterBuffer = new Float32Array(0);
  private _trackAbMeterBuffer = new Float32Array(0);
  private trackSendBGains = new Map<string, GainNode>();
  private trackOutputs = new Map<string, GainNode>();
  /** Audio-bus parent per track. Empty means the master bus. */
  private trackBusRoutes = new Map<string, string>();
  /** Actual node each track output feeds, so re-routing can disconnect it. */
  private trackOutputDestinations = new Map<string, AudioNode>();
  /** Per-track *base* (pre-VCA) gain. Stored separately so VCA bus multiplier
   *  can re-multiply without drifting across fader edits. */
  private baseFaderGains = new Map<string, number>();
  /** Cached VCA multiplier per-track, evaluated lazily from VcaBusService.assignments. */
  private vcaMultipliers = new Map<string, number>();
  /** 20ms ramp window for VCA fader smoothing (avoids audio pops). */
  private static readonly VCA_RAMP_SECONDS = 0.02;

  /**
   * Apply a VCA multiplier onto a single track's fader gain node.
   * Base + multiplier stored in their own maps so consecutive calls do not drift.
   */
  setVcaMultiplier(trackId: string, multiplier: number): void {
    const clamped = Math.max(0, Math.min(1.5, multiplier));
    this.vcaMultipliers.set(trackId, clamped);
    const gain = this.trackFaderGains.get(trackId);
    if (!gain) return;
    const base = this.baseFaderGains.get(trackId) ?? gain.gain.value;
    const muted = this.tracksMap.get(trackId)?.muted === true;
    const target = muted ? 0 : Math.max(0, Math.min(1.5, base * clamped));
    const now = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(target, now + AudioEngineService.VCA_RAMP_SECONDS);
  }

  /** Read-only inspector for mixer UI / tests. */
  getVcaMultiplier(trackId: string): number {
    return this.vcaMultipliers.get(trackId) ?? 1;
  }

  /**
   * Persist the post-fader *base* gain on a track. Called whenever the
   * track fader changes (UI drag, resetAllLevels, etc). The VCA multiplier
   * is reapplied on top of this base value.
   */
  setBaseFaderGain(trackId: string, baseGain: number): void {
    const clamped = Math.max(0, Math.min(1.5, baseGain));
    this.baseFaderGains.set(trackId, clamped);
    const gain = this.trackFaderGains.get(trackId);
    if (!gain) return;
    const multiplier = this.vcaMultipliers.get(trackId) ?? 1;
    const muted = this.tracksMap.get(trackId)?.muted === true;
    const target = muted ? 0 : clamped * multiplier;
    const now = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(target, now + AudioEngineService.VCA_RAMP_SECONDS);
  }

  /** Mixer centre attenuation. Defaults to the equal-power −3 dB law. */
  readonly panLaw = signal<PanLawDb>(-3);

  private trackPhaseNodes = new Map<string, GainNode>();
  private trackWidthNodes = new Map<string, StereoPannerNode>();
  private trackStereoWidthStages = new Map<string, StereoWidthStage>();
  /** Pan-law compensation, after the panner and before the VCA-driven fader. */
  private trackPanLawGains = new Map<string, GainNode>();
  /** Per-channel lowpass, open by default; the `cutoff` automation target. */
  private trackFilterNodes = new Map<string, BiquadFilterNode>();
  private trackFaderGains = new Map<string, GainNode>();
  private trackAbMatchGains = new Map<string, GainNode>();
  private trackAbMatchValues = new Map<string, number>();
  private trackAuxSends = new Map<string, Map<string, GainNode>>();
  private trackEffectsRacks = new Map<string, DynamicEffectsRack>();
  /** Sprint B1 Phase 2 — live WASM plugin insert worklets per track. */
  private trackPluginInserts = new Map<string, LivePluginInsert>();

  public tempo = signal(124.0);
  /**
   * Song tempo map: ascending `{ step, bpm }` changes applied by both
   * schedulers. Empty means "one tempo for the whole song", so nothing changes
   * for projects that never use it. Owned by TempoMapService, which pushes it
   * through `setTempoMap()`.
   */
  private tempoMap: { step: number; bpm: number; curve?: 'step' | 'ramp' }[] = [];
  /** Song meter map: [{ step, beats, unit }]. Empty = the global time signature. */
  private meterMap: { step: number; beats: number; unit: number }[] = [];
  public isPlaying = signal(false);
  public isRecording = signal(false);
  public isCountIn = signal(false);

  // ── Pro: S.M.U.V.E.-MODE & Quantum State ────────────────────
  public smuveModeActive = signal(false);
  public quantumModeActive = signal(false);
  public currentLufs = signal(-14.0);

  public outputMode = signal<'speakers' | 'headphones'>('speakers');
  public performanceTier = signal<'ultra' | 'performance'>('ultra');
  public sidechainEnabled = signal(false);
  public scaleMode = signal('major');
  public scaleLock = signal(false);
  public metronomeEnabled = signal(false);
  public metronomeVolume = signal(0.5);
  /** Clicks inside one notated beat: none / 1/8 / 1/8T / 1/16. */
  public clickSubdivision = signal<ClickSubdivision>('none');
  /** Timbre of the click itself. */
  public clickSound = signal<ClickSound>('beep');
  /** Count-in level is absolute, independent of the click volume. */
  public countInLevel = signal(0.8);
  /** Count-in bars for Play and audio recording. */
  public countInBars = signal<CountInBars>(0);
  /** Count-in bars for MIDI recording. */
  public midiCountInBars = signal<CountInBars>(0);
  /** `mix` follows the master chain; `direct` gets its own edge. */
  public clickOutput = signal<ClickOutput>('mix');
  /** The click's own gain stage, so `direct` can bypass masterGain. */
  private clickBus: GainNode | null = null;
  /** Practice Space runs the click on its own clock, without the song. */
  private clickOnly = false;
  /** Subdivision clicks sit under the beat instead of competing with it. */
  private static readonly CLICK_SUBDIVISION_LEVEL = 0.55;

  public loopLengthSteps = signal(64);
  /** Transport A/B loop, end-exclusive in sixteenth-note steps. */
  public playbackLoopEnabled = signal(false);
  public playbackLoopStart = signal<number | null>(null);
  public playbackLoopEnd = signal<number | null>(null);
  private transportGeneration = 0;

  setPlaybackLoop(start: number | null, end: number | null): boolean {
    if (start === null || end === null) {
      this.playbackLoopStart.set(start);
      this.playbackLoopEnd.set(end);
      this.playbackLoopEnabled.set(false);
      this.persistTransportPrefs();
      return false;
    }
    const length = this.playMode() === 'song' ? this.songLengthSteps() : this.loopLengthSteps();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > length) return false;
    this.playbackLoopStart.set(Math.floor(start));
    this.playbackLoopEnd.set(Math.floor(end));
    return true;
  }
  /**
   * Sprint A4 — total song length in steps. Defaults to 64 (= 4 bars),
   * MusicManagerService listens to `structure()` and pushes the real
   * length here so the song-stop boundary follows the arrangement.
   */
  public songLengthSteps = signal(64);
  /** Current playback mode (toggleable from arrangement view / transport bar). */
  public playMode = signal<PlayMode>('song');
  /** Rising-edge event: fires once when song mode reaches its end. */
  public songEnded = signal<boolean>(false);
  /** Convenience: the steps the scheduler should actually loop over. */
  public readonly effectiveLoopLength = computed<number>(() =>
    this.playMode() === 'song' ? this.songLengthSteps() : this.loopLengthSteps()
  );
  public currentBeat = signal(0);
  public visualStep = signal(0);
  /** Unwrapped pattern clock, except when an explicit transport loop resets it. */
  public visualPatternStep = signal(0);
  /** Audio-clock time the current `visualStep` begins on (see transportStepAt). */
  private visualStepTime = 0;
  /** Duration of the step `visualStep` represents, in seconds. */
  private visualStepDuration = 0;
  private nextNoteTime = 0;
  private schedulerHandle: any = null;
  private clockWatchdog: any = null;
  private clockTickSeen = false;
  private currentStep = 0;
  /** Reject ticks and visual timers from before a seek or stop. */
  private clockGeneration = 0;
  private resumeAudioAtNextStep = false;
  private countInRemainingSteps = 0;
  private countInStartStep = 0;
  /** Callers waiting for the running count-in to finish (see waitForCountIn). */
  private countInWaiters: (() => void)[] = [];
  public onScheduleStep?: (
    step: number,
    time: number,
    duration: number,
    patternStep?: number,
    resumeAudio?: boolean,
    timing?: StepTiming
  ) => void;
  public onCountInComplete?: () => void;
  /** Sprint A4 — fire-once callback when song-mode playback reaches the end. */
  public onSongEnded?: () => void;

  private sidechainMatrix = new Map<string, Set<string>>();
  private sidechainWorklets = new Map<string, AudioWorkletNode>();
  private sidechainRouting = new Map<string, { triggerGain: GainNode; sidechainInput: GainNode }>();
  private _sidechainWorkletLoaded = false;
  private deckA!: DeckChannel;
  private deckB!: DeckChannel;
  /** Filtered noise voice used when an empty platter is scratched. */
  private scratchTextures: Partial<
    Record<
      DeckId,
      {
        source: AudioBufferSourceNode;
        filter: BiquadFilterNode;
        gain: GainNode;
      }
    >
  > = {};
  private scratchNoiseBuffer: AudioBuffer | null = null;
  private crossfaderValue = 0.5;
  private crossfaderHamster = false;
  /** In-flight brake/spinback/transform intervals, keyed by deck id. */
  private pendingDeckFx = new Map<DeckId, { interval?: any }>();
  private recordingDestination: MediaStreamAudioDestinationNode | null = null;
  private tracksMap = new Map<string, any>();
  private masteringTargets = { lufs: -14, truePeak: -0.1 };
  private midiAccess: any = null;
  private midiOutputs: any[] = [];
  public midiClockEnabled = signal(true);
  private djTracks = new Map<number, any>();
  private workletNode: AudioWorkletNode | null = null;
  private masterWorkletNode: AudioWorkletNode | null = null;
  private _masterWorkletLoaded = false;
  private _masterWorkletInitPromise: Promise<void> | null = null;
  private _resumePromise: Promise<void> | null = null;
  readonly masterWorkletActive = signal(false);

  /** Raw master bus node BEFORE the worklet (for metronome, reverb sends, etc.) */
  private _preMasterGain = this.ctx.createGain();

  /**
   * Persistent master tone-shaping EQ. The AI mastering pass used to allocate a
   * fresh low-shelf/low-mid biquad pair on every run and disconnect
   * `_preMasterGain`, which left the orphaned biquads feeding the compressor in
   * parallel and cut the active master worklet out of the graph. These nodes
   * are created once and spliced into the fallback chain exactly once;
   * `setMasterToneEq()` only ever moves their gains (or forwards to the worklet
   * when it owns the output).
   */
  private readonly masterToneLowShelf = this.ctx.createBiquadFilter();
  private readonly masterToneLowMid = this.ctx.createBiquadFilter();
  private masterToneEqState = { lowShelfDb: 0, lowMidDb: 0, highShelfDb: 0 };

  constructor() {
    // Decode and measurement helpers share this graph instead of asking the
    // device for a second output stream (see AuxAudioContextService).
    this.auxAudioContext.registerEngineContext(this.ctx);

    // Before the graph and the first tick: a restored toggle that lands after
    // playback starts is a toggle that did nothing.
    this.restoreTransportPrefs();

    this.deckA = this.createDeck('A');
    this.deckB = this.createDeck('B');

    // ── Professional Mastering Chain ───────────────────────────
    // Path: masterGain → preMasterGain → [master worklet OR fallback chain] → metering → destination
    // The main-thread chain is retained as fallback; the worklet replaces it when loaded.

    // Fallback chain (main-thread) — same as before
    this.compressor = this.ctx.createDynamicsCompressor();
    this.saturationNode = this.ctx.createWaveShaper();
    this.limiter = this.ctx.createDynamicsCompressor();

    // Build the five-band fallback now; it stays silent until the mastering
    // suite pushes its band settings, so hosts without AudioWorklet still hear
    // the same per-band compression as the worklet path.
    this.buildMasterMultibandFallback();

    // Master chain routing: masterGain → preMasterGain
    this.masterGain.gain.value = 1;
    this._preMasterGain.gain.value = 1;
    this.wireMasterWidthNetwork();

    // Build the fallback chain but don't connect it yet —
    // the worklet will be preferred if it loads successfully
    this.masterToneLowShelf.type = 'lowshelf';
    this.masterToneLowShelf.frequency.value = 60;
    this.masterToneLowMid.type = 'peaking';
    this.masterToneLowMid.frequency.value = 300;
    this.masterToneLowMid.Q.value = 0.7;
    this.masterToneLowShelf.gain.value = 0;
    this.masterToneLowMid.gain.value = 0;
    this._preMasterGain.connect(this.masterToneLowShelf);
    this.masterToneLowShelf.connect(this.masterToneLowMid);
    this.masterToneLowMid.connect(this.compressor);
    this.compressor.connect(this.saturationNode);
    this.saturationNode.connect(this.quantumSaturation);
    this.quantumSaturation.connect(this.spectralExciter);
    this.spectralExciter.connect(this.subAtomicEnhancer);
    this.subAtomicEnhancer.connect(this.limiter);
    this.limiter.connect(this.masterEQ);
    this.masterEQ.connect(this.masterShelf);
    this.masterShelf.connect(this.masterOutput);

    // The master output feeds the speakers directly, and the meters observe it
    // through parallel taps. The BS.1770 K-weighting used to be wired in series
    // right here, which meant everything the artist heard was high-passed at
    // 100 Hz and lifted +4 dB above 1.5 kHz while the bounced file was not —
    // the mix being judged was not the mix being exported. K-weighting now
    // lives inside the shared meter, where it cannot touch the audio path.
    this.masterGain.gain.value = this.masterGainValue();
    this.masterMuteGain.gain.value = 1;
    this.abMatchGain.gain.value = 1;
    this.masterOutput.connect(this.abMatchGain);
    this.abMatchGain.connect(this.ctx.destination);
    this.abMatchGain.connect(this.masterAnalyser);
    this.abMatchGain.connect(this.lufsSplitter);
    this.lufsSplitter.connect(this.lufsAnalyserLeft, 0);
    this.lufsSplitter.connect(this.lufsAnalyserRight, 1);

    // Mono-sum monitor stage: split → 0.5 + 0.5 → both outputs. Wired lazily
    // by setMonoMonitoring(), so the default path stays a direct stereo edge.
    this.monoSumLeft.gain.value = 0.5;
    this.monoSumRight.gain.value = 0.5;

    // ── Master FX returns (Send A = reverb, Send B = tempo-synced echo) ──
    // The returns used to loop straight back into masterGain with nothing on
    // the return path, so raising a send only re-added the DRY track — it acted
    // as a second gain stage instead of a send — and the master reverb, whose
    // wet gain both FxMacrosService and the Master Controls fader drive, had no
    // input at all (its convolver was built but never fed). Both returns now
    // terminate on real processors. No feedback risk: the send taps come from
    // the per-track faders, never from masterGain.
    this.reverbConvolver.buffer = this.createReverbImpulse();
    this.reverbWet.gain.value = 0.1; // mirrors the Master Controls fader default
    this.reverbConvolver.connect(this.reverbWet);
    this.reverbWet.connect(this.masterGain);

    this.echoFeedback.gain.value = 0.32;
    this.echoDamp.type = 'lowpass';
    this.echoDamp.frequency.value = 3200;
    this.echoWet.gain.value = 0.45;
    this.echoDelay.connect(this.echoDamp);
    this.echoDamp.connect(this.echoFeedback);
    // A cycle is legal in Web Audio as long as it contains a DelayNode, which
    // makes this the standard low-passed feedback echo.
    this.echoFeedback.connect(this.echoDelay);
    this.echoDelay.connect(this.echoWet);
    this.echoWet.connect(this.masterGain);

    // ── Aux C = chorus, Aux D = short room reverb ──
    this.auxChorusDelay.delayTime.value = 0.018;
    this.auxChorusDepth.gain.value = 0.0045;
    this.auxChorusLfo.type = 'sine';
    this.auxChorusLfo.frequency.value = 0.8;
    this.auxChorusLfo.connect(this.auxChorusDepth);
    this.auxChorusDepth.connect(this.auxChorusDelay.delayTime);
    try {
      this.auxChorusLfo.start();
    } catch {
      /* already started or unavailable in a minimal host */
    }
    this.auxChorusWet.gain.value = 0.55;
    this.auxChorusDelay.connect(this.auxChorusWet);
    this.auxChorusWet.connect(this.masterGain);

    this.auxDRoomConvolver.buffer = this.createReverbImpulse(0.9, 3.4);
    this.auxDRoomWet.gain.value = 0.38;
    this.auxDRoomConvolver.connect(this.auxDRoomWet);
    this.auxDRoomWet.connect(this.masterGain);

    // ── Aux E = plate reverb, Aux F = ping-pong delay ──
    this.auxEPlateConvolver.buffer = this.createReverbImpulse(1.4, 4.0);
    this.auxEPlateWet.gain.value = 0.35;
    this.auxEPlateConvolver.connect(this.auxEPlateWet);
    this.auxEPlateWet.connect(this.masterGain);

    this.auxFPingPongDelayL.delayTime.value = 0.28;
    this.auxFPingPongDelayR.delayTime.value = 0.28;
    this.auxFPingPongDamp.type = 'lowpass';
    this.auxFPingPongDamp.frequency.value = 2800;
    this.auxFPingPongFeedbackL.gain.value = 0.32;
    this.auxFPingPongFeedbackR.gain.value = 0.32;
    this.auxFPingPongWet.gain.value = 0.4;
    // Split the send into L/R, delay each side, then cross-feed the taps so
    // the repeats alternate across the stereo field instead of collapsing to
    // one mono delay line.
    this.auxFPingPongSplitter.connect(this.auxFPingPongDelayL, 0);
    this.auxFPingPongSplitter.connect(this.auxFPingPongDelayR, 1);
    this.auxFPingPongDelayL.connect(this.auxFPingPongMerger, 0, 0);
    this.auxFPingPongDelayR.connect(this.auxFPingPongMerger, 0, 1);
    this.auxFPingPongDelayL.connect(this.auxFPingPongFeedbackL);
    this.auxFPingPongFeedbackL.connect(this.auxFPingPongDelayR);
    this.auxFPingPongDelayR.connect(this.auxFPingPongFeedbackR);
    this.auxFPingPongFeedbackR.connect(this.auxFPingPongDelayL);
    this.auxFPingPongMerger.connect(this.auxFPingPongDamp);
    this.auxFPingPongDamp.connect(this.auxFPingPongWet);
    this.auxFPingPongWet.connect(this.masterGain);

    // ── Aux G = flanger, Aux H = spring reverb ──
    this.auxGFlangerDelay.delayTime.value = 0.004;
    this.auxGFlangerDepth.gain.value = 0.002;
    this.auxGFlangerLfo.type = 'sine';
    this.auxGFlangerLfo.frequency.value = 0.25;
    this.auxGFlangerFeedback.gain.value = 0.45;
    this.auxGFlangerWet.gain.value = 0.45;
    this.auxGFlangerLfo.connect(this.auxGFlangerDepth);
    this.auxGFlangerDepth.connect(this.auxGFlangerDelay.delayTime);
    try {
      this.auxGFlangerLfo.start();
    } catch {
      /* already started or unavailable in a minimal host */
    }
    this.auxGFlangerDelay.connect(this.auxGFlangerWet);
    this.auxGFlangerDelay.connect(this.auxGFlangerFeedback);
    this.auxGFlangerFeedback.connect(this.auxGFlangerDelay);
    this.auxGFlangerWet.connect(this.masterGain);

    this.auxHSpringConvolver.buffer = this.createReverbImpulse(0.8, 2.0);
    this.auxHSpringWet.gain.value = 0.3;
    this.auxHSpringConvolver.connect(this.auxHSpringWet);
    this.auxHSpringWet.connect(this.masterGain);

    // Route every send return through a gate per effect so the artist can pick
    // the processor for each bus at any time without rebuilding the graph.
    this.wireAuxBusMatrix();

    // Keep the echo on a dotted eighth so the repeats stay musical at any
    // tempo; every tempo write in the app goes through this signal.
    effect(() => {
      const bpm = Math.max(1, this.tempo());
      // Keep the worklet's step clock on the dial. Without this a tempo edit
      // during playback changed the echo and the readout but not the beat.
      this.workletNode?.port.postMessage({
        type: 'SET_TEMPO',
        payload: bpm,
      });
      const seconds = Math.max(0.02, Math.min(2, (60 / bpm) * 0.75));
      try {
        this.echoDelay.delayTime.setTargetAtTime(
          seconds,
          this.ctx.currentTime,
          0.05
        );
        this.auxFPingPongDelayL.delayTime.setTargetAtTime(
          seconds,
          this.ctx.currentTime,
          0.05
        );
        this.auxFPingPongDelayR.delayTime.setTargetAtTime(
          seconds,
          this.ctx.currentTime,
          0.05
        );
      } catch {
        /* AudioParam not started yet — the next tempo change retries. */
      }
    });

    // Metering tap sizing: an 85 ms analyser window at 48 kHz, so a 50 ms poll
    // always holds a fresh contiguous hop for the loudness meter. A shorter
    // window than the poll would silently miss frames.
    for (const analyser of [this.lufsAnalyserLeft, this.lufsAnalyserRight]) {
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;
    }

    this.limiter.threshold.setValueAtTime(-0.1, this.ctx.currentTime);
    this.limiter.ratio.setValueAtTime(20, this.ctx.currentTime);
    this.limiter.attack.setValueAtTime(0.001, this.ctx.currentTime);
    this.limiter.release.setValueAtTime(0.05, this.ctx.currentTime);

    this.masterEQ.type = 'lowpass';
    this.masterEQ.frequency.value = 20000;
    this.masterShelf.type = 'highshelf';
    this.masterShelf.frequency.value = 5000;

    // Quantum Defaults
    this.spectralExciter.type = 'highshelf';
    this.spectralExciter.frequency.value = 8000;
    this.spectralExciter.gain.value = 0;
    this.subAtomicEnhancer.gain.value = 1;

    this.setSoftClip(0.1);
    this.setQuantumSaturation(0.0);
    if (this.audioAvailable) {
      this.initMidiOut();
      // Populate the sink enumeration so the transport-bar dropdown has options on first click.
      // Device labels stay empty until the user grants permission, but deviceId entries are still
      // useful for setSinkId targeting and the empty-state hint check (`outputDevices().length === 0`).
      this.refreshOutputDevices();
      const canUseWorklet =
        typeof (this.ctx as any).audioWorklet?.addModule === 'function' &&
        typeof AudioWorkletNode !== 'undefined';
      if (canUseWorklet) {
        this.initMasterWorklet();
        this.initWorklet();
        this.initPluginChainWorklet();
      } else {
        this.logger.info(
          'AudioWorklet unavailable in this host; using the main-thread audio path.'
        );
      }
    } else {
      this.logger.info(
        'Audio engine unavailable in this host; continuing with a silent capability fallback.'
      );
    }
    // Track AudioContext.state reactively so the contextState signal stays in sync
    // with engine lifecycle transitions (suspended ↔ running ↔ closed).
    this.ctx.onstatechange = this._ctxStateHandler;
    this._ctxStateHandler();
    if (this.audioAvailable) this.startOutputMetering();
    this.autoAdjustEffect();

    // Apply a restored mono preference now that the direct master → destination
    // edge exists. Doing it earlier would leave both paths connected.
    if (this.monoMonitoring()) this.setMonoMonitoring(true);
  }

  setQuantumSaturation(amount: number) {
    // Same odd grid as setSoftClip: an even count interpolates across input 0
    // and leaves a DC offset behind when the bus is silent.
    const n = 1025;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = ((Math.PI + amount) * x) / (Math.PI + amount * Math.abs(x));
    }
    this.quantumSaturation.curve = amount === 0 ? null : curve;
  }

  /**
   * Build the fallback five-band compressor as parallel LR4 band splits.
   * Each band has its own linked-stereo compressor; the summed output replaces
   * the single fallback compressor once band settings arrive.
   */
  private buildMasterMultibandFallback(): void {
    const lp = (freq: number) => ({
      type: "lowpass" as BiquadFilterType,
      freq,
    });
    const hp = (freq: number) => ({
      type: "highpass" as BiquadFilterType,
      freq,
    });
    const bands = [
      [lp(120), lp(120)],
      [hp(120), hp(120), lp(500), lp(500)],
      [hp(120), hp(120), hp(500), hp(500), lp(2500), lp(2500)],
      [
        hp(120), hp(120), hp(500), hp(500), hp(2500), hp(2500),
        lp(10000), lp(10000),
      ],
      [
        hp(120), hp(120), hp(500), hp(500), hp(2500), hp(2500),
        hp(10000), hp(10000),
      ],
    ];
    for (const stages of bands) {
      let tail: AudioNode = this.masterMultibandInput;
      for (const stage of stages) {
        const filter = this.ctx.createBiquadFilter();
        filter.type = stage.type;
        filter.frequency.value = stage.freq;
        filter.Q.value = 0.7071;
        tail.connect(filter);
        tail = filter;
      }
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 4;
      comp.attack.value = 0.01;
      comp.release.value = 0.14;
      tail.connect(comp);
      comp.connect(this.masterMultibandSum);
      this.masterMultibandCompressors.push(comp);
    }
    this.masterMultibandSum.connect(this.saturationNode);
  }

  private wireMasterMultibandFallback(): void {
    if (this.masterMultibandWired) return;
    try {
      this.masterToneLowMid.disconnect(this.compressor);
    } catch {
      /* The edge may already be gone after a worklet handoff. */
    }
    this.masterToneLowMid.connect(this.masterMultibandInput);
    this.masterMultibandWired = true;
  }

  private applyMasteringBandsToFallback(): void {
    if (!this.masteringBandsState) return;
    const now = this.ctx.currentTime;
    this.masterMultibandCompressors.forEach((comp, index) => {
      const band = this.masteringBandsState!.find((b) => b.id === index + 1);
      if (!band) return;
      comp.threshold.setTargetAtTime(band.threshold, now, 0.05);
      comp.ratio.setTargetAtTime(band.ratio, now, 0.05);
      comp.attack?.setTargetAtTime?.(band.attack ?? 0.01, now, 0.05);
      comp.release?.setTargetAtTime?.(band.release ?? 0.1, now, 0.05);
      comp.knee?.setTargetAtTime?.(band.knee ?? 6, now, 0.05);
    });
  }

  private pushMasteringBandsToWorklet(): void {
    if (!this.masterWorkletNode || !this.masteringBandsState) return;
    this.configureMasterWorklet("multiband", "configure", {
      bands: this.masteringBandsState,
    });
  }

  /**
   * Route the five visible mastering bands into the real master compressor.
   * Worklet hosts get one atomic band message; the fallback swaps its single
   * compressor for the pre-built multiband tree.
   */
  setMasteringBands(
    bands: ReadonlyArray<{
      id: number;
      threshold: number;
      ratio: number;
      attack?: number;
      release?: number;
      knee?: number;
    }>,
  ): void {
    // Active band lanes own their field; keep the current value for those
    // fields while still applying any unowned static edit.
    const currentBands = this.masteringBandsState ?? [];
    const defaults = this.getCompressorSettings();
    const guarded = bands.map((band) => {
      const id = Math.round(band.id);
      const existing = currentBands.find((candidate) => candidate.id === id);
      const merged = { ...band };
      if (this.ownsMasterLane(`band${id}Threshold`)) {
        if (Number.isFinite(band.threshold)) {
          this.recordLaneFallback('master', `band${id}Threshold`, band.threshold);
        }
        merged.threshold = existing?.threshold ?? defaults.threshold;
      }
      if (this.ownsMasterLane(`band${id}Ratio`)) {
        if (Number.isFinite(band.ratio)) {
          this.recordLaneFallback('master', `band${id}Ratio`, band.ratio);
        }
        merged.ratio = existing?.ratio ?? defaults.ratio;
      }
      if (this.ownsMasterLane(`band${id}Attack`)) {
        if (Number.isFinite(band.attack)) {
          this.recordLaneFallback('master', `band${id}Attack`, band.attack!);
        }
        merged.attack = existing?.attack ?? 0.01;
      }
      if (this.ownsMasterLane(`band${id}Release`)) {
        if (Number.isFinite(band.release)) {
          this.recordLaneFallback('master', `band${id}Release`, band.release!);
        }
        merged.release = existing?.release ?? 0.1;
      }
      if (this.ownsMasterLane(`band${id}Knee`)) {
        if (Number.isFinite(band.knee)) {
          this.recordLaneFallback('master', `band${id}Knee`, band.knee!);
        }
        merged.knee = existing?.knee ?? 6;
      }
      return merged;
    });
    const normalized = guarded
      .filter(
        (b) =>
          Number.isFinite(b.id) &&
          Number.isFinite(b.threshold) &&
          Number.isFinite(b.ratio),
      )
      .map((b) => {
        const attack = Number(b.attack);
        const release = Number(b.release);
        const knee = Number(b.knee);
        return {
          id: Math.round(b.id),
          threshold: Math.round(Math.max(-60, Math.min(0, b.threshold)) * 10) / 10,
          ratio: Math.round(Math.max(1, Math.min(20, b.ratio)) * 10) / 10,
          ...(Number.isFinite(attack)
            ? { attack: Math.round(Math.max(0.001, Math.min(1, attack)) * 1000) / 1000 }
            : {}),
          ...(Number.isFinite(release)
            ? { release: Math.round(Math.max(0.005, Math.min(3, release)) * 1000) / 1000 }
            : {}),
          ...(Number.isFinite(knee)
            ? { knee: Math.round(Math.max(0, Math.min(40, knee)) * 10) / 10 }
            : {}),
        };
      })
      .sort((a, b) => a.id - b.id);
    if (normalized.length === 0) return;
    this.masteringBandsState = normalized;
    if (this.masterWorkletActive()) {
      this.pushMasteringBandsToWorklet();
      return;
    }
    this.wireMasterMultibandFallback();
    this.applyMasteringBandsToFallback();
  }

  getMasteringBands(): Array<{
    id: number;
    threshold: number;
    ratio: number;
    attack?: number;
    release?: number;
    knee?: number;
  }> {
    return (this.masteringBandsState ?? []).map((b) => ({ ...b }));
  }

  toggleSmuveMode(active: boolean) {
    this.smuveModeActive.set(active);
    if (this.masterWorkletNode) {
      this.masterWorkletNode.port.postMessage({
        slot: 'preset',
        payload: active ? 'smuve' : 'flat',
      });
    } else {
      if (active) {
        this.configureCompressor({
          threshold: -18,
          ratio: 4,
          attack: 0.01,
          release: 0.1,
        });
        this.configureLimiter({ threshold: -0.5, ratio: 20 });
        this.setSaturation(0.2);
      } else {
        this.configureCompressor({
          threshold: -12,
          ratio: 2,
          attack: 0.02,
          release: 0.2,
        });
        this.setSaturation(0.1);
      }
    }
  }

  toggleQuantumMode(active: boolean) {
    this.quantumModeActive.set(active);
    if (this.masterWorkletNode) {
      this.masterWorkletNode.port.postMessage({
        slot: 'preset',
        payload: active ? 'quantum' : 'smuve',
      });
    } else {
      if (active) {
        this.setQuantumSaturation(0.5);
        this.spectralExciter.gain.setTargetAtTime(3, this.ctx.currentTime, 0.1);
        this.subAtomicEnhancer.gain.setTargetAtTime(
          1.1,
          this.ctx.currentTime,
          0.1
        );
      } else {
        this.setQuantumSaturation(0);
        this.spectralExciter.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
        this.subAtomicEnhancer.gain.setTargetAtTime(
          1.0,
          this.ctx.currentTime,
          0.1
        );
      }
    }
  }

  /**
   * Initialize the master bus AudioWorklet processor.
   * Replaces the main-thread compressor/saturation/limiter/EQ chain
   * with a single high-performance worklet running at native audio rate.
   */
  private initMasterWorklet(): Promise<void> {
    if (this._masterWorkletLoaded) return Promise.resolve();
    if (this._masterWorkletInitPromise) return this._masterWorkletInitPromise;

    // Keep the main-thread chain connected until the replacement node is fully
    // constructed and wired. This makes worklet loading an implementation
    // detail instead of a gap in the audible signal path.
    this._masterWorkletInitPromise = (async () => {
      try {
        await this.ctx.audioWorklet.addModule(
          'assets/worklets/master-processor.worklet.js'
        );
      } catch (err: any) {
        if (!err?.message?.includes('already')) {
          console.warn(
            'AudioEngine: Master worklet load failed, using main-thread fallback.',
            err?.message
          );
          return;
        }
      }

      let workletNode: AudioWorkletNode | null = null;
      try {
        workletNode = new AudioWorkletNode(this.ctx, 'master-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
        });

        // Wire the replacement first, then remove only the fallback edge.
        // A bare disconnect() can also sever future inserts or parallel taps.
        this._preMasterGain.connect(workletNode);
        // The worklet carries its own EQ/compression/limiting, so it feeds the
        // master output directly — never a metering filter.
        workletNode.connect(this.masterOutput);
        this._preMasterGain.disconnect(this.masterToneLowShelf);

        workletNode.port.onmessage = (event: MessageEvent) =>
          this.handleMasterWorkletMessage(event);
        workletNode.port.postMessage({ slot: 'preset', payload: 'smuve' });
        workletNode.port.postMessage({
          slot: 'limiter',
          action: 'configure',
          payload: { ceilingDb: this.masteringTargets.truePeak },
        });
        this.masterWorkletTruePeak.set(-120);
        this.masterWorkletTruePeakOver.set(false);
        this.masterWorkletNode = workletNode;
        this._masterWorkletLoaded = true;
        this.masterWorkletActive.set(true);
        if (this.masteringBandsState) {
          this.pushMasteringBandsToWorklet();
        }
        this.logger.info(
          'AudioEngine: Master worklet active — 5-band EQ, compressor, saturation, lookahead limiter.'
        );
      } catch (err: any) {
        try {
          workletNode?.disconnect();
          this._preMasterGain.disconnect(workletNode);
        } catch {
          /* Keep the already-connected fallback alive. */
        }
        console.warn(
          'AudioEngine: Master worklet node creation failed, using main-thread fallback.',
          err?.message
        );
      }
    })();

    return this._masterWorkletInitPromise;
  }

  /** Configure a specific slot on the master worklet */
  configureMasterWorklet(slot: string, action: string, payload?: any): void {
    if (!this.masterWorkletNode) return;
    this.masterWorkletNode.port.postMessage({ slot, action, payload });
  }

  private handleMasterWorkletMessage(event: MessageEvent) {
    const msg = event?.data;
    if (!msg || msg.slot !== 'truePeak') return;
    const peakDb = Number(msg.peakDb);
    if (!Number.isFinite(peakDb)) return;
    const rounded = Math.max(-120, Math.min(6, Math.round(peakDb * 10) / 10));
    this.masterWorkletTruePeak.set(rounded);
    this.masterWorkletTruePeakOver.set(!!msg.over);
    if (rounded > this._liveTruePeakDb) {
      this._liveTruePeakDb = rounded;
      this.outputTruePeak.set(rounded);
    }
  }

  /**
   * Apply the master tone-shaping stage. Idempotent by design: repeated calls
   * only move gains on the persistent biquads (fallback chain) or update the
   * worklet's 5-band EQ, so a second AI mastering pass can never stack parallel
   * paths into the master compressor or sever the active worklet.
   *
   * @param tone Low-shelf (~60 Hz), low-mid (~300 Hz) and high-shelf (~5 kHz)
   *   gains in dB. Each is clamped to +/-18 and defaults to the last applied
   *   value so a partial call never resets the stage.
   */
  setMasterToneEq(tone: {
    lowShelfDb?: number;
    lowMidDb?: number;
    highShelfDb?: number;
  }): void {
    const clamp = (value: number | undefined, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value)
        ? Math.max(-18, Math.min(18, value))
        : fallback;
    const ownsLowShelf = this.ownsMasterLane('lowShelf');
    const ownsLowMid = this.ownsMasterLane('lowMid');
    const ownsHighShelf = this.ownsMasterLane('highShelf');
    if (ownsLowShelf && tone.lowShelfDb !== undefined) {
      this.recordLaneFallback(
        'master',
        'lowShelf',
        clamp(tone.lowShelfDb, this.masterToneEqState.lowShelfDb),
      );
    }
    if (ownsLowMid && tone.lowMidDb !== undefined) {
      this.recordLaneFallback(
        'master',
        'lowMid',
        clamp(tone.lowMidDb, this.masterToneEqState.lowMidDb),
      );
    }
    if (ownsHighShelf && tone.highShelfDb !== undefined) {
      this.recordLaneFallback(
        'master',
        'highShelf',
        clamp(tone.highShelfDb, this.masterToneEqState.highShelfDb),
      );
    }
    const wantsLowShelf = tone.lowShelfDb !== undefined && !ownsLowShelf;
    const wantsLowMid = tone.lowMidDb !== undefined && !ownsLowMid;
    const wantsHighShelf = tone.highShelfDb !== undefined && !ownsHighShelf;
    if (!wantsLowShelf && !wantsLowMid && !wantsHighShelf) return;
    const lowShelfDb = wantsLowShelf
      ? clamp(tone.lowShelfDb, this.masterToneEqState.lowShelfDb)
      : this.masterToneEqState.lowShelfDb;
    const lowMidDb = wantsLowMid
      ? clamp(tone.lowMidDb, this.masterToneEqState.lowMidDb)
      : this.masterToneEqState.lowMidDb;
    const highShelfDb = wantsHighShelf
      ? clamp(tone.highShelfDb, this.masterToneEqState.highShelfDb)
      : this.masterToneEqState.highShelfDb;
    const now = this.ctx.currentTime;

    if (this.masterWorkletActive()) {
      // Worklet bands: 0 sub(40) · 1 low(120) · 2 mid(800) · 3 high(4000) · 4 air(12000)
      if (wantsLowShelf) {
        this.configureMasterWorklet('eq', 'configure', {
          band: 0,
          gain: lowShelfDb,
        });
      }
      if (wantsLowMid) {
        this.configureMasterWorklet('eq', 'configure', {
          band: 2,
          gain: lowMidDb,
        });
      }
      if (wantsHighShelf) {
        this.configureMasterWorklet('eq', 'configure', {
          band: 3,
          gain: highShelfDb,
        });
      }
    } else {
      if (wantsLowShelf) {
        this.masterToneLowShelf.gain.setTargetAtTime(lowShelfDb, now, 0.05);
      }
      if (wantsLowMid) {
        this.masterToneLowMid.gain.setTargetAtTime(lowMidDb, now, 0.05);
      }
    }
    // The shared high-shelf node lives on the fallback path only; updating it
    // while the worklet owns the output is harmless and keeps the two paths in
    // agreement for the moment the worklet is torn down.
    if (wantsHighShelf) {
      this.masterShelf.gain.setTargetAtTime(highShelfDb, now, 0.05);
    }
    this.masterToneEqState = { lowShelfDb, lowMidDb, highShelfDb };
  }

  /** Read-back of the last applied master tone EQ (idempotency + UI). */
  getMasterToneEq(): {
    lowShelfDb: number;
    lowMidDb: number;
    highShelfDb: number;
  } {
    return { ...this.masterToneEqState };
  }

  resume(): Promise<void> {
    if (this.ctx.state !== 'suspended') {
      this._ctxStateHandler?.();
      return Promise.resolve();
    }
    const gestureActive =
      typeof navigator !== 'undefined' &&
      (navigator as any).userActivation?.isActive === true;
    // A resume started before any user gesture can stay pending forever in
    // Chromium even after the gesture arrives. Keep coalescing ordinary
    // callers, but retry ctx.resume() inside an active gesture so playback can
    // start (Studio ngOnInit calls resume() before the first interaction).
    if (this._resumePromise && !gestureActive) return this._resumePromise;

    const request = this.ctx.resume();
    let tracked: Promise<void>;
    tracked = request
      .then(() => this._ctxStateHandler?.())
      .catch((err) => {
        // Autoplay policy may reject a non-gesture resume attempt. The next
        // real pointer/keyboard gesture will retry without breaking transport.
        this._ctxStateHandler?.();
        console.warn('AudioEngine: AudioContext resume was blocked.', err);
      })
      .finally(() => {
        if (this._resumePromise === tracked) this._resumePromise = null;
      });
    this._resumePromise = tracked;
    return tracked;
  }

  private async ensureContextRunning(): Promise<boolean> {
    if (!this.audioAvailable) return true;
    try {
      await this.resume();
    } catch {
      /* resume() already reports the block; the state check decides. */
    }
    const ok = this.ctx.state === 'running';
    return ok;
  }

  /** Optional asynchronous preparation of arrangement resources before transport starts. */
  public onPreparePlayback?: () => Promise<void> | void;

  /**
   * Fall back to the main-thread interval clock if the worklet produces no
   * TICK after START. The worklet clock can die silently (unpulled node,
   * crashed processor, missing output channels); without this the transport
   * would report "playing" while the playhead stays at bar 1 forever.
   */
  private armClockWatchdog(): void {
    this.onClockWatchdogDisarm();
    this.clockTickSeen = false;
    const generation = this.clockGeneration;
    this.clockWatchdog = setTimeout(() => {
      this.clockWatchdog = null;
      if (
        this.clockTickSeen ||
        !this.isPlaying() ||
        generation !== this.clockGeneration ||
        this.schedulerHandle !== null
      ) {
        return;
      }
      console.warn('AudioEngine: worklet clock produced no tick; fell back to interval scheduling.');
      this.schedulerHandle = setInterval(
        () => this.scheduler(),
        AudioEngineService.DEFAULT_SCHEDULER_INTERVAL_MS
      );
    }, 800);
  }

  private onClockWatchdogDisarm(): void {
    if (this.clockWatchdog !== null) {
      clearTimeout(this.clockWatchdog);
      this.clockWatchdog = null;
    }
  }

  private preparePlayback(begin: () => void): Promise<void> | void {
    const generation = ++this.transportGeneration;
    const preparation = this.onPreparePlayback?.();
    if (!preparation) {
      begin();
      return;
    }
    return preparation.then(() => {
      if (this.isPlaying() && generation === this.transportGeneration) begin();
    }).catch((error) => {
      if (generation !== this.transportGeneration) return;
      console.warn('AudioEngine: playback preparation failed.', error);
      this.stop();
    });
  }

  startCountIn(bars: number = 1): Promise<void> | void {
    if (this.isPlaying()) {
      return;
    }
    if (this.audioAvailable && this.ctx.state === 'suspended') {
      const generation = this.transportGeneration;
      return (async (): Promise<void> => {
        if (!(await this.ensureContextRunning())) {
          console.warn(
            'AudioEngine: count-in blocked - AudioContext is suspended. Tap to arm audio, then play again.'
          );
          return;
        }
        if (this.isPlaying() || generation !== this.transportGeneration) {
          return;
        }
        this.isCountIn.set(true);
        this.isPlaying.set(true);
        await this.preparePlayback(() => this.beginCountIn(bars));
      })();
    }
    this.isCountIn.set(true);
    this.isPlaying.set(true);
    return this.preparePlayback(() => this.beginCountIn(bars));
    this.isCountIn.set(true);
    this.isPlaying.set(true);
    return this.preparePlayback(() => this.beginCountIn(bars));
  }

  /**
   * Resolves when the running count-in finishes, or immediately when none is
   * running. `stop()` also resolves it: a count-in the artist cancels must not
   * leave an armed record pass waiting forever.
   */
  waitForCountIn(): Promise<void> {
    if (!this.isCountIn()) return Promise.resolve();
    return new Promise<void>((resolve) => this.countInWaiters.push(resolve));
  }

  private finishCountIn(): void {
    const waiters = this.countInWaiters;
    this.countInWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private beginCountIn(bars: number) {
    // Integrated loudness describes a program from where it began, so the
    // measurement window restarts with the transport.
    this.resetLoudnessMeasurement();
    const safeBars = Math.max(1, Math.floor(bars));
    this.countInRemainingSteps = this.stepsPerBarAt(this.currentStep) * safeBars;
    this.countInStartStep = this.currentStep;
    if (!this.workletNode) this.currentStep = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.05;

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'SET_TEMPO',
        payload: this.tempo(),
      });
      this.workletNode.port.postMessage({
        type: 'SET_TEMPO_MAP',
        payload: this.tempoMap,
      });
      this.workletNode.port.postMessage({ type: 'START', payload: { step: 0, generation: this.clockGeneration, time: this.nextNoteTime } });
      this.armClockWatchdog();
    } else {
      this.schedulerHandle = setInterval(
        () => this.scheduler(),
        AudioEngineService.DEFAULT_SCHEDULER_INTERVAL_MS
      );
    }
  }

  start(): Promise<void> | void {
    if (this.isPlaying()) {
      return;
    }
    if (this.audioAvailable && this.ctx.state === 'suspended') {
      const generation = this.transportGeneration;
      return (async (): Promise<void> => {
        if (!(await this.ensureContextRunning())) {
          console.warn(
            'AudioEngine: playback blocked - AudioContext is suspended. Tap to arm audio, then play again.'
          );
          return;
        }
        if (this.isPlaying() || generation !== this.transportGeneration) {
          return;
        }
        this.isPlaying.set(true);
        await this.preparePlayback(() => this.beginPlayback());
      })();
    }
    this.isPlaying.set(true);
    return this.preparePlayback(() => this.beginPlayback());
  }

  private beginPlayback() {
    this.resetLoudnessMeasurement();
    this.sendMidiStart();
    // Sprint A4 — fresh start resets the song-ended latching signal.
    this.songEnded.set(false);
    this.nextNoteTime = this.ctx.currentTime + 0.05;
    // Anchor the fractional transport clock to the first scheduled step. A
    // capture that starts before it reads as negative pre-roll.
    this.visualStepDuration = this.secondsBetweenSteps(
      this.currentStep,
      this.currentStep + 1,
    );
    this.visualStepTime = this.nextNoteTime;

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'SET_TEMPO',
        payload: this.tempo(),
      });
      this.workletNode.port.postMessage({
        type: 'SET_TEMPO_MAP',
        payload: this.tempoMap,
      });
      this.workletNode.port.postMessage({ type: 'START', payload: { step: this.currentStep, generation: this.clockGeneration, time: this.nextNoteTime } });
      this.armClockWatchdog();
    } else {
      this.schedulerHandle = setInterval(
        () => this.scheduler(),
        AudioEngineService.DEFAULT_SCHEDULER_INTERVAL_MS
      );
    }
  }

  stop() {
    this.transportGeneration++;
    this.clockGeneration++;
    this.resumeAudioAtNextStep = false;
    const wasCountingIn = this.isCountIn();
    this.isPlaying.set(false);
    this.isCountIn.set(false);
    if (wasCountingIn) this.finishCountIn();
    this.sendMidiStop();
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'STOP', payload: { generation: this.clockGeneration } });
    }
    if (this.schedulerHandle) {
      clearInterval(this.schedulerHandle);
      this.schedulerHandle = null;
    }
    this.onClockWatchdogDisarm();
    this.currentStep = 0;
    this.currentBeat.set(0);
    this.visualStep.set(0);
    this.visualPatternStep.set(0);
    this.visualStepTime = 0;
    this.visualStepDuration = 0;
    // Voices are scheduled ahead of the clock, so a stop that only halts the
    // scheduler leaves the last bar ringing — a held pad kept sounding after
    // Stop and a quick restart overlapped it. Release them click-free.
    this.allNotesOff();
    this.stopDeck('A');
    this.stopDeck('B');
  }

  private async initWorklet() {
    try {
      await this.ctx.audioWorklet.addModule(
        'assets/audio-processor.worklet.js'
      );
      this.workletNode = new AudioWorkletNode(
        this.ctx,
        'smuve-audio-processor',
        {
          numberOfOutputs: 1,
          // Explicit stereo: with default channel routing the node can
          // resolve to 0/1 channels on hosts without a standard audio
          // sink, which crashes the processor and kills the tick clock.
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
        }
      );
      // The clock node only ticks while the renderer pulls it. A worklet node
      // that is never connected is never pulled, so the transport frozen
      // forever on some hosts ("playing" with a playhead stuck at bar 1).
      // Its output is silence (no NOTE_ON is ever sent to it), so the master
      // output is a safe place to hang it.
      try {
        this.workletNode.connect(this.masterOutput);
      } catch (err) {
        console.warn('AudioEngine: clock worklet connect failed; transport falls back to interval.', err);
        this.workletNode.disconnect();
        this.workletNode = null;
      }
      this.workletNode.port.onmessage = (event) => {
        if (event.data.type === 'TICK') {
          const { step, time, duration, generation } = event.data.payload;
          if (generation !== this.clockGeneration) return;
          this.clockTickSeen = true;
          this.onClockWatchdogDisarm();
          this.handleTick(step, time, duration);
        }
      };
      this.workletNode.port.postMessage({
        type: 'SET_TEMPO',
        payload: this.tempo(),
      });
    } catch (err) {
      console.warn(
        'AudioWorklet load failed, falling back to setInterval',
        err
      );
    }
  }

  private async initMidiOut() {
    if (
      typeof navigator !== 'undefined' &&
      (navigator as any).requestMIDIAccess
    ) {
      try {
        this.midiAccess = await (navigator as any).requestMIDIAccess();
        this.updateMidiOutputs();
        this.midiAccess.onstatechange = () => this.updateMidiOutputs();
      } catch { /* ignore */ }
    }
  }
  private updateMidiOutputs() {
    if (this.midiAccess)
      this.midiOutputs = Array.from(this.midiAccess.outputs.values());
  }
  private sendMidiToAll(data: number[]) {
    this.midiOutputs.forEach((out) => out.send(data));
  }
  private sendMidiStart() {
    this.sendMidiToAll([0xfa]);
  }
  private sendMidiStop() {
    this.sendMidiToAll([0xfc]);
  }

  /**
   * Timing context for one step. The absolute step boundaries come from the
   * worklet (or the fallback scheduler), which already integrates a tempo
   * ramp. Within a ramp, `secondsAtOffset()` integrates the same curve for
   * every tick, so a triplet or swung note never uses a rounded step duration.
   */
  private scheduleTiming(step: number, stepDuration: number): StepTiming {
    const bpmStart = this.tempoAtStep(step);
    const bpmEnd = this.tempoAtStep(step + 1);
    const timing = stepTiming(step, stepDuration, bpmStart, bpmEnd);
    const rampCoveringStep = this.tempoMap.some((marker, index) => {
      const next = this.tempoMap[index + 1];
      return (
        marker.curve === 'ramp' &&
        !!next &&
        marker.step <= step &&
        step < next.step
      );
    });
    if (!rampCoveringStep) return timing;
    return {
      ...timing,
      secondsAtOffset: (offsetTicks: number) =>
        this.secondsBetweenSteps(
          step,
          step + offsetTicks / TICKS_PER_STEP,
        ),
      secondsBetweenOffsets: (fromTicks: number, toTicks: number) =>
        this.secondsBetweenSteps(
          step + fromTicks / TICKS_PER_STEP,
          step + toTicks / TICKS_PER_STEP,
        ),
    };
  }

  private handleTick(step: number, time: number, stepDuration: number) {
    // Sprint A4 — guard against re-entrant ticks after the song has ended.
    // The worklet may emit one or two trailing TICKs after STOP is queued;
    // we drop them so they cannot re-schedule audio past the boundary.
    if (this.songEnded() || !this.isPlaying()) return;

    // Click-only: the Practice Space drill clock. Same click engine, but
    // the arrangement is never scheduled, so a drill cannot start the song.
    if (this.clickOnly) {
      this.applyMeterAtStep(step);
      if (this.isMeterBeatDownbeat(step)) {
        this.scheduleBeatClicks(step, time, stepDuration);
      }
      return;
    }

    if (this.isCountIn()) {
      this.applyMeterAtStep(step);
      if (this.isMeterBeatDownbeat(step)) {
        // The count stays straight: subdivisions here would make the first
        // downbeat ambiguous.
        this.playMetronomeClick(
          time,
          this.isMeterBarDownbeat(step),
          true,
          this.countInLevel()
        );
      }
      this.countInRemainingSteps--;
      if (this.countInRemainingSteps <= 0) {
        this.isCountIn.set(false);
        this.onCountInComplete?.();
        this.finishCountIn();
        // Resume the selected position after count-in, not always step zero.
        this.resumeAudioAtNextStep = true;
        if (this.workletNode) {
          this.clockGeneration++;
          this.workletNode.port.postMessage({ type: 'SEEK', payload: {
            step: this.countInStartStep, generation: this.clockGeneration,
            time: time + stepDuration,
          } });
        } else {
          // scheduler() increments once after this tick.
          this.currentStep = this.countInStartStep - 1;
        }
      }
      return;
    }

    // Sprint A4 — song-mode end detector. Stops transport the moment the
    // monotonically incrementing step meets or exceeds the arrangement
    // length. displayStep is the in-range step we hand to downstream
    // consumers (no modulo in song mode so clip gating sees the right index).
    let displayStep: number;
    const loopStart = this.playbackLoopStart();
    const loopEnd = this.playbackLoopEnd();
    const hasRegion = loopStart !== null && loopEnd !== null && loopEnd > loopStart;
    if (this.playbackLoopEnabled()) {
      const start = hasRegion ? loopStart : 0;
      const end = hasRegion ? loopEnd : (this.playMode() === 'song' ? this.songLengthSteps() : this.loopLengthSteps());
      displayStep = start + (step % Math.max(1, end - start));
    } else if (this.playMode() === 'song') {
      const length = Math.max(1, this.songLengthSteps());
      if (step >= length) {
        this.songEnded.set(true);
        // stop() is synchronous w.r.t. UI flags; queued visual setTimeouts
        // for prior ticks will still run but they are no-ops because
        // songEnded() short-circuits at the top of this function.
        this.stop();
        this.onSongEnded?.();
        return;
      }
      displayStep = step;
    } else {
      displayStep = step % this.loopLengthSteps();
    }

    const loopedStep = displayStep;

    // An explicit A/B loop intentionally restarts the channel cycle.
    const patternStep = this.playMode() === 'pattern' && !(this.playbackLoopEnabled() && hasRegion)
      ? step : loopedStep;
    const resumeAudio = this.resumeAudioAtNextStep;
    this.resumeAudioAtNextStep = false;
    this.onScheduleStep?.(
      loopedStep,
      time,
      stepDuration,
      patternStep,
      resumeAudio,
      this.scheduleTiming(step, stepDuration),
    );

    this.applyMeterAtStep(loopedStep);
    if (this.metronomeEnabled() && this.isMeterBeatDownbeat(loopedStep)) {
      this.scheduleBeatClicks(loopedStep, time, stepDuration);
    }

    const visualDelay = (time - this.ctx.currentTime) * 1000;
    const generation = this.clockGeneration;
    setTimeout(
      () => {
        if (!this.isPlaying() || generation !== this.clockGeneration) return;
        this.visualStep.set(loopedStep);
        this.visualPatternStep.set(patternStep);
        this.visualStepTime = time;
        this.visualStepDuration = stepDuration;
        this.currentBeat.set(loopedStep / this.stepsPerBeat());
      },
      Math.max(0, visualDelay)
    );
  }

  private scheduler() {
    if (this.audioAvailable && this.ctx.state !== 'running') return;
    while (
      this.nextNoteTime <
      this.ctx.currentTime + AudioEngineService.DEFAULT_LOOKAHEAD_SECONDS
    ) {
      // Read the tempo per step so a tempo map actually bends the timeline
      // instead of only changing the first step of the buffer.
      const tempoStep = this.playMode() === 'pattern' && !this.playbackLoopEnabled()
        ? this.currentStep % this.loopLengthSteps() : this.currentStep;
      const stepDuration = this.secondsBetweenSteps(
        tempoStep,
        tempoStep + 1,
      );
      this.handleTick(this.currentStep, this.nextNoteTime, stepDuration);
      if (!this.isPlaying()) break;
      this.nextNoteTime += stepDuration;
      if (!this.isCountIn()) {
        // handleTick wraps the display; the raw counter keeps independent
        // odd-length drum cycles running across the transport boundary.
        this.currentStep++;
      } else {
        this.currentStep++;
      }
    }
  }

  /**
   * Click voice per timbre. `bar`, `beat` and `sub` are the three accents;
   * the decay is short enough that fast subdivisions never smear together.
   */
  private static readonly CLICK_VOICES = {
    beep: { wave: 'sine', bar: 1000, beat: 600, sub: 480, decay: 0.06 },
    wood: { wave: 'square', bar: 1500, beat: 1120, sub: 900, decay: 0.03 },
    tick: { wave: 'sine', bar: 2400, beat: 1900, sub: 1600, decay: 0.018 },
  } as const;

  /**
   * One notated beat's worth of clicks: the beat itself plus every subdivision
   * inside it. Subdivisions are placed from the beat's own start time rather
   * than by counting sixteenth steps, so triplets land on an exact third of the
   * beat instead of being rounded onto the 16th grid.
   */
  private scheduleBeatClicks(
    step: number,
    time: number,
    stepDuration: number
  ): void {
    const beatDuration = Math.max(
      0.001,
      stepDuration * this.stepsPerNotatedBeatAt(step)
    );
    const division = CLICK_DIVISIONS_PER_BEAT[this.clickSubdivision()] ?? 1;
    const level = this.metronomeVolume();
    const isBarDownbeat = this.isMeterBarDownbeat(step);
    this.playMetronomeClick(
      time,
      isBarDownbeat,
      false,
      level,
      isBarDownbeat ? 'bar' : 'beat'
    );
    for (let index = 1; index < division; index++) {
      this.playMetronomeClick(
        time + (beatDuration * index) / division,
        false,
        false,
        level * AudioEngineService.CLICK_SUBDIVISION_LEVEL,
        'sub'
      );
    }
  }

  private playMetronomeClick(
    time: number,
    isDownbeat: boolean,
    force: boolean = false,
    levelOverride?: number,
    accent: 'bar' | 'beat' | 'sub' = isDownbeat ? 'bar' : 'beat'
  ) {
    if (!this.metronomeEnabled() && !force) return;
    this.resume();
    // A tick is scheduled with lookahead. When the main thread stalls (or a
    // tempo change re-times the beat already queued) the scheduled time can be
    // in the past, and starting an oscillator in the past delivers a clipped
    // double-click. Drop a fully stale beat and clamp the rest to now.
    if (time < this.ctx.currentTime - 0.05) return;
    const when = Math.max(time, this.ctx.currentTime);
    const level = Math.max(
      0.0001,
      Math.min(1, levelOverride ?? this.metronomeVolume())
    );
    const voice =
      AudioEngineService.CLICK_VOICES[this.clickSound()] ??
      AudioEngineService.CLICK_VOICES.beep;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = voice.wave;
    osc.frequency.setValueAtTime(voice[accent], when);
    // 2 ms attack: a clean click instead of a DC step at onset.
    env.gain.setValueAtTime(0, when);
    env.gain.setTargetAtTime(level, when + 0.002, 0.001);
    env.gain.exponentialRampToValueAtTime(0.0001, when + voice.decay);
    osc.connect(env);
    env.connect(this.ensureClickBus());
    osc.start(when);
    osc.stop(when + voice.decay + 0.02);
  }

  private ensureClickBus(): GainNode {
    if (!this.clickBus) {
      this.clickBus = this.ctx.createGain();
      this.clickBus.gain.value = 1;
      this.routeClickBus();
    }
    return this.clickBus;
  }

  /**
   * `mix` sends the click into the master chain like any other source.
   * `direct` gives it its own edge to the output, so the master fader, the
   * limiter and the mono check cannot change the click. It is not a second
   * headphone output — a browser exposes one context destination — which is
   * why the control says "Direct" rather than "Cue".
   */
  private routeClickBus(): void {
    if (!this.clickBus) return;
    try {
      this.clickBus.disconnect();
    } catch {
      /* never connected */
    }
    this.clickBus.connect(
      this.clickOutput() === 'direct' ? this.ctx.destination : this.masterGain
    );
  }

  /**
   * Replace the tempo map. The AudioWorklet owns the tick clock, so it needs
   * the map itself — the main-thread fallback scheduler asks `tempoAtStep()`.
   */
  setTempoMap(map: { step: number; bpm: number; curve?: 'step' | 'ramp' }[]): void {
    this.tempoMap = [...map]
      .filter((entry) => Number.isFinite(entry.step) && Number.isFinite(entry.bpm))
      .sort((a, b) => a.step - b.step);
    this.workletNode?.port.postMessage({
      type: 'SET_TEMPO_MAP',
      payload: this.tempoMap,
    });
  }

  /**
   * Tempo in force at an absolute song step. A `ramp` marker interpolates
   * continuously to the next marker; ordinary markers hold their value.
   */
  tempoAtStep(step: number): number {
    let bpm = this.tempo();
    let index = -1;
    for (let i = 0; i < this.tempoMap.length; i++) {
      if (this.tempoMap[i].step <= step) index = i;
      else break;
    }
    if (index < 0) return bpm;
    const marker = this.tempoMap[index];
    const next = this.tempoMap[index + 1];
    bpm = marker.bpm;
    if (marker.curve === 'ramp' && next && next.step > marker.step) {
      const progress = Math.max(0, Math.min(1, (step - marker.step) / (next.step - marker.step)));
      bpm = marker.bpm + (next.bpm - marker.bpm) * progress;
    }
    return bpm;
  }

  /** Elapsed arrangement time through the tempo map, in seconds. */
  secondsBetweenSteps(start: number, end: number): number {
    if (end <= start) return 0;
    const breakpoints = [
      start,
      ...this.tempoMap
        .map((marker) => marker.step)
        .filter((step) => step > start && step < end),
      end,
    ];
    let seconds = 0;
    for (let i = 0; i < breakpoints.length - 1; i++) {
      const from = breakpoints[i];
      const to = breakpoints[i + 1];
      const span = to - from;
      if (span <= 0) continue;
      // Integrate 1/BPM exactly across a linear ramp so splitting a span at
      // a clip or fade boundary cannot change its total duration.
      const marker = [...this.tempoMap]
        .reverse()
        .find((candidate) => candidate.step <= from);
      const fromBpm = Math.max(1, this.tempoAtStep(from));
      const toBpm = Math.max(1, this.tempoAtStep(to));
      seconds +=
        marker?.curve === 'ramp'
          ? tempoRampSeconds(span, fromBpm, toBpm, this.stepsPerBeat())
          : (span * 60) / fromBpm / this.stepsPerBeat();
    }
    return seconds;
  }

  getTempoMap(): { step: number; bpm: number; curve?: 'step' | 'ramp' }[] {
    return this.tempoMap.map((marker) => ({ ...marker }));
  }

  /**
   * Replace the song meter map. The map is pinned to absolute song steps so a
   * meter change survives timeline edits elsewhere. An empty map falls back to
   * the transport's global time signature.
   */
  setMeterMap(map: { step: number; beats: number; unit: number }[]): void {
    this.meterMap = [...map]
      .filter(
        (entry) =>
          entry &&
          Number.isFinite(entry.step) &&
          Number.isFinite(entry.beats) &&
          Number.isFinite(entry.unit),
      )
      .map((entry) => {
        const rawUnit = Math.round(entry.unit);
        return {
          step: Math.max(0, Math.round(entry.step)),
          beats: Math.min(16, Math.max(1, Math.round(entry.beats))),
          unit: [2, 4, 8, 16].includes(rawUnit) ? rawUnit : 4,
        };
      })
      .sort((a, b) => a.step - b.step);
    this.applyMeterAtStep(this.currentStep);
  }

  getMeterMap(): { step: number; beats: number; unit: number }[] {
    return this.meterMap.map((marker) => ({ ...marker }));
  }

  /** Meter in force at an absolute song step. */
  meterAtStep(step: number): { beats: number; unit: number } {
    const marker = this.meterMarkerAtStep(step);
    if (marker) return { beats: marker.beats, unit: marker.unit };
    const signature = this.timeSignature();
    return { beats: signature.beats, unit: signature.unit };
  }

  /** Steps in one notated bar at this song position. */
  stepsPerBarAt(step: number): number {
    const meter = this.meterAtStep(step);
    return meter.beats * Math.max(1, Math.round(16 / meter.unit));
  }

  /** Steps in one notated beat at this song position. */
  stepsPerNotatedBeatAt(step: number): number {
    return Math.max(1, Math.round(16 / this.meterAtStep(step).unit));
  }

  /** Start step of a bar under the meter map. Fractional bars are supported. */
  stepAtBar(bar: number): number {
    if (!Number.isFinite(bar) || bar <= 0) return 0;
    const whole = Math.floor(bar);
    let step = 0;
    for (let index = 0; index < whole; index++) step = this.nextBarStep(step);
    if (bar > whole) {
      const next = this.nextBarStep(step);
      step += (next - step) * (bar - whole);
    }
    return Math.round(step);
  }

  /** Integer bar containing a step. */
  barAtStep(step: number): number {
    if (!(step > 0)) return 0;
    let bar = 0;
    let start = 0;
    while (start < step) {
      const next = this.nextBarStep(start);
      if (next <= start) break;
      if (step < next) return bar;
      start = next;
      bar++;
    }
    return bar;
  }

  /** Fractional bar position, including the current bar's progress. */
  barPositionAtStep(step: number): number {
    if (!(step > 0)) return 0;
    const bar = this.barAtStep(step);
    const start = this.stepAtBar(bar);
    const next = this.nextBarStep(start);
    return bar + (step - start) / Math.max(1, next - start);
  }

  /** Bars needed to cover an exclusive end step (minimum one). */
  barCountForStep(step: number): number {
    return step > 0 ? this.barAtStep(step - 1) + 1 : 1;
  }

  /** Steps covered by a bar length, respecting every meter change inside it. */
  stepsForBars(startBar: number, bars: number): number {
    if (!(bars > 0)) return 0;
    if (!Number.isFinite(bars)) return Number.POSITIVE_INFINITY;
    return Math.max(0, this.stepAtBar(startBar + bars) - this.stepAtBar(startBar));
  }

  /** Next bar boundary, capped by a meter marker so it always starts a bar. */
  private nextBarStep(step: number): number {
    const natural = step + this.stepsPerBarAt(step);
    const nextMeter = (this.meterMap ?? []).find((marker) => marker.step > step);
    return nextMeter && nextMeter.step < natural ? nextMeter.step : natural;
  }

  /** First step of the meter region containing this position. */
  private meterOriginStep(step: number): number {
    return this.meterMarkerAtStep(step)?.step ?? 0;
  }

  isMeterBarDownbeat(step: number): boolean {
    const origin = this.meterOriginStep(step);
    return (step - origin) % this.stepsPerBarAt(step) === 0;
  }

  isMeterBeatDownbeat(step: number): boolean {
    const origin = this.meterOriginStep(step);
    return (step - origin) % this.stepsPerNotatedBeatAt(step) === 0;
  }

  /** Update the transport readout as playback crosses a meter marker. */
  applyMeterAtStep(step: number): void {
    const marker = this.meterMarkerAtStep(step);
    if (!marker) return;
    const current = this.timeSignature();
    if (current.beats !== marker.beats || current.unit !== marker.unit) {
      this.timeSignature.set({ beats: marker.beats, unit: marker.unit });
    }
  }

  private meterMarkerAtStep(
    step: number,
  ): { step: number; beats: number; unit: number } | undefined {
    let found: { step: number; beats: number; unit: number } | undefined;
    for (const marker of this.meterMap ?? []) {
      if (marker.step <= step) found = marker;
      else break;
    }
    return found;
  }

  /**
   * Commit a tempo with one-decimal precision (20-300 BPM).
   *
   * Tempo used to be edited straight through the signal, which left the
   * AudioWorklet tick clock running at the old BPM until the next start.
   * Everything (nudge buttons, presets, typed values, automation lanes) now
   * lands on this signal, and the effect below pushes the value to the clock,
   * so a tempo change is heard immediately instead of after a restart.
   */
  setTempo(bpm: number): number {
    if (!Number.isFinite(bpm)) return this.tempo();
    const clamped = Math.min(300, Math.max(20, Math.round(bpm * 10) / 10));
    this.tempo.set(clamped);
    return clamped;
  }

  stepsPerBeat() {
    return 4;
  }

  /**
   * Notated meter of the bar. The sequencer grid stays 16th-note steps
   * (`stepsPerBeat()` = 4 per quarter); the meter only changes how many
   * steps make a bar, how beats are grouped, and how the metronome accents.
   */
  public timeSignature = signal({ beats: 4, unit: 4 });

  beatsPerBar(): number {
    return Math.max(1, Math.round(this.timeSignature().beats));
  }

  /** 16th steps in one notated beat: 4 in 4/4, 2 in 6/8, 8 in 2/2. */
  stepsPerNotatedBeat(): number {
    const unit = Math.max(1, Math.round(this.timeSignature().unit));
    return Math.max(1, Math.round(16 / unit));
  }

  stepsPerBar(): number {
    return this.beatsPerBar() * this.stepsPerNotatedBeat();
  }

  /** Seconds in one notated bar at a tempo (defaults to the live tempo). */
  barSeconds(bpm: number = this.tempo()): number {
    const unit = Math.max(1, Math.round(this.timeSignature().unit));
    return this.beatsPerBar() * (60 / Math.max(1, bpm)) * (4 / unit);
  }

  /** Clamp and commit the meter; returns the value actually stored. */
  setTimeSignature(beats: number, unit: number) {
    const safeBeats = Math.min(16, Math.max(1, Math.round(Number(beats) || 4)));
    const rawUnit = Math.round(Number(unit) || 4);
    const safeUnit = [2, 4, 8, 16].includes(rawUnit) ? rawUnit : 4;
    this.timeSignature.set({ beats: safeBeats, unit: safeUnit });
    return this.timeSignature();
  }

  /**
   * Fractional transport position, in 16th steps, at an AudioContext time.
   *
   * Recording alignment cannot use `visualStep` alone: it only changes once
   * per step and the playhead reaches a step on the audio clock, not when a
   * UI timer runs. This walks from the last step the visual playhead stands
   * for, using that step's real start time and duration, then maps the result
   * through the same loop/song/pattern transform the scheduler uses.
   *
   * A negative result is pre-roll before the transport's first scheduled step
   * — the shape a capture sees when it starts during the start lookahead.
   */
  transportStepAt(contextTime: number = this.ctx.currentTime): number {
    // Count-in does not advance the visual playhead yet; an armed pass starts
    // at the playhead it shows, not a whole count-in later.
    if (!this.isPlaying() || this.isCountIn()) return this.visualStep();
    const stepDuration =
      this.visualStepDuration > 0
        ? this.visualStepDuration
        : this.secondsBetweenSteps(this.currentStep, this.currentStep + 1);
    const position =
      this.visualStep() + (contextTime - this.visualStepTime) / stepDuration;
    return this.mapTransportPosition(position);
  }

  /** Map a fractional raw song position to the displayed step (see handleTick). */
  private mapTransportPosition(position: number): number {
    if (position < 0) return position;
    const loopStart = this.playbackLoopStart();
    const loopEnd = this.playbackLoopEnd();
    const hasRegion =
      loopStart !== null && loopEnd !== null && loopEnd > loopStart;
    if (this.playbackLoopEnabled()) {
      const start = hasRegion ? loopStart! : 0;
      const end = hasRegion
        ? loopEnd!
        : this.playMode() === 'song'
          ? this.songLengthSteps()
          : this.loopLengthSteps();
      const span = Math.max(1, end - start);
      return start + (((position - start) % span + span) % span);
    }
    if (this.playMode() === 'song') return position;
    const length = Math.max(1, this.loopLengthSteps());
    return ((position % length) + length) % length;
  }

  private createDeck(id: DeckId): DeckChannel {
    const gains: any = {};
    ['drums', 'bass', 'instrumental', 'other', 'vocals'].forEach((s) => {
      gains[s] = this.ctx.createGain();
      gains[s].gain.value = 1;
    });

    // ── Deck FX insert bus ───────────────────────────────────────
    // echo (delay + feedback), chorus (LFO-modulated flanger delay) and
    // phaser (allpass cascade swept by an LFO) mix dry/wet into the deck
    // signal between the filter and the panner. Wet gains start at 0 so
    // the chain is silent until setDeckAdvancedFx() drives it.
    const fxIn = this.ctx.createGain();
    const fxDry = this.ctx.createGain();
    const fxSum = this.ctx.createGain();
    const fxDelay = this.ctx.createDelay(1.0);
    const fxDelayFb = this.ctx.createGain();
    const fxDelayWet = this.ctx.createGain();
    const fxFlanger = this.ctx.createDelay(0.02);
    const fxFlangerLfo = this.ctx.createOscillator();
    const fxFlangerDepth = this.ctx.createGain();
    const fxFlangerWet = this.ctx.createGain();
    const fxPhaser: BiquadFilterNode[] = Array.from({ length: 4 }, () =>
      this.ctx.createBiquadFilter()
    );
    const fxPhaserLfo = this.ctx.createOscillator();
    const fxPhaserDepth = this.ctx.createGain();
    const fxPhaserWet = this.ctx.createGain();

    const deck: DeckChannel = {
      id,
      buffer: null,
      sources: {},
      gains,
      eqLow: this.ctx.createBiquadFilter(),
      eqMid: this.ctx.createBiquadFilter(),
      eqHigh: this.ctx.createBiquadFilter(),
      filter: this.ctx.createBiquadFilter(),
      pan: this.ctx.createStereoPanner(),
      channelGain: this.ctx.createGain(),
      gain: this.ctx.createGain(),
      sendA: this.ctx.createGain(),
      sendB: this.ctx.createGain(),
      cueGain: this.ctx.createGain(),
      analyser: this.ctx.createAnalyser(),
      isPlaying: false,
      scratchMonitor: false,
      startTime: 0,
      playToken: 0,
      pauseOffset: 0,
      rate: 1.0,
      keyLock: false,
      isCueing: false,
      loopStart: 0,
      loopEnd: 0,
      stems: null,
      loopEnabled: false,
      slipEnabled: false,
      slipActive: false,
      slipStartTime: 0,
      slipStartOffset: 0,
      hotCues: new Array(8).fill(null),
      peaks: new Float32Array(0),
      fxIn,
      fxDry,
      fxSum,
      fxDelay,
      fxDelayFb,
      fxDelayWet,
      fxFlanger,
      fxFlangerLfo,
      fxFlangerDepth,
      fxFlangerWet,
      fxPhaser,
      fxPhaserLfo,
      fxPhaserDepth,
      fxPhaserWet,
    };
    deck.eqLow.type = 'lowshelf';
    deck.eqLow.frequency.value = 250;
    deck.eqMid.type = 'peaking';
    deck.eqMid.frequency.value = 1000;
    deck.eqHigh.type = 'highshelf';
    deck.eqHigh.frequency.value = 4000;
    deck.filter.type = 'lowpass';
    deck.filter.frequency.value = 20000;

    // Sends are pre-fader taps into the master return buses. A fresh
    // createGain() defaults to unity, which would double the deck through
    // the returns on top of the main path — zero them explicitly so the
    // FX wash only appears when a reverb/rotate mode drives them.
    deck.sendA.gain.value = 0;
    deck.sendB.gain.value = 0;

    fxIn.gain.value = 1;
    fxDry.gain.value = 1;
    fxSum.gain.value = 1;
    fxDelay.delayTime.value = 0.35;
    fxDelayFb.gain.value = 0.35;
    fxDelayWet.gain.value = 0;
    fxFlanger.delayTime.value = 0.004;
    fxFlangerLfo.frequency.value = 0.25;
    fxFlangerDepth.gain.value = 0.0015;
    fxFlangerWet.gain.value = 0;
    fxPhaser.forEach((f, i) => {
      f.type = 'allpass';
      f.frequency.value = 320 * Math.pow(2.2, i);
      f.Q.value = 1.2;
    });
    fxPhaserLfo.frequency.value = 0.3;
    fxPhaserDepth.gain.value = 720;
    fxPhaserWet.gain.value = 0;

    fxIn.connect(fxDry);
    fxIn.connect(fxDelay);
    fxDelay.connect(fxDelayFb);
    fxDelayFb.connect(fxDelay);
    fxDelay.connect(fxDelayWet);
    fxDelayWet.connect(fxSum);
    fxIn.connect(fxFlanger);
    fxFlanger.connect(fxFlangerWet);
    fxFlangerWet.connect(fxSum);
    fxIn.connect(fxPhaser[0]);
    fxPhaser[0].connect(fxPhaser[1]);
    fxPhaser[1].connect(fxPhaser[2]);
    fxPhaser[2].connect(fxPhaser[3]);
    fxPhaser[3].connect(fxPhaserWet);
    fxPhaserWet.connect(fxSum);
    fxDry.connect(fxSum);
    fxSum.connect(deck.pan);
    fxFlangerLfo.connect(fxFlangerDepth);
    fxFlangerDepth.connect(fxFlanger.delayTime);
    fxPhaserLfo.connect(fxPhaserDepth);
    fxPhaser.forEach((f) => fxPhaserDepth.connect(f.frequency));
    fxFlangerLfo.start();
    fxPhaserLfo.start();

    // ── Deck signal chain ───────────────────────────────────────
    // Stems (sources) → per-stem gains → EQ → filter → FX bus → pan →
    // fader → analyser → master. Pre-fader taps feed the A/B send returns
    // and the CUE (headphone) bus. Crossfader + hamster live on the fader
    // gain.
    // The per-stem gains are the deck's input stage — route them into the
    // EQ first, or the sources feed dangling nodes and the turntable is
    // silent (scratch included).
    Object.values(deck.gains).forEach((g) => g.connect(deck.eqLow));
    deck.eqLow.connect(deck.eqMid);
    deck.eqMid.connect(deck.eqHigh);
    deck.eqHigh.connect(deck.filter);
    deck.filter.connect(fxIn); // (patched FX bus)
    deck.filter.connect(deck.sendA);
    deck.filter.connect(deck.sendB);
    deck.filter.connect(deck.cueGain);
    deck.sendA.connect(this.sendAReturn);
    deck.sendB.connect(this.sendBReturn);
    deck.cueGain.gain.value = 0;
    deck.cueGain.connect(this.ctx.destination);
    deck.channelGain.gain.value = 1;
    deck.pan.connect(deck.channelGain);
    deck.channelGain.connect(deck.gain);
    deck.gain.connect(deck.analyser);
    deck.analyser.connect(this.masterGain);

    deck.fxIn = fxIn;
    deck.fxDry = fxDry;
    deck.fxSum = fxSum;
    deck.fxDelay = fxDelay;
    deck.fxDelayFb = fxDelayFb;
    deck.fxDelayWet = fxDelayWet;
    deck.fxFlanger = fxFlanger;
    deck.fxFlangerLfo = fxFlangerLfo;
    deck.fxFlangerDepth = fxFlangerDepth;
    deck.fxFlangerWet = fxFlangerWet;
    deck.fxPhaser = fxPhaser;
    deck.fxPhaserLfo = fxPhaserLfo;
    deck.fxPhaserDepth = fxPhaserDepth;
    deck.fxPhaserWet = fxPhaserWet;
    return deck;
  }

  getDeck(id: DeckId) {
    return id === 'A' ? this.deckA : this.deckB;
  }
  stopDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck) return;
    deck.isPlaying = false;
    this.clearDeckFx(id);
    Object.values(deck.sources).forEach((s) => {
      if (s) {
        try {
          s.stop();
        } catch { /* ignore */ }
      }
    });
    deck.sources = {};
  }

  /**
   * Real deck playback. Creates per-stem AudioBufferSourceNodes (or a single TAP
   * full-mix source when no stems are loaded) and starts them from the deck's
   * current `pauseOffset`. Position is derived from `startTime` + wall-clock
   * elapsed so the UI can poll cheaply without extra scheduling state.
   */
  playDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer) return;
    if (deck.isPlaying) return;

    // Re-engaging playback resolves a slip (scratch) back to the ghost playhead.
    if (deck.slipActive) {
      deck.pauseOffset =
        deck.slipStartOffset +
        (this.ctx.currentTime - deck.slipStartTime) * Math.max(0, deck.rate);
      deck.slipActive = false;
    }

    this.stopDeck(id);
    this.stopScratchTexture(id);
    // Transport playback supersedes a platter monitor.
    deck.scratchMonitor = false;
    this.resume();

    const buffer = deck.buffer;
    const safeRate = Number.isFinite(deck.rate) ? deck.rate : 1;
    const pos = Math.max(
      0,
      Math.min(deck.pauseOffset, Math.max(0, buffer.duration - 0.001))
    );
    const now = this.ctx.currentTime;
    // `getDeckProgress` is pauseOffset + elapsed, so the anchor is "now": an
    // offset startTime here counted the seek twice and reported 2x position.
    deck.pauseOffset = pos;
    deck.startTime = now;
    deck.isPlaying = true;
    const playToken = ++deck.playToken;

    const stems = deck.stems;
    const hasStems = !!(
      stems &&
      (stems.vocals || stems.drums || stems.bass || stems.instrumental || stems.other)
    );
    const stemsToPlay: (keyof Stems)[] = hasStems
      ? (['vocals', 'drums', 'bass', 'instrumental', 'other'] as (keyof Stems)[]).filter(
          (s) => !!stems![s]
        )
      : ['other'];

    stemsToPlay.forEach((stem, index) => {
      const stemGain = deck.gains[stem];
      if (!stemGain) return;
      const src = this.ctx.createBufferSource();
      src.buffer = stems && stems[stem] ? stems[stem]! : buffer;
      src.playbackRate.value = safeRate;
      src.detune.value = deck.keyLock
        ? -1200 * Math.log2(Math.max(0.001, Math.abs(safeRate) || 1))
        : 0;
      if (deck.loopEnabled && deck.loopEnd > deck.loopStart) {
        src.loop = true;
        src.loopStart = deck.loopStart;
        src.loopEnd = deck.loopEnd;
      }
      src.connect(stemGain);
      src.start(now, pos);
      deck.sources[stem] = src;

      // Natural-end detection on the last scheduled source. Manual stops set
      // isPlaying = false first, so this only fires on real track ends.
      if (index === stemsToPlay.length - 1) {
        src.onended = () => {
          // A seek or cue jump stops this source on purpose; that `ended` must
          // not report the deck as finished once new playback has started.
          if (playToken !== deck.playToken) return;
          if (!deck.isPlaying) return;
          if (deck.loopEnabled) return;
          deck.isPlaying = false;
          deck.pauseOffset = deck.loopEnd || buffer.duration;
          deck.sources = {};
        };
      }
    });
  }

  pauseDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.isPlaying) return;
    this.clearDeckFx(id);
    const progress = this.getDeckProgress(id);
    deck.pauseOffset = progress.position;
    if (deck.slipEnabled) {
      // Freeze the ghost playhead while the platter is held.
      deck.slipActive = true;
      deck.slipStartTime = this.ctx.currentTime;
      deck.slipStartOffset = deck.pauseOffset;
    }
    this.stopDeck(id);
    deck.scratchMonitor = false;
  }

  seekDeck(id: DeckId, pos: number) {
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer) return;
    const duration = deck.buffer.duration;
    // With a loop engaged, keep the playhead inside the loop region.
    const upper =
      deck.loopEnabled && deck.loopEnd > deck.loopStart
        ? Math.min(duration, deck.loopEnd)
        : duration;
    const safe = Number.isFinite(pos)
      ? Math.max(0, Math.min(pos, upper))
      : 0;
    deck.pauseOffset = safe;
    if (deck.isPlaying) {
      this.stopDeck(id);
      this.playDeck(id);
    } else if (deck.scratchMonitor) {
      // The hand moved the groove: re-cue the monitor so the scrub is heard.
      this.startScratchMonitorSource(id);
    }
  }

  getDeckProgress(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer) {
      return { position: 0, duration: 0, isPlaying: false, slipPosition: 0 };
    }
    const duration = deck.buffer.duration;
    let position = deck.isPlaying
      ? deck.pauseOffset +
        (this.ctx.currentTime - deck.startTime) * (deck.rate || 0)
      : deck.pauseOffset;

    // Wrap the playhead inside the active loop region for display purposes.
    if (
      deck.loopEnabled &&
      deck.loopEnd > deck.loopStart &&
      position >= deck.loopEnd
    ) {
      const span = deck.loopEnd - deck.loopStart;
      position = deck.loopStart + ((position - deck.loopStart) % span);
    }
    position = Math.max(0, Math.min(position, duration));

    let slipPosition = position;
    if (deck.slipActive) {
      slipPosition =
        deck.slipStartOffset +
        (this.ctx.currentTime - deck.slipStartTime) * Math.max(0, deck.rate);
    }
    return {
      position,
      duration,
      isPlaying: deck.isPlaying,
      slipPosition,
    };
  }

  getDeckLevel(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer) return 0;
    const data = new Float32Array(deck.analyser.fftSize);
    deck.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    return Math.min(1, Math.sqrt(sum / data.length) * 3);
  }

  getDeckWaveformData(id: DeckId) {
    const deck = this.getDeck(id);
    return deck?.peaks ?? new Float32Array(0);
  }
  setDeckGain(id: DeckId, val: number) {
    const deck = this.getDeck(id);
    if (deck)
      deck.channelGain.gain.setTargetAtTime(
        val,
        this.ctx.currentTime,
        0.01
      );
  }
  setDeckRate(id: DeckId, rate: number, sync: boolean = false) {
    const deck = this.getDeck(id);
    if (!deck) return;
    const safeRate = Number.isFinite(rate)
      ? Math.max(-2, Math.min(2, rate))
      : 1;
    // Re-anchor first: getDeckProgress scales elapsed time by the live rate, so
    // changing pitch without re-anchoring would jump the playhead.
    if (deck.isPlaying && deck.buffer) {
      const progress = this.getDeckProgress(id).position;
      deck.pauseOffset = progress;
      deck.startTime = this.ctx.currentTime;
    }
    deck.rate = safeRate;
    // The engine treats `sync` as key-lock: preserve pitch by compensating
    // the source detune (classic tape-speed + pitch-correction model).
    deck.keyLock = sync;
    const detune = sync
      ? -1200 * Math.log2(Math.max(0.001, Math.abs(safeRate) || 1))
      : 0;
    Object.values(deck.sources).forEach((s) => {
      if (!s) return;
      s.playbackRate.value = safeRate;
      s.detune.value = detune;
    });
  }

  setDeckLoop(id: DeckId, enabled: boolean) {
    const deck = this.getDeck(id);
    if (!deck) return;
    deck.loopEnabled = enabled;
    if (!enabled) {
      deck.loopStart = 0;
      deck.loopEnd = deck.buffer ? deck.buffer.duration : 0;
    }
    Object.values(deck.sources).forEach((s) => {
      if (!s) return;
      s.loop = enabled;
      if (enabled && deck.loopEnd > deck.loopStart) {
        s.loopStart = deck.loopStart;
        s.loopEnd = deck.loopEnd;
      }
    });
  }

  /**
   * Start the audible platter monitor for a deck that is being held.
   *
   * A platter grab stops the transport (so a slip scratch can resolve back to
   * the ghost playhead), which also stops every buffer source — and a scratch
   * on a stopped graph is silent. The monitor plays the deck's own buffer from
   * the current playhead *without* touching `isPlaying`, so `scratch()` and
   * `seekDeck()` modulate real audio while the hand is on the vinyl. Release
   * with `endScratchMonitor()`, which leaves the needle where the hand let go.
   */
  beginScratchMonitor(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck) return;
    void this.resume();
    // The hand takes the record. A running transport is superseded here, so
    // freeze the playhead where the audio actually is and invalidate the
    // stopped sources' `ended` callbacks — otherwise the deck keeps drifting
    // on the wall clock (a doubled anchor) and reports the end of the track
    // while a hand is still on the vinyl.
    if (deck.isPlaying) {
      deck.pauseOffset = this.getDeckProgress(id).position;
      deck.isPlaying = false;
    }
    deck.playToken++;
    deck.scratchMonitor = true;
    // The contact transient is the tactile part of touching a record. It also
    // gives an empty platter a voice; a loaded deck follows with the real
    // groove monitor below.
    this.playScratchContact(id);
    if (deck.buffer) this.startScratchMonitorSource(id);
    else this.startScratchTexture(id);
  }

  /** Stop the platter monitor, keeping the playhead where it was left. */
  endScratchMonitor(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.scratchMonitor) return;
    this.stopDeckSources(deck);
    this.stopScratchTexture(id);
    deck.scratchMonitor = false;
  }

  /**
   * Single full-mix source for the platter monitor, cued at `pauseOffset` and
   * running at the deck's current rate (negative while scratching backwards).
   * It enters the graph through the `other` stem gain, so the scratch respects
   * the channel EQ, filter, FX, pan and fader like any other deck audio.
   */
  private startScratchMonitorSource(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer || !deck.scratchMonitor) return;
    this.stopDeckSources(deck);
    const buffer = deck.buffer;
    const rate = Number.isFinite(deck.rate) && deck.rate !== 0 ? deck.rate : 1;
    const pos = Math.max(
      0,
      Math.min(deck.pauseOffset, Math.max(0, buffer.duration - 0.001))
    );
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const target = deck.gains.other ?? deck.gains.instrumental ?? deck.gains.drums;
    src.connect(target ?? deck.eqLow);
    src.start(this.ctx.currentTime, pos);
    deck.sources = { other: src };
  }

  private stopDeckSources(deck: DeckChannel) {
    Object.values(deck.sources).forEach((s) => {
      if (!s) return;
      try {
        s.stop();
      } catch { /* ignore */ }
    });
    deck.sources = {};
  }

  /** Where a scratch texture enters the deck so it follows EQ and fader. */
  private scratchTarget(deck: DeckChannel): AudioNode {
    return (
      deck.gains.other ??
      deck.gains.instrumental ??
      deck.gains.drums ??
      deck.eqLow
    );
  }

  private getScratchNoiseBuffer(): AudioBuffer {
    if (this.scratchNoiseBuffer) return this.scratchNoiseBuffer;
    const frames = Math.max(128, Math.round(this.ctx.sampleRate * 0.25));
    const buffer = this.ctx.createBuffer(1, frames, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let filtered = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      filtered = filtered * 0.55 + white * 0.45;
      data[i] = filtered;
    }
    this.scratchNoiseBuffer = buffer;
    return buffer;
  }

  /** A short filtered tick when a hand lands on the vinyl. */
  private playScratchContact(id: DeckId): void {
    const deck = this.getDeck(id);
    if (!deck) return;
    const now = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    source.buffer = this.getScratchNoiseBuffer();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2400;
    filter.Q.value = 0.9;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.scratchTarget(deck));
    source.start(now);
    source.stop(now + 0.06);
  }

  /**
   * Empty platters still need to answer the hand. A band-passed noise loop is
   * gain-gated by scratch velocity, so a still finger is silent and a fast
   * scrub opens up into a dry vinyl hiss.
   */
  private startScratchTexture(id: DeckId): void {
    if (this.scratchTextures[id]) return;
    const deck = this.getDeck(id);
    if (!deck) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.getScratchNoiseBuffer();
    source.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1200;
    filter.Q.value = 0.7;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.scratchTarget(deck));
    source.start();
    this.scratchTextures[id] = { source, filter, gain };
  }

  private updateScratchTexture(id: DeckId, delta: number): void {
    const voice = this.scratchTextures[id];
    if (!voice) return;
    const speed = Number.isFinite(delta)
      ? Math.max(0, Math.min(1, Math.abs(delta)))
      : 0;
    const now = this.ctx.currentTime;
    voice.gain.gain.setTargetAtTime(
      speed < 0.01 ? 0 : 0.03 + speed * 0.12,
      now,
      0.015,
    );
    voice.filter.frequency.setTargetAtTime(900 + speed * 2400, now, 0.02);
  }

  private stopScratchTexture(id: DeckId): void {
    const voice = this.scratchTextures[id];
    if (!voice) return;
    delete this.scratchTextures[id];
    try {
      voice.source.stop();
    } catch { /* ignore */ }
  }

  /**
   * Beat-quantized loop region — enables a loop between `start` and `end`
   * seconds and keeps any running playback inside the region. Powers the
   * DJ booth's loop-length presets (1/8, 1/4, 1/2, 1, 2, 4, 8 beats).
   */
  setDeckLoopRegion(id: DeckId, start: number, end: number): void { // TAP
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer) return;
    const dur = deck.buffer.duration;
    const s = Number.isFinite(start) ? Math.max(0, Math.min(start, dur)) : 0;
    const e = Number.isFinite(end)
      ? Math.max(s + 0.01, Math.min(end, dur))
      : dur;
    // Read the playhead before the loop is engaged: progress is reported
    // wrapped inside the region once loopEnabled is set, so the real offset of
    // a parked deck would look like it was already inside.
    const pos = this.getDeckProgress(id).position;
    deck.loopStart = s;
    deck.loopEnd = e;
    deck.loopEnabled = true;
    Object.values(deck.sources).forEach((src) => {
      if (!src) return;
      src.loop = true;
      src.loopStart = s;
      src.loopEnd = e;
    });
    // Keep the live playhead inside the loop region. A parked deck has to be
    // re-cued too — otherwise the loop is engaged outside its own bounds and
    // the first press of play never repeats.
    if (pos < s || pos >= e) this.seekDeck(id, s);
  }

  /**
   * Loop length effect — halve (`÷2`) or double (`×2`) the active loop region
   * while holding its in-point steady. Returns false when no region is engaged
   * so the caller can report the miss instead of silently doing nothing.
   */
  scaleDeckLoop(id: DeckId, factor: number): boolean {
    const deck = this.getDeck(id);
    if (!deck || !deck.buffer) return false;
    if (!Number.isFinite(factor) || factor <= 0) return false;
    if (!deck.loopEnabled || deck.loopEnd <= deck.loopStart) return false;
    const duration = deck.buffer.duration;
    const start = deck.loopStart;
    const span = Math.max(
      MIN_LOOP_SECONDS,
      (deck.loopEnd - start) * factor
    );
    const end = Math.max(
      start + MIN_LOOP_SECONDS,
      Math.min(duration, start + span)
    );
    this.setDeckLoopRegion(id, start, end);
    return true;
  }

  /** Release the deck's loop and restore full-track playback bounds. */
  clearDeckLoop(id: DeckId): void {
    const deck = this.getDeck(id);
    if (!deck) return;
    deck.loopEnabled = false;
    deck.loopStart = 0;
    deck.loopEnd = deck.buffer ? deck.buffer.duration : 0;
    Object.values(deck.sources).forEach((src) => {
      if (src) src.loop = false;
    });
  }

  setSlipMode(id: DeckId, enabled: boolean) {
    const deck = this.getDeck(id);
    if (!deck) return;
    if (deck.slipEnabled && !enabled && deck.slipActive) {
      // Disabling slip resolves the ghost playhead back into the real one.
      deck.pauseOffset =
        deck.slipStartOffset +
        (this.ctx.currentTime - deck.slipStartTime) * Math.max(0, deck.rate);
      deck.slipActive = false;
    }
    deck.slipEnabled = enabled;
  }

  setDeckStemGain(id: DeckId, stem: string, gain: number) {
    const deck = this.getDeck(id);
    if (deck && (deck.gains as any)[stem]) {
      (deck.gains as any)[stem].gain.setTargetAtTime(
        gain,
        this.ctx.currentTime,
        0.01
      );
    }
  }

  setDeckCue(id: DeckId, active: boolean) {
    const deck = this.getDeck(id);
    if (!deck) return;
    deck.isCueing = active;
    // Pre-fader headphone tap on the deck's cue bus.
    deck.cueGain.gain.setTargetAtTime(
      active ? 0.9 : 0,
      this.ctx.currentTime,
      0.01
    );
  }
  loadDeck(id: DeckId, buffer: AudioBuffer) {
    const deck = this.getDeck(id);
    if (!deck || !buffer) return;
    this.stopDeck(id);
    this.stopScratchTexture(id);
    deck.scratchMonitor = false;
    deck.buffer = buffer;
    deck.pauseOffset = 0;
    deck.rate = 1;
    deck.keyLock = false;
    deck.isCueing = false;
    deck.loopEnabled = false;
    deck.loopStart = 0;
    deck.loopEnd = buffer.duration;
    deck.slipEnabled = false;
    deck.slipActive = false;
    deck.hotCues = new Array(8).fill(null);
    deck.peaks = this.computeDeckPeaks(buffer);
    Object.keys(deck.gains).forEach((k) => {
      deck.gains[k as keyof Stems].gain.setTargetAtTime(
        1,
        this.ctx.currentTime,
        0.01
      );
    });
    deck.channelGain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.01);
    deck.gain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.01);
    deck.cueGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
  }

  /**
   * Eject the record: stop every source and drop the buffer so nothing can
   * replay it. The channel strip (EQ, filter, fader) is left where the DJ set
   * it, exactly like pulling a record off a live channel.
   */
  unloadDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck) return;
    this.stopDeck(id);
    this.stopScratchTexture(id);
    deck.scratchMonitor = false;
    deck.buffer = null;
    deck.peaks = new Float32Array(0);
    deck.pauseOffset = 0;
    deck.rate = 1;
    deck.isPlaying = false;
    deck.isCueing = false;
    deck.loopEnabled = false;
    deck.loopStart = 0;
    deck.loopEnd = 0;
    deck.hotCues = new Array(8).fill(null);
    deck.slipEnabled = false;
    deck.slipActive = false;
  }

  setHotCue(id: DeckId, slot: number) {
    const deck = this.getDeck(id);
    if (!deck || slot < 0 || slot >= deck.hotCues.length) return;
    deck.hotCues[slot] = this.getDeckProgress(id).position;
  }

  clearHotCue(id: DeckId, slot: number) {
    const deck = this.getDeck(id);
    if (!deck || slot < 0 || slot >= deck.hotCues.length) return;
    deck.hotCues[slot] = null;
  }

  jumpToHotCue(id: DeckId, slot: number) {
    const deck = this.getDeck(id);
    const pos = deck?.hotCues[slot];
    if (deck && pos !== undefined && pos !== null) {
      this.seekDeck(id, pos);
      if (!deck.isPlaying) this.playDeck(id);
    }
  }
  setDeckEq(id: DeckId, high: number, mid: number, low: number) {
    const deck = this.getDeck(id);
    if (!deck) return;
    const now = this.ctx.currentTime;
    deck.eqHigh.gain.setTargetAtTime((high - 1) * 12, now, 0.02);
    deck.eqMid.gain.setTargetAtTime((mid - 1) * 12, now, 0.02);
    deck.eqLow.gain.setTargetAtTime((low - 1) * 12, now, 0.02);
  }

  setDeckFilter(id: DeckId, freq: number) {
    const deck = this.getDeck(id);
    if (!deck) return;
    deck.filter.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.02);
  }

  setDeckFilterMode(id: DeckId, type: BiquadFilterType) {
    const deck = this.getDeck(id);
    if (!deck) return;
    deck.filter.type = type;
  }
  setDeckSend(id: DeckId, send: 'A' | 'B', gain: number) {
    const deck = this.getDeck(id);
    if (!deck) return;
    const node = send === 'A' ? deck.sendA : deck.sendB;
    const safe = Number.isFinite(gain) ? Math.max(0, Math.min(1.5, gain)) : 0;
    node.gain.setTargetAtTime(safe, this.ctx.currentTime, 0.01);
  }

  /** Momentary platter nudge — directly overrides live source playback rates. */
  scratch(id: DeckId, delta: number) {
    const deck = this.getDeck(id);
    if (!deck) return;
    if (!deck.buffer) {
      this.updateScratchTexture(id, delta);
      return;
    }
    const speed = Number.isFinite(delta)
      ? Math.max(-2, Math.min(2, delta * 4))
      : 0;
    Object.values(deck.sources).forEach((s) => {
      if (s) s.playbackRate.value = speed;
    });
  }

  /** BRAKE — exponential rate decay to a halt, then pause. */
  brakeDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.isPlaying) return;
    this.clearDeckFx(id);
    const baseRate = Math.max(0.25, Math.abs(deck.rate) || 1);
    const started = this.ctx.currentTime;
    const interval = setInterval(() => {
      const t = (this.ctx.currentTime - started) / 1.6;
      if (t >= 1) {
        this.clearDeckFx(id);
        this.pauseDeck(id);
        this.setDeckRate(id, baseRate, deck.keyLock);
        return;
      }
      const rate = baseRate * Math.pow(1 - t, 2.2);
      this.setDeckRate(id, Math.max(0.001, rate), deck.keyLock);
    }, 30);
    this.pendingDeckFx.set(id, { interval });
  }

  /** SPINBACK — negative rate that decays toward zero, then resumes. */
  spinbackDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.isPlaying) return;
    this.clearDeckFx(id);
    const baseRate = Math.max(0.25, Math.abs(deck.rate) || 1);
    const started = this.ctx.currentTime;
    const interval = setInterval(() => {
      const t = (this.ctx.currentTime - started) / 1.1;
      if (t >= 1) {
        this.clearDeckFx(id);
        this.setDeckRate(id, baseRate, deck.keyLock);
        return;
      }
      this.setDeckRate(id, -baseRate * (1 - t), deck.keyLock);
    }, 30);
    this.pendingDeckFx.set(id, { interval });
  }

  /** TRANSFORM — rapid forward/reverse rate jitter, then restore. */
  transformDeck(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.isPlaying) return;
    this.clearDeckFx(id);
    const baseRate = Math.max(0.25, Math.abs(deck.rate) || 1);
    const started = this.ctx.currentTime;
    const interval = setInterval(() => {
      const t = this.ctx.currentTime - started;
      if (t >= 0.8) {
        this.clearDeckFx(id);
        this.setDeckRate(id, baseRate, deck.keyLock);
        return;
      }
      const sign = Math.floor(t / 0.09) % 2 === 0 ? 1 : -1;
      this.setDeckRate(id, baseRate * sign, deck.keyLock);
    }, 45);
    this.pendingDeckFx.set(id, { interval });
  }

  /** Tear down any in-flight deck FX interval. */
  private clearDeckFx(id: DeckId) {
    const fx = this.pendingDeckFx.get(id);
    if (fx?.interval) clearInterval(fx.interval);
    this.pendingDeckFx.delete(id);
  }

  /** Precompute max-abs peak buckets for the booth waveform. */
  private computeDeckPeaks(buffer: AudioBuffer, buckets = 2048): Float32Array { // TAP
    const peaks = new Float32Array(buckets);
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    const samplesPerBucket = Math.max(1, Math.floor(ch0.length / buckets));
    for (let b = 0; b < buckets; b++) {
      const start = b * samplesPerBucket;
      const end = Math.min(ch0.length, start + samplesPerBucket);
      let max = 0;
      for (let i = start; i < end; i++) {
        const v = Math.max(Math.abs(ch0[i]), Math.abs(ch1[i]));
        if (v > max) max = v;
      }
      peaks[b] = max;
    }
    return peaks;
  }

  /** Zero every deck FX wet bus (echo/chorus/phaser) at once. */
  resetDeckAdvancedFx(id: DeckId) {
    const deck = this.getDeck(id);
    if (!deck || !deck.fxDelayWet) return;
    const now = this.ctx.currentTime;
    deck.fxDelayWet.gain.setTargetAtTime(0, now, 0.01);
    deck.fxFlangerWet.gain.setTargetAtTime(0, now, 0.01);
    deck.fxPhaserWet.gain.setTargetAtTime(0, now, 0.01);
  }

  /**
   * Drive the deck FX insert bus (supersedes the legacy `setAdvancedFX`
   * stub, which never touched the audio graph). `type` selects delay
   * (echo), flanger (chorus approximation) or phaser; every wet gain is
   * zeroed first so a mode switch never stacks the previous effect.
   * `amount` is a 0..1 depth mapped onto the selected wet bus.
   */
  setDeckAdvancedFx(id: DeckId, type: string, amount: number) {
    const deck = this.getDeck(id);
    if (!deck || !deck.fxDelayWet) return;
    const wet = Number.isFinite(amount)
      ? Math.max(0, Math.min(1, amount))
      : 0;
    const now = this.ctx.currentTime;
    deck.fxDelayWet.gain.setTargetAtTime(0, now, 0.01);
    deck.fxFlangerWet.gain.setTargetAtTime(0, now, 0.01);
    deck.fxPhaserWet.gain.setTargetAtTime(0, now, 0.01);
    if (type === 'delay' && wet > 0) {
      deck.fxDelay.delayTime.setTargetAtTime(0.35, now, 0.02);
      deck.fxDelayFb.gain.setTargetAtTime(0.35, now, 0.02);
      deck.fxDelayWet.gain.setTargetAtTime(wet, now, 0.01);
    } else if (type === 'flanger' && wet > 0) {
      deck.fxFlangerWet.gain.setTargetAtTime(wet * 0.9, now, 0.01);
    } else if (type === 'phaser' && wet > 0) {
      deck.fxPhaserWet.gain.setTargetAtTime(wet, now, 0.01);
    }
  }

  /**
   * Install / remove a live plugin insert on the master bus with a fixed
   * splice point. The plugin-chain worklet is spliced between the M/S width
   * merger and the pre-master bus — NOT at masterGain — so the width network
   * stays in the signal path and removal never leaves a bypass edge behind.
   *
   * The chain runs on the audio rendering thread. A 512-frame
   * `createScriptProcessor` block at 48 kHz is ~10.7 ms of DSP, and it used to
   * run on the same thread that renders the arrangement, the piano roll and the
   * mixer — which is what made every enabled plugin a note-entry jitter source,
   * i.e. the "feels cheap on Android" symptom.
   *
   * `getChain` resolves the live chain to slot descriptions (kernel name plus
   * the kernel's params in kernel order) and is polled while the insert is
   * installed, so a knob move — or a module that finishes loading
   * asynchronously — reaches the audio thread on the next tick.
   */
  installMasterPluginInsertAfterWidth(
    pluginIds: string[],
    getChain?: LivePluginChainProvider
  ): void {
    if (pluginIds.length === 0) {
      // Restore the width-merger → pre-master edge + drop the insert.
      // Only touch the graph when an insert was actually installed; the
      // default path (merger → preMasterGain) is left untouched otherwise.
      const insert = this.masterPluginInsert;
      if (insert) {
        try {
          this.masterWidthMerger.disconnect(insert.node);
        } catch {
          /* already disconnected */
        }
        this.stopPluginChainPoll(insert);
        try {
          insert.node.disconnect();
        } catch {
          /* already disconnected */
        }
        this.masterPluginInsert = null;
        this.masterWidthMerger.connect(this._preMasterGain);
      }
      this.masterPluginIds.set([]);
      this.ensurePluginMeterLevels().update((all) => {
        const next = { ...all };
        delete next["master"];
        return next;
      });
      return;
    }

    // A chain edit while the insert is live must reach the audio thread. The
    // old early return left the first chain installed forever, so adding a
    // second master plugin changed the chips but not the sound.
    if (this.masterPluginInsert) {
      this.masterPluginInsert.ids = [...pluginIds];
      this.masterPluginInsert.provider = getChain;
      this.pushPluginChain(this.masterPluginInsert);
      this.masterPluginIds.set([...pluginIds]);
      return;
    }

    // The worklet module loads asynchronously; re-enter this install once it
    // lands so a plugin toggled during boot still reaches the audio thread.
    if (
      !this.whenPluginChainWorkletReady(() =>
        this.installMasterPluginInsertAfterWidth(pluginIds, getChain)
      )
    ) {
      return;
    }

    const insert = this.createLivePluginInsert(pluginIds, getChain, 2, "master");
    if (!insert) return;

    // Splice the insert between the M/S width merger and the pre-master
    // bus so the master-width network stays in the path (splicing at
    // masterGain would bypass it and double-feed the pre-master bus).
    try {
      this.masterWidthMerger.disconnect(this._preMasterGain);
    } catch {
      /* already disconnected */
    }
    this.masterWidthMerger.connect(insert.node);
    insert.node.connect(this._preMasterGain);
    this.masterPluginInsert = insert;
    this.masterPluginIds.set([...pluginIds]);
  }

  /** Build the mid/side width stage between masterGain and the pre-master bus. */
  private wireMasterWidthNetwork(): void { // TAP
    this.masterWidthMid.gain.value = 0.5; // mid = (L+R)/2
    this.masterWidthSidePos.gain.value = 0.5; // +L/2
    this.masterWidthSideNeg.gain.value = -0.5; // -R/2
    this.masterWidthSideL.gain.value = 1; // neutral full-width default
    this.masterWidthSideR.gain.value = -1;

    // masterGain → _preMasterGain isn't a direct edge on this graph (it flows
    // through the splitter/merger), but defensively drop any prior edge so
    // double-init during HMR doesn't throw `InvalidAccessError`.
    try { this.masterGain.disconnect(this._preMasterGain); } catch { /* not connected */ }
    // Keep the mute off the saved fader: masterGain -> monitor mute -> width.
    try { this.masterGain.disconnect(this.masterWidthSplitter); } catch { /* old direct route */ }
    try { this.masterGain.disconnect(this.masterMuteGain); } catch { /* not connected */ }
    this.masterGain.connect(this.masterMuteGain);
    try { this.masterMuteGain.disconnect(this.masterWidthSplitter); } catch { /* not connected */ }
    this.masterMuteGain.connect(this.masterWidthSplitter);
    this.masterWidthSplitter.connect(this.masterWidthMid, 0);
    this.masterWidthSplitter.connect(this.masterWidthMid, 1);
    this.masterWidthSplitter.connect(this.masterWidthSidePos, 0);
    this.masterWidthSplitter.connect(this.masterWidthSideNeg, 1);
    this.masterWidthSidePos.connect(this.masterWidthSide);
    this.masterWidthSideNeg.connect(this.masterWidthSide);
    // The side bus previously stopped here, so the width macro and the side
    // half of the mix were discarded. Feed both polarity trims.
    this.masterWidthSide.connect(this.masterWidthSideL);
    this.masterWidthSide.connect(this.masterWidthSideR);
    // L' = mid + side·width, R' = mid − side·width
    this.masterWidthMid.connect(this.masterWidthMerger, 0, 0);
    this.masterWidthSideL.connect(this.masterWidthMerger, 0, 0);
    this.masterWidthMid.connect(this.masterWidthMerger, 0, 1);
    this.masterWidthSideR.connect(this.masterWidthMerger, 0, 1);
    this.masterWidthMerger.connect(this._preMasterGain);
  }

  /**
   * Master stereo-width macro. width = 1 → neutral, 0 → mono collapse,
   * > 1 → widened (side emphasis). Clamped to [0, 2.5].
   */
  setMasterWidth(width: number): void {
    const safe = Number.isFinite(width)
      ? Math.max(0, Math.min(2.5, width))
      : 1;
    const now = this.ctx.currentTime;
    this.masterWidthSideL.gain.setTargetAtTime(safe, now, 0.02);
    this.masterWidthSideR.gain.setTargetAtTime(-safe, now, 0.02);
    this.masterWidthState = safe;
  }

  /** Read-back of the applied stereo-width macro (1 = neutral). */
  getMasterWidth(): number {
    return this.masterWidthState;
  }

  setCrossfader(
    val: number,
    curve: CrossfaderCurve = 'power',
    hamster: boolean = false
  ) { // TAP
    const gains = computeCrossfaderGains(val, curve, hamster);
    this.crossfaderValue = val;
    this.crossfaderHamster = hamster;
    if (this.deckA)
      this.deckA.gain.gain.setTargetAtTime(
        gains.left,
        this.ctx.currentTime,
        0.01
      );
    if (this.deckB)
      this.deckB.gain.gain.setTargetAtTime(
        gains.right,
        this.ctx.currentTime,
        0.01
      );
  }

  /**
   * Pro: High-quality antialiased oscillator engine.
   * Uses bandlimited wavetables for saw/square when antialias is enabled,
   * otherwise falls back to native oscillator types.
   */
  private createAntialiasedOscillator( // TAP
    ctx: AudioContext,
    type: string,
    freq: number,
    time: number
  ): OscillatorNode {
    const osc = ctx.createOscillator();
    if (this.antialiasEnabled() && (type === 'sawtooth' || type === 'square')) {
      // Bandlimited wavetable via oversampled harmonic synthesis
      const baseFreq = freq;
      const nyquist = ctx.sampleRate / 2;
      const maxHarmonics = Math.floor(nyquist / baseFreq);
      const real = new Float32Array(maxHarmonics + 1);
      const imag = new Float32Array(maxHarmonics + 1);

      if (type === 'sawtooth') {
        for (let h = 1; h <= maxHarmonics; h++) {
          imag[h] = (1 / h) * Math.pow(1 - h / maxHarmonics, 0.3); // gentle rolloff
        }
      } else {
        // square: odd harmonics only
        for (let h = 1; h <= maxHarmonics; h += 2) {
          imag[h] = (1 / h) * Math.pow(1 - h / maxHarmonics, 0.3);
        }
      }
      const wave = ctx.createPeriodicWave(real, imag, {
        disableNormalization: false,
      });
      osc.setPeriodicWave(wave);
    } else {
      osc.type = (type as OscillatorType) || 'sine';
    }
    osc.frequency.setValueAtTime(freq, time);
    return osc;
  }

  /**
   * Sounding voices per choke group. A kit maps open and closed hats (or any
   * mutually exclusive pads) to one group; triggering one silences the rest.
   * Sampler and synth voices register their own click-free cut, so a choke
   * works for imported one-shots and the synth fallback alike.
   */
  private chokeGroups = new Map<string, Set<() => void>>();

  /** Silence every sounding voice in `group`, click-free. */
  choke(group: string | number | null | undefined): void {
    if (group === null || group === undefined || group === "") return;
    const voices = this.chokeGroups.get(String(group));
    if (!voices) return;
    for (const cut of voices) {
      try {
        cut();
      } catch {
        // A voice that already ended must never break the new hit.
      }
    }
    voices.clear();
  }

  private registerChoke(
    group: string | number | null | undefined,
    cut: () => void,
  ): void {
    if (group === null || group === undefined || group === "") return;
    const key = String(group);
    let voices = this.chokeGroups.get(key);
    if (!voices) {
      voices = new Set();
      this.chokeGroups.set(key, voices);
    }
    voices.add(cut);
  }

  triggerAttack(
    trackId: string | number, // TAP
    freq: number,
    time: number,
    velocity: number,
    duration: number,
    gain: number,
    pan: number,
    sendA: number,
    sendB: number,
    params: any
  ) {
    const voiceGain = Number.isFinite(gain) ? gain : 1;
    const peak = Math.max(0.0001, velocity * voiceGain);
    // A choked pad silences its group before this hit is scheduled, so an open
    // hat does not ring through the closed hat that follows it.
    this.choke(params?.chokeGroup);
    this.buildVoiceGraph(
      this.ctx,
      this.getTrackOutput(trackId.toString()),
      freq,
      time,
      peak,
      duration,
      pan,
      params,
      // Live path only: hands the built voice to the device budget so
      // `budget().maxVoices` is enforced where the artist actually hears
      // notes. The offline bounce omits the hook, so an export is never
      // throttled by the interactive ceiling.
      (voice) => {
        this.admitLiveVoice(voice);
        this.registerChoke(params?.chokeGroup, voice.cut);
      }
    );

    if (this.isRecording()) {
      const pitch = Math.round(69 + 12 * Math.log2(freq / 440));
      this.recorder.pendingMidi.push({
        pitch,
        startTime: time,
        duration,
        velocity,
      });
    }
  }

  // ── Device voice budget (StudioDeviceProfileService.budget()) ──────────

  /** Live voices holding a budget slot; see `ensureLiveVoices` for why lazy. */
  private liveVoices?: LiveVoice[];
  /** Last ceiling pushed by the device profile; `undefined` = default. */
  private voiceBudget?: number;

  /**
   * Apply the device's voice ceiling. `StudioDeviceProfileService` pushes
   * `budget().maxVoices` here the moment the Studio classifies the device —
   * the same road it already walks for `updateAdaptivePerformance`.
   *
   * Why the live path and not the legacy `Instrument` constructors the audit
   * first suggested: the legacy synth stack was removed, while every note the
   * artist actually hears runs `triggerAttack` → `buildVoiceGraph`. One ceiling
   * there covers
   * arrangement playback, the piano roll, drum pads and the AI musicians.
   *
   * A lower ceiling takes effect immediately — sounding voices above it are
   * shed now, not at the next note. A non-finite or sub-1 value is ignored,
   * so a bad push can never reset or crash the ceiling.
   */
  setVoiceBudget(maxVoices: number): void {
    const parsed = Math.floor(Number(maxVoices));
    if (!Number.isFinite(parsed) || parsed < 1) return;
    this.voiceBudget = parsed;

    const voices = this.pruneLiveVoices(this.ctx.currentTime);
    while (voices.length > parsed) {
      this.stealOldestVoice(voices);
    }
  }

  /**
   * Live voices currently holding a budget slot (finished envelopes pruned).
   * Diagnostics for tests; the Engine Metrics card reads the ceiling itself
   * straight from the device profile.
   */
  activeVoiceCount(): number {
    return this.pruneLiveVoices(this.ctx.currentTime).length;
  }

  /**
   * Silence every sounding live voice with the same short fade a voice steal
   * uses. Returns how many were released, so callers/tests can assert the stop
   * actually reached the voices. Offline renders are untouched: they have no
   * live registry.
   */
  allNotesOff(): number {
    const voices = this.pruneLiveVoices(this.ctx.currentTime);
    const released = voices.length;
    for (const voice of voices) voice.cut();
    voices.length = 0;
    this.presetSampleEpoch = (this.presetSampleEpoch ?? 0) + 1;
    for (const entry of this.presetSampleTimers ?? []) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
    this.presetSampleTimers?.clear();
    for (const source of this.presetSampleSources ?? []) {
      try { source.stop(this.ctx.currentTime); } catch { /* already ended */ }
    }
    this.presetSampleSources?.clear();
    return released;
  }

  /**
   * Registry + ceiling are lazily initialised for the same reason
   * `ensureLfoState` is: several unit tests build this service with
   * `Object.create(AudioEngineService.prototype)`, where field initialisers
   * never run.
   */
  private ensureLiveVoices(): LiveVoice[] {
    if (!this.liveVoices) this.liveVoices = [];
    return this.liveVoices;
  }

  /** Drop voices whose envelope has already finished; returns the registry. */
  private pruneLiveVoices(now: number): LiveVoice[] {
    const voices = this.ensureLiveVoices();
    for (let i = voices.length - 1; i >= 0; i--) {
      if (voices[i].stopAt <= now) voices.splice(i, 1);
    }
    return voices;
  }

  /** Cut the oldest occupying voice (the steal) and drop it from the count. */
  private stealOldestVoice(voices: LiveVoice[]): void {
    let oldest = 0;
    for (let i = 1; i < voices.length; i++) {
      if (voices[i].start < voices[oldest].start) oldest = i;
    }
    voices[oldest].cut();
    voices.splice(oldest, 1);
  }

  /**
   * Admit a newly built live voice under the ceiling: prune voices that have
   * ended, then — while the budget is full — steal the oldest (a voice that
   * already started sorts before a scheduler-ahead one because its `start`
   * sits in the past). The new voice always gets in; that is what "before
   * the oldest is stolen" means.
   */
  private admitLiveVoice(voice: LiveVoice): void {
    const voices = this.pruneLiveVoices(this.ctx.currentTime);
    // A drum pad can cap its own voices below the device ceiling. Steal the
    // oldest voice of that pad first, so a fast roll keeps the newest hits.
    if (voice.key && Number(voice.maxVoices) > 0) {
      const cap = Math.floor(Number(voice.maxVoices));
      let sameKey = voices.filter((candidate) => candidate.key === voice.key);
      while (sameKey.length >= cap) {
        let oldest = sameKey[0];
        for (const candidate of sameKey) {
          if (candidate.start < oldest.start) oldest = candidate;
        }
        oldest.cut();
        voices.splice(voices.indexOf(oldest), 1);
        sameKey = sameKey.filter((candidate) => candidate !== oldest);
      }
    }
    const budget = this.voiceBudget ?? DEFAULT_LIVE_VOICE_BUDGET;
    while (voices.length >= budget) {
      this.stealOldestVoice(voices);
    }
    voices.push(voice);
  }

  /**
   * Per-pad sampler voices. Sample one-shots do not use the synth voice
   * registry, so they keep their own small registry keyed by pad. The cap
   * steals the oldest hit of that pad, not the oldest voice in the project.
   */
  private cappedVoices = new Map<
    string,
    Array<{ start: number; stopAt: number; cut: () => void }>
  >();

  private registerCappedVoice(
    key: string | null | undefined,
    maxVoices: number | undefined,
    start: number,
    stopAt: number,
    cut: () => void,
  ): void {
    if (!key || !Number.isFinite(Number(maxVoices)) || Number(maxVoices) < 1) return;
    const cap = Math.floor(Number(maxVoices));
    let voices = this.cappedVoices.get(key);
    if (!voices) {
      voices = [];
      this.cappedVoices.set(key, voices);
    }
    const now = this.ctx.currentTime;
    for (let i = voices.length - 1; i >= 0; i--) {
      if (voices[i].stopAt <= now) voices.splice(i, 1);
    }
    while (voices.length >= cap) {
      voices.shift()?.cut();
    }
    voices.push({ start, stopAt, cut });
  }

  /**
   * Release a live voice early without a click: cancel the scheduled
   * envelope (otherwise the sustain/release automation would bring the voice
   * straight back after the cut), decay it over a few milliseconds, and stop
   * every source at — never after — its already-scheduled end, so a steal
   * can never extend a voice that was about to finish on its own.
   */
  private cutVoice(
    ctx: BaseAudioContext,
    vca: GainNode,
    sources: (OscillatorNode | null)[],
    stopAt: number
  ): void {
    const now = ctx.currentTime;
    vca.gain.cancelScheduledValues?.(now);
    this.targetParam(vca.gain, 0.0001, now, 0.005);
    const halt = Math.min(now + 0.05, stopAt);
    for (const source of sources) {
      if (!source) continue;
      try {
        source.stop(halt);
      } catch {
        // Already stopped, or a host that refuses a second stop — the gain
        // decay has silenced the voice either way.
      }
    }
  }

  /**
   * Synth LFO (the Synth view's "Filter Modulation" section).
   *
   * `setLfoParam` used to be called through an optional-chained cast that no
   * one had implemented, so the whole LFO section — wave, rate, depth and all
   * four targets — was a dead control, and the WOBBLE patch's "turn up the LFO
   * rate" tip could never come true. Voices built after a change now carry the
   * modulation. Depth 0 leaves it bypassed, so nothing that already shipped
   * changes sound until the artist touches the section.
   */
  private lfoState?: LfoState;

  /**
   * LFO state, created on demand: a bare `Object.create(prototype)` instance
   * (the shape several unit tests use) never runs field initialisers.
   */
  private ensureLfoState(): LfoState {
    if (!this.lfoState) this.lfoState = { ...DEFAULT_LFO_STATE };
    return this.lfoState;
  }

  /** Update one LFO parameter (`wave` | `rate` | `depth` | `target`). */
  setLfoParam(param: string, value: unknown): void {
    const state = this.ensureLfoState();
    switch (param) {
      case 'wave':
        state.wave = String(value || 'sine');
        break;
      case 'target':
        state.target = String(value || 'cutoff');
        break;
      case 'rate':
        state.rate = clampFinite(value, 0.01, 40, state.rate);
        break;
      case 'depth':
        state.depth = clampFinite(value, 0, 1, state.depth);
        break;
      default:
        break;
    }
  }

  /** Replace the whole LFO snapshot in one call (used when a patch loads). */
  setLfoParams(params: Partial<LfoState> | null | undefined): void {
    if (!params) return;
    if (params.wave !== undefined) this.setLfoParam('wave', params.wave);
    if (params.target !== undefined) this.setLfoParam('target', params.target);
    if (params.rate !== undefined) this.setLfoParam('rate', params.rate);
    if (params.depth !== undefined) this.setLfoParam('depth', params.depth);
  }

  /** Current LFO snapshot (read-only copy). */
  getLfoParams(): LfoState {
    return { ...this.ensureLfoState() };
  }

  /**
   * One voice builder, shared by live playback and the offline bounce.
   *
   * Previously `triggerAttack` and `scheduleOfflineNote` were two divergent
   * copies of the same idea: the live path ignored the voice's filter, sub
   * oscillator and ADSR outright, so a Synth patch did not sound like its own
   * export, and the Synth UI's envelope and SUB OSC controls changed nothing
   * at all. Both paths now build the identical graph:
   *
   *     osc (+ sub osc) → [filter] → panner → VCA → destination
   *
   * The envelope shape follows the voice's own params so nothing that already
   * sounded right changes:
   *   · `sustain` is a number → full ADSR (exactly what the Synth UI draws).
   *   · otherwise → the percussive decay envelope drum pads and preview
   *     voices have always used.
   *
   * Returns the absolute time at which the voice is silenced. Callers that
   * pass `onVoice` (the live path does) get the built voice handle handed
   * back so the device budget can count it and, at the ceiling, steal it.
   */
  private buildVoiceGraph(
    ctx: BaseAudioContext,
    destination: AudioNode,
    freq: number,
    time: number,
    peak: number,
    duration: number,
    pan: number,
    params: any,
    onVoice?: (voice: LiveVoice) => void
  ): number {
    const p = params ?? {};
    const ccPoints: VoiceControlPoint[] = Array.isArray(p.midiCc)
      ? p.midiCc
          .filter((point: any) => point && Number.isFinite(point.at))
          .slice()
          .sort((a: VoiceControlPoint, b: VoiceControlPoint) => a.at - b.at)
      : [];
    const ccStart = ccPoints[0];
    const ccHas = (key: keyof VoiceControlPoint): boolean =>
      ccPoints.some(
        (point) =>
          typeof point[key] === 'number' &&
          Number.isFinite(point[key] as number)
      );
    const oscType = p.oscillator || p.type || 'sine';
    const osc = this.createAntialiasedOscillator(
      ctx as AudioContext,
      oscType,
      freq,
      time
    );

    // Filter stage — present when the voice declares a cutoff or an explicit
    // filter type. Applying the preset/pad cutoff is what makes a patch sound
    // like its export, and what makes the Drum Machine's per-pad CUTOFF / RES
    // knobs (both were dead controls) reach the audio graph.
    // A voice may carry its own LFO — it lives on the track's synth patch, so
    // it persists with the project and exports with the mix. Voices without a
    // patch fall back to the engine-wide LFO default. Depth 0 is bypassed.
    const lfoState = {
      ...this.ensureLfoState(),
      ...((p.lfo as Partial<LfoState> | undefined) ?? {}),
    } as LfoState;
    const lfoRoutes = resolveLfoRoutes(lfoState);
    const lfoSweepsFilter = lfoRoutes.some((route) => route.target === "cutoff");
    // CC1 routing comes from the track's synth patch. The old code hard-wired
    // it to 5.5 Hz / 25 cents of vibrato, so the wheel could not drive the
    // filter, volume or pan.
    const modWheel =
      p.modWheel && typeof p.modWheel === 'object' ? p.modWheel : {};
    const modWheelTarget = String(modWheel.target || 'vibrato');
    const modWheelRate = clampFinite(modWheel.rate, 0.1, 20, 5.5);
    const modWheelDepth = clampFinite(modWheel.depth, 0, 1, 0.25);
    const hasFilter =
      Number.isFinite(p.cutoff) ||
      Boolean(p.filterType) ||
      lfoSweepsFilter ||
      ccHas('cutoff') ||
      (ccHas('modulation') && modWheelTarget === 'cutoff');
    let filter: BiquadFilterNode | null = null;
    let baseCutoffValue = 20000;
    if (hasFilter) {
      filter = ctx.createBiquadFilter();
      filter.type = (p.filterType as BiquadFilterType) || 'lowpass';
      const cutoff = Number.isFinite(p.cutoff)
        ? Math.max(20, Math.min(20000, p.cutoff))
        : lfoSweepsFilter
          ? 20000 // LFO-only filter stays wide open, so the dry tone is intact
          : 8000;
      baseCutoffValue = cutoff;
      const qSource = Number.isFinite(p.q) ? p.q : p.resonance;
      const q = Number.isFinite(qSource)
        ? Math.max(0.0001, Math.min(30, qSource))
        : 1;
      filter.frequency.setValueAtTime(cutoff, time);
      filter.Q.setValueAtTime(q, time);
    }

    const panner = ctx.createStereoPanner();
    const ccPan =
      typeof ccStart?.pan === 'number' && Number.isFinite(ccStart.pan)
        ? Math.max(-1, Math.min(1, ccStart.pan))
        : pan;
    panner.pan.setValueAtTime(ccPan, time);
    const saturationAmount = clampFinite(p.saturation, 0, 1, 0);
    let saturation: WaveShaperNode | null = null;
    if (saturationAmount > 0) {
      saturation = ctx.createWaveShaper();
      const drive = 1 + saturationAmount * 7;
      const pointCount = 1025;
      const curve = new Float32Array(pointCount);
      const norm = Math.tanh(drive);
      for (let i = 0; i < pointCount; i++) {
        const x = (i * 2) / (pointCount - 1) - 1;
        curve[i] = Math.tanh(drive * x) / norm;
      }
      saturation.curve = curve;
      saturation.oversample = '2x';
    }
    const vca = ctx.createGain();
    const expressionGain =
      ccHas('expression') ||
      (ccHas('modulation') && modWheelTarget === 'volume')
        ? ctx.createGain()
        : null;
    if (expressionGain) {
      const level =
        typeof ccStart?.expression === 'number'
          ? Math.max(0, Math.min(1, ccStart.expression))
          : 1;
      expressionGain.gain.setValueAtTime(level, time);
    }

    const safeDuration = Math.max(0.001, duration);
    const attack = Math.max(0.0001, Number(p.attack) || 0.01);
    const release = Math.max(0.005, Number(p.release) || 0.1);
    let stopAt: number;

    if (Number.isFinite(p.sustain)) {
      // Full ADSR — the note holds its sustain level, then releases after it.
      const decay = Math.max(0.0001, Number(p.decay) || 0.1);
      const sustainLevel = Math.max(
        0.0001,
        peak * Math.max(0, Math.min(1, p.sustain))
      );
      vca.gain.setValueAtTime(0.0001, time);
      this.rampParam(vca.gain, 'exp', peak, time + attack);
      vca.gain.setValueAtTime(peak, time + attack + decay);
      this.rampParam(vca.gain, 'exp', sustainLevel, time + attack + decay);
      const releaseStart = time + Math.max(attack + decay, safeDuration);
      vca.gain.setValueAtTime(sustainLevel, releaseStart);
      this.rampParam(vca.gain, 'exp', 0.0001, releaseStart + release);
      stopAt = releaseStart + release + 0.05;
    } else {
      // Percussive decay — the envelope the drum pads, metronome blips,
      // preview voices and every un-patched track play with.
      //
      // The attack must be a *bounded* ramp, not `setTargetAtTime`. A
      // target is an open-ended exponential approach that never lands on a
      // value in the automation timeline, so the decay ramp below had no
      // departure point and started from zero: the voice peaked at ~5e-4
      // (≈ −57 dB) and the offline export rendered near-silence.
      // A linear ramp reaches `peak` exactly at `time + attack`, which is
      // the value the decay then departs from.
      vca.gain.setValueAtTime(0, time);
      this.rampParam(vca.gain, 'linear', peak, time + attack);
      vca.gain.exponentialRampToValueAtTime(
        0.001,
        time + safeDuration + release
      );
      stopAt = time + safeDuration + release + 0.1;
    }

    if (filter) {
      osc.connect(filter);
      filter.connect(panner);
    } else {
      osc.connect(panner);
    }
    panner.connect(saturation ?? vca);
    if (saturation) saturation.connect(vca);
    if (expressionGain) {
      vca.connect(expressionGain);
      expressionGain.connect(destination);
    } else {
      vca.connect(destination);
    }

    // ── LFO ───────────────────────────────────────────────────────────────
    // The Synth's Filter Modulation section is applied per voice, on the same
    // graph the offline bounce uses, so a wobble survives an export. Depth 0
    // keeps it fully bypassed.
    let lfoOsc: OscillatorNode | null = null;
    if (lfoRoutes.length > 0) {
      const oscLfo = ctx.createOscillator();
      oscLfo.type = (lfoState.wave as OscillatorType) || "sine";
      const lfoRate = clampFinite(lfoState.rate, 0.01, 40, 1);
      oscLfo.frequency.setValueAtTime(lfoRate, time);
      let connected = false;
      for (const route of lfoRoutes) {
        let destination: AudioParam | null = null;
        let amount = 0;
        if (route.target === "pitch") {
          destination = osc.detune;
          amount = 100 * route.depth; // cents — a semitone at full depth
        } else if (route.target === "volume") {
          destination = vca.gain;
          amount = peak * route.depth;
        } else if (route.target === "pan") {
          destination = panner.pan;
          amount = route.depth;
        } else if (filter) {
          destination = filter.frequency;
          amount = baseCutoffValue * 0.8 * route.depth;
        }
        if (!destination) continue;
        const routeDepthGain = ctx.createGain();
        routeDepthGain.gain.setValueAtTime(amount, time);
        oscLfo.connect(routeDepthGain);
        routeDepthGain.connect(destination);
        connected = true;
      }
      if (connected) {
        lfoOsc = oscLfo;
        oscLfo.start(time);
        oscLfo.stop(stopAt);
      }
    }

    // ── MIDI CC curves ────────────────────────────────────────────────────
    // The piano roll already records CC1/10/11/74 and pitch bend as `cc_*`
    // automation lanes. This is where those curves become audio: the lane is
    // sampled between the note's start and end, and the voice schedules the
    // same values the offline bounce gets. A sustained pad therefore sweeps
    // continuously instead of only taking the value at note-on.
    let vibratoOsc: OscillatorNode | null = null;
    const clampCc = (value: number, min: number, max: number): number =>
      Math.max(min, Math.min(max, value));
    const scheduleCc = (
      param: AudioParam,
      key: keyof VoiceControlPoint,
      scale: (value: number) => number
    ): void => {
      let scheduled = false;
      for (const point of ccPoints) {
        const raw = point[key];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
        const at = time + Math.max(0, point.at);
        if (at > stopAt + 0.0001) break;
        const value = scale(raw);
        if (!scheduled) {
          param.setValueAtTime(value, Math.max(time, at));
          scheduled = true;
        } else {
          param.linearRampToValueAtTime(value, at);
        }
      }
    };
    if (filter && ccHas('cutoff')) {
      scheduleCc(filter.frequency, 'cutoff', (value) =>
        clampCc(value, 20, 20000)
      );
    }
    if (ccHas('pan')) {
      scheduleCc(panner.pan, 'pan', (value) => clampCc(value, -1, 1));
    }
    if (expressionGain) {
      scheduleCc(expressionGain.gain, 'expression', (value) =>
        clampCc(value, 0, 1)
      );
    }
    if (ccHas('pitchBend')) {
      scheduleCc(osc.detune, 'pitchBend', (value) => clampCc(value, -1, 1) * 200);
    }
    if (ccHas('modulation')) {
      let modDestination: AudioParam | null = null;
      let modAmount = 0;
      if (modWheelTarget === 'cutoff' && filter) {
        modDestination = filter.frequency;
        modAmount = baseCutoffValue * 0.8 * modWheelDepth;
      } else if (modWheelTarget === 'volume' && expressionGain) {
        modDestination = expressionGain.gain;
        modAmount = modWheelDepth;
      } else if (modWheelTarget === 'pan') {
        modDestination = panner.pan;
        modAmount = modWheelDepth;
      } else {
        modDestination = osc.detune;
        modAmount = 100 * modWheelDepth;
      }
      if (modDestination) {
        vibratoOsc = ctx.createOscillator();
        vibratoOsc.type = 'sine';
        vibratoOsc.frequency.setValueAtTime(modWheelRate, time);
        const vibratoGain = ctx.createGain();
        scheduleCc(vibratoGain.gain, 'modulation', (value) =>
          clampCc(value, 0, 1) * modAmount
        );
        vibratoOsc.connect(vibratoGain);
        vibratoGain.connect(modDestination);
        vibratoOsc.start(time);
        vibratoOsc.stop(stopAt);
      }
    }

    // Sub oscillator — the Synth's SUB OSC toggle finally reaches the graph.
    // Gated at 40Hz so a low note cannot push its own sub-bass into the
    // inaudible/DC region.
    let subOsc: OscillatorNode | null = null;
    if (p.subOsc && Number(p.subGain) > 0 && freq >= 40) {
      subOsc = this.createAntialiasedOscillator(
        ctx as AudioContext,
        p.subType || 'sine',
        freq * 0.5,
        time
      );
      const subGainNode = ctx.createGain();
      subGainNode.gain.setValueAtTime(
        Math.max(0, Math.min(1, Number(p.subGain))),
        time
      );
      subOsc.connect(subGainNode);
      subGainNode.connect(filter ?? panner);
      if (ccHas('pitchBend')) {
        scheduleCc(
          subOsc.detune,
          'pitchBend',
          (value) => clampCc(value, -1, 1) * 100
        );
      }
    }

    // Slide note support: glide the oscillator frequency over the note
    // duration. `glideTo` is a target frequency; the pitch sweeps from `freq`
    // to `glideTo` with an exponential ramp (portamento feel).
    if (
      typeof p.glideTo === 'number' &&
      isFinite(p.glideTo) &&
      p.glideTo > 0
    ) {
      const glideEnd = time + Math.max(0.02, safeDuration);
      osc.frequency.setValueAtTime(freq, time);
      osc.frequency.exponentialRampToValueAtTime(p.glideTo, glideEnd);
      if (subOsc) {
        subOsc.frequency.setValueAtTime(freq * 0.5, time);
        subOsc.frequency.exponentialRampToValueAtTime(
          p.glideTo * 0.5,
          glideEnd
        );
      }
    }

    osc.start(time);
    osc.stop(stopAt);
    if (subOsc) {
      subOsc.start(time);
      subOsc.stop(stopAt);
    }

    onVoice?.({
      start: time,
      stopAt,
      cut: () =>
        this.cutVoice(ctx, vca, [osc, subOsc, lfoOsc, vibratoOsc], stopAt),
      key: typeof p.voiceKey === 'string' ? p.voiceKey : undefined,
      maxVoices: Number(p.maxVoices) > 0 ? Number(p.maxVoices) : undefined,
    });

    return stopAt;
  }

  /**
   * Mirror an envelope point onto an AudioParam with an exponential approach
   * (the hardware-style "attack" curve). Falls back to a ramp when a host or
   * mocked param does not expose `setTargetAtTime`.
   */
  private targetParam(
    param: AudioParam,
    value: number,
    time: number,
    timeConstant: number
  ): void {
    if (typeof (param as any).setTargetAtTime === 'function') {
      param.setTargetAtTime(value, time, timeConstant);
      return;
    }
    this.rampParam(param, 'exp', value, time + timeConstant);
  }

  /**
   * Mirror an envelope point onto an AudioParam. Real browsers expose both
   * ramp methods, but a bare/mocked param (or a stripped-down WebView) may
   * not — falling back to setTargetAtTime keeps the voice sounding instead of
   * throwing out of the scheduler.
   */
  private rampParam(
    param: AudioParam,
    mode: 'linear' | 'exp',
    value: number,
    time: number
  ): void {
    const target = mode === 'exp' ? Math.max(0.0001, value) : value;
    const ramp =
      mode === 'linear'
        ? (param as any).linearRampToValueAtTime
        : (param as any).exponentialRampToValueAtTime;
    if (typeof ramp === 'function') {
      ramp.call(param, target, time);
      return;
    }
    param.setTargetAtTime(target, time, 0.01);
  }

  /**
   * Offline voice graph — Sprint A6.5. This is now literally the same builder
   * the live engine uses (`buildVoiceGraph`), so an exported render sounds like
   * the session that was played instead of a plain-oscillator approximation of
   * it. `velocity` keeps the offline bounce's 0.9 headroom trim.
   */
  scheduleOfflineNote(
    ctx: BaseAudioContext,
    destination: AudioNode,
    freq: number,
    time: number,
    velocity: number,
    duration: number,
    params: any,
    pan: number
  ): void {
    const peak = Math.min(1, Math.max(0.02, velocity * 0.9));
    this.buildVoiceGraph(
      ctx,
      destination,
      freq,
      time,
      peak,
      duration,
      pan,
      params
    );
  }

  /** Toggle antialiased oscillator mode */
  toggleAntialias(enabled: boolean) {
    this.antialiasEnabled.set(enabled);
  }

  /**
   * Mono-sum monitor A/B. Enabling collapses L+R to both speakers with a
   * -6 dB sum so a correlated source cannot clip; disabling restores the
   * untouched stereo master. This never changes the export tap.
   */
  /**
   * Apply the global A/B level-match trim in dB. Positive values lift the
   * bypassed path; the processed path stays unity. Clamped to ±12 dB so a bad
   * measurement cannot mute or clip the console.
   */
  setAbMatchGainDb(db: number): void {
    const safe = Number.isFinite(db) ? Math.max(-12, Math.min(12, db)) : 0;
    this.abMatchGainDb.set(safe);
    const now = this.ctx.currentTime;
    const gain = this.abMatchGain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(10 ** (safe / 20), now + 0.02);
  }

  getAbMatchGainDb(): number {
    return this.abMatchGainDb();
  }

  /** Apply a dB trim to one strip's bypassed A/B path. */
  setTrackAbMatchGainDb(trackId: string, db: number): void {
    const id = trackId.toString();
    const safe = Number.isFinite(db) ? Math.max(-12, Math.min(12, db)) : 0;
    this.trackAbMatchValues.set(id, safe);
    const gain = this.trackAbMatchGains.get(id);
    if (!gain) return;
    const now = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(10 ** (safe / 20), now + 0.02);
  }

  getTrackAbMatchGainDb(trackId: string): number {
    return this.trackAbMatchValues.get(trackId.toString()) ?? 0;
  }

  setMonoMonitoring(enabled: boolean): boolean {
    const next = !!enabled;
    if (next === this.monoSumWired) {
      this.monoMonitoring.set(next);
      return this.monoMonitoring();
    }
    try {
      if (next) {
        this.abMatchGain.disconnect(this.ctx.destination);
        this.abMatchGain.connect(this.monoSumSplitter);
        this.monoSumSplitter.connect(this.monoSumLeft, 0);
        this.monoSumSplitter.connect(this.monoSumRight, 1);
        // Both halves feed both outputs: each speaker gets 0.5L + 0.5R.
        this.monoSumLeft.connect(this.monoSumMerger, 0, 0);
        this.monoSumLeft.connect(this.monoSumMerger, 0, 1);
        this.monoSumRight.connect(this.monoSumMerger, 0, 0);
        this.monoSumRight.connect(this.monoSumMerger, 0, 1);
        this.monoSumMerger.connect(this.ctx.destination);
      } else {
        this.monoSumMerger.disconnect(this.ctx.destination);
        try {
          this.abMatchGain.disconnect(this.monoSumSplitter);
        } catch {
          /* already detached */
        }
        this.abMatchGain.connect(this.ctx.destination);
      }
      this.monoSumWired = next;
      this.monoMonitoring.set(next);
      this.persistTransportPrefs();
    } catch {
      // A host that refuses the re-route must not end up silent: restore the
      // direct monitor edge and report stereo.
      try {
        this.monoSumMerger.disconnect(this.ctx.destination);
      } catch {
        /* ignore */
      }
      try {
        this.abMatchGain.disconnect(this.monoSumSplitter);
        this.abMatchGain.connect(this.ctx.destination);
      } catch {
        /* ignore */
      }
      this.monoSumWired = false;
      this.monoMonitoring.set(false);
      this.persistTransportPrefs();
    }
    return this.monoMonitoring();
  }

  toggleMonoMonitoring(): boolean {
    return this.setMonoMonitoring(!this.monoMonitoring());
  }

  /** Toggle dithering on master output (reduces quantization distortion at low levels) */
  toggleDither(enabled: boolean) {
    this.ditherEnabled.set(enabled);
    if (enabled && !this.ditherNode) {
      this.ditherNode = this.ctx.createGain();
      this.ditherNode.gain.value = 0.00003; // ~ -90dB TPDF dither
      // The noise is pure data, so it comes from a looping buffer instead of a
      // `createScriptProcessor` callback: one allocation, and zero per-block JS
      // on the main thread. Same amplitude and distribution as the old source.
      try {
        const frames = Math.max(1, Math.floor(this.ctx.sampleRate * 2));
        const noise = this.ctx.createBuffer(1, frames, this.ctx.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < frames; i++) {
          data[i] = (Math.random() * 2 - 1) * 0.00003;
        }
        const source = this.ctx.createBufferSource();
        source.buffer = noise;
        source.loop = true;
        source.connect(this.ditherNode);
        // Dither belongs in the signal the listener hears, not in a meter tap.
        this.ditherNode.connect(this.masterOutput);
        source.start();
        this.ditherNoiseSource = source;
      } catch {
        /* This host cannot build a noise source — dither stays off. */
      }
    } else if (!enabled && this.ditherNode) {
      try {
        this.ditherNoiseSource?.stop();
      } catch {
        /* already stopped */
      }
      this.ditherNoiseSource = null;
      this.ditherNode.disconnect();
      this.ditherNode = null;
    }
  }

  /**
   * Phase F2 / Phase H — sampler trigger with optional clip fade-in / fade-out
   * and SampleStreamer window support for long imported clips.
   * Fades are expressed in seconds and applied as linear gain ramps on the
   * per-trigger VCA, so arrangement clips with `fadeIn`/`fadeOut` set get a
   * click-free envelope exactly like a professional DAW's clip fades.
   */
  private presetSampleSources?: Set<AudioBufferSourceNode>;
  private presetSampleEpoch?: number;
  private presetSampleTimers?: Set<{
    timer: ReturnType<typeof setTimeout>;
    resolve: () => void;
  }>;

  triggerSampler(
    trackId: string | number,
    bufferOrStreamer: AudioBuffer | SampleStreamer,
    time: number,
    velocity: number,
    pan: number,
    duration: number,
    playbackRate: number = 1,
    fadeInSec: number = 0,
    fadeOutSec: number = 0,
    clipOriginSeconds: number = 0,
    _clipLengthSeconds: number = 0,
    sampleRate: number = 48000,
    _channels: number = 2,
    stopWithTransport: boolean = false,
    fadeElapsedSeconds: number = 0,
    control: VoiceControlPoint[] = [],
    fadeCurve: ClipFadeCurve = 'linear',
    chokeGroup: string | number | null = null,
    voiceKey: string | null = null,
    maxVoices: number = 0,
  ) {
    const isStreamer =
      bufferOrStreamer instanceof SampleStreamer ||
      (bufferOrStreamer !== null &&
        typeof bufferOrStreamer === 'object' &&
        typeof (bufferOrStreamer as unknown as SampleStreamer).getResidentBuffer ===
          'function' &&
        typeof (bufferOrStreamer as unknown as SampleStreamer).advancePlayhead ===
          'function');

    const streamer = isStreamer ? bufferOrStreamer as SampleStreamer : null;
    const asyncStreamer =
      !!streamer &&
      typeof (streamer as any).isAsyncWindowed === 'function' &&
      (streamer as any).isAsyncWindowed() === true;
    const buffer = streamer
      ? this.sampleStreamerToWindow(streamer, clipOriginSeconds, sampleRate)
      : bufferOrStreamer as AudioBuffer;
    if (!buffer && !asyncStreamer) return;
    this.choke(chokeGroup);
    const initialOffset = streamer
      ? Math.max(0, clipOriginSeconds - (streamer.getResidentStartSeconds?.() ?? 0))
      : Math.max(0, clipOriginSeconds);

    const ccPoints: VoiceControlPoint[] = Array.isArray(control)
      ? control
          .filter((point) => point && Number.isFinite(point.at))
          .slice()
          .sort((a, b) => a.at - b.at)
      : [];
    const ccStart = ccPoints[0];
    const ccHas = (key: keyof VoiceControlPoint): boolean =>
      ccPoints.some(
        (point) =>
          typeof point[key] === 'number' &&
          Number.isFinite(point[key] as number),
      );
    const ccPan =
      typeof ccStart?.pan === 'number' && Number.isFinite(ccStart.pan)
        ? Math.max(-1, Math.min(1, ccStart.pan))
        : pan;
    const panner = this.ctx.createStereoPanner();
    panner.pan.setValueAtTime(ccPan, time);
    const filter = ccHas('cutoff') ? this.ctx.createBiquadFilter() : null;
    if (filter) {
      filter.type = 'lowpass';
      const cutoff =
        typeof ccStart?.cutoff === 'number' && Number.isFinite(ccStart.cutoff)
          ? Math.max(20, Math.min(20000, ccStart.cutoff))
          : 20000;
      filter.frequency.setValueAtTime(cutoff, time);
      filter.Q.setValueAtTime(0.0001, time);
    }
    const gain = this.ctx.createGain();
    const expressionGain = ccHas('expression') ? this.ctx.createGain() : null;
    if (expressionGain) {
      const level =
        typeof ccStart?.expression === 'number'
          ? Math.max(0, Math.min(1, ccStart.expression))
          : 1;
      expressionGain.gain.setValueAtTime(level, time);
    }
    const safeDuration = Math.max(0.001, duration);
    const fadeElapsed = Math.max(0, fadeElapsedSeconds);
    const total = fadeElapsed + safeDuration;
    const fadeIn = Math.max(0, Math.min(fadeInSec || 0, total));
    const fadeOut = Math.max(0, Math.min(fadeOutSec || 0, total));
    const fadeOutStart = Math.max(fadeIn, total - fadeOut);
    const fadeOutWindow = Math.max(0.001, total - fadeOutStart);
    const curve = normalizeFadeCurve(fadeCurve);
    const envelopeAt = (position: number) => {
      if (fadeIn > 0 && position < fadeIn) {
        return velocity * fadeValueAtPhase(position / fadeIn, 'in', curve);
      }
      if (fadeOut > 0 && position >= fadeOutStart) {
        return velocity * fadeValueAtPhase(
          (position - fadeOutStart) / fadeOutWindow,
          'out',
          curve,
        );
      }
      return velocity;
    };
    if (fadeElapsed === 0) {
      gain.gain.setValueAtTime(0, time);
      if (fadeIn > 0) {
        if (curve === 'equalPower') {
          scheduleFadeSegment(gain.gain, 'in', curve, time, fadeIn, velocity);
        } else {
          gain.gain.linearRampToValueAtTime(velocity, time + fadeIn);
        }
      } else gain.gain.setTargetAtTime(velocity, time, 0.005);
    } else {
      gain.gain.setValueAtTime(envelopeAt(fadeElapsed), time);
      if (fadeIn > fadeElapsed) {
        if (curve === 'equalPower') {
          scheduleFadeSegment(
            gain.gain, 'in', curve, time, fadeIn, velocity, fadeElapsed / fadeIn,
          );
        } else {
          gain.gain.linearRampToValueAtTime(velocity, time + fadeIn - fadeElapsed);
        }
      }
    }
    if (fadeOut > 0) {
      if (fadeOutStart > fadeElapsed) {
        gain.gain.setValueAtTime(velocity, time + fadeOutStart - fadeElapsed);
        if (curve === 'equalPower') {
          scheduleFadeSegment(
            gain.gain,
            'out',
            curve,
            time + fadeOutStart - fadeElapsed,
            fadeOutWindow,
            velocity,
          );
        } else {
          gain.gain.linearRampToValueAtTime(0, time + safeDuration);
        }
      } else if (curve === 'equalPower') {
        scheduleFadeSegment(
          gain.gain,
          'out',
          curve,
          time,
          fadeOutWindow,
          velocity,
          (fadeElapsed - fadeOutStart) / fadeOutWindow,
        );
      } else {
        gain.gain.linearRampToValueAtTime(0, time + safeDuration);
      }
    } else {
      gain.gain.setValueAtTime(velocity, time + safeDuration - 0.001);
    }
    let samplerTail: AudioNode = panner;
    if (filter) {
      panner.connect(filter);
      samplerTail = filter;
    }
    samplerTail.connect(gain);
    if (expressionGain) {
      gain.connect(expressionGain);
      expressionGain.connect(this.getTrackOutput(trackId.toString()));
    } else {
      gain.connect(this.getTrackOutput(trackId.toString()));
    }

    // Sample voices follow the same CC lanes as synth voices.
    const ccStopAt = time + total + 0.05;
    const scheduleSamplerCc = (
      param: AudioParam,
      key: keyof VoiceControlPoint,
      scale: (value: number) => number,
    ): void => {
      let scheduled = false;
      for (const point of ccPoints) {
        const raw = point[key];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
        const at = time + Math.max(0, point.at);
        if (at > ccStopAt + 0.0001) break;
        const value = scale(raw);
        if (!scheduled) {
          param.setValueAtTime(value, Math.max(time, at));
          scheduled = true;
        } else {
          param.linearRampToValueAtTime(value, at);
        }
      }
    };
    if (filter && ccHas('cutoff')) {
      scheduleSamplerCc(filter.frequency, 'cutoff', (value) =>
        Math.max(20, Math.min(20000, value)),
      );
    }
    if (ccHas('pan')) {
      scheduleSamplerCc(panner.pan, 'pan', (value) =>
        Math.max(-1, Math.min(1, value)),
      );
    }
    if (expressionGain) {
      scheduleSamplerCc(expressionGain.gain, 'expression', (value) =>
        Math.max(0, Math.min(1, value)),
      );
    }

    if (!streamer) {
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.setValueAtTime(playbackRate, time);
      source.connect(panner);
      if (stopWithTransport) {
        const sources = this.presetSampleSources ??= new Set();
        sources.add(source);
        source.onended = () => sources.delete(source);
      }
      if (initialOffset >= buffer.duration) {
        if (stopWithTransport) this.presetSampleSources?.delete(source);
        return;
      }
      if (initialOffset > 0) source.start(time, initialOffset);
      else source.start(time);
      source.stop(time + safeDuration + 0.01);
      // One-shots are stoppable too: a hat choked by the next hit fades out
      // where it is instead of playing its full tail.
      const cut = () => {
        const now = this.ctx.currentTime;
        gain.gain.cancelScheduledValues?.(now);
        this.targetParam(gain.gain, 0.0001, now, 0.005);
        try {
          source.stop(now + 0.01);
        } catch {
          // The source already ended on its schedule.
        }
      };
      this.registerChoke(chokeGroup, cut);
      this.registerCappedVoice(
        voiceKey,
        maxVoices,
        time,
        time + safeDuration + 0.01,
        cut,
      );
      return;
    }

    // Schedule adjacent resident windows so long streamed clips continue beyond
    // the first bounded buffer without decoding/retaining the entire source.
    const rate = Math.max(0.01, playbackRate || 1);
    const sr = sampleRate || streamer.getSampleRate();
    const remainingSeconds = typeof streamer.getRemainingSecondsFrom === 'function'
      ? streamer.getRemainingSecondsFrom(clipOriginSeconds)
      : Math.max(0, streamer.getDuration?.() - clipOriginSeconds || (buffer?.duration ?? 0) - initialOffset);
    const playableDuration = Math.min(safeDuration, remainingSeconds / rate);
    if (asyncStreamer) {
      this.scheduleAsyncStreamerWindows({
        streamer,
        panner,
        time,
        rate,
        sr,
        clipOriginSeconds,
        playableDuration,
        initialBuffer: buffer,
        initialOffset,
        stopWithTransport,
      });
      return;
    }
    let elapsed = 0;
    let sourcePosition = Math.max(0, clipOriginSeconds || 0);
    let currentBuffer: AudioBuffer | null = buffer;
    let isFirstWindow = true;
    while (elapsed < playableDuration - 0.000001 && currentBuffer) {
      const residentStartSeconds = typeof streamer.getResidentStartSeconds === 'function'
        ? streamer.getResidentStartSeconds()
        : 0;
      const offset = isFirstWindow
        ? initialOffset
        : Math.max(0, sourcePosition - residentStartSeconds);
      const available = Math.max(0, currentBuffer.duration - offset);
      const consumed = Math.min((playableDuration - elapsed) * rate, available);
      if (consumed <= 0.000001) break;
      const source = this.ctx.createBufferSource();
      source.buffer = currentBuffer;
      source.playbackRate.setValueAtTime(rate, time + elapsed);
      source.connect(panner);
      if (stopWithTransport) {
        const sources = this.presetSampleSources ??= new Set();
        sources.add(source);
        source.onended = () => sources.delete(source);
      }
      source.start(time + elapsed, offset, consumed);
      const playedSeconds = consumed / rate;
      elapsed += playedSeconds;
      sourcePosition += consumed;
      isFirstWindow = false;
      if (elapsed < playableDuration - 0.000001) {
        streamer.setPlayhead(sourcePosition * sr);
        currentBuffer = streamer.getResidentBuffer();
      }
    }
  }

  private sampleStreamerToWindow(
    streamer: SampleStreamer,
    clipOriginSeconds: number,
    sampleRate: number
  ): AudioBuffer | null {
    streamer.setPlayhead(
      Math.max(0, (clipOriginSeconds || 0) * (sampleRate || 48000))
    );
    return streamer.getResidentBuffer() ?? null;
  }

  /**
   * Live playback of a compressed streamer: schedule the resident window now,
   * then decode and schedule each following bounded window shortly before the
   * previous one ends. Only two decoded windows stay alive at a time instead of
   * holding the whole file's PCM.
   */
  private scheduleAsyncStreamerWindows(params: {
    streamer: SampleStreamer;
    panner: StereoPannerNode;
    time: number;
    rate: number;
    sr: number;
    clipOriginSeconds: number;
    playableDuration: number;
    initialBuffer: AudioBuffer | null;
    initialOffset: number;
    stopWithTransport: boolean;
  }): void {
    const {
      streamer,
      panner,
      time,
      rate,
      sr,
      clipOriginSeconds,
      playableDuration,
      initialBuffer,
      initialOffset,
      stopWithTransport,
    } = params;
    const epoch = (this.presetSampleEpoch ??= 0);
    const cancelled = () =>
      stopWithTransport && (this.presetSampleEpoch ?? 0) !== epoch;
    let elapsed = 0;
    let sourcePosition = Math.max(0, clipOriginSeconds || 0);
    let currentBuffer = initialBuffer;
    let isFirstWindow = true;
    const lookaheadSeconds = Math.min(5, Math.max(0.5, playableDuration / 4));
    const step = async (): Promise<void> => {
      while (
        elapsed < playableDuration - 0.000001 &&
        !cancelled()
      ) {
        if (!currentBuffer) {
          currentBuffer = await streamer.prepareWindowAt(sourcePosition * sr);
          if (cancelled()) return;
          if (!currentBuffer) return;
        }
        const residentStart = streamer.getResidentStartSeconds?.() ?? 0;
        const offset = isFirstWindow
          ? Math.max(0, initialOffset)
          : Math.max(0, sourcePosition - residentStart);
        const available = Math.max(0, currentBuffer.duration - offset);
        const consumed = Math.min((playableDuration - elapsed) * rate, available);
        if (consumed <= 0.000001) return;
        let when = time + elapsed;
        let playOffset = offset;
        let playDuration = consumed;
        const now = this.ctx.currentTime ?? 0;
        if (when < now) {
          const late = (now - when) * rate;
          if (late >= consumed * 0.999) {
            elapsed += consumed / rate;
            sourcePosition += consumed;
            isFirstWindow = false;
            currentBuffer = null;
            continue;
          }
          playOffset += late;
          playDuration -= late;
          when = now;
        }
        const source = this.ctx.createBufferSource();
        source.buffer = currentBuffer;
        source.playbackRate.setValueAtTime(rate, when);
        source.connect(panner);
        if (stopWithTransport) {
          const sources = this.presetSampleSources ??= new Set();
          sources.add(source);
          source.onended = () => sources.delete(source);
        }
        source.start(when, playOffset, playDuration);
        elapsed += consumed / rate;
        sourcePosition += consumed;
        isFirstWindow = false;
        currentBuffer = null;
        if (elapsed >= playableDuration - 0.000001) return;
        const windowEnd = time + elapsed;
        const waitMs = Math.max(
          0,
          (windowEnd - (this.ctx.currentTime ?? 0) - lookaheadSeconds) * 1000,
        );
        await this.waitForPresetTimer(waitMs);
        if (cancelled()) return;
      }
    };
    void step().catch(() => {
      // A decode failure stops this voice cleanly; the rest of the mix keeps playing.
    });
  }

  private waitForPresetTimer(delayMs: number): Promise<void> {
    if (delayMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timers = (this.presetSampleTimers ??= new Set());
      const entry = {
        timer: setTimeout(() => {
          timers.delete(entry);
          resolve();
        }, delayMs),
        resolve,
      };
      timers.add(entry);
    });
  }


  /**
   * Reverse an AudioBuffer in place by producing a new buffer whose per-channel
   * PCM is the source playback buffer flipped in time. Used only when a clip is
   * reversed and has no SampleStreamer, so the resulting buffer is durably cached
   * by `stemAudioCache` and reused by both the live path and the export path.
   *
   * The `channels` callback is intentionally supplied by the caller so this helper
   * stays oblivious to the source layout (raw Float32Array[] vs the streamed-window
   * layout) and remains a pure transform.
   */
  reverseBuffer(
    source: AudioBuffer,
    channelFactory: (channelIndex: number, source: AudioBuffer) => Float32Array,
  ): AudioBuffer {
    const out = this.ctx.createBuffer(
      source.numberOfChannels,
      source.length,
      source.sampleRate,
    );
    for (let c = 0; c < source.numberOfChannels; c++) {
      out.getChannelData(c).set(channelFactory(c, source).slice());
    }
    return out;
  }

  /**
   * Peak level (0-1) of a track's post-fader output. Reads a dead-end analyser
   * tap, so it never changes the signal; a track with no graph yet reports 0
   * instead of inventing movement.
   */
  getTrackLevel(id: string): number {
    const analyser = this.trackAnalysers.get(id);
    if (!analyser) return 0;
    if (this._trackMeterBuffer.length !== analyser.fftSize) {
      this._trackMeterBuffer = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(this._trackMeterBuffer);
    let peak = 0;
    for (let i = 0; i < this._trackMeterBuffer.length; i++) {
      const value = Math.abs(this._trackMeterBuffer[i]);
      if (value > peak) peak = value;
    }
    return Math.min(1, peak);
  }

  /**
   * Combined RMS of one strip's direct output and its send contributions in
   * dBFS. The send feeds are weighted by the current return wet levels, so an
   * A/B match follows the audible reverb/echo contribution rather than the raw
   * send tap alone.
   */
  getTrackMomentaryLevelDb(id: string): number {
    const parts: Array<{ analyser: AnalyserNode; gain: number }> = [];
    const direct = this.trackAnalysers.get(id);
    if (direct) parts.push({ analyser: direct, gain: 1 });

    const isolated = this.trackIsolatedReturns.get(id);
    if (isolated) {
      // The private chains already include the return wet gains, so these are
      // the actual per-strip reverb and echo contributions.
      parts.push({ analyser: isolated.reverbMeter, gain: 1 });
      parts.push({ analyser: isolated.echoMeter, gain: 1 });
    } else {
      const sends = this.trackSendAnalysers?.get(id);
      if (sends) {
        parts.push({
          analyser: sends.a,
          gain: Math.max(0, this.reverbWet.gain.value),
        });
        parts.push({
          analyser: sends.b,
          gain: Math.max(0, this.echoWet.gain.value),
        });
        if (sends.c) {
          parts.push({
            analyser: sends.c,
            gain: Math.max(0, this.auxChorusWet?.gain.value ?? 0),
          });
        }
        if (sends.d) {
          parts.push({
            analyser: sends.d,
            gain: Math.max(0, this.auxDRoomWet?.gain.value ?? 0),
          });
        }
        if (sends.e) {
          parts.push({
            analyser: sends.e,
            gain: Math.max(0, this.auxEPlateWet?.gain.value ?? 0),
          });
        }
        if (sends.f) {
          parts.push({
            analyser: sends.f,
            gain: Math.max(0, this.auxFPingPongWet?.gain.value ?? 0),
          });
        }
        if (sends.g) {
          parts.push({
            analyser: sends.g,
            gain: Math.max(0, this.auxGFlangerWet?.gain.value ?? 0),
          });
        }
        if (sends.h) {
          parts.push({
            analyser: sends.h,
            gain: Math.max(0, this.auxHSpringWet?.gain.value ?? 0),
          });
        }
      }
    }

    if (parts.length === 0) return -120;
    let power = 0;
    for (const part of parts) {
      const rms = this.analyserRms(part.analyser);
      power += (rms * part.gain) ** 2;
    }
    const rms = Math.sqrt(power);
    return Math.max(-120, 20 * Math.log10(Math.max(rms, 1e-6)));
  }

  /**
   * Build a private per-strip copy of the shared reverb/echo return. It is fed
   * from this strip's post-trim sends, measured through dead-end analysers, and
   * never connected to the master, so the audible mix and export are unchanged.
   */
  beginTrackAbMeasurement(trackId: string): void {
    const id = trackId.toString();
    if (this.trackIsolatedReturns.has(id)) return;
    this.getTrackOutput(id);
    const sendA = this.trackSendAGains.get(id);
    const sendB = this.trackSendBGains.get(id);
    if (!sendA || !sendB) return;

    const reverb = this.ctx.createConvolver();
    reverb.buffer = this.reverbConvolver.buffer;
    const reverbWet = this.ctx.createGain();
    reverbWet.gain.value = this.reverbWet.gain.value;
    const reverbMeter = this.ctx.createAnalyser();
    reverbMeter.fftSize = 256;
    sendA.connect(reverb);
    reverb.connect(reverbWet);
    reverbWet.connect(reverbMeter);

    const echoDelay = this.ctx.createDelay(2);
    echoDelay.delayTime.value = this.echoDelay.delayTime.value;
    const echoDamp = this.ctx.createBiquadFilter();
    echoDamp.type = 'lowpass';
    echoDamp.frequency.value = this.echoDamp.frequency.value;
    const echoFeedback = this.ctx.createGain();
    echoFeedback.gain.value = this.echoFeedback.gain.value;
    const echoWet = this.ctx.createGain();
    echoWet.gain.value = this.echoWet.gain.value;
    const echoMeter = this.ctx.createAnalyser();
    echoMeter.fftSize = 256;
    sendB.connect(echoDelay);
    echoDelay.connect(echoDamp);
    echoDamp.connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    echoDelay.connect(echoWet);
    echoWet.connect(echoMeter);
    // A dead-end analyser is not pulled by Web Audio. Sum the two meter taps
    // into a zero-gain destination so the private chain actually processes.
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    reverbMeter.connect(sink);
    echoMeter.connect(sink);
    sink.connect(this.ctx.destination);

    this.trackIsolatedReturns.set(id, {
      reverb,
      reverbWet,
      reverbMeter,
      echoDelay,
      echoDamp,
      echoFeedback,
      echoWet,
      echoMeter,
      sink,
    });
  }

  /** Tear down the private measurement return; shared sends remain connected. */
  endTrackAbMeasurement(trackId: string): void {
    const id = trackId.toString();
    const chain = this.trackIsolatedReturns.get(id);
    if (!chain) return;
    try { this.trackSendAGains.get(id)?.disconnect(chain.reverb); } catch { /* already detached */ }
    try { this.trackSendBGains.get(id)?.disconnect(chain.echoDelay); } catch { /* already detached */ }
    for (const node of [
      chain.reverb,
      chain.reverbWet,
      chain.reverbMeter,
      chain.echoDelay,
      chain.echoDamp,
      chain.echoFeedback,
      chain.echoWet,
      chain.echoMeter,
      chain.sink,
    ]) {
      try { node.disconnect(); } catch { /* already detached */ }
    }
    this.trackIsolatedReturns.delete(id);
  }

  private analyserRms(analyser: AnalyserNode): number {
    if (this._trackAbMeterBuffer.length !== analyser.fftSize) {
      this._trackAbMeterBuffer = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(this._trackAbMeterBuffer);
    let sumSq = 0;
    for (let i = 0; i < this._trackAbMeterBuffer.length; i++) {
      const value = this._trackAbMeterBuffer[i];
      sumSq += value * value;
    }
    return Math.sqrt(sumSq / this._trackAbMeterBuffer.length);
  }

  /**
   * Stereo correlation (−1…1) of a track's post-fader signal for mono
   * compatibility. The tap is dead-end and cached per track; a source with no
   * live fader reports null rather than a misleading zero.
   */
  getTrackCorrelation(id: string): number | null {
    const source = this.trackFaderGains.get(id);
    if (!source) return null;
    let tap = this.trackCorrelationTaps.get(id);
    if (!tap) {
      const splitter = this.ctx.createChannelSplitter(2);
      const left = this.ctx.createAnalyser();
      const right = this.ctx.createAnalyser();
      left.fftSize = 512;
      right.fftSize = 512;
      source.connect(splitter);
      splitter.connect(left, 0);
      splitter.connect(right, 1);
      tap = {
        source,
        splitter,
        left,
        right,
        leftBuffer: new Float32Array(left.fftSize),
        rightBuffer: new Float32Array(right.fftSize),
      };
      this.trackCorrelationTaps.set(id, tap);
    }
    tap.left.getFloatTimeDomainData(tap.leftBuffer);
    tap.right.getFloatTimeDomainData(tap.rightBuffer);
    return monoCompatibilityCorrelation(tap.leftBuffer, tap.rightBuffer);
  }

  private releaseTrackCorrelation(id: string): void {
    const tap = this.trackCorrelationTaps.get(id);
    if (!tap) return;
    try {
      tap.source.disconnect(tap.splitter);
    } catch {
      /* already detached */
    }
    try {
      tap.splitter.disconnect();
    } catch {
      /* already detached */
    }
    this.trackCorrelationTaps.delete(id);
  }

  /**
   * Route a track's post-fader output into an audio bus, or back to master.
   *
   * This is the live half of the same routing model the offline renderer
   * uses: a bus is a real summing channel with its own inserts, fader, pan,
   * sends and meter. Routing the bus into itself (or through a descendant)
   * would create a feedback loop, so that request falls back to master.
   */
  setTrackBus(trackId: string | number, busId: string | undefined): void {
    const id = trackId.toString();
    const output = this.trackOutputs.get(id) ?? this.getTrackOutput(id);
    const candidate = busId ? busId.toString() : '';
    const safeBus =
      candidate && candidate !== id && !this.wouldCreateBusCycle(id, candidate)
        ? candidate
        : '';
    const destination = safeBus ? this.getTrackOutput(safeBus) : this.masterGain;
    const previous = this.trackOutputDestinations.get(id);

    // Disconnect only the old destination. `output.disconnect()` would also
    // tear down the post-fader meter tap, which is a dead-end branch.
    if (previous) {
      try { output.disconnect(previous); } catch { /* already disconnected */ }
    }
    output.connect(destination);

    if (safeBus) this.trackBusRoutes.set(id, safeBus);
    else this.trackBusRoutes.delete(id);
    this.trackOutputDestinations.set(id, destination);
  }

  /** Current audio-bus parent for a track (undefined = master). */
  getTrackBus(trackId: string | number): string | undefined {
    return this.trackBusRoutes.get(trackId.toString());
  }

  /**
   * Remove a deleted track from the routing graph. Members of a deleted bus
   * fall back to master immediately instead of feeding an orphaned node.
   */
  removeTrackRouting(trackId: string | number): void {
    const id = trackId.toString();
    const output = this.trackOutputs.get(id);
    if (output) {
      try { output.disconnect(); } catch { /* no outgoing edge */ }
    }
    this.releaseTrackCorrelation(id);
    this.endTrackAbMeasurement(id);
    this.trackSendAnalysers.delete(id);
    this.trackSendAGains.delete(id);
    this.trackSendBGains.delete(id);
    this.trackSendCGains.delete(id);
    this.trackSendDGains.delete(id);
    this.trackSendEGains.delete(id);
    this.trackSendFGains.delete(id);
    this.trackSendGGains.delete(id);
    this.trackSendHGains.delete(id);
    this.trackExtraSendGains.delete(id);
    this.trackOutputs.delete(id);
    this.trackOutputDestinations.delete(id);
    this.trackBusRoutes.delete(id);
    for (const [memberId, parent] of [...this.trackBusRoutes.entries()]) {
      if (parent === id) this.setTrackBus(memberId, undefined);
    }
  }

  private wouldCreateBusCycle(trackId: string, busId: string): boolean {
    let current: string | undefined = busId;
    const seen = new Set<string>([trackId]);
    while (current) {
      if (seen.has(current)) return true;
      seen.add(current);
      current = this.trackBusRoutes.get(current);
    }
    return false;
  }

  getTrackOutput(id: string): GainNode {
    if (!this.trackPhaseNodes.has(id)) {
      // Complete Pro Signal Chain
      const phase = this.ctx.createGain(); // Phase Inversion Node
      const width = this.ctx.createStereoPanner(); // Track pan
      const storedPan = this.tracksMap.get(id)?.pan ?? 0;
      width.pan.value = storedPan;
      const stereoWidthStage = createStereoWidthStage(
        this.ctx,
        this.tracksMap.get(id)?.stereoWidth,
      );
      const panComp = this.ctx.createGain(); // Pan-law centre compensation
      const fader = this.ctx.createGain(); // Post-fader Gain
      const output = this.ctx.createGain(); // Final Track Out
      panComp.gain.value = panLawGain(storedPan, this.panLaw());

      // Channel filter: sits after the insert rack so a `cutoff` automation
      // lane sweeps the whole channel (notes and clips), not just new voices.
      // Open by default, so an un-automated channel is unchanged.
      const channelFilter = this.ctx.createBiquadFilter();
      channelFilter.type = "lowpass";
      channelFilter.frequency.value =
        AudioEngineService.CHANNEL_FILTER_DEFAULT_HZ;
      channelFilter.Q.value = 0.0001;

      // Insert per-track effects rack between phase and width
      const rack = new DynamicEffectsRack(this.ctx);
      this.trackEffectsRacks.set(id, rack);

      // Fire-and-forget: enable worklet-based effects for this track
      // Falls back gracefully to main-thread plugins if worklet fails
      rack.enableWorklet().then((ok) => {
        if (ok) this.logger.info(`AudioEngine: Worklet effects enabled for track ${id}`);
      });

      phase.connect(rack.input);
      rack.output.connect(channelFilter);
      // Width first, then pan: narrowing a panned track must not sum its
      // left/right sides back to the centre. The pan-law compensation stays
      // after the panner so it still matches the live pan law.
      if (stereoWidthStage) {
        channelFilter.connect(stereoWidthStage.input);
        stereoWidthStage.output.connect(width);
        this.trackStereoWidthStages.set(id, stereoWidthStage);
      } else {
        channelFilter.connect(width);
      }
      width.connect(panComp);
      panComp.connect(fader);
      const abTrim = this.ctx.createGain();
      fader.connect(abTrim);
      abTrim.connect(output);
      output.connect(this.masterGain);
      this.trackOutputDestinations.set(id, this.masterGain);

      this.trackPhaseNodes.set(id, phase);
      this.trackWidthNodes.set(id, width);
      this.trackPanLawGains.set(id, panComp);
      this.trackFilterNodes.set(id, channelFilter);
      this.trackFaderGains.set(id, fader);
      this.trackAbMatchGains.set(id, abTrim);
      this.trackOutputs.set(id, output);

      // Post-fader meter tap: a dead end, so metering never alters the sound.
      const meter = this.ctx.createAnalyser();
      meter.fftSize = 256;
      meter.smoothingTimeConstant = 0.4;
      output.connect(meter);
      this.trackAnalysers.set(id, meter);

      // Sends tap after the A/B trim so a level-matched bypass follows the
      // channel's send contribution instead of leaving the reverb/echo louder
      // than the dry path.
      const sA = this.ctx.createGain();
      sA.gain.value = 0;
      abTrim.connect(sA);
      sA.connect(this.sendAReturn);
      const sendAMeter = this.ctx.createAnalyser();
      sendAMeter.fftSize = 256;
      sA.connect(sendAMeter);
      this.trackSendAGains.set(id, sA);

      const sB = this.ctx.createGain();
      sB.gain.value = 0;
      abTrim.connect(sB);
      sB.connect(this.sendBReturn);
      const sendBMeter = this.ctx.createAnalyser();
      sendBMeter.fftSize = 256;
      sB.connect(sendBMeter);
      this.trackSendBGains.set(id, sB);

      const sC = this.ctx.createGain();
      sC.gain.value = 0;
      abTrim.connect(sC);
      sC.connect(this.sendCReturn);
      const sendCMeter = this.ctx.createAnalyser();
      sendCMeter.fftSize = 256;
      sC.connect(sendCMeter);
      this.trackSendCGains.set(id, sC);

      const sD = this.ctx.createGain();
      sD.gain.value = 0;
      abTrim.connect(sD);
      sD.connect(this.sendDReturn);
      const sendDMeter = this.ctx.createAnalyser();
      sendDMeter.fftSize = 256;
      sD.connect(sendDMeter);
      this.trackSendDGains.set(id, sD);

      const sE = this.ctx.createGain();
      sE.gain.value = 0;
      abTrim.connect(sE);
      sE.connect(this.sendEReturn);
      const sendEMeter = this.ctx.createAnalyser();
      sendEMeter.fftSize = 256;
      sE.connect(sendEMeter);
      this.trackSendEGains.set(id, sE);

      const sF = this.ctx.createGain();
      sF.gain.value = 0;
      abTrim.connect(sF);
      sF.connect(this.sendFReturn);
      const sendFMeter = this.ctx.createAnalyser();
      sendFMeter.fftSize = 256;
      sF.connect(sendFMeter);
      this.trackSendFGains.set(id, sF);

      const sG = this.ctx.createGain();
      sG.gain.value = 0;
      abTrim.connect(sG);
      sG.connect(this.sendGReturn);
      const sendGMeter = this.ctx.createAnalyser();
      sendGMeter.fftSize = 256;
      sG.connect(sendGMeter);
      this.trackSendGGains.set(id, sG);

      const sH = this.ctx.createGain();
      sH.gain.value = 0;
      abTrim.connect(sH);
      sH.connect(this.sendHReturn);
      const sendHMeter = this.ctx.createAnalyser();
      sendHMeter.fftSize = 256;
      sH.connect(sendHMeter);
      this.trackSendHGains.set(id, sH);

      this.trackSendAnalysers.set(id, {
        a: sendAMeter,
        b: sendBMeter,
        c: sendCMeter,
        d: sendDMeter,
        e: sendEMeter,
        f: sendFMeter,
        g: sendGMeter,
        h: sendHMeter,
      });

      // Buses I-P reuse the effect processors through extra return gates.
      const initialAuxSends = this.tracksMap.get(id)?.auxSends;
      const extraSends = new Map<string, GainNode>();
      for (const bus of AUX_BUS_IDS.slice(8)) {
        const send = this.ctx.createGain();
        send.gain.value = Math.max(
          0,
          Math.min(1.5, Number(initialAuxSends?.[bus]) || 0),
        );
        abTrim.connect(send);
        send.connect(this.ensureAuxReturn(bus));
        extraSends.set(bus, send);
      }
      this.trackExtraSendGains.set(id, extraSends);
    }
    return this.trackPhaseNodes.get(id)!;
  }

  /** Get (or lazily create) a per-track DynamicEffectsRack for insert/send routing */
  getTrackEffectsRack(trackId: string): DynamicEffectsRack {
    this.getTrackOutput(trackId); // ensure signal chain exists
    if (!this.trackEffectsRacks.has(trackId)) {
      const rack = new DynamicEffectsRack(this.ctx);
      this.trackEffectsRacks.set(trackId, rack);
    }
    return this.trackEffectsRacks.get(trackId)!;
  }

  /**
   * Sprint B1 Phase 2 — live WASM plugin inserts.
   *
   * Hosts the track's chain in a `plugin-chain-processor` worklet spliced
   * between the effects rack and the width node, so the DSP runs on the audio
   * rendering thread. An empty chain removes the insert and restores the
   * direct rack → width routing.
   *
   * `getChain` resolves the live chain to slot descriptions (kernel name +
   * params); the engine only wires nodes and pushes the chain to the audio
   * thread. A plugin whose kernel has not loaded resolves to the worklet's
   * identity kernel, i.e. audio passes through — the ScriptProcessor this
   * replaced returned early on a missing provider *without* writing its output
   * buffer, which silenced the track.
   */
  installTrackPluginInsert(
    trackId: string,
    pluginIds: string[],
    getChain?: LivePluginChainProvider
  ): void {
    this.getTrackOutput(trackId); // ensure signal chain exists
    const rack = this.trackEffectsRacks.get(trackId);
    const width = this.trackWidthNodes.get(trackId);
    const insert = this.trackPluginInserts.get(trackId);
    if (!rack || !width) return;

    // The rack feeds the channel filter, not the width node directly. Splice
    // the insert at the real destination so the filter is never bypassed.
    const destination = this.trackFilterNodes?.get(trackId) ?? width;

    // Empty chain → remove any existing insert and restore direct routing.
    if (pluginIds.length === 0) {
      if (insert) {
        this.releaseTrackPluginInsert(trackId);
        rack.output.connect(destination);
      }
      return;
    }

    // Keep an installed insert in sync with the track's current chain. A
    // second toggle previously returned here and never reached the worklet.
    if (insert) {
      insert.ids = [...pluginIds];
      insert.provider = getChain;
      this.pushPluginChain(insert);
      return;
    }

    if (
      !this.whenPluginChainWorkletReady(() =>
        this.installTrackPluginInsert(trackId, pluginIds, getChain)
      )
    ) {
      return;
    }

    const next = this.createLivePluginInsert(
      pluginIds,
      getChain,
      1,
      `track:${trackId}`
    );
    if (!next) return;

    try {
      rack.output.disconnect(destination);
    } catch {
      // The rack may already have been rewired by a failed install; the
      // insert still needs to be attached to the live destination.
    }
    rack.output.connect(next.node);
    next.node.connect(destination);
    this.trackPluginInserts.set(trackId, next);
  }

  /**
   * Drop a track's live plugin insert and its chain poller without touching the
   * mixer graph — for a deleted track, where rewiring the rack would be wrong.
   */
  releaseTrackPluginInsert(trackId: string): void {
    const insert = this.trackPluginInserts.get(trackId);
    if (!insert) return;
    // Sever both edges, so a re-install (undo of a track deletion) cannot leave
    // the old node silently fed by the rack.
    try {
      this.trackEffectsRacks.get(trackId)?.output.disconnect(insert.node);
    } catch {
      /* not connected */
    }
    this.stopPluginChainPoll(insert);
    try {
      insert.node.disconnect();
    } catch {
      /* already disconnected */
    }
    this.trackPluginInserts.delete(trackId);
    this.ensurePluginMeterLevels().update((all) => {
      const next = { ...all };
      delete next[`track:${trackId}`];
      return next;
    });
  }

  // ── Live plugin insert host (plugin-chain-processor worklet) ─────────────

  /**
   * Chain poll period: fast enough that a knob move is audible on the next
   * tick, slow enough that the signature diff costs nothing next to a render
   * quantum on the audio thread.
   */
  private static readonly PLUGIN_CHAIN_POLL_MS = 200;

  /** Live DSP insert spliced between the width merger and the pre-master bus. */
  private masterPluginInsert: LivePluginInsert | null = null;
  /** Active plugin ids for the master-bus live insert. */
  readonly masterPluginIds = signal<string[]>([]);
  /**
   * True post-insert peaks from the plugin-chain worklet, keyed by `master`
   * or `track:<trackId>`. Each entry is the peak after that slot's kernel, so
   * the rack can meter every insert without a second analyser graph.
   */
  readonly pluginMeterLevels = signal<
    Record<string, Array<{ id: string; peak: number; reduction: number }>>
  >({});

  /**
   * Lazy-safe accessor. Several engine tests build the service with
   * `Object.create(AudioEngineService.prototype)`, which never runs field
   * initialisers; those instances must still be able to install or release a
   * plugin chain without throwing on the meter signal.
   */
  private ensurePluginMeterLevels() {
    if (!this.pluginMeterLevels) {
      (this as any).pluginMeterLevels = signal<
        Record<string, Array<{ id: string; peak: number; reduction: number }>>
      >({});
    }
    return this.pluginMeterLevels;
  }

  private _pluginChainWorkletLoaded = false;
  private _pluginChainWorkletInitPromise: Promise<boolean> | null = null;

  /**
   * Register the plugin-chain worklet module once. Resolves false when this
   * host cannot host AudioWorklet DSP; a live insert then stays dry
   * (unprocessed, never silent) rather than falling back to main-thread DSP,
   * which is the cost this worklet exists to remove.
   */
  private initPluginChainWorklet(): Promise<boolean> {
    if (this._pluginChainWorkletLoaded) return Promise.resolve(true);
    if (this._pluginChainWorkletInitPromise) {
      return this._pluginChainWorkletInitPromise;
    }

    this._pluginChainWorkletInitPromise = (async () => {
      try {
        if (
          typeof (this.ctx as any).audioWorklet?.addModule !== 'function' ||
          typeof AudioWorkletNode === 'undefined'
        ) {
          this.logger.warn(
            'AudioEngine: this host has no AudioWorklet, so live plugin inserts stay dry.'
          );
        } else {
          await this.ctx.audioWorklet.addModule(
            'assets/worklets/plugin-chain-processor.worklet.js'
          );
          this._pluginChainWorkletLoaded = true;
          this.logger.info(
            'AudioEngine: plugin-chain worklet active — live plugin inserts run on the audio thread.'
          );
        }
      } catch (err: any) {
        this.logger.warn(
          'AudioEngine: plugin-chain worklet load failed, live plugin inserts stay dry.',
          err?.message
        );
      }
      // Only a successful load is cached: a transient failure (offline boot, a
      // cancelled fetch) must not disable live inserts for the whole session.
      if (!this._pluginChainWorkletLoaded) {
        this._pluginChainWorkletInitPromise = null;
      }
      return this._pluginChainWorkletLoaded;
    })();

    return this._pluginChainWorkletInitPromise;
  }

  /**
   * True when the worklet module is already registered. Otherwise the module
   * load is kicked off and `apply` runs as soon as it lands, so a plugin
   * toggled during boot still reaches the audio thread.
   */
  private whenPluginChainWorkletReady(apply: () => void): boolean {
    if (this._pluginChainWorkletLoaded) return true;
    void this.initPluginChainWorklet().then((ready) => {
      if (ready) apply();
    });
    return false;
  }

  /** Build the worklet node and start polling the chain into it. */
  private createLivePluginInsert(
    pluginIds: string[],
    provider: LivePluginChainProvider | undefined,
    channels: 1 | 2,
    meterKey: string
  ): LivePluginInsert | null {
    let node: AudioWorkletNode;
    try {
      node = new AudioWorkletNode(this.ctx, 'plugin-chain-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: channels,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        outputChannelCount: [channels],
        processorOptions: { channels },
      });
    } catch (err: any) {
      this.logger.warn(
        'AudioEngine: plugin-chain node creation failed, insert stays dry.',
        err?.message
      );
      return null;
    }

    node.port.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        levels?: Array<{ id?: unknown; peak?: unknown; reduction?: unknown }>;
      } | null;
      if (data?.type !== 'levels' || !Array.isArray(data.levels)) return;
      const levels = data.levels
        .filter(
          (level): level is { id: string; peak: number; reduction?: unknown } =>
            !!level &&
            typeof level.id === 'string' &&
            typeof level.peak === 'number' &&
            Number.isFinite(level.peak)
        )
        .map((level) => ({
          id: level.id,
          peak: Math.max(0, level.peak),
          reduction:
            typeof level.reduction === 'number' &&
            Number.isFinite(level.reduction)
              ? Math.max(0, Math.min(60, level.reduction))
              : 0,
        }));
      this.ensurePluginMeterLevels().update((all) => ({ ...all, [meterKey]: levels }));
    };

    const insert: LivePluginInsert = {
      node,
      channels,
      ids: [...pluginIds],
      provider,
      signature: '',
      meterKey,
      poll: null,
    };
    this.pushPluginChain(insert);
    insert.poll = setInterval(
      () => this.pushPluginChain(insert),
      AudioEngineService.PLUGIN_CHAIN_POLL_MS
    );
    return insert;
  }

  /**
   * Resolve the chain and hand it to the audio thread — but only when it
   * actually changed, since the poll runs five times a second for the life of
   * the insert.
   */
  private pushPluginChain(insert: LivePluginInsert): void {
    const slots = this.resolveLiveChain(insert.ids, insert.provider);
    const signature = slots
      .map(
        (slot) => `${slot.id}:${slot.kernel}:${Array.from(slot.params).join(',')}`
      )
      .join('|');
    if (signature === insert.signature) return;
    insert.signature = signature;
    try {
      insert.node.port.postMessage({ type: 'chain', slots });
    } catch (err: any) {
      // A closed context or a detached port must never take the engine down.
      this.logger.warn(
        'AudioEngine: could not push the live plugin chain.',
        err?.message
      );
    }
  }

  /**
   * One slot per requested plugin id, in chain order. A plugin with no loaded
   * kernel — a module still in flight, a community kernel this build does not
   * ship — resolves to the worklet's identity kernel, so the running chain
   * matches the rack the artist is looking at and never turns into silence.
   */
  private resolveLiveChain(
    ids: string[],
    provider: LivePluginChainProvider | undefined
  ): LivePluginSlot[] {
    const provided = provider ? provider(ids) : null;
    return ids.map((id, index) => {
      const slot = provided?.[index];
      if (!slot) return { id, kernel: 'identity', params: new Float32Array(0) };
      return {
        id: slot.id || id,
        kernel: slot.kernel || 'identity',
        params: slot.params?.length ? slot.params : new Float32Array(0),
      };
    });
  }

  /** Stop an insert's chain poller. Safe to call twice. */
  private stopPluginChainPoll(insert: LivePluginInsert): void {
    if (insert.poll !== null) {
      clearInterval(insert.poll);
      insert.poll = null;
    }
  }

  // ── Master-bus live insert + audition (Sprint B1 Phase 3) ─────────────────

  // ── Audition (Sprint B1 Phase 3) — play polished offline render via the live ctx ─

  /** Source + monitoring gain dedicated to auditioning offline buffers, wired
   *  straight to ctx.destination so it bypasses master gain + limiter. */
  private auditionSource: AudioBufferSourceNode | null = null;
  /** Source whose end came from an explicit stop, not natural completion. */
  private auditionStoppedSource: AudioBufferSourceNode | null = null;
  private readonly auditionMonitorGain = this.ctx.createGain();
  readonly auditionPlaying = signal(false);
  readonly auditionProgress = signal(0); // 0..1, wraps while looping
  readonly auditionDuration = signal(0); // seconds
  readonly auditionLooping = signal(false);

  /**
   * Audition a rendered AudioBuffer through the live audio context. Connects
   * via a private monitor gain to ctx.destination — never into masterGain,
   * so the loop never feeds back through the plugin chain or limiter.
   *
   * @param onEnd optional callback fired when the source finishes; the flag
   *              is true only for a natural end and false when stopped. A
   *              looping source reports only when it is stopped.
   * @param options.loop repeat until `stopAudition()` is called.
   */
  playAudition(
    buffer: AudioBuffer,
    onEnd?: (natural: boolean) => void,
    options?: { loop?: boolean },
  ): void {
    this.stopAudition();
    if (this.ctx.state === 'suspended') void this.ctx.resume();

    this.auditionMonitorGain.connect(this.ctx.destination);
    this.auditionMonitorGain.gain.value = 0.95;

    const loop = options?.loop === true;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    src.connect(this.auditionMonitorGain);
    const startTs = performance.now();
    this.auditionSource = src;
    this.auditionPlaying.set(true);
    this.auditionDuration.set(buffer.duration);
    this.auditionLooping.set(loop);
    this.auditionProgress.set(0);

    const tick = () => {
      if (this.auditionSource !== src) return;
      const elapsed = (performance.now() - startTs) / 1000;
      const duration = Math.max(0.001, buffer.duration);
      // A looping source never ends, so show where we are in the current pass.
      const ratio = loop
        ? (elapsed % duration) / duration
        : Math.min(1, elapsed / duration);
      this.auditionProgress.set(ratio);
      if ((loop || ratio < 1) && this.auditionPlaying()) {
        requestAnimationFrame(tick);
      }
    };
    src.onended = () => {
      const superseded = this.auditionSource !== src;
      const stopped = this.auditionStoppedSource === src;
      if (stopped) this.auditionStoppedSource = null;
      if (superseded) {
        // A newer preview replaced this one. Report the stop to the caller
        // that asked for it, but never touch the playback that took over.
        if (stopped) onEnd?.(false);
        return;
      }
      this.auditionStoppedSource = null;
      this.auditionSource = null;
      this.auditionPlaying.set(false);
      this.auditionLooping.set(false);
      // A natural end leaves the playhead at the end so a caller can show a
      // completed pass; an explicit stop rewinds it.
      this.auditionProgress.set(stopped ? 0 : 1);
      onEnd?.(!stopped);
    };
    src.start();
    requestAnimationFrame(tick);
  }

  stopAudition(): void {
    this.auditionLooping.set(false);
    const src = this.auditionSource;
    if (!src) {
      this.auditionStoppedSource = null;
      return;
    }
    this.auditionStoppedSource = src;
    // The stop is immediate for whoever pressed it: the preview signal must
    // not stay "playing" until the asynchronous `ended` callback lands (it
    // never does when the context is suspended). `onEnd(false)` still fires
    // from that callback, which also protects any newer preview.
    this.auditionPlaying.set(false);
    this.auditionProgress.set(0);
    try {
      src.stop();
    } catch { /* already stopped */ }
  }

  /** Select the pan law and recompensate every existing pan stage. */
  setPanLaw(law: PanLawDb): PanLawDb {
    const safe: PanLawDb = law === 0 || law === -4.5 ? law : -3;
    this.panLaw.set(safe);
    const now = this.ctx.currentTime;
    for (const [id, panComp] of this.trackPanLawGains) {
      const pan = this.tracksMap.get(id)?.pan ?? 0;
      panComp.gain.setTargetAtTime(panLawGain(pan, safe), now, 0.05);
    }
    return safe;
  }

  updateTrack(id: string | number, patch: any, immediateWidth = false) {
    const idStr = id.toString();
    this.getTrackOutput(idStr); // Ensure nodes exist
    if (patch.busId !== undefined) this.setTrackBus(idStr, patch.busId);

    const fader = this.trackFaderGains.get(idStr);
    const phase = this.trackPhaseNodes.get(idStr);
    const width = this.trackWidthNodes.get(idStr);
    const filter = this.trackFilterNodes.get(idStr);

    if ((patch.gain !== undefined || patch.muted !== undefined) && fader) {
      const previous = this.tracksMap.get(idStr) ?? {};
      const rawGain = Number(
        patch.gain ?? this.baseFaderGains.get(idStr) ?? previous.gain ?? 0.8,
      );
      const baseGain = Number.isFinite(rawGain)
        ? Math.max(0, Math.min(1.5, rawGain))
        : 0.8;
      this.baseFaderGains.set(idStr, baseGain);
      const muted = (patch.muted ?? previous.muted) === true;
      const multiplier = this.vcaMultipliers.get(idStr) ?? 1;
      const targetGain = muted
        ? 0
        : Math.max(0, Math.min(1.5, baseGain * multiplier));
      fader.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.05);
    }

    if (patch.phaseInvert !== undefined && phase)
      phase.gain.setTargetAtTime(
        patch.phaseInvert ? -1 : 1,
        this.ctx.currentTime,
        0.01
      );

    if (patch.pan !== undefined) {
      if (width)
        width.pan.setTargetAtTime(patch.pan, this.ctx.currentTime, 0.05);
      const panComp = this.trackPanLawGains.get(idStr);
      if (panComp)
        panComp.gain.setTargetAtTime(
          panLawGain(patch.pan, this.panLaw()),
          this.ctx.currentTime,
          0.05
        );
    }

    const hasWidthPatch = Object.prototype.hasOwnProperty.call(
      patch,
      'stereoWidth',
    );
    const nextWidth = hasWidthPatch ? (patch.stereoWidth ?? 0) : undefined;
    if (hasWidthPatch) {
      const stage = this.trackStereoWidthStages.get(idStr);
      if (
        stage &&
        (this.tracksMap.get(idStr)?.stereoWidth !== nextWidth || immediateWidth)
      )
        setStereoWidthStageWidth(
          stage,
          nextWidth,
          this.ctx.currentTime,
          immediateWidth ? 0 : 0.05
        );
    }

    if (patch.cutoff !== undefined && filter) {
      const hz = Number(patch.cutoff);
      const safe = Number.isFinite(hz)
        ? Math.max(20, Math.min(20000, hz))
        : 20000;
      filter.frequency.setTargetAtTime(safe, this.ctx.currentTime, 0.02);
    }

    if (patch.sendA !== undefined)
      this.trackSendAGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendA, this.ctx.currentTime, 0.05);
    if (patch.sendB !== undefined)
      this.trackSendBGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendB, this.ctx.currentTime, 0.05);
    if (patch.sendC !== undefined)
      this.trackSendCGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendC, this.ctx.currentTime, 0.05);
    if (patch.sendD !== undefined)
      this.trackSendDGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendD, this.ctx.currentTime, 0.05);
    if (patch.sendE !== undefined)
      this.trackSendEGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendE, this.ctx.currentTime, 0.05);
    if (patch.sendF !== undefined)
      this.trackSendFGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendF, this.ctx.currentTime, 0.05);
    if (patch.sendG !== undefined)
      this.trackSendGGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendG, this.ctx.currentTime, 0.05);
    if (patch.sendH !== undefined)
      this.trackSendHGains
        .get(idStr)
        ?.gain.setTargetAtTime(patch.sendH, this.ctx.currentTime, 0.05);
    if (patch.auxSends && typeof patch.auxSends === 'object') {
      for (const [bus, level] of Object.entries(patch.auxSends)) {
        if (!isAuxBusId(bus)) continue;
        if (AUX_BUS_IDS.indexOf(bus) < 8) continue;
        this.setSendLevel(idStr, bus, Number(level) || 0);
      }
    }

    this.tracksMap.set(idStr, {
      ...(this.tracksMap.get(idStr) || {}),
      ...patch,
      ...(hasWidthPatch ? { stereoWidth: nextWidth } : {}),
    });
  }

  applyProductionParameter(
    trackId: string,
    parameter: string,
    value: number,
    _duration: number = 0.01,
    immediate = false
  ) {
    if (trackId === '0' && parameter === 'tempo') {
      this.tempo.set(value);
      return;
    }
    if (trackId === 'master') {
      if (parameter === 'volume' || parameter === 'gain') {
        this.setMasterOutputLevel(Math.max(0, Math.min(1.5, value)));
      } else if (parameter === 'makeup') {
        this.setMasterMakeupDb(value);
      } else if (parameter === 'compressorThreshold') {
        this.configureCompressor({ threshold: value });
      } else if (parameter === 'compressorRatio') {
        this.setMasterCompressorRatio(value);
      } else if (parameter === 'limiterThreshold') {
        this.setMasterLimiterThreshold(value);
      } else if (parameter === 'filterHz') {
        this.setMasterFilterHz(value);
      } else if (parameter === 'lowShelf') {
        this.setMasterToneEq({ lowShelfDb: value });
      } else if (parameter === 'lowMid') {
        this.setMasterToneEq({ lowMidDb: value });
      } else if (parameter === 'highShelf') {
        this.setMasterToneEq({ highShelfDb: value });
      } else {
        const bandMatch = /^band([1-5])(Threshold|Ratio|Attack|Release|Knee)$/.exec(parameter);
        if (bandMatch) {
          const id = Number(bandMatch[1]);
          const key =
            bandMatch[2] === 'Threshold'
              ? 'threshold'
              : bandMatch[2] === 'Ratio'
                ? 'ratio'
                : bandMatch[2] === 'Attack'
                  ? 'attack'
                  : bandMatch[2] === 'Release'
                    ? 'release'
                    : 'knee';
          const existing = this.getMasteringBands();
          const settings = this.getCompressorSettings();
          const bands: Array<{
            id: number;
            threshold: number;
            ratio: number;
            attack?: number;
            release?: number;
            knee?: number;
          }> = Array.from({ length: 5 }, (_, index) => {
            const bandId = index + 1;
            const current = existing.find((band) => band.id === bandId);
            return current
              ? { ...current }
              : {
                  id: bandId,
                  threshold: settings.threshold,
                  ratio: settings.ratio,
                  attack: 0.01,
                  release: 0.1,
                  knee: 6,
                };
          });
          bands[id - 1][key] = value;
          this.setMasteringBands(bands);
        }
      }
      return;
    }
    // The lane editor offers `reverb`, but the reverb return lives on aux
    // send A — without this mapping the lane drew a curve nothing followed.
    if (parameter === 'reverb') {
      const level = Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 0;
      this.updateTrack(trackId, { sendA: level });
      return;
    }
    // The level lane is offered as `volume` (the field the mixer shows) while
    // the graph's fader is driven by `gain`. `updateTrack` only moves the node
    // for `gain`, so a level lane used to draw a curve and change nothing.
    const field = parameter === 'volume' ? 'gain' : parameter;
    this.updateTrack(trackId, { [field]: value }, field === 'stereoWidth' && immediate);
  }

  /** Return node for any bus, creating I-P lazily on bare test instances. */
  private ensureAuxReturn(bus: AuxBusId): GainNode {
    const fixed: Partial<Record<AuxBusId, GainNode>> = {
      A: this.sendAReturn,
      B: this.sendBReturn,
      C: this.sendCReturn,
      D: this.sendDReturn,
      E: this.sendEReturn,
      F: this.sendFReturn,
      G: this.sendGReturn,
      H: this.sendHReturn,
    };
    if (fixed[bus]) return fixed[bus]!;
    let node = this.extraAuxReturns.get(bus);
    if (!node) {
      node = this.ctx.createGain();
      this.extraAuxReturns.set(bus, node);
    }
    return node;
  }

  private isAuxBusActive(bus: AuxBusId): boolean {
    return AUX_BUS_IDS.indexOf(bus) < this.auxBusCount();
  }

  /** Apply the active bus count to every routing gate. */
  private applyAuxBusGates(): void {
    const now = this.ctx?.currentTime ?? 0;
    const effects = this.auxBusEffects();
    for (const bus of AUX_BUS_IDS) {
      const gates = this.auxBusGates[bus];
      if (!gates) continue;
      const active = this.isAuxBusActive(bus);
      for (const effect of AUX_BUS_EFFECTS) {
        const gate = gates[effect];
        if (!gate?.gain) continue;
        const value = active && effects[bus] === effect ? 1 : 0;
        if (typeof gate.gain.setTargetAtTime === 'function') {
          gate.gain.setTargetAtTime(value, now, 0.015);
        } else {
          gate.gain.value = value;
        }
      }
    }
  }

  /** Set how many aux buses (1-16) the console and export route. */
  setAuxBusCount(count: number): number {
    const next = normalizeAuxBusCount(count);
    this.auxBusCount.set(next);
    this.applyAuxBusGates();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          AUX_BUS_COUNT_STORAGE_KEY,
          JSON.stringify(next),
        );
      }
    } catch {
      /* private mode / blocked storage — the count still applies now */
    }
    return next;
  }

  /** Wire each aux return to every effect input through a 0/1 gate. */
  private wireAuxBusMatrix(): void {
    const inputs: Record<AuxBusEffect, AudioNode> = {
      reverb: this.reverbConvolver,
      echo: this.echoDelay,
      chorus: this.auxChorusDelay,
      room: this.auxDRoomConvolver,
      plate: this.auxEPlateConvolver,
      pingPong: this.auxFPingPongSplitter,
      flanger: this.auxGFlangerDelay,
      spring: this.auxHSpringConvolver,
    };
    const effects = this.auxBusEffects();
    for (const bus of AUX_BUS_IDS) {
      const returns = this.ensureAuxReturn(bus);
      const gates: Partial<Record<AuxBusEffect, GainNode>> = {};
      const active = this.isAuxBusActive(bus);
      for (const effect of AUX_BUS_EFFECTS) {
        const gate = this.ctx.createGain();
        gate.gain.value = active && effects[bus] === effect ? 1 : 0;
        returns.connect(gate);
        gate.connect(inputs[effect]);
        gates[effect] = gate;
      }
      this.auxBusGates[bus] = gates;
    }
  }

  /** Select the effect processor fed by one aux bus (A-P). */
  setAuxBusEffect(bus: string, effect: string): boolean {
    if (!isAuxBusId(bus) || !isAuxBusEffect(effect)) return false;
    const current = this.auxBusEffects();
    if (current[bus] === effect) return true;
    const now = this.ctx?.currentTime ?? 0;
    const gates = this.auxBusGates[bus];
    const fade = (node: GainNode | undefined, value: number) => {
      if (!node?.gain) return;
      if (typeof node.gain.setTargetAtTime === 'function') {
        node.gain.setTargetAtTime(value, now, 0.015);
      } else {
        node.gain.value = value;
      }
    };
    fade(gates?.[current[bus]], 0);
    fade(gates?.[effect], this.isAuxBusActive(bus) ? 1 : 0);
    const next = { ...current, [bus]: effect };
    this.auxBusEffects.set(next);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          AUX_BUS_EFFECTS_STORAGE_KEY,
          JSON.stringify(next),
        );
      }
    } catch {
      /* private mode / blocked storage — the choice still applies now */
    }
    return true;
  }

  /**
   * The aux return settings the offline bounce needs in order to build the
   * same reverb and echo busses the live mix uses. Read-only snapshot: the
   * impulse response is the live convolver's own buffer, so a bounce's tails
   * match what the artist heard, and the wet trims follow the master faders.
   */
  getSendBusSnapshot(): {
    impulse: AudioBuffer | null;
    reverbWet: number;
    echo: {
      delaySeconds: number;
      feedback: number;
      dampingHz: number;
      wet: number;
    };
    chorus: {
      delaySeconds: number;
      depthSeconds: number;
      rateHz: number;
      wet: number;
    };
    room: {
      impulse: AudioBuffer | null;
      wet: number;
    };
    plate: {
      impulse: AudioBuffer | null;
      wet: number;
    };
    pingPong: {
      delaySeconds: number;
      feedback: number;
      dampingHz: number;
      wet: number;
    };
    flanger: {
      delaySeconds: number;
      depthSeconds: number;
      rateHz: number;
      feedback: number;
      wet: number;
    };
    spring: {
      impulse: AudioBuffer | null;
      wet: number;
    };
    effects: Record<AuxBusId, AuxBusEffect>;
    busCount: number;
  } {
    return {
      impulse: this.reverbConvolver.buffer,
      reverbWet: this.reverbWet.gain.value,
      effects: { ...this.auxBusEffects() },
      busCount: this.auxBusCount(),
      echo: {
        delaySeconds: this.echoDelay.delayTime.value,
        feedback: this.echoFeedback.gain.value,
        dampingHz: this.echoDamp.frequency.value,
        wet: this.echoWet.gain.value,
      },
      chorus: {
        delaySeconds: this.auxChorusDelay.delayTime.value,
        depthSeconds: this.auxChorusDepth.gain.value,
        rateHz: this.auxChorusLfo.frequency.value,
        wet: this.auxChorusWet.gain.value,
      },
      room: {
        impulse: this.auxDRoomConvolver.buffer,
        wet: this.auxDRoomWet.gain.value,
      },
      plate: {
        impulse: this.auxEPlateConvolver.buffer,
        wet: this.auxEPlateWet.gain.value,
      },
      pingPong: {
        delaySeconds: this.auxFPingPongDelayL.delayTime.value,
        feedback: this.auxFPingPongFeedbackL.gain.value,
        dampingHz: this.auxFPingPongDamp.frequency.value,
        wet: this.auxFPingPongWet.gain.value,
      },
      flanger: {
        delaySeconds: this.auxGFlangerDelay.delayTime.value,
        depthSeconds: this.auxGFlangerDepth.gain.value,
        rateHz: this.auxGFlangerLfo.frequency.value,
        feedback: this.auxGFlangerFeedback.gain.value,
        wet: this.auxGFlangerWet.gain.value,
      },
      spring: {
        impulse: this.auxHSpringConvolver.buffer,
        wet: this.auxHSpringWet.gain.value,
      },
    };
  }

  setMasterOutputLevel(val: number) {
    const safe = Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 0.8;
    if (this.ownsMasterLane('volume', 'gain')) {
      this.recordLaneFallback('master', 'volume', safe);
      return;
    }
    this.masterGainValue.set(safe);
    this.masterGain.gain.setTargetAtTime(safe, this.ctx.currentTime, 0.05);
  }

  /** Monitor-only master mute. Never writes the project's saved fader gain. */
  setMasterMuted(muted: boolean): void {
    const next = muted === true;
    this.masterMuted.set(next);
    const param = this.masterMuteGain?.gain;
    if (!param) return;
    const now = this.ctx.currentTime;
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(next ? 0 : 1, now + 0.015);
    } catch {
      param.value = next ? 0 : 1;
    }
  }

  // ============================================================
  //  Sprint A4 — Song-Mode API
  // ============================================================

  /**
   * Toggle Pattern ↔ Song playback. Validation rejects any string other
   * than the literals. While playing, switching modes resets the playhead
   * so a song→pattern flip doesn't leave the counter past the new
   * loopLengthSteps boundary (and vice-versa).
   */
  setPlayMode(mode: PlayMode): void {
    if (mode !== 'pattern' && mode !== 'song') return;
    if (this.playMode() === mode) return;
    this.playMode.set(mode);
    if (this.isPlaying()) {
      this.clockGeneration++;
      this.currentStep = 0;
      this.visualStep.set(0);
      this.visualPatternStep.set(0);
      this.currentBeat.set(0);
      this.resumeAudioAtNextStep = true;
      this.allNotesOff();
      this.nextNoteTime = this.ctx.currentTime + 0.05;
      this.workletNode?.port.postMessage({ type: 'SEEK', payload: {
        step: 0, generation: this.clockGeneration, time: this.nextNoteTime,
      } });
    }
  }

  /** Seek within the current song/pattern or enabled A/B loop. */
  /**
   * AudioContext time of the transport's first scheduled step (0 when stopped).
   *
   * A preview that starts the transport must place its own audio on the same
   * sample as the song's downbeat; without this anchor it can only guess at the
   * engine's internal schedule and lands tens of milliseconds off.
   */
  transportStartTime(): number {
    return this.isPlaying() ? this.nextNoteTime : 0;
  }

  seekToStep(step: number): number | null {
    if (!Number.isFinite(step) || this.isRecording() || this.isCountIn()) return null;
    const length = Math.max(1, this.playMode() === 'song' ? this.songLengthSteps() : this.loopLengthSteps());
    const start = this.playbackLoopEnabled() && this.playbackLoopStart() !== null && this.playbackLoopEnd() !== null
      ? this.playbackLoopStart()! : 0;
    const end = this.playbackLoopEnabled() && this.playbackLoopStart() !== null && this.playbackLoopEnd() !== null
      ? Math.min(length, this.playbackLoopEnd()!) : length;
    const position = Math.max(start, Math.min(Math.max(start, end - 1), Math.round(step)));
    const rawStep = position - start;
    this.clockGeneration++;
    this.currentStep = rawStep;
    this.resumeAudioAtNextStep = true;
    this.songEnded.set(false);
    this.visualStep.set(position);
    this.visualPatternStep.set(position);
    this.currentBeat.set(position / this.stepsPerBeat());
    this.nextNoteTime = this.ctx.currentTime + 0.05;
    this.visualStepTime = this.nextNoteTime;
    this.visualStepDuration = this.secondsBetweenSteps(
      position,
      position + 1,
    );
    if (this.isPlaying()) this.allNotesOff();
    this.workletNode?.port.postMessage({ type: 'SEEK', payload: {
      step: rawStep, generation: this.clockGeneration, time: this.nextNoteTime,
    } });
    return position;
  }

  /**
   * Update the song-mode total length. Safe to call while playing —
   * the next handleTick will observe the new value inside the playMode
   * branch and clamp at the new boundary.
   */
  setSongLengthSteps(steps: number): void {
    const safe = Math.max(1, Math.floor(steps));
    this.songLengthSteps.set(safe);
  }
  toggleMetronome() {
    this.metronomeEnabled.update((v) => !v);
    this.persistTransportPrefs();
    // Enabling while stopped otherwise makes no sound until Play, which reads
    // as a broken toggle. During playback the next scheduled beat is feedback.
    if (this.metronomeEnabled() && !this.isPlaying()) this.auditionMetronome();
    return this.metronomeEnabled();
  }

  /** One immediate click for the Click settings "Test" control. */
  auditionMetronome(): void {
    this.resume();
    this.playMetronomeClick(this.ctx.currentTime + 0.01, true, true);
  }

  /**
   * Flip the transport loop. Both studios read this signal and both used to
   * `update()` it in place, so the toggle is a method here: one place that
   * changes it is one place that has to store it.
   */
  togglePlaybackLoop(enabled?: boolean): boolean {
    const next = enabled ?? !this.playbackLoopEnabled();
    this.playbackLoopEnabled.set(next);
    this.persistTransportPrefs();
    return next;
  }

  /**
   * Metronome, Loop and the loop region were session-only signals, so every
   * reload silently reset them — and "off" is not a neutral default for a click
   * the artist turned on deliberately at the top of a session.
   */
  private restoreTransportPrefs(): void {
    try {
      const prefs = parseTransportPrefs(
        localStorage.getItem(TRANSPORT_PREFS_KEY)
      );
      if (prefs.metronome !== undefined) this.metronomeEnabled.set(prefs.metronome);
      if (prefs.loop !== undefined) this.playbackLoopEnabled.set(prefs.loop);
      if (prefs.loopStart !== undefined && prefs.loopEnd !== undefined) {
        this.playbackLoopStart.set(prefs.loopStart);
        this.playbackLoopEnd.set(prefs.loopEnd);
      }
      // Only the preference is restored here: the monitor graph is built later
      // in the constructor, so the actual splice happens once it exists.
      if (prefs.mono !== undefined) this.monoMonitoring.set(prefs.mono);
      if (prefs.clickSubdivision !== undefined) {
        this.clickSubdivision.set(prefs.clickSubdivision);
      }
      if (prefs.clickSound !== undefined) {
        this.clickSound.set(prefs.clickSound);
      }
      if (prefs.countInLevel !== undefined) {
        this.countInLevel.set(prefs.countInLevel);
      }
      if (prefs.countInBars !== undefined) {
        this.countInBars.set(prefs.countInBars);
      }
      if (prefs.midiCountInBars !== undefined) {
        this.midiCountInBars.set(prefs.midiCountInBars);
      }
      if (prefs.clickOutput !== undefined) {
        this.clickOutput.set(prefs.clickOutput);
      }
    } catch {
      // Private mode / locked storage: the defaults are the safe state.
    }
  }

  private persistTransportPrefs(): void {
    try {
      saveString(TRANSPORT_PREFS_KEY, serializeTransportPrefs({
          loop: this.playbackLoopEnabled(),
          metronome: this.metronomeEnabled(),
          loopStart: this.playbackLoopStart(),
          loopEnd: this.playbackLoopEnd(),
          mono: this.monoMonitoring(),
          clickSubdivision: this.clickSubdivision(),
          clickSound: this.clickSound(),
          countInLevel: this.countInLevel(),
          countInBars: this.countInBars(),
          midiCountInBars: this.midiCountInBars(),
          clickOutput: this.clickOutput(),
        }), 'localStorage');
    } catch {
      // Quota or a locked store: the toggles still work for this session.
    }
  }
  setMetronomeVolume(val: number) {
    this.metronomeVolume.set(Math.max(0, Math.min(1, val)));
  }

  setClickSubdivision(value: ClickSubdivision): ClickSubdivision {
    if (!CLICK_DIVISIONS_PER_BEAT[value]) return this.clickSubdivision();
    this.clickSubdivision.set(value);
    this.persistTransportPrefs();
    return value;
  }

  setClickSound(value: ClickSound): ClickSound {
    if (!(value in AudioEngineService.CLICK_VOICES)) return this.clickSound();
    this.clickSound.set(value);
    this.persistTransportPrefs();
    return value;
  }

  /** Count-in level is absolute, not a multiplier of the click volume. */
  setCountInLevel(val: number): number {
    const safe = Number.isFinite(val) ? val : this.countInLevel();
    this.countInLevel.set(Math.max(0, Math.min(1, safe)));
    this.persistTransportPrefs();
    return this.countInLevel();
  }

  /** Persist the count-in bars for Play/audio or MIDI recording separately. */
  setCountInBars(
    value: number,
    mode: 'audio' | 'midi' = 'audio',
  ): CountInBars {
    const safe: CountInBars =
      !Number.isFinite(value) || value <= 0 ? 0 : value >= 2 ? 2 : 1;
    if (mode === 'midi') {
      this.midiCountInBars.set(safe);
    } else {
      this.countInBars.set(safe);
    }
    this.persistTransportPrefs();
    return safe;
  }

  setClickOutput(value: ClickOutput): ClickOutput {
    this.clickOutput.set(value === 'direct' ? 'direct' : 'mix');
    this.routeClickBus();
    this.persistTransportPrefs();
    return this.clickOutput();
  }

  /**
   * Run only the click: the Practice Space metronome. The engine's own clock
   * drives it, so a drill inherits the Studio tempo, meter, subdivision and
   * timbre instead of keeping a second, drifting timer of its own.
   *
   * Returns `start()`'s own result: a suspended context starts asynchronously,
   * so a caller that wants to know when the click clock is armed must be able
   * to await it instead of guessing.
   */
  startClickOnly(): Promise<void> | void {
    this.clickOnly = true;
    this.metronomeEnabled.set(true);
    this.playMode.set('pattern');
    return this.start();
  }

  stopClickOnly(): void {
    this.clickOnly = false;
    this.stop();
  }
  setSoftClip(amount: number) {
    const k = amount * 100,
      // An odd point count puts one sample exactly on input 0; with an even
      // count the waveshaper interpolated across the zero crossing, so silence
      // came out of the master chain as a small DC offset.
      n = 1025,
      curve = new Float32Array(n),
      deg = Math.PI / 180;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }
    this.saturationNode.curve = amount === 0 ? null : curve;
  }
  setSaturation(val: number) {
    this.setSoftClip(val);
  }
  getContext() {
    return this.ctx;
  }
  getMasterAnalyser() {
    return this.masterAnalyser;
  }
  getAnalyser() {
    return this.masterAnalyser;
  }
  ensureTrack(data: any) {
    if (!this.trackOutputs.has(data.id.toString()))
      this.updateTrack(data.id, data);
  }
  playSynth(
    time: number,
    freq: number,
    duration: number,
    velocity: number,
    pan: number,
    params?: any
  ) {
    this.triggerAttack(
      '0',
      freq,
      time,
      velocity,
      duration,
      1.0,
      pan,
      0,
      0,
      params ?? { type: 'sine' }
    );
  }
  updateAdaptivePerformance(load: number) {
    this.performanceTier.set(load > 70 ? 'performance' : 'ultra');
  }
  connectSidechain(trigger: string, target: string) {
    if (!this.sidechainMatrix.has(trigger)) {
      this.sidechainMatrix.set(trigger, new Set<string>());
    }
    this.sidechainMatrix.get(trigger)!.add(target);
    this.sidechainEnabled.set(true);
    // Also connect via worklet if loaded
    this.createSidechainWorklet(trigger, target);
  }
  disconnectSidechain(trigger: string, target: string) {
    const targets = this.sidechainMatrix.get(trigger);
    if (targets) {
      targets.delete(target);
      if (targets.size === 0) {
        this.sidechainMatrix.delete(trigger);
      }
    }
    this.sidechainEnabled.set(this.sidechainMatrix.size > 0);
    this.removeSidechainWorklet(trigger, target);
  }

  /**
   * Create a sidechain AudioWorklet connection: trigger signal (input 1)
   * ducks the target track (input 0). Falls back to the existing
   * main-thread routing if the worklet fails to load.
   */
  async createSidechainWorklet(triggerTrackId: string, targetTrackId: string): Promise<void> {
    const key = `${triggerTrackId}→${targetTrackId}`;
    if (this.sidechainWorklets.has(key)) return;

    // Ensure tracks exist
    this.getTrackOutput(triggerTrackId);
    this.getTrackOutput(targetTrackId);

    // Try to load the worklet module once
    if (!this._sidechainWorkletLoaded) {
      try {
        await this.ctx.audioWorklet.addModule(
          'assets/worklets/sidechain-processor.worklet.js'
        );
        this._sidechainWorkletLoaded = true;
      } catch (err: any) {
        if (!err?.message?.includes('already')) {
          this.logger.warn(
            `AudioEngine: Sidechain worklet load failed, using main-thread fallback.`,
            err?.message
          );
          return;
        }
        this._sidechainWorkletLoaded = true;
      }
    }

    try {
      // Create the worklet node with TWO inputs:
      //   input 0 = target track (the one being ducked)
      //   input 1 = trigger track (the kick/drum doing the ducking)
      const workletNode = new AudioWorkletNode(this.ctx, 'sidechain-processor', {
        numberOfInputs: 2,
        numberOfOutputs: 1,
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
      });

      // Configure the sidechain parameters
      workletNode.port.postMessage({
        type: 'CONFIGURE',
        payload: {
          thresholdDb: -30,
          ratio: 8,
          attack: 0.002,
          release: 0.08,
          kneeDb: 4,
          rangeDb: -24,
          makeupDb: 3,
        },
      });

      // Re-route the target track signal through the worklet
      const targetPhase = this.trackPhaseNodes.get(targetTrackId);
      const targetWidth = this.trackWidthNodes.get(targetTrackId);
      const targetWidthStage = this.trackStereoWidthStages.get(targetTrackId);
      const targetInput = targetWidthStage?.input ?? targetWidth;
      const triggerOutput = this.trackOutputs.get(triggerTrackId) || this.trackFaderGains.get(triggerTrackId);

      if (targetPhase && targetInput && triggerOutput) {
        // Disconnect the existing phase → rack connection
        targetPhase.disconnect();

        // Re-route: phase → worklet (input 0) → width stage → pan
        targetPhase.connect(workletNode);
        workletNode.connect(targetInput);

        // Route: trigger output → worklet (input 1) — for envelope detection only
        // The trigger signal enters on input 1, channels 0-1
        const triggerTap = this.ctx.createGain();
        triggerTap.gain.value = 1.0;
        triggerOutput.connect(triggerTap);
        triggerTap.connect(workletNode, 0, 1); // connect to input 1

        this.sidechainRouting.set(key, { triggerGain: triggerTap, sidechainInput: triggerTap });
        this.sidechainWorklets.set(key, workletNode);

        this.logger.info(
          `AudioEngine: Sidechain worklet connected: ${triggerTrackId} → ${targetTrackId}`
        );
      }
    } catch (err: any) {
      this.logger.warn(
        `AudioEngine: Sidechain worklet node creation failed, using main-thread fallback.`,
        err?.message
      );
    }
  }

  /** Disconnect a sidechain worklet and restore direct routing */
  removeSidechainWorklet(triggerTrackId: string, targetTrackId: string): void {
    const key = `${triggerTrackId}→${targetTrackId}`;
    const workletNode = this.sidechainWorklets.get(key);
    const routing = this.sidechainRouting.get(key);

    if (workletNode && routing) {
      // Disconnect worklet
      workletNode.port.postMessage({ type: 'RESET' });
      workletNode.disconnect();
      routing.triggerGain.disconnect();

      // Restore the normal channel: phase → rack → filter → width → pan.
      const targetPhase = this.trackPhaseNodes.get(targetTrackId);
      const targetRack = this.trackEffectsRacks.get(targetTrackId);
      const targetWidthStage = this.trackStereoWidthStages.get(targetTrackId);
      const targetWidth = this.trackWidthNodes.get(targetTrackId);
      const targetInput = targetRack?.input ?? targetWidthStage?.input ?? targetWidth;

      if (targetPhase && targetInput) {
        targetPhase.disconnect();
        targetPhase.connect(targetInput);
      }

      this.sidechainWorklets.delete(key);
      this.sidechainRouting.delete(key);

      this.logger.info(
        `AudioEngine: Sidechain worklet removed: ${triggerTrackId} → ${targetTrackId}`
      );
    }
  }
  getSidechainRouting() {
    const routes: { triggerTrackId: string; targetTrackIds: string[] }[] = [];
    this.sidechainMatrix.forEach((targets, trigger) => {
      routes.push({
        triggerTrackId: trigger,
        targetTrackIds: Array.from(targets),
      });
    });
    return routes;
  }
  calculatePlaybackRate(bpm: number) {
    return this.tempo() / bpm;
  }
  setMasteringTargets(targets: Partial<{ lufs: number; truePeak: number }>) {
    const next = {
      lufs: Number.isFinite(targets.lufs)
        ? Math.max(-36, Math.min(-5, targets.lufs!))
        : this.masteringTargets.lufs,
      truePeak: Number.isFinite(targets.truePeak)
        ? Math.max(-6, Math.min(-0.01, targets.truePeak!))
        : this.masteringTargets.truePeak,
    };
    this.masteringTargets = next;
    // LUFS is a measured program target, not a compressor threshold. Apply
    // the independent peak ceiling to the active limiter path instead.
    this.setMasterLimiterThreshold(next.truePeak);
  }
  getMasteringTargets() {
    return { ...this.masteringTargets };
  }

  /** Pro: Aux Bus Architecture */
  createAuxBus(id: string) {
    if (this.auxBuses.has(id)) return;
    const gain = this.ctx.createGain();
    const analyser = this.ctx.createAnalyser();
    gain.connect(analyser);
    analyser.connect(this.masterGain);
    this.auxBuses.set(id, { gain, analyser });
  }

  setTrackAuxSend(trackId: string, auxId: string, level: number) {
    let trackSends = this.trackAuxSends.get(trackId);
    if (!trackSends) {
      trackSends = new Map<string, GainNode>();
      this.trackAuxSends.set(trackId, trackSends);
    }

    let sendNode = trackSends.get(auxId);
    if (!sendNode) {
      sendNode = this.ctx.createGain();
      const trackOut = this.trackFaderGains.get(trackId);
      const bus = this.auxBuses.get(auxId);
      if (trackOut && bus) {
        trackOut.connect(sendNode);
        sendNode.connect(bus.gain);
        trackSends.set(auxId, sendNode);
      }
    }

    if (sendNode) {
      sendNode.gain.setTargetAtTime(level, this.ctx.currentTime, 0.05);
    }
  }

  /** Pro: Auto-optimize limiter based on live LUFS */
  autoOptimizeLimiter(targetLufs: number) {
    if (this.ownsMasterLane('limiterThreshold')) return;
    const current = this.outputLufs();
    if (current < -60) return; // No audio

    const delta = targetLufs - current;
    if (Math.abs(delta) < 0.2) return; // Within tolerance

    const currentThreshold = this.limiter.threshold.value;
    // Gentle adjustment towards target
    const step = delta > 0 ? -0.5 : 0.5;
    const nextThreshold = Math.max(
      -30,
      Math.min(-0.1, currentThreshold + step)
    );

    this.limiter.threshold.setTargetAtTime(
      nextThreshold,
      this.ctx.currentTime,
      1.0
    );
    this.currentLufs.set(current); // Update reported LUFS signal
  }

  /** Last threshold/ratio written to the master compressor, either path. */
  private compressorSettings: { threshold: number; ratio: number } | null = null;

  /**
   * Read back the master compressor threshold/ratio so a mastering preset can
   * restore the exact pre-preset state on both the worklet and fallback paths.
   */
  getCompressorSettings(): { threshold: number; ratio: number } {
    if (this.compressorSettings) return { ...this.compressorSettings };
    return {
      threshold: this.compressor?.threshold?.value ?? -24,
      ratio: this.compressor?.ratio?.value ?? 12,
    };
  }

  configureCompressor(p: any) {
    if (!this.compressor) return;
    let threshold = p?.threshold === undefined
      ? undefined
      : clampFinite(p.threshold, -60, 0, -18);
    let ratio = p?.ratio === undefined
      ? undefined
      : clampFinite(p.ratio, 1, 20, 4);
    if (this.ownsMasterLane('compressorThreshold')) {
      if (threshold !== undefined) {
        this.recordLaneFallback('master', 'compressorThreshold', threshold);
      }
      threshold = undefined;
    }
    if (this.ownsMasterLane('compressorRatio')) {
      if (ratio !== undefined) {
        this.recordLaneFallback('master', 'compressorRatio', ratio);
      }
      ratio = undefined;
    }
    const attack = p?.attack === undefined
      ? undefined
      : clampFinite(p.attack, 0.001, 1, 0.01);
    const release = p?.release === undefined
      ? undefined
      : clampFinite(p.release, 0.01, 3, 0.1);
    if (threshold !== undefined || ratio !== undefined) {
      const current = this.getCompressorSettings();
      this.compressorSettings = {
        threshold: threshold ?? current.threshold,
        ratio: ratio ?? current.ratio,
      };
      // With five-band compression active, a global request becomes a uniform
      // band request so AI mastering and macro moves still reach the audio.
      if (this.masteringBandsState) {
        for (const band of this.masteringBandsState) {
          if (
            threshold !== undefined &&
            this.ownsMasterLane(`band${band.id}Threshold`)
          ) {
            this.recordLaneFallback(
              'master',
              `band${band.id}Threshold`,
              threshold,
            );
          }
          if (
            ratio !== undefined &&
            this.ownsMasterLane(`band${band.id}Ratio`)
          ) {
            this.recordLaneFallback('master', `band${band.id}Ratio`, ratio);
          }
        }
        this.masteringBandsState = this.masteringBandsState.map((band) => ({
          ...band,
          ...(threshold !== undefined &&
          !this.ownsMasterLane(`band${band.id}Threshold`)
            ? { threshold }
            : {}),
          ...(ratio !== undefined &&
          !this.ownsMasterLane(`band${band.id}Ratio`)
            ? { ratio }
            : {}),
        }));
        if (this.masterWorkletActive()) {
          this.pushMasteringBandsToWorklet();
        } else {
          this.applyMasteringBandsToFallback();
        }
        return;
      }
    }
    if (this.masterWorkletActive()) {
      this.configureMasterWorklet('compressor', 'configure', {
        ...(threshold !== undefined ? { thresholdDb: threshold } : {}),
        ...(ratio !== undefined ? { ratio } : {}),
        ...(attack !== undefined ? { attack } : {}),
        ...(release !== undefined ? { release } : {}),
      });
      return;
    }
    if (threshold !== undefined) this.compressor.threshold.setTargetAtTime(threshold, this.ctx.currentTime, 0.01);
    if (ratio !== undefined) this.compressor.ratio.setTargetAtTime(ratio, this.ctx.currentTime, 0.01);
    if (attack !== undefined) this.compressor.attack.setTargetAtTime(attack, this.ctx.currentTime, 0.01);
    if (release !== undefined) this.compressor.release.setTargetAtTime(release, this.ctx.currentTime, 0.01);
  }

  configureLimiter(p: any) {
    if (!this.limiter) return;
    let threshold = p?.threshold === undefined
      ? undefined
      : clampFinite(p.threshold, -6, -0.01, -0.5);
    if (this.ownsMasterLane('limiterThreshold')) {
      if (threshold !== undefined) {
        this.recordLaneFallback('master', 'limiterThreshold', threshold);
      }
      threshold = undefined;
    }
    if (this.masterWorkletActive()) {
      if (threshold !== undefined) {
        this.masteringTargets = { ...this.masteringTargets, truePeak: threshold };
        this.configureMasterWorklet('limiter', 'configure', { ceilingDb: threshold });
      }
      return;
    }
    if (threshold !== undefined) this.limiter.threshold.setTargetAtTime(threshold, this.ctx.currentTime, 0.05);
    if (p?.ratio !== undefined) this.limiter.ratio.setTargetAtTime(p.ratio, this.ctx.currentTime, 0.05);
  }

  /**
   * Resting defaults for the master-bus parameters that FX macros modulate.
   * The canonical source of truth for macro reset — callers must use these
   * values (via FxMacrosService) instead of re-hardcoding them, so the
   * master bus, the mixer surface, and the macro HUD can never disagree.
   */
  public static readonly MASTER_DEFAULTS = {
    masterFilterHz: 20000, // lowpass above Nyquist/2 ⇒ effectively open
    limiterThresholdDb: -0.5, // matches the worklet smuve preset / macro rest
    limiterRatio: 20,
    compressorRatio: 4, // matches the smuve preset / worklet default
  } as const;

  /**
   * A channel's lowpass starts wide open, so an untouched channel is unchanged.
   * Shared with the FX macro pad, which has to know what "no filter" means in
   * order to hand a channel back after a sweep.
   */
  public static readonly CHANNEL_FILTER_DEFAULT_HZ = 20000;

  /**
   * Set the master filter cutoff (lowpass). Routes to whichever master
   * processing path is live: the worklet filter stage when the
   * master worklet is active, otherwise the fallback chain masterEQ node.
   */
  setMasterFilterHz(hz: number): void {
    const clamped = Math.max(20, Math.min(20000, hz));
    if (this.ownsMasterLane('filterHz')) {
      this.recordLaneFallback('master', 'filterHz', clamped);
      return;
    }
    this.masterFilterHz = clamped;
    if (this.masterWorkletActive()) {
      this.configureMasterWorklet('filter', 'configure', { frequency: clamped });
    } else {
      this.masterEQ.frequency.setTargetAtTime(
        clamped,
        this.ctx.currentTime,
        0.05
      );
    }
  }

  /**
   * Reference-matching makeup stage.
   *
   * A dB offset applied at `_preMasterGain`, the one gain stage that sits in
   * front of BOTH the worklet chain and the fallback chain, so the loudness a
   * reference A/B match asks for survives whichever master path is live. The
   * limiter downstream keeps any made-up peak inside the configured true-peak
   * ceiling, so louder never means clipping.
   */
  private masterMakeupDb = 0;

  setMasterMakeupDb(db: number): void {
    const clamped = Number.isFinite(db) ? Math.max(-12, Math.min(12, db)) : 0;
    if (this.ownsMasterLane('makeup')) {
      this.recordLaneFallback('master', 'makeup', clamped);
      return;
    }
    this.masterMakeupDb = clamped;
    this._preMasterGain.gain.setTargetAtTime(
      Math.pow(10, clamped / 20),
      this.ctx.currentTime,
      0.05,
    );
  }

  /** Currently applied reference-matching makeup, in dB (0 = neutral). */
  getMasterMakeupDb(): number {
    return this.masterMakeupDb;
  }

  /**
   * Set the master limiter threshold (dB). Routes to the worklet limiter when
   * active, otherwise the fallback chain limiter node.
   */
  setMasterLimiterThreshold(db: number): void {
    const clamped = Number.isFinite(db)
      ? Math.max(-6, Math.min(-0.01, db))
      : this.masteringTargets.truePeak;
    if (this.ownsMasterLane('limiterThreshold')) {
      this.recordLaneFallback('master', 'limiterThreshold', clamped);
      return;
    }
    this.masteringTargets = { ...this.masteringTargets, truePeak: clamped };
    if (this.masterWorkletActive()) {
      this.configureMasterWorklet('limiter', 'configure', { ceilingDb: clamped });
    } else {
      this.limiter.threshold.setTargetAtTime(clamped, this.ctx.currentTime, 0.05);
    }
  }

  /**
   * Set the master compressor ratio. Routes to the worklet compressor when
   * active, otherwise the fallback chain compressor node.
   */
  setMasterCompressorRatio(ratio: number): void {
    if (this.ownsMasterLane('compressorRatio')) {
      this.recordLaneFallback('master', 'compressorRatio', ratio);
      return;
    }
    if (this.masteringBandsState) {
      this.configureCompressor({ ratio });
      return;
    }
    this.compressorSettings = {
      ...this.getCompressorSettings(),
      ratio,
    };
    if (this.masterWorkletActive()) {
      this.configureMasterWorklet('compressor', 'configure', { ratio });
    } else {
      this.compressor.ratio.setTargetAtTime(ratio, this.ctx.currentTime, 0.05);
    }
  }

  /**
   * Set the master reverb return level (0..1). This gain node sits on the
   * main thread in both paths, so both paths share this setter.
   */
  setMasterReverbWet(wet: number): void {
    const clamped = Math.max(0, Math.min(1, wet));
    if (this.ownsAuxLane('reverb')) {
      this.recordLaneFallback('aux:reverb', 'volume', clamped);
      return;
    }
    this.reverbWetValue = clamped;
    this.reverbWet.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.05);
  }

  /** Set the master echo (Send B) return level (0..1). */
  setMasterEchoWet(wet: number): void {
    const clamped = Math.max(0, Math.min(1, wet));
    if (this.ownsAuxLane('echo')) {
      this.recordLaneFallback('aux:echo', 'volume', clamped);
      return;
    }
    this.echoWetValue = clamped;
    this.echoWet.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.05);
  }

  /**
   * Procedural stereo impulse response for the master reverb — a sparse set of
   * early reflections plus an exponential diffuse tail. The noise comes from a
   * seeded xorshift32 rather than Math.random so the live graph and an
   * OfflineAudioContext bounce share one room instead of two subtly different
   * ones.
   */
  private createReverbImpulse(seconds = 2.4, decay = 2.6): AudioBuffer {
    const rate = this.ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * seconds));
    const impulse = this.ctx.createBuffer(2, length, rate);
    const earlyReflections = [0.011, 0.019, 0.027, 0.041, 0.058, 0.079];

    let seed = 0x9e3779b9;
    const nextNoise = () => {
      seed ^= seed << 13;
      seed >>>= 0;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      seed >>>= 0;
      return seed / 0xffffffff;
    };

    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        const progress = i / length;
        data[i] = (nextNoise() * 2 - 1) * Math.pow(1 - progress, decay);
      }
      earlyReflections.forEach((arrival, index) => {
        // Offset the right channel so the two sides decorrelate into width.
        const pos = Math.floor((arrival + channel * 0.0023) * rate);
        if (pos < length) {
          data[pos] += (index % 2 === 0 ? 1 : -1) * (0.45 / (index + 1));
        }
      });
    }
    return impulse;
  }

  setOutputMode(mode: 'speakers' | 'headphones') {
    this.outputMode.set(mode);
  }

  // ============================================================
  //  Output Level Metering (LUFS / RMS / PEAK)
  // ============================================================
  readonly outputPeak = signal<number>(0);
  readonly outputRms = signal<number>(0);
  readonly outputLufs = signal<number>(-70);
  /** Most recent 400 ms K-weighted loudness, used for A/B level matching. */
  readonly outputMomentaryLufs = signal<number>(-70);
  /** Live L/R phase correlation in [-1, 1], measured from the metering tap. */
  readonly outputCorrelation = signal<number>(0);
  /** Live loudness range in LU, refreshed once a second (a slow statistic). */
  readonly outputLra = signal<number>(0);
  /**
   * Live true peak in dBFS (4x oversampled, peak-hold since the transport
   * started). The plain `outputPeak` is a sample peak and sits up to ~3 dB
   * below this, so a ceiling checked against it can still clip on transcode.
   */
  readonly outputTruePeak = signal<number>(-120);
  /**
   * Latest true-peak reading from the master AudioWorklet's own 4×
   * oversampled detector. -120 while the main-thread fallback chain owns
   * the master bus.
   */
  readonly masterWorkletTruePeak = signal<number>(-120);
  /** True when the worklet's measured true peak sits above the limiter ceiling. */
  readonly masterWorkletTruePeakOver = signal<boolean>(false);

  readonly outputLevelDb = computed(() => {
    const p = Math.max(this.outputPeak(), 1e-6);
    return 20 * Math.log10(p);
  });

  readonly autoAdjustEnabled = signal<boolean>(true);
  readonly monitorBlend = signal<number>(0.5);
  readonly outputProfile = signal<
    'flat' | 'speakers-bright' | 'headphones-flat' | 'auto'
  >('auto');

  // ── Pro: Output Device & Engine Session State ──────────
  readonly outputProfileLabel = computed(() => {
    switch (this.outputProfile()) {
      case 'flat':
        return 'Flat';
      case 'speakers-bright':
        return 'Speakers · Bright';
      case 'headphones-flat':
        return 'Headphones · Flat';
      case 'auto':
      default:
        return 'Auto';
    }
  });

  readonly userGestureSeen = signal<boolean>(false);

  private gestureArmed = false;

  armOnFirstUserGesture(): void {
    if (this.userGestureSeen() || this.gestureArmed) return;
    if (typeof document === 'undefined') return;
    this.gestureArmed = true;

    const body = document.body;
    const events = ['click', 'touchstart', 'keydown'] as const;
    const onGesture = async () => {
      try {
        await this.resume();
      } catch {
        /* resume() already reports the block. */
      }
      // Keep listening while the browser still blocks the resume: setting
      // userGestureSeen now would hide the ARM AUDIO pip and leave the
      // artist with no visible retry even though the context is suspended.
      if (this.audioAvailable && this.ctx.state !== 'running') return;
      if (!this.selectedOutputDeviceId()) void this.refreshOutputDevices();
      this.userGestureSeen.set(true);
      this.gestureArmed = false;
      events.forEach((e) =>
        body.removeEventListener(e, onGesture, { capture: true })
      );
    };

    ['click', 'touchstart', 'keydown'].forEach((e) =>
      body.addEventListener(e, onGesture, { once: true, capture: true })
    );
  }

  readonly selectedOutputDeviceId = signal<string>('');
  readonly outputDevices = signal<MediaDeviceInfo[]>([]);
  readonly outputDeviceName = signal<string>('System Default');
  readonly externalOutputActive = computed(
    () => this.selectedOutputDeviceId() !== ''
  );

  supportsSinkId(): boolean {
    // The route is applied to the AudioContext, so that is the API that must
    // exist. Checking HTMLAudioElement reported support in browsers where the
    // context itself could not switch (and the reverse), which made the output
    // picker silently lie.
    return (
      this.audioAvailable &&
      typeof (this.ctx as any)?.setSinkId === 'function'
    );
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    if (!this.supportsSinkId()) return false;
    const sinkId = deviceId || '';
    try {
      // setSinkId on a suspended context can be rejected; this is a user
      // gesture in every caller, so give the context a chance to start first.
      if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
        try {
          await this.ctx.resume();
        } catch {
          /* Autoplay policy will be retried by the arm-on-gesture path. */
        }
      }
      await (this.ctx as any).setSinkId(sinkId);
      const applied = (this.ctx as any).sinkId;
      if (sinkId && applied && applied !== sinkId) {
        throw new Error(`AudioContext did not adopt sink ${sinkId}`);
      }

      this.selectedOutputDeviceId.set(sinkId);
      this.outputDeviceName.set(sinkId ? 'External Output' : 'System Default');
      if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const target = devices.find(
          (d) => d.kind === 'audiooutput' && d.deviceId === sinkId
        );
        this.outputDeviceName.set(
          sinkId === '' ? 'System Default' : target?.label || 'External Output'
        );
      }
      this.persistOutputDevice(sinkId);
      return true;
    } catch (error) {
      this.logger.warn('AudioEngine: could not switch output device.', error);
      if (sinkId) {
        // Do not leave the UI on a dead sink. A failed non-default choice
        // returns the context to the system default and clears the selection.
        try {
          await (this.ctx as any).setSinkId('');
        } catch {
          /* keep the failure visible through the return value */
        }
        this.selectedOutputDeviceId.set('');
        this.outputDeviceName.set('System Default');
        this.persistOutputDevice('');
      }
      return false;
    }
  }

  private persistOutputDevice(deviceId: string): void {
    if (typeof localStorage === 'undefined') return;

if (deviceId) {
  saveString('smuve_output_device_v1', deviceId, 'localStorage');
} else {
  deleteSaved('smuve_output_device_v1', 'localStorage');
}
  }

  private storedOutputDeviceId(): string {
    try {
      return typeof localStorage === 'undefined'
        ? ''
        : localStorage.getItem('smuve_output_device_v1') || '';
    } catch {
      return '';
    }
  }

  private outputDeviceListenerBound = false;

  /**
   * Bind the hot-plug listener once, from the first enumeration. Doing it here
   * keeps the engine free of constructor-time browser assumptions while still
   * guaranteeing a re-check whenever the device list was ever loaded.
   */
  private bindOutputDeviceListener(): void {
    if (this.outputDeviceListenerBound) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.addEventListener
    ) {
      return;
    }
    this.outputDeviceListenerBound = true;
    navigator.mediaDevices.addEventListener('devicechange', () => {
      void this.refreshOutputDevices();
    });
  }

  /**
   * The chosen sink is no longer enumerated (unplugged or removed). Returning
   * to the system default is the only honest state: leaving the removed
   * device's name in the transport bar would claim audio goes somewhere it
   * cannot.
   */
  private async releaseMissingOutputDevice(): Promise<void> {
    try {
      if ('setSinkId' in this.ctx) {
        await (this.ctx as any).setSinkId('');
      }
    } catch (error) {
      console.warn('AudioEngine: could not return to the default output', error);
    }
    this.selectedOutputDeviceId.set('');
    this.outputDeviceName.set('System Default');
    this.persistOutputDevice('');
  }

  async refreshOutputDevices(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) return;
    this.bindOutputDeviceListener();
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioOutputs = devices.filter((d) => d.kind === 'audiooutput');
      // Surface the full enumeration so the transport-bar dropdown can list every sink.
      this.outputDevices.set(audioOutputs);

      const selected = this.selectedOutputDeviceId();
      if (
        selected !== '' &&
        !audioOutputs.some((d) => d.deviceId === selected)
      ) {
        await this.releaseMissingOutputDevice();
        return;
      }

      // A sink chosen in a previous session is only useful once the context
      // is running; applying it after the first gesture avoids a silent
      // startup on a machine whose system default is the wrong device.
      const stored = selected === '' ? this.storedOutputDeviceId() : '';
      if (
        stored &&
        this.ctx.state === 'running' &&
        this.supportsSinkId() &&
        audioOutputs.some((d) => d.deviceId === stored)
      ) {
        await this.setOutputDevice(stored);
        return;
      }
      if (stored && !audioOutputs.some((d) => d.deviceId === stored)) {
        this.persistOutputDevice('');
      }

      const match = audioOutputs.find((d) => d.deviceId === selected);
      if (match?.label) {
        this.outputDeviceName.set(
          selected === '' ? 'System Default' : match.label
        );
      }
    } catch {
      /* enumeration blocked (e.g. insecure context) — keep current name */
    }
  }

  // ── Pro: Settings setters (mirror the existing setOutputMode shape) ──
  setMonitorBlend(value: number): void {
    const clamped = Math.max(0, Math.min(1, value));
    this.monitorBlend.set(clamped);
  }

  setAutoAdjust(enabled: boolean): void {
    this.autoAdjustEnabled.set(!!enabled);
  }

  // ── Pro: AudioContext state surfaced as a signal ─────────
  readonly contextState = signal<AudioContextState>('suspended');
  private _ctxStateHandler = (): void => {
    this.contextState.set(this.ctx.state);
  };

  private _meteringBuffer = new Float32Array(1024);
  private _meteringRAF: number | null = null;

  /**
   * Live integrated loudness, measured by the same BS.1770 meter the offline
   * render analysis uses — so the panel and the bounce cannot disagree.
   * "Integrated" means since the transport started, so it resets on play.
   */
  private loudnessMeter: LoudnessMeter | null = null;
  // Hoisted: allocating these per poll churned the GC on every frame.
  private _lufsLeftBuffer = new Float32Array(0);
  private _lufsRightBuffer = new Float32Array(0);
  private _meterPollsSinceLra = 0;
  private _liveTruePeakDb = -120;

  /** Restart the integrated loudness window (call whenever playback starts). */
  resetLoudnessMeasurement(): void {
    this.loudnessMeter?.reset();
    this._meterPollsSinceLra = 0;
    this._liveTruePeakDb = -120;
    this.outputLufs.set(-70);
    this.outputMomentaryLufs.set(-70);
    this.outputCorrelation.set(0);
    this.outputLra.set(0);
    this.outputTruePeak.set(-120);
    this.masterWorkletTruePeak.set(-120);
    this.masterWorkletTruePeakOver.set(false);
    this.masterWorkletNode?.port.postMessage({ slot: 'truePeak', action: 'reset' });
  }

  private startOutputMetering(): void {
    if (typeof window === 'undefined') return;
    this._meteringBuffer = new Float32Array(this.masterAnalyser.fftSize);
    this._lufsLeftBuffer = new Float32Array(this.lufsAnalyserLeft.fftSize);
    this._lufsRightBuffer = new Float32Array(this.lufsAnalyserRight.fftSize);
    this.loudnessMeter = new LoudnessMeter(this.ctx.sampleRate, 2);
    const FRAME_MS = 50;
    let last = 0;
    const tick = (now: number) => {
      if (this.ctx.state !== 'running') {
        this._meteringRAF = requestAnimationFrame(tick);
        return;
      }
      const elapsedMs = now - last;
      if (elapsedMs < FRAME_MS) {
        this._meteringRAF = requestAnimationFrame(tick);
        return;
      }
      last = now;

      // Peak & RMS from Master Analyser
      this.masterAnalyser.getFloatTimeDomainData(this._meteringBuffer);
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < this._meteringBuffer.length; i++) {
        const x = this._meteringBuffer[i];
        const ax = Math.abs(x);
        if (ax > peak) peak = ax;
        sumSq += x * x;
      }
      const rms = Math.sqrt(sumSq / this._meteringBuffer.length);
      this.outputPeak.set(Math.min(1.5, peak));
      this.outputRms.set(Math.min(1.5, rms));

      // Loudness: hand the frames that actually arrived since the last poll to
      // the shared meter, which applies K-weighting and the BS.1770 gates
      // itself. The previous code read one K-weighted analyser frame and
      // reported the momentary value as "integrated", with no gating at all.
      //
      // The span is measured from the clock rather than assumed: animation
      // frames land 50-67 ms apart, so a fixed 50 ms slice would leave the
      // remainder of every slower frame unmeasured and read persistently low.
      // The analyser window (85 ms at 48 kHz) is longer than the poll, so a
      // full span is always available; a stalled tab just measures less.
      this.lufsAnalyserLeft.getFloatTimeDomainData(this._lufsLeftBuffer);
      this.lufsAnalyserRight.getFloatTimeDomainData(this._lufsRightBuffer);
      const span = Math.max(
        1,
        Math.min(
          this._lufsLeftBuffer.length,
          Math.round(this.ctx.sampleRate * (elapsedMs / 1000)),
        ),
      );
      const from = this._lufsLeftBuffer.length - span;
      const left = this._lufsLeftBuffer.subarray(from);
      const right = this._lufsRightBuffer.subarray(from);
      this.loudnessMeter?.push([left, right], left.length);

      const integrated = this.loudnessMeter?.integratedLufs();
      this.outputLufs.set(
        integrated !== undefined && Number.isFinite(integrated)
          ? Math.max(-70, Math.round(integrated * 10) / 10)
          : -70,
      );
      const momentary = this.loudnessMeter?.momentaryLufs();
      this.outputMomentaryLufs.set(
        momentary !== undefined && Number.isFinite(momentary)
          ? Math.max(-70, Math.round(momentary * 10) / 10)
          : -70,
      );
      this.outputCorrelation.set(
        Math.round(phaseCorrelation(left, right) * 100) / 100,
      );
      // True peak is a peak-hold for the program, so it only ever grows until
      // the transport restarts.
      const hopTruePeak = truePeakDb([left, right]);
      if (hopTruePeak > this._liveTruePeakDb) {
        this._liveTruePeakDb = hopTruePeak;
        this.outputTruePeak.set(Math.round(hopTruePeak * 10) / 10);
      }
      // Loudness range is a slow statistic; once a second is plenty and keeps
      // the percentile pass off the animation frame.
      if (++this._meterPollsSinceLra >= 20) {
        this._meterPollsSinceLra = 0;
        const lra = this.loudnessMeter?.loudnessRangeLu() ?? 0;
        this.outputLra.set(Math.round(lra * 10) / 10);
      }

      this._meteringRAF = requestAnimationFrame(tick);
    };
    this._meteringRAF = requestAnimationFrame(tick);
  }

  private autoAdjustEffect(): void {
    /* auto adjustment logic */
  }

  getMasterStream(): MediaStreamAudioDestinationNode {
    if (!this.recordingDestination) {
      this.recordingDestination = this.ctx.createMediaStreamDestination();
      this.masterOutput.connect(this.recordingDestination);
    }
    return this.recordingDestination;
  }

  /**
   * Adjust a single track's aux-send level (A-H) with the same drift-safe
   * exponential ramp the existing updateTrack() path uses. No-op if the
   * track has not yet been initialized into the send map.
   *
   * Clamps to [0, 1.5] to match VCA bus range. Existing shrink pathways
   * (TrackModel.sendA/sendB → updateTrack → setTargetAtTime) remain unchanged;
   * this is a fast narrow entry point for live aux-send nudging from the mixer.
   */
  setSendLevel(
    trackId: string,
    sendId: AuxBusId | string,
    level: number
  ): void {
    if (!isAuxBusId(sendId)) return;
    const safe = Math.max(0, Math.min(1.5, level));
    const maps: Partial<Record<AuxBusId, Map<string, GainNode>>> = {
      A: this.trackSendAGains,
      B: this.trackSendBGains,
      C: this.trackSendCGains,
      D: this.trackSendDGains,
      E: this.trackSendEGains,
      F: this.trackSendFGains,
      G: this.trackSendGGains,
      H: this.trackSendHGains,
    };
    const node =
      maps[sendId]?.get(String(trackId)) ??
      this.trackExtraSendGains?.get(String(trackId))?.get(sendId);
    if (!node) return;
    node.gain.setTargetAtTime(safe, this.ctx.currentTime, 0.05);
  }
}
