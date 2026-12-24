import { Injectable, OnDestroy, inject } from '@angular/core';
import { LoggingService } from './logging.service';

/** Latency intent for an auxiliary audio graph. */
export type AuxLatencyHint = 'interactive' | 'playback';

/**
 * A borrowed or owned audio context. `owned` is true only when this service
 * created the context for the caller; only an owned lease may be closed.
 */
export interface AuxContextLease {
  context: AudioContext;
  owned: boolean;
}

/**
 * Auxiliary audio graph hygiene.
 *
 * S.M.U.V.E. runs several audio graphs that are *not* the studio engine: a
 * co-write preview, the haptic click, the voice-activity analyser on a call,
 * the stem-separation worklet, the live tuner, the guide chime, a decode-only
 * vocal analysis and the recorder's level meter. Each of them used to call
 * `new AudioContext()` with no `latencyHint`, so every one of them asked the
 * host for an interactive (small-buffer, CPU-hungry) output stream that then
 * competes with the primary engine for the audio device.
 *
 * This service is the single place the sharing policy lives, which makes the
 * intent explicit and testable:
 *
 *  - `analysisContext()` — the primary engine graph when it exists, otherwise
 *    one shared playback-hinted context, for work that only decodes or
 *    measures. Decode helpers never connect to the destination, so using the
 *    engine context adds no graph and avoids a second output stream on the
 *    same device.
 *  - `acquireContext(hint)` — borrow the open engine graph when it exists, else
 *    return an owned one-shot context with the requested latency intent. Work
 *    with no real-time requirement asks for `'playback'` (the host is free to
 *    pick a larger, cheaper buffer); work a human hears in real time —
 *    preview, the feedback click, input monitoring — asks for `'interactive'`.
 *    `releaseContext(lease)` closes only an owned context.
 *  - `createAuxContext(hint)` — an owned context with no engine fallback, for a
 *    caller that explicitly requires a separate graph.
 *  - `attachSilentSink()` / `releaseSilentSink()` — a zero-gain path to the
 *    destination, with an early detach path. Web Audio only
 *    pulls a node that reaches the destination, so an analyser or a
 *    `numberOfInputs: 0` worklet with no sink never runs at all.
 *    `StudioRecordingEngineService` already relies on this trick; this is the
 *    same guarantee for the auxiliary graphs.
 */
@Injectable({ providedIn: 'root' })
export class AuxAudioContextService implements OnDestroy {
  private logger = inject(LoggingService, { optional: true });

  private analysis: AudioContext | null = null;
  /** The Studio engine graph, when it has been constructed. Not owned here. */
  private engineContext: AudioContext | null = null;
  /** Sinks owned by this service, disconnected on destroy. */
  private sinks: GainNode[] = [];

  /**
   * The primary engine registers its context here. Decode, measurement and
   * auxiliary graphs can share that graph without opening another output
   * stream; this service never closes or disconnects the engine context.
   */
  registerEngineContext(context: AudioContext): void {
    this.engineContext = context;
  }

  /**
   * Shared context for decode / measure work. The live engine graph wins when
   * it is open; without an engine (a library route opened before Studio), one
   * shared playback-hinted context is reused instead of one per call.
   */
  analysisContext(): AudioContext {
    if (this.engineContext && this.engineContext.state !== 'closed') {
      return this.engineContext;
    }
    if (!this.analysis) {
      this.analysis = this.createAuxContext('playback');
    }
    return this.analysis;
  }

  /**
   * Borrow the open engine graph when it exists; otherwise create an owned
   * auxiliary context with the requested latency intent. `'playback'` is the
   * default because an auxiliary graph usually has no real-time requirement —
   * a stale interactive stream is the costly mistake.
   */
  acquireContext(
    latencyHint: AuxLatencyHint = 'playback'
  ): AuxContextLease {
    if (this.engineContext && this.engineContext.state !== 'closed') {
      return { context: this.engineContext, owned: false };
    }
    return { context: this.createAuxContext(latencyHint), owned: true };
  }

  /** Close a lease only when this service created its context. */
  releaseContext(lease: AuxContextLease | null | undefined): void {
    if (!lease?.owned || !lease.context) return;
    if (lease.context.state === 'closed') return;
    void Promise.resolve(lease.context.close?.()).catch(() => undefined);
  }

  /**
   * Create an auxiliary context the caller owns and is expected to close.
   * Prefer `acquireContext()` when the open engine graph can be shared.
   */
  createAuxContext(latencyHint: AuxLatencyHint = 'playback'): AudioContext {
    return new AudioContext({ latencyHint });
  }

  /**
   * Give `node` a zero-gain path to the destination so the audio graph actually
   * pulls it. Returns the sink (the caller may disconnect it early), or null
   * when the host refuses the wiring — a missing analyser reading must never
   * throw through a call setup or a separation run.
   */
  attachSilentSink(context: AudioContext, node: AudioNode): GainNode | null {
    try {
      const sink = context.createGain();
      sink.gain.value = 0;
      node.connect(sink);
      sink.connect(context.destination);
      this.sinks.push(sink);
      return sink;
    } catch (error) {
      this.logger?.warn(
        'AuxAudio: could not attach the silent processing sink.',
        error
      );
      return null;
    }
  }

  /** Detach one sink early, e.g. when a call or separation run ends. */
  releaseSilentSink(sink: GainNode | null | undefined): void {
    if (!sink) return;
    try {
      sink.disconnect();
    } catch {
      /* already disconnected */
    }
    const index = this.sinks.indexOf(sink);
    if (index >= 0) this.sinks.splice(index, 1);
  }

  ngOnDestroy(): void {
    for (const sink of this.sinks) {
      try {
        sink.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.sinks = [];
    const analysis = this.analysis;
    this.analysis = null;
    if (analysis && analysis !== this.engineContext) {
      void Promise.resolve(analysis.close?.()).catch(() => undefined);
    }
    this.engineContext = null;
  }
}
