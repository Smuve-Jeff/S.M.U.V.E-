import {
  Component,
  EventEmitter,
  OnDestroy,
  Output,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  AutomationInterpolation,
  AutomationLane,
  AutomationService,
} from '../automation.service';
import { FX_TYPE_TO_PLUGIN_ID } from '../../services/music-manager.service';
import { AudioEngineService } from '../../services/audio-engine.service';
import { FX_PARAM_SPECS } from '../effects/fx-param-specs';
import {
  AutomationRange,
  laneParameterLabel,
  laneRange,
  normToValue,
  valueToNorm,
} from './automation-curve.util';

export interface AutomationLaneView {
  lane: AutomationLane;
  range: AutomationRange;
  path: string;
  points: Array<{ x: number; y: number; index: number }>;
}

export const AUTOMATION_LANE_HEIGHT = 72;

/** Pixels of padding inside the lane so the curve never clips. */
const LANE_PADDING = 8;
/** Samples per bar used to draw interpolated (bezier/smooth) curves. */
const SAMPLES_PER_BAR = 16;

/**
 * Arrangement automation editor — renders every automation lane of the
 * selected track as an editable SVG curve. Click to add a keyframe, drag to
 * move it (time + value), double-click / right-click to delete. Uses the same
 * pixel-per-bar scale as the arrangement canvas so curves line up with clips.
 */
@Component({
  selector: 'app-automation-curve-editor',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="automation-editor" aria-label="Automation curve editor">
      <header class="automation-toolbar">
        <span class="automation-title">AUTOMATION CURVES</span>
        <label
          class="automation-target"
          *ngIf="busTracks().length > 0 || vcaTargets().length > 0"
        >
          <span class="automation-target-label">Target</span>
          <select
            class="automation-target-select"
            [value]="activeTargetId() ?? ''"
            (change)="setTarget($event)"
            aria-label="Automation target"
          >
            <option [value]="trackId() ?? ''">{{ trackLabel() }}</option>
            <option *ngFor="let bus of busTracks()" [value]="bus.id">
              BUS · {{ bus.name }}
            </option>
            <option
              *ngFor="let vca of vcaTargets()"
              [value]="'vca:' + vca.id"
            >
              VCA · {{ vca.name }}
            </option>
            <option value="master">MASTER · Master Bus</option>
            <option *ngFor="let aux of auxReturns" [value]="aux.id">
              AUX · {{ aux.name }}
            </option>
          </select>
        </label>
        <label class="automation-add">
          <select
            class="automation-param-select"
            [value]="addParameter()"
            (change)="setAddParameter($event)"
            aria-label="Parameter to automate"
          >
            <option
              *ngIf="pickerParameters().length === 0"
              value=""
              disabled
            >
              No automated params yet
            </option>
            <option *ngFor="let parameter of pickerParameters()" [value]="parameter">
              {{ parameterLabel(parameter) }}
            </option>
          </select>
          <button
            type="button"
            class="automation-add-btn"
            [disabled]="!activeTargetId() || pickerParameters().length === 0"
            (click)="addLane()"
          >
            + Lane
          </button>
        </label>
        <button
          type="button"
          class="automation-filter-btn"
          [class.active]="onlyAutomated()"
          [attr.aria-pressed]="onlyAutomated()"
          (click)="toggleOnlyAutomated()"
          title="Show only parameters that already have an automation lane"
        >
          Automated only
        </button>
      </header>

      <p class="automation-empty" *ngIf="laneViews().length === 0">
        No automation lanes for this track yet — pick a parameter and add one.
      </p>

      <div class="automation-scroll" *ngIf="laneViews().length > 0">
        <div class="automation-lanes" [style.width.px]="width()">
          <article
            class="automation-lane"
            *ngFor="let view of laneViews()"
            [class.automation-lane-selected]="selectedLaneId() === view.lane.id"
            [class.automation-lane-disabled]="!view.lane.enabled"
          >
            <header class="automation-lane-head">
              <button
                type="button"
                class="automation-lane-toggle"
                [class.active]="view.lane.enabled"
                (click)="toggleLane(view.lane)"
                [attr.aria-label]="
                  view.lane.enabled ? 'Disable this automation lane' : 'Enable this automation lane'
                "
              >
                {{ view.lane.enabled ? 'ON' : 'OFF' }}
              </button>
              <span class="automation-lane-name">
                {{ laneName(view.lane) }}
              </span>
              <select
                class="automation-interp"
                [value]="view.lane.interpolation"
                (change)="setInterpolation(view.lane, $event)"
                aria-label="Curve interpolation"
              >
                <option value="linear">Linear</option>
                <option value="step">Step</option>
                <option value="smooth">Smooth</option>
                <option value="bezier">Bezier</option>
              </select>
              <button
                type="button"
                class="automation-lane-action"
                (click)="openBezierEditor.emit(view.lane.id)"
              >
                Curve
              </button>
              <button
                type="button"
                class="automation-lane-action"
                (click)="clearLane(view.lane)"
              >
                Clear
              </button>
              <button
                type="button"
                class="automation-lane-action automation-lane-remove"
                (click)="removeLane(view.lane)"
                [attr.aria-label]="'Remove ' + laneName(view.lane) + ' lane'"
              >
                ×
              </button>
            </header>
            <svg
              class="automation-canvas"
              [attr.data-lane-id]="view.lane.id"
              [attr.width]="width()"
              [attr.height]="laneHeight"
              (pointerdown)="onBackgroundPointerDown($event, view.lane)"
            >
              <line
                *ngFor="let x of barLines()"
                class="automation-grid-line"
                [attr.x1]="x"
                [attr.x2]="x"
                y1="0"
                [attr.y2]="laneHeight"
              ></line>
              <path
                *ngIf="view.path"
                class="automation-curve"
                [attr.d]="view.path"
                fill="none"
              ></path>
              <circle
                *ngFor="let point of view.points"
                class="automation-point"
                [attr.cx]="point.x"
                [attr.cy]="point.y"
                r="5"
                (pointerdown)="
                  onPointPointerDown($event, view.lane, point.index)
                "
                (dblclick)="onPointDelete($event, view.lane, point.index)"
                (contextmenu)="onPointDelete($event, view.lane, point.index)"
              ></circle>
            </svg>
          </article>
        </div>
      </div>
    </section>
  `,
  styles: [
    `
      .automation-editor {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px 10px;
      }
      .automation-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .automation-title {
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.14em;
        color: var(--espresso-muted, #6b6257);
      }
      .automation-toolbar {
        flex-wrap: wrap;
      }
      .automation-target,
      .automation-add {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .automation-target-label {
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--espresso-muted, #6b6257);
      }
      .automation-param-select,
      .automation-interp,
      .automation-target-select {
        font-size: 11px;
        padding: 3px 6px;
        border-radius: 6px;
        border: 1px solid var(--espresso-line, rgba(120, 110, 95, 0.35));
        background: transparent;
        color: inherit;
      }
      .automation-add-btn,
      .automation-lane-action,
      .automation-lane-toggle {
        font-size: 10px;
        font-weight: 700;
        padding: 3px 8px;
        border-radius: 6px;
        border: 1px solid var(--espresso-line, rgba(120, 110, 95, 0.35));
        background: transparent;
        color: inherit;
        cursor: pointer;
      }
      .automation-filter-btn {
        font-size: 10px;
        font-weight: 700;
        padding: 3px 8px;
        border-radius: 6px;
        border: 1px solid var(--espresso-line, rgba(120, 110, 95, 0.35));
        background: transparent;
        color: inherit;
        cursor: pointer;
      }
      .automation-lane-toggle.active,
      .automation-filter-btn.active {
        border-color: var(--teal-500, #14b8a6);
        color: var(--teal-500, #14b8a6);
      }
      /* The remove "×" had no label to widen it; keep it a full target. */
      .automation-lane-remove {
        min-width: 32px;
        justify-content: center;
      }
      .automation-empty {
        margin: 0;
        font-size: 11px;
        color: var(--espresso-muted, #6b6257);
      }
      .automation-scroll {
        overflow-x: auto;
        overflow-y: hidden;
        overscroll-behavior-x: contain;
      }
      /* On a landscape phone the lane is panned by drag and the visible
         scrollbar only ate height from the 72px curve. */
      @media (max-width: 932px) and (orientation: landscape) and (pointer: coarse) and (max-height: 430px) {
        .automation-scroll {
          scrollbar-width: none;
        }
        .automation-scroll::-webkit-scrollbar {
          display: none;
        }
      }
      .automation-lanes {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .automation-lane {
        border: 1px solid var(--espresso-line, rgba(120, 110, 95, 0.35));
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.35);
      }
      .automation-lane-selected {
        border-color: var(--teal-500, #14b8a6);
      }
      .automation-lane-disabled {
        opacity: 0.55;
      }
      /* The lane is as wide as the song (5120px on the arrangement grid), so a
         head laid out across it put ON / interpolation / Curve / Clear / × at
         the far end of the timeline — thousands of pixels of empty lane away
         from the curve they act on. The head sticks to the scrollport's left
         edge and hugs its controls instead. */
      .automation-lane-head {
        position: sticky;
        left: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: 8px;
        width: max-content;
        max-width: 100%;
        padding: 5px 8px;
        border-bottom: 1px solid var(--espresso-line, rgba(120, 110, 95, 0.2));
        background: inherit;
        border-bottom-right-radius: 8px;
      }
      .automation-lane-name {
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.08em;
        margin-right: auto;
      }
      .automation-canvas {
        display: block;
        touch-action: none;
        cursor: crosshair;
      }
      .automation-grid-line {
        stroke: rgba(120, 110, 95, 0.18);
        stroke-width: 1;
      }
      .automation-curve {
        stroke: var(--teal-500, #14b8a6);
        stroke-width: 2;
      }
      .automation-point {
        fill: var(--orange, #f97316);
        stroke: #fff;
        stroke-width: 1.5;
        cursor: grab;
      }
      .automation-point:active {
        cursor: grabbing;
      }
    `,
  ],
})
export class AutomationCurveEditorComponent implements OnDestroy {
  // Signal inputs: the lane view + geometry computeds depend on these and a
  // plain @Input mutation would leave them stale.
  readonly barWidth = input(200);
  readonly totalBars = input(64);
  readonly trackId = input<string | null>(null);
  /** Project channels, used to offer bus tracks as automation targets. */
  readonly tracks = input<
    readonly {
      id: string;
      name: string;
      type: string;
      fxSlots?: readonly { type: string; enabled?: boolean }[];
    }[]
  >([]);
  readonly vcaTargets = input<readonly { id: string; name: string }[]>([]);
  @Output() openBezierEditor = new EventEmitter<string>();

  private readonly automation = inject(AutomationService);
  /** Optional so unit tests without the engine still fall back to a 4/4 grid. */
  private readonly audio = inject(AudioEngineService, { optional: true });

  readonly laneHeight = AUTOMATION_LANE_HEIGHT;
  /**
   * Targets that actually reach the mix. `reverb` drives aux send A (the
   * reverb return), `cutoff` sweeps the channel lowpass, and the send lanes are
   * captured by fader/send moves while write is armed.
   */
  readonly parameters = [
    'volume',
    'pan',
    'stereoWidth',
    'sendA',
    'sendB',
    'sendC',
    'sendD',
    'sendE',
    'sendF',
    'sendG',
    'sendH',
    'cutoff',
    'reverb',
    'cc_1',
    'cc_11',
  ];
  readonly addParameter = signal('volume');
  /** Limit the lane picker to parameters that already have a lane. */
  readonly onlyAutomated = signal(false);
  readonly selectedLaneId = signal<string | null>(null);
  /** Manual target override; null follows the arrangement's selected track. */
  readonly selectedTargetId = signal<string | null>(null);

  readonly busTracks = computed(() =>
    this.tracks()
      .filter((track) => track.type === 'bus')
      .map((track) => ({ id: track.id, name: track.name })),
  );
  readonly activeTargetId = computed(
    () => this.selectedTargetId() ?? this.trackId(),
  );
  readonly activeTargetIsBus = computed(() =>
    this.busTracks().some((bus) => bus.id === this.activeTargetId()),
  );
  readonly activeTargetIsVca = computed(() =>
    (this.activeTargetId() ?? '').startsWith('vca:'),
  );
  readonly activeTargetIsAux = computed(() =>
    (this.activeTargetId() ?? '').startsWith('aux:'),
  );
  readonly activeTargetIsMaster = computed(
    () => this.activeTargetId() === 'master',
  );
  readonly auxReturns = [
    { id: 'aux:reverb', name: 'Reverb Return' },
    { id: 'aux:echo', name: 'Echo Return' },
    { id: 'aux:chorus', name: 'Chorus Return' },
    { id: 'aux:room', name: 'Room Return' },
    { id: 'aux:plate', name: 'Plate Return' },
    { id: 'aux:pingpong', name: 'Ping-Pong Return' },
    { id: 'aux:flanger', name: 'Flanger Return' },
    { id: 'aux:spring', name: 'Spring Return' },
  ];
  readonly masterParameters = [
    'volume',
    'makeup',
    'compressorThreshold',
    'compressorRatio',
    'limiterThreshold',
    'filterHz',
    'lowShelf',
    'lowMid',
    'highShelf',
    'band1Threshold',
    'band1Ratio',
    'band2Threshold',
    'band2Ratio',
    'band3Threshold',
    'band3Ratio',
    'band4Threshold',
    'band4Ratio',
    'band5Threshold',
    'band5Ratio',
    'band1Attack',
    'band1Release',
    'band2Attack',
    'band2Release',
    'band3Attack',
    'band3Release',
    'band4Attack',
    'band4Release',
    'band5Attack',
    'band5Release',
    'band1Knee',
    'band2Knee',
    'band3Knee',
    'band4Knee',
    'band5Knee',
  ];

  /** Enabled FX slots expose their real plugin params as lane targets. */
  readonly fxParameters = computed(() => {
    const track = this.tracks().find((candidate) => candidate.id === this.trackId());
    const ids = new Set<string>();
    for (const slot of track?.fxSlots ?? []) {
      if (slot.enabled === false) continue;
      const pluginId = FX_TYPE_TO_PLUGIN_ID[slot.type];
      if (!pluginId) continue;
      for (const spec of FX_PARAM_SPECS[slot.type] ?? []) {
        ids.add(`plugin:${pluginId}:${spec.id}`);
      }
    }
    return [...ids];
  });
  readonly parametersForTarget = computed(() =>
    this.activeTargetIsVca()
      ? ['vca']
      : this.activeTargetIsAux()
        ? ['volume']
        : this.activeTargetIsMaster()
          ? this.masterParameters
        : this.activeTargetIsBus()
          ? ['volume', 'pan']
          : [...this.parameters, ...this.fxParameters()],
  );
  readonly automatedParameters = computed(
    () => new Set(this.lanes().map((lane) => lane.target.parameter)),
  );
  readonly pickerParameters = computed(() => {
    const parameters = this.parametersForTarget();
    return this.onlyAutomated()
      ? parameters.filter((parameter) => this.automatedParameters().has(parameter))
      : parameters;
  });
  readonly trackLabel = computed(() => {
    const track = this.tracks().find((candidate) => candidate.id === this.trackId());
    return track ? `TRACK · ${track.name}` : 'Selected track';
  });

  readonly lanes = computed(() => {
    const all = this.automation.lanes();
    const targetId = this.activeTargetId();
    if (!targetId) return all;
    return all.filter((lane) => lane.target.trackId === targetId);
  });

  readonly width = computed(() =>
    Math.max(1, this.totalBars()) * this.barWidth(),
  );

  readonly barLines = computed(() => {
    const lines: number[] = [];
    for (let bar = 0; bar <= Math.max(1, this.totalBars()); bar++) {
      lines.push(bar * this.barWidth());
    }
    return lines;
  });

  readonly laneViews = computed<AutomationLaneView[]>(() =>
    this.lanes().map((lane) => this.buildView(lane)),
  );

  /** Active drag bookkeeping; index is refreshed when points re-sort. */
  private drag: { laneId: string; index: number } | null = null;
  private readonly onDragMove = (event: PointerEvent) => this.dragMove(event);
  private readonly onDragEnd = () => this.endDrag();

  ngOnDestroy(): void {
    this.endDrag();
  }

  // ── Geometry helpers ─────────────────────────────────────────────

  /** Fractional bar position for a step, following the song's meter map. */
  private barPositionAt(step: number): number {
    const position = this.audio?.barPositionAtStep?.(step);
    return typeof position === "number" && Number.isFinite(position)
      ? Math.max(0, position)
      : Math.max(0, step) / 16;
  }

  /** Inverse of {@link barPositionAt}: a fractional bar back to a step. */
  private stepAtBarPosition(position: number): number {
    const clamped = Math.max(0, position);
    const bar = Math.floor(clamped);
    const start = this.audio?.stepAtBar?.(bar);
    const next = this.audio?.stepAtBar?.(bar + 1);
    if (
      typeof start !== "number" ||
      typeof next !== "number" ||
      !Number.isFinite(start) ||
      !Number.isFinite(next)
    ) {
      return clamped * 16;
    }
    const steps = Math.max(1, next - start);
    return start + (clamped - bar) * steps;
  }

  /** Last step of the lane, so samples and clamping stop on the real bar end. */
  private totalSteps(): number {
    return this.stepAtBarPosition(this.totalBars());
  }

  /**
   * MIDI CC lanes store keyframes in transport steps because the piano roll
   * records them that way. Every other lane stores seconds, the same domain
   * the transport and offline bounce sample.
   */
  private laneUsesStepTime(lane: AutomationLane): boolean {
    return lane.target.parameter.startsWith('cc_');
  }

  private secondsAtStep(step: number): number {
    const safeStep = Math.max(0, step);
    const seconds = this.audio?.secondsBetweenSteps?.(0, safeStep);
    if (typeof seconds === 'number' && Number.isFinite(seconds)) return seconds;
    // No engine (unit tests): fall back to 120 BPM, 4 steps per beat.
    return safeStep * 0.125;
  }

  private stepAtSeconds(seconds: number): number {
    const target = Math.max(0, seconds);
    if (target === 0) return 0;
    if (typeof this.audio?.secondsBetweenSteps !== 'function') {
      return target / 0.125;
    }
    let high = Math.max(64, target * 300 * 4 + 64);
    while (this.secondsAtStep(high) < target) high *= 2;
    let low = 0;
    for (let i = 0; i < 50; i++) {
      const middle = (low + high) / 2;
      if (this.secondsAtStep(middle) < target) low = middle;
      else high = middle;
    }
    return (low + high) / 2;
  }

  private laneTimeAtStep(lane: AutomationLane, step: number): number {
    return this.laneUsesStepTime(lane) ? step : this.secondsAtStep(step);
  }

  private stepAtLaneTime(lane: AutomationLane, time: number): number {
    return this.laneUsesStepTime(lane) ? time : this.stepAtSeconds(time);
  }

  private laneTimeToX(lane: AutomationLane, time: number): number {
    return this.timeToX(this.stepAtLaneTime(lane, time));
  }

  private xToLaneTime(lane: AutomationLane, x: number): number {
    return this.laneTimeAtStep(lane, this.xToTime(x));
  }

  private laneEndTime(lane: AutomationLane): number {
    return this.laneTimeAtStep(lane, this.totalSteps());
  }

  timeToX(time: number): number {
    return this.barPositionAt(time) * this.barWidth();
  }

  xToTime(x: number): number {
    return this.stepAtBarPosition(x / this.barWidth());
  }

  valueToY(value: number, range: AutomationRange): number {
    const norm = valueToNorm(value, range);
    return (1 - norm) * (this.laneHeight - LANE_PADDING * 2) + LANE_PADDING;
  }

  yToValue(y: number, range: AutomationRange): number {
    const norm = 1 - (y - LANE_PADDING) / (this.laneHeight - LANE_PADDING * 2);
    return normToValue(norm, range);
  }

  laneName(lane: AutomationLane): string {
    return laneParameterLabel(lane.target.parameter);
  }

  parameterLabel(parameter: string): string {
    return laneParameterLabel(parameter);
  }

  // ── Lane controls ────────────────────────────────────────────────

  setAddParameter(event: Event): void {
    this.addParameter.set((event.target as HTMLSelectElement).value);
  }

  /** Switch the editor between the selected track and a project bus track. */
  setTarget(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.selectedTargetId.set(value && value !== this.trackId() ? value : null);
    this.selectedLaneId.set(null);
    const available = this.pickerParameters();
    if (!available.includes(this.addParameter())) {
      this.addParameter.set(available[0] ?? this.addParameter());
    }
  }

  toggleOnlyAutomated(): void {
    this.onlyAutomated.update((value) => !value);
    const available = this.pickerParameters();
    if (available.length > 0 && !available.includes(this.addParameter())) {
      this.addParameter.set(available[0]);
    }
  }

  addLane(): void {
    const targetId = this.activeTargetId();
    if (!targetId) return;
    const parameters = this.pickerParameters();
    if (parameters.length === 0) return;
    const parameter = parameters.includes(this.addParameter())
      ? this.addParameter()
      : parameters[0];
    const lane = this.automation.ensureLane(targetId, parameter, {
      interpolation: 'smooth',
    });
    this.selectedLaneId.set(lane.id);
  }

  removeLane(lane: AutomationLane): void {
    this.automation.removeLane(lane.id);
    if (this.selectedLaneId() === lane.id) this.selectedLaneId.set(null);
  }

  toggleLane(lane: AutomationLane): void {
    this.automation.setLaneEnabled(lane.id, !lane.enabled);
  }

  setInterpolation(lane: AutomationLane, event: Event): void {
    const value = (event.target as HTMLSelectElement)
      .value as AutomationInterpolation;
    this.automation.setLaneInterpolation(lane.id, value);
  }

  clearLane(lane: AutomationLane): void {
    this.automation.setPoints(lane.id, []);
  }

  // ── Keyframe editing ─────────────────────────────────────────────

  /** Add a keyframe from lane-local pixel coordinates. */
  addPointAt(lane: AutomationLane, x: number, y: number): void {
    const range = laneRange(
      lane.target.parameter,
      lane.target.min,
      lane.target.max,
    );
    const time = this.clampTime(lane, this.xToLaneTime(lane, x));
    const value = this.yToValue(y, range);
    this.automation.addPoint(lane.id, round4(time), round4(value));
    this.selectedLaneId.set(lane.id);
  }

  /**
   * Move a keyframe to a lane-local time/value. Returns its (possibly new)
   * index after the lane re-sorts so a drag can keep following the point.
   */
  movePointTo(
    laneId: string,
    index: number,
    time: number,
    value: number,
  ): number {
    const lane = this.lanes().find((l) => l.id === laneId);
    if (!lane) return -1;
    const range = laneRange(
      lane.target.parameter,
      lane.target.min,
      lane.target.max,
    );
    const clampedValue = Math.max(
      range.min,
      Math.min(range.max, Number.isFinite(value) ? value : range.min),
    );
    return this.automation.movePoint(
      laneId,
      index,
      round4(this.clampTime(lane, time)),
      round4(clampedValue),
    );
  }

  deletePoint(laneId: string, index: number): void {
    this.automation.removePoint(laneId, index);
  }

  onPointDelete(
    event: Event,
    lane: AutomationLane,
    index: number,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    this.deletePoint(lane.id, index);
  }

  onBackgroundPointerDown(
    event: PointerEvent,
    lane: AutomationLane,
  ): void {
    const target = event.target as Element | null;
    if (target?.closest?.('circle')) return;
    const local = this.localPoint(event, lane.id);
    if (!local) return;
    this.addPointAt(lane, local.x, local.y);
  }

  onPointPointerDown(
    event: PointerEvent,
    lane: AutomationLane,
    index: number,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    this.selectedLaneId.set(lane.id);
    this.drag = { laneId: lane.id, index };
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onDragMove);
      window.addEventListener('pointerup', this.onDragEnd);
      window.addEventListener('pointercancel', this.onDragEnd);
    }
    this.dragMove(event);
  }

  private dragMove(event: PointerEvent): void {
    if (!this.drag) return;
    const lane = this.lanes().find((l) => l.id === this.drag!.laneId);
    if (!lane) return;
    const local = this.localPoint(event, lane.id);
    if (!local) return;
    const range = laneRange(
      lane.target.parameter,
      lane.target.min,
      lane.target.max,
    );
    const nextIndex = this.movePointTo(
      lane.id,
      this.drag.index,
      this.xToLaneTime(lane, local.x),
      this.yToValue(local.y, range),
    );
    if (nextIndex >= 0) this.drag = { laneId: lane.id, index: nextIndex };
  }

  private endDrag(): void {
    this.drag = null;
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointermove', this.onDragMove);
    window.removeEventListener('pointerup', this.onDragEnd);
    window.removeEventListener('pointercancel', this.onDragEnd);
  }

  private localPoint(
    event: PointerEvent,
    laneId: string,
  ): { x: number; y: number } | null {
    if (typeof document === 'undefined') return null;
    const svg = document.querySelector<SVGSVGElement>(
      `svg[data-lane-id="${laneId}"]`,
    );
    if (!svg?.getBoundingClientRect) return null;
    const rect = svg.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private buildView(lane: AutomationLane): AutomationLaneView {
    const range = laneRange(
      lane.target.parameter,
      lane.target.min,
      lane.target.max,
    );
    const totalBars = this.totalBars();
    const totalTime = this.laneEndTime(lane);
    const samples = Math.max(2, Math.round(totalBars * SAMPLES_PER_BAR));
    let path = '';
    for (let i = 0; i <= samples; i++) {
      const time = (i / samples) * totalTime;
      const value = this.automation.getValueAtTime(lane.id, time);
      if (value === null) {
        path = '';
        break;
      }
      const x = this.laneTimeToX(lane, time);
      const y = this.valueToY(value, range);
      path += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    const points = lane.points.map((point, index) => ({
      x: this.laneTimeToX(lane, point.time),
      y: this.valueToY(point.value, range),
      index,
    }));
    return { lane, range, path: path.trim(), points };
  }

  private clampTime(lane: AutomationLane, time: number): number {
    if (!Number.isFinite(time)) return 0;
    return Math.max(0, Math.min(this.laneEndTime(lane), time));
  }
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}
