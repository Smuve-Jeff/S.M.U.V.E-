import {
  Component,
  computed,
  effect,
  inject,
  OnDestroy,
  OnInit,
  signal,
  ViewChild,
  ElementRef,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { AudioSessionService } from "../audio-session.service";
import { KnobComponent } from "../shared/knob/knob.component";
import { MusicManagerService } from "../../services/music-manager.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { InstrumentsService } from "../../services/instruments.service";
import { AiService } from "../../services/ai.service";
import { HapticService } from "../../services/haptic.service";
import { HistoryService } from "../../services/history.service";
import {
  commitTempoMarkerEdit,
  recordTempoChange,
} from "../../services/tempo-history";
import { TempoMapService } from "../tempo-map.service";
import { SnackbarService } from "../../services/snackbar.service";
import { StudioBottomSheetComponent } from "../shared/studio-bottom-sheet/studio-bottom-sheet.component";
import { WavEncoder } from "../wav-encoder.util";

interface DrumPad {
  id: string;
  name: string;
  midi: number;
  color: string;
  type: string;
  params: any;
  sampleBuffer?: AudioBuffer;
  /** Stable project reference; the PCM lives in MusicManager.stemAudioCache. */
  sampleRefId?: string;
  sampleName?: string;
  sampleMeta?: {
    sampleRate: number;
    channels: number;
    duration: number;
    quality: 'STANDARD' | 'HIGH' | 'STUDIO';
  };
}

interface DrumStyle {
  id: string;
  label: string;
  emoji: string;
  /** Mapping: midi -> step indices in a single bar (0..15) */
  patterns: Record<number, number[]>;
  /** Velocity shaping for that style (0..1) */
  velocity: number;
  /** Steps that glide into their pitch (808 slides): midi -> step indices. */
  slides?: Record<number, number[]>;
  /** Semitone bend for slide steps (default +2, the piano-roll convention). */
  slideSemitones?: number;
}

/**
 * Kit voices are authored against the eight core pads. Extra percussion lanes
 * inherit the closest core voice of the same family, so applying a kit still
 * re-tunes all sixteen lanes instead of leaving the new pads on defaults.
 */
const KIT_TYPE_PROXY: Record<string, number> = {
  kick: 36,
  snare: 38,
  perc: 39,
  hihat: 42,
  tom: 41,
  rim: 36,
  ride: 49,
  shaker: 39,
  clave: 39,
};

@Component({
  selector: "app-drum-machine",
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    KnobComponent,
    StudioBottomSheetComponent,
  ],
  templateUrl: "./drum-machine.component.html",
  styleUrls: ["./drum-machine.component.css", "../shared/platform-ux.css"],
})
export class DrumMachineComponent implements OnInit, OnDestroy {
  public musicManager = inject(MusicManagerService);
  public audioEngine = inject(AudioEngineService);
  public audioSession = inject(AudioSessionService);
  /** Song tempo map — the header BPM follows what the song actually plays. */
  readonly tempoMap = inject(TempoMapService);
  readonly playheadStep = computed(() =>
    Math.max(0, Math.floor(this.audioEngine.visualStep())),
  );
  readonly effectiveTempo = computed(() =>
    this.tempoMap.bpmAtStep(this.playheadStep()),
  );
  readonly tempoFromMap = computed(
    () => this.tempoMap.markerAtStep(this.playheadStep()) !== null,
  );
  readonly tempoLabel = computed(() => {
    const bpm = this.effectiveTempo();
    return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
  });
  private instruments = inject(InstrumentsService);
  public aiService = inject(AiService);
  private haptic = inject(HapticService);
  private snack = inject(SnackbarService);
  private stepClipboard: Array<{
    midi: number;
    step: number;
    velocity: number;
    probability: number;
    isSlide?: boolean;
    pitchBend?: number;
    params: any;
  }> = [];
  private stepLongPressTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressStepClick = false;
  private graphPointerId: number | null = null;

  @ViewChild("sampleInput") sampleInput!: ElementRef<HTMLInputElement>;
  private readonly hostRef = inject(ElementRef) as ElementRef<HTMLElement>;

  public pads = signal<DrumPad[]>([]);
  public readonly drumTracks = computed(() =>
    this.musicManager.tracks().filter((track) => track.type === "drum"),
  );
  public readonly drumTrack = computed(() => {
    const tracks = this.drumTracks();
    return tracks.find((track) => track.id === this.musicManager.selectedTrackId()) ?? tracks[0] ?? null;
  });
  public sampleBusy = signal(false);
  /** Pad currently under a file drag, for the drop-target highlight. */
  public dragOverPadId = signal<string | null>(null);
  public viewMode = signal<"sequencer" | "knobs">("sequencer");
  public currentBar = signal(0);
  public barRange = [0, 1, 2, 3];
  public barStepRange = Array.from({ length: 16 }, (_, i) => i);
  public fullStepRange = Array.from({ length: 64 }, (_, i) => i);
  public selectedPadId = signal<string>("pad-36");
  public selectedPad = computed(() =>
    this.pads().find((p) => p.id === this.selectedPadId()),
  );
  public graphTarget = signal<"velocity" | "probability">("velocity");
  public polymeter = computed(() => {
    const length = this.drumTrack()?.drumPatternLength;
    return Number.isInteger(length) && length! >= 1 && length! <= 64 ? length! : 64;
  });
  public stepSheetOpen = signal(false);
  public selectedStepPadId = signal<string | null>(null);
  public selectedStepIndex = signal(0);
  public selectedStepRatchet = signal(1);
  public selectedStepProbability = signal(1);
  /** Step-sheet 808 slide: whether the selected step glides + by how much. */
  public selectedStepSlide = signal(false);
  public selectedStepSlideSemitones = signal(2);
  public inspectorCollapsed = signal(false);
  public padsCollapsed = signal(false);
  public highDensity = computed(
    () => this.padsCollapsed() && this.inspectorCollapsed(),
  );
  public readonly metronomeEnabled = this.audioEngine.metronomeEnabled;
  public readonly tempoPresets = [
    80, 90, 100, 110, 120, 124, 128, 140, 150, 160,
  ];
  public showTempoMenu = signal(false);
  private readonly tapTempoBuffer = signal<number[]>([]);
  public tapBpmGuess = computed(() => {
    const taps = this.tapTempoBuffer();
    if (taps.length < 2) return null;
    const intervals = taps.slice(1).map((tap, index) => tap - taps[index]);
    const average =
      intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
    return Math.max(20, Math.min(300, Math.round(60000 / average)));
  });

  public selectedPadSteps = computed(() => {
    const pad = this.selectedPad();
    if (!pad) return [];
    const start = this.currentBar() * 16;
    return Array.from({ length: 16 }, (_, i) => this.getPadStep(pad.id, start + i));
  });

  // ── Pro: AI Style picker ───────────────────────────────────
  /** 6 curated generative styles, each with characteristic patterns */
  drumStyles: DrumStyle[] = [
    {
      id: "trap",
      label: "Trap",
      emoji: "🔥",
      // 808 long-tail kick at 1, snare on 5/13, hat rolls on 1/16
      patterns: {
        36: [0, 6, 8, 11],
        38: [4, 12],
        42: Array.from({ length: 16 }, (_, i) => i),
        46: [3, 7, 11, 14],
        49: [0, 8],
        39: [10],
      },
      velocity: 0.9,
    },
    {
      id: "house",
      label: "House",
      emoji: "🪩",
      // Four-on-floor kick, off-beat clap, hat on every 8th
      patterns: {
        36: [0, 4, 8, 12],
        38: [4, 12],
        42: [0, 2, 4, 6, 8, 10, 12, 14],
        46: [4, 12],
        49: [0],
      },
      velocity: 0.85,
    },
    {
      id: "boombap",
      label: "Boom Bap",
      emoji: "🎤",
      patterns: {
        36: [0, 8],
        38: [4, 12],
        42: [0, 2, 4, 6, 8, 10, 12, 14],
        46: [6, 14],
        39: [10],
        43: [8],
      },
      velocity: 0.78,
    },
    {
      id: "drill",
      label: "Drill",
      emoji: "🧊",
      // Slides + sliding 808 + snare rolls
      patterns: {
        36: [0, 3, 7, 11, 15],
        38: [4, 12, 13, 14],
        42: Array.from({ length: 16 }, (_, i) => i),
        46: [4, 12],
        49: [0, 8],
        39: [9, 11],
      },
      velocity: 0.92,
      // The 808 drops a whole step on the pickups into each downbeat.
      slides: { 36: [3, 11] },
      slideSemitones: -2,
    },
    {
      id: "techno",
      label: "Techno",
      emoji: "⚡",
      patterns: {
        36: [0, 4, 8, 12],
        42: Array.from({ length: 16 }, (_, i) => i),
        46: [3, 11],
        49: [0, 8],
        39: [4, 12],
      },
      velocity: 0.88,
    },
    {
      id: "lofi",
      label: "Lo-Fi",
      emoji: "☕",
      // Soft swing-friendly pattern with ghosts and ride
      patterns: {
        36: [0, 10],
        38: [4, 12],
        42: [0, 4, 6, 10, 14],
        46: [8],
        49: [2, 14],
        41: [12],
      },
      velocity: 0.65,
    },
    {
      id: "jersey",
      label: "Jersey Club",
      emoji: "🌀",
      // Bouncy triplet-kick bounce under a break snare
      patterns: {
        36: [0, 7, 8],
        38: [4, 12],
        42: [0, 2, 4, 6, 8, 10, 12, 14],
        46: [14],
        49: [0],
        39: [2, 6, 10, 14],
      },
      velocity: 0.88,
    },
    {
      id: "amapiano",
      label: "Amapiano",
      emoji: "🪘",
      // Four-on-the-floor log-drum pulse with lifting slides into the bar
      patterns: {
        36: [0, 4, 8, 12],
        38: [4, 12],
        42: Array.from({ length: 16 }, (_, i) => i),
        46: [2, 6, 10, 14],
        54: [3, 7, 11, 15],
        60: [0, 5, 10],
      },
      velocity: 0.86,
      slides: { 36: [8, 12] },
      slideSemitones: 2,
    },
  ];
  selectedDrumStyle = signal<DrumStyle>(this.drumStyles[0]);

  // ── Pro: Swing slider ──────────────────────────────────────
  /** Offset of odd sixteenths on the selected drum channel. */
  swingPercent = computed(() => Math.round((this.drumTrack()?.drumSwing ?? 0) * 100));
  /** Phone-only: AI style, swing and groove rails (restored on demand). */
  phoneToolsOpen = signal(false);

  // ── Phase F1: MPC-style Groove Templates ───────────────────
  /** Named groove presets (like MPC Swing, Dilla Feel, Shuffle)
   *  that set swing % + a subtle velocity humanization profile.
   *  Surpasses the single swing slider FL Mobile ships. */
  grooveTemplates = [
    {
      id: "straight",
      label: "Straight",
      glyph: "▮",
      hint: "Tight · no swing · quantized grid",
      swing: 0,
      velocityVariance: 0.03,
    },
    {
      id: "mpc54",
      label: "MPC 54",
      glyph: "🥁",
      hint: "Classic Akai MPC 54% — the hip-hop staple",
      swing: 54,
      velocityVariance: 0.08,
    },
    {
      id: "mpc58",
      label: "MPC 58",
      glyph: "🔥",
      hint: "Heavier MPC swing · boom-bap bounce",
      swing: 58,
      velocityVariance: 0.1,
    },
    {
      id: "dilla",
      label: "Dilla",
      glyph: "🎧",
      hint: "J Dilla-style 62% — loose, behind the beat",
      swing: 62,
      velocityVariance: 0.16,
    },
    {
      id: "shuffle",
      label: "Shuffle",
      glyph: "♠",
      hint: "66% triplet shuffle · blues & rock",
      swing: 66,
      velocityVariance: 0.05,
    },
    {
      id: "house",
      label: "House",
      glyph: "🪩",
      hint: "Straight 4/4 · driving · minimal humanize",
      swing: 8,
      velocityVariance: 0.04,
    },
  ];
  activeGrooveId = signal<string | null>(null);

  /** Apply a named groove: sets swing % and re-humanizes velocities. */
  applyGroove(groove: (typeof this.grooveTemplates)[number]): void {
    this.haptic.medium();
    this.setSwing(groove.swing);
    this.activeGrooveId.set(groove.id);
    const track = this.getDrumTrack();
    if (track) {
      track.notes.forEach((n) => {
        // Skip on-beat accents — keep groove subtle on strong hits
        if (n.step % 4 === 0 && groove.swing > 40) return;
        const variance = (Math.random() - 0.5) * 2 * groove.velocityVariance;
        const velocity = Math.max(0.12, Math.min(1, n.velocity + variance));
        this.musicManager.updateNote(track.id, n.id, { velocity });
      });
    }
    this.snack.success(
      `${groove.glyph} ${groove.label} · ${groove.swing}% swing · ${groove.hint}`,
    );
  }

  /** Detach the named groove — keep swing value but stop tracking. */
  clearGroove(): void {
    this.activeGrooveId.set(null);
    this.haptic.light();
    this.snack.info("Groove template cleared");
  }

  private blueprints = [
    { name: "KICK", midi: 36, color: "#ff4444", type: "kick" },
    { name: "SNARE", midi: 38, color: "#44ff44", type: "snare" },
    { name: "CLAP", midi: 39, color: "#ffbb33", type: "perc" },
    { name: "HAT CL", midi: 42, color: "#33b5e5", type: "hihat" },
    { name: "HAT OP", midi: 46, color: "#33b5e5", type: "hihat" },
    { name: "TOM LO", midi: 41, color: "#aa66cc", type: "tom" },
    { name: "TOM HI", midi: 43, color: "#aa66cc", type: "tom" },
    { name: "CRASH", midi: 49, color: "#ffbb33", type: "perc" },
    // Percussion bank: the GM notes a producer reaches for after the core kit.
    { name: "RIM", midi: 37, color: "#ff8844", type: "rim" },
    { name: "HAT PD", midi: 44, color: "#33b5e5", type: "hihat" },
    { name: "RIDE", midi: 51, color: "#ffbb33", type: "ride" },
    { name: "TAMB", midi: 54, color: "#ffbb33", type: "perc" },
    { name: "COWBELL", midi: 56, color: "#aa66cc", type: "perc" },
    { name: "BONGO", midi: 60, color: "#aa66cc", type: "perc" },
    { name: "MARACAS", midi: 70, color: "#44ff44", type: "shaker" },
    { name: "CLAVE", midi: 75, color: "#44ff44", type: "clave" },
  ];

  // ── Pro: Drum Kit Swap ─────────────────────────────────────────
  /** Curated drum kits — re-tune all pads (decay/cutoff/resonance/saturation)
   *  to fit the kit flavor. Inspired by Roland TR-808/909, LinnDrum, etc. */
  drumKits = [
    {
      id: "tr808",
      label: "TR-808",
      glyph: "🔊",
      hint: "Hip-hop · long-tail 808s · warm sub",
      params: {
        36: {
          decay: 0.55,
          cutoff: 800,
          resonance: 2.5,
          saturation: 0.4,
          compression: 0.2,
        }, // kick long
        38: {
          decay: 0.3,
          cutoff: 6000,
          resonance: 1.5,
          saturation: 0.3,
          compression: 0.4,
        }, // snare punch
        39: {
          decay: 0.2,
          cutoff: 4500,
          resonance: 1.0,
          saturation: 0.5,
          compression: 0.3,
        }, // clap sharp
        42: {
          decay: 0.08,
          cutoff: 9000,
          resonance: 0.5,
          saturation: 0.1,
          compression: 0.2,
        },
        46: {
          decay: 0.25,
          cutoff: 7500,
          resonance: 0.5,
          saturation: 0.1,
          compression: 0.1,
        },
        41: {
          decay: 0.4,
          cutoff: 3500,
          resonance: 2.0,
          saturation: 0.3,
          compression: 0.1,
        },
        43: {
          decay: 0.3,
          cutoff: 4000,
          resonance: 2.0,
          saturation: 0.3,
          compression: 0.1,
        },
        49: {
          decay: 0.35,
          cutoff: 12000,
          resonance: 1.0,
          saturation: 0.2,
          compression: 0.0,
        },
      },
    },
    {
      id: "tr909",
      label: "TR-909",
      glyph: "⚡",
      hint: "House/techno · punchy · bright attack",
      params: {
        36: {
          decay: 0.3,
          cutoff: 1200,
          resonance: 1.8,
          saturation: 0.2,
          compression: 0.3,
        },
        38: {
          decay: 0.2,
          cutoff: 8000,
          resonance: 1.0,
          saturation: 0.4,
          compression: 0.5,
        },
        39: {
          decay: 0.18,
          cutoff: 5500,
          resonance: 1.2,
          saturation: 0.4,
          compression: 0.4,
        },
        42: {
          decay: 0.05,
          cutoff: 11000,
          resonance: 0.2,
          saturation: 0.05,
          compression: 0.1,
        },
        46: {
          decay: 0.3,
          cutoff: 9500,
          resonance: 0.3,
          saturation: 0.1,
          compression: 0.1,
        },
        41: {
          decay: 0.25,
          cutoff: 5000,
          resonance: 1.5,
          saturation: 0.2,
          compression: 0.1,
        },
        43: {
          decay: 0.2,
          cutoff: 5500,
          resonance: 1.5,
          saturation: 0.2,
          compression: 0.1,
        },
        49: {
          decay: 0.4,
          cutoff: 14000,
          resonance: 0.8,
          saturation: 0.1,
          compression: 0.0,
        },
      },
    },
    {
      id: "linn",
      label: "LinnDrum",
      glyph: "🎹",
      hint: "80s pop · tight · realistic samples feel",
      params: {
        36: {
          decay: 0.18,
          cutoff: 2000,
          resonance: 1.0,
          saturation: 0.1,
          compression: 0.4,
        },
        38: {
          decay: 0.15,
          cutoff: 7000,
          resonance: 0.8,
          saturation: 0.2,
          compression: 0.5,
        },
        39: {
          decay: 0.12,
          cutoff: 6000,
          resonance: 0.8,
          saturation: 0.2,
          compression: 0.4,
        },
        42: {
          decay: 0.04,
          cutoff: 10000,
          resonance: 0.2,
          saturation: 0.05,
          compression: 0.2,
        },
        46: {
          decay: 0.18,
          cutoff: 8500,
          resonance: 0.3,
          saturation: 0.1,
          compression: 0.2,
        },
        41: {
          decay: 0.2,
          cutoff: 4500,
          resonance: 1.0,
          saturation: 0.1,
          compression: 0.2,
        },
        43: {
          decay: 0.18,
          cutoff: 5000,
          resonance: 1.0,
          saturation: 0.1,
          compression: 0.2,
        },
        49: {
          decay: 0.35,
          cutoff: 13000,
          resonance: 0.7,
          saturation: 0.1,
          compression: 0.1,
        },
      },
    },
    {
      id: "sp1200",
      label: "SP-1200",
      glyph: "🥁",
      hint: "Boom-bap · gritty · bit-crushed warmth",
      params: {
        36: {
          decay: 0.4,
          cutoff: 600,
          resonance: 3.0,
          saturation: 0.8,
          compression: 0.6,
        },
        38: {
          decay: 0.22,
          cutoff: 4500,
          resonance: 2.5,
          saturation: 0.7,
          compression: 0.6,
        },
        39: {
          decay: 0.2,
          cutoff: 3800,
          resonance: 2.0,
          saturation: 0.6,
          compression: 0.5,
        },
        42: {
          decay: 0.06,
          cutoff: 8000,
          resonance: 1.5,
          saturation: 0.5,
          compression: 0.3,
        },
        46: {
          decay: 0.25,
          cutoff: 7000,
          resonance: 1.5,
          saturation: 0.4,
          compression: 0.3,
        },
        41: {
          decay: 0.35,
          cutoff: 3000,
          resonance: 2.5,
          saturation: 0.5,
          compression: 0.2,
        },
        43: {
          decay: 0.3,
          cutoff: 3500,
          resonance: 2.5,
          saturation: 0.5,
          compression: 0.2,
        },
        49: {
          decay: 0.3,
          cutoff: 11000,
          resonance: 1.5,
          saturation: 0.3,
          compression: 0.1,
        },
      },
    },
    {
      id: "acoustic",
      label: "Acoustic",
      glyph: "🎶",
      hint: "Live kit · natural · room ambience",
      params: {
        36: {
          decay: 0.28,
          cutoff: 3000,
          resonance: 0.8,
          saturation: 0.05,
          compression: 0.3,
        },
        38: {
          decay: 0.18,
          cutoff: 9000,
          resonance: 0.5,
          saturation: 0.1,
          compression: 0.4,
        },
        39: {
          decay: 0.15,
          cutoff: 8500,
          resonance: 0.4,
          saturation: 0.1,
          compression: 0.3,
        },
        42: {
          decay: 0.03,
          cutoff: 14000,
          resonance: 0.1,
          saturation: 0.0,
          compression: 0.1,
        },
        46: {
          decay: 0.2,
          cutoff: 12000,
          resonance: 0.2,
          saturation: 0.0,
          compression: 0.1,
        },
        41: {
          decay: 0.3,
          cutoff: 5500,
          resonance: 0.8,
          saturation: 0.05,
          compression: 0.2,
        },
        43: {
          decay: 0.25,
          cutoff: 6500,
          resonance: 0.8,
          saturation: 0.05,
          compression: 0.2,
        },
        49: {
          decay: 0.45,
          cutoff: 16000,
          resonance: 0.3,
          saturation: 0.05,
          compression: 0.1,
        },
      },
    },
    {
      id: "lofi_kit",
      label: "Lo-Fi",
      glyph: "☕",
      hint: "Dusty · warm · nostalgic",
      params: {
        36: {
          decay: 0.45,
          cutoff: 500,
          resonance: 3.5,
          saturation: 0.6,
          compression: 0.5,
        },
        38: {
          decay: 0.25,
          cutoff: 4000,
          resonance: 1.5,
          saturation: 0.5,
          compression: 0.5,
        },
        39: {
          decay: 0.2,
          cutoff: 3500,
          resonance: 1.2,
          saturation: 0.4,
          compression: 0.4,
        },
        42: {
          decay: 0.06,
          cutoff: 7000,
          resonance: 1.0,
          saturation: 0.3,
          compression: 0.3,
        },
        46: {
          decay: 0.3,
          cutoff: 6500,
          resonance: 0.8,
          saturation: 0.3,
          compression: 0.3,
        },
        41: {
          decay: 0.4,
          cutoff: 2500,
          resonance: 1.5,
          saturation: 0.3,
          compression: 0.2,
        },
        43: {
          decay: 0.35,
          cutoff: 3000,
          resonance: 1.5,
          saturation: 0.3,
          compression: 0.2,
        },
        49: {
          decay: 0.4,
          cutoff: 8000,
          resonance: 1.0,
          saturation: 0.3,
          compression: 0.1,
        },
      },
    },
    {
      id: "drill808",
      label: "Drill 808",
      glyph: "🧊",
      hint: "Sliding sub 808s · tight snare · crisp hats",
      params: {
        36: {
          decay: 0.7,
          cutoff: 500,
          resonance: 2.0,
          saturation: 0.5,
          compression: 0.3,
        },
        38: {
          decay: 0.16,
          cutoff: 8500,
          resonance: 1.2,
          saturation: 0.3,
          compression: 0.5,
        },
        39: {
          decay: 0.14,
          cutoff: 6000,
          resonance: 1.0,
          saturation: 0.3,
          compression: 0.4,
        },
        42: {
          decay: 0.05,
          cutoff: 11000,
          resonance: 0.4,
          saturation: 0.15,
          compression: 0.2,
        },
        46: {
          decay: 0.22,
          cutoff: 9000,
          resonance: 0.4,
          saturation: 0.15,
          compression: 0.2,
        },
        41: {
          decay: 0.45,
          cutoff: 2800,
          resonance: 2.2,
          saturation: 0.35,
          compression: 0.2,
        },
        43: {
          decay: 0.35,
          cutoff: 3200,
          resonance: 2.2,
          saturation: 0.35,
          compression: 0.2,
        },
        49: {
          decay: 0.35,
          cutoff: 12000,
          resonance: 0.8,
          saturation: 0.2,
          compression: 0.1,
        },
      },
    },
    {
      id: "phonk",
      label: "Phonk",
      glyph: "🌒",
      hint: "Cowbell bounce · dark gritty low-end",
      params: {
        36: {
          decay: 0.5,
          cutoff: 400,
          resonance: 3.0,
          saturation: 0.7,
          compression: 0.4,
        },
        38: {
          decay: 0.2,
          cutoff: 5000,
          resonance: 1.8,
          saturation: 0.6,
          compression: 0.5,
        },
        39: {
          decay: 0.22,
          cutoff: 4200,
          resonance: 2.2,
          saturation: 0.7,
          compression: 0.5,
        },
        42: {
          decay: 0.06,
          cutoff: 7500,
          resonance: 1.2,
          saturation: 0.4,
          compression: 0.3,
        },
        46: {
          decay: 0.24,
          cutoff: 6800,
          resonance: 1.0,
          saturation: 0.35,
          compression: 0.3,
        },
        41: {
          decay: 0.35,
          cutoff: 2600,
          resonance: 2.4,
          saturation: 0.5,
          compression: 0.2,
        },
        43: {
          decay: 0.3,
          cutoff: 3000,
          resonance: 2.4,
          saturation: 0.5,
          compression: 0.2,
        },
        49: {
          decay: 0.4,
          cutoff: 9500,
          resonance: 1.2,
          saturation: 0.4,
          compression: 0.1,
        },
      },
    },
  ];
  selectedKitId = signal<string>("tr808");

  // ── Pro: Take Manager — multi-take comping ─────────────────────
  /** Active take id currently selected in the recorder. */
  activeTakeId = signal<string | null>(null);
  /** Take slots persisted per drum pattern (advanced comping). */
  takeSlots = signal<{
    patternSignature: string;
    kits: string[];
    takes: { id: string; createdAt: number; kitId: string }[];
  }>({
    patternSignature: "default",
    kits: [],
    takes: [],
  });

  constructor() {
    this.initPads();
    // Apply default kit on init
    this.applyKit("tr808");

    // Project load replaces the whole track list. Rebuild the pad-level
    // sample state from the persisted descriptors so imported one-shots show
    // up (and audition) before any step exists on the new pattern.
    effect(() => {
      const track = this.getDrumTrack();
      this.hydratePadSamplesFromTrack(track ?? {});
      const length = this.polymeter();
      if (this.currentBar() * 16 >= length) this.currentBar.set(Math.floor((length - 1) / 16));
    });
  }

  ngOnInit() {}
  ngOnDestroy() {
    if (this.stepLongPressTimer) clearTimeout(this.stepLongPressTimer);
    this.stepLongPressTimer = null;
  }

  openStepSheet(pad: DrumPad, stepIndex: number): void {
    if (this.resolveStepIdx(stepIndex) >= this.polymeter()) return;
    this.selectPad(pad.id);
    const step = this.getPadStep(pad.id, this.resolveStepIdx(stepIndex));
    this.selectedStepPadId.set(pad.id);
    this.selectedStepIndex.set(this.resolveStepIdx(stepIndex));
    this.selectedStepProbability.set(step.probability);
    this.selectedStepRatchet.set(Number((step as any).ratchet ?? 1));
    this.selectedStepSlide.set(!!(step as any).slide);
    this.selectedStepSlideSemitones.set(Number((step as any).slideSemitones ?? 2));
    if (!step.active) {
      this.snack.info("Turn on this step before editing its settings");
      return;
    }
    this.stepSheetOpen.set(true);
  }

  closeStepSheet(): void {
    this.stepSheetOpen.set(false);
  }

  onStepPointerDown(pad: DrumPad, stepIndex: number): void {
    if (this.stepLongPressTimer) clearTimeout(this.stepLongPressTimer);
    this.stepLongPressTimer = setTimeout(() => {
      this.suppressStepClick = true;
      this.openStepSheet(pad, stepIndex);
      this.haptic.heavy();
    }, 520);
  }

  onStepPointerUp(): void {
    if (this.stepLongPressTimer) clearTimeout(this.stepLongPressTimer);
    this.stepLongPressTimer = null;
  }

  onStepClick(pad: DrumPad, stepIndex: number): void {
    if (this.suppressStepClick) {
      this.suppressStepClick = false;
      return;
    }
    if (this.resolveStepIdx(stepIndex) < this.polymeter()) {
      this.toggleStep(pad.id, this.resolveStepIdx(stepIndex));
    }
  }

  setPolymeter(value: number): void {
    const track = this.getDrumTrack();
    if (!track || ![5, 7, 9, 11, 13, 16, 32, 64].includes(value)) return;
    this.musicManager.applyTrackPatch(track.id, { drumPatternLength: value }, "Set Drum Pattern Length");
    if (this.currentBar() * 16 >= value) this.currentBar.set(Math.floor((value - 1) / 16));
    this.haptic.light();
  }

  copyPattern(): void {
    const track = this.getDrumTrack();
    if (!track) return;
    this.stepClipboard = track.notes.map((n) => ({
      midi: n.midi,
      step: n.step,
      velocity: n.velocity,
      probability: n.probability,
      isSlide: (n as any).isSlide,
      pitchBend: (n as any).pitchBend,
      params: { ...(n.params ?? {}) },
    }));
    this.snack.success(`Pattern copied · ${this.stepClipboard.length} hits`);
  }

  pastePattern(): void {
    const track = this.getDrumTrack();
    if (!track || this.stepClipboard.length === 0) {
      this.snack.info("Copy a pattern before pasting");
      return;
    }
    this.clearDrumPattern();
    this.stepClipboard.forEach((n) => {
      this.musicManager.addNoteToTrack(track.id, {
        id: "drum_" + Date.now() + Math.random(),
        midi: n.midi,
        step: n.step,
        length: 1,
        velocity: n.velocity,
        probability: n.probability,
        isSlide: n.isSlide,
        pitchBend: n.pitchBend,
        params: { ...n.params },
      });
    });
    this.snack.success(`Pattern pasted · ${this.stepClipboard.length} hits`);
  }

  updateSelectedStepProbability(value: number): void {
    const probability = Math.max(0.05, Math.min(1, value));
    this.selectedStepProbability.set(probability);
    const pad = this.selectedPad();
    const track = this.getDrumTrack();
    if (!pad || !track) return;
    const note = track.notes.find(
      (n) => n.midi === pad.midi && n.step === this.selectedStepIndex(),
    );
    if (note) this.musicManager.updateNote(track.id, note.id, { probability });
  }

  updateSelectedStepRatchet(value: number): void {
    const ratchet = Math.max(1, Math.min(4, Math.round(value)));
    this.selectedStepRatchet.set(ratchet);
    const pad = this.selectedPad();
    const track = this.getDrumTrack();
    if (!pad || !track) return;
    const note = track.notes.find(
      (n) => n.midi === pad.midi && n.step === this.selectedStepIndex(),
    );
    if (note)
      this.musicManager.updateNote(track.id, note.id, {
        params: { ...(note.params ?? {}), ratchet },
      });
  }

  private initPads() {
    const initialPads = this.blueprints.map((b) => ({
      ...b,
      id: `pad-${b.midi}`,
      params: {
        semitone: 0,
        tune: 0,
        decay: 0.3,
        pan: 0,
        cutoff: 15000,
        resonance: 1,
        saturation: 0,
        compression: 0,
        attack: 0.005,
      },
    }));
    this.pads.set(initialPads);
  }

  private getDrumTrack() {
    return this.drumTrack();
  }

  selectDrumTrack(trackId: string): void {
    const track = this.drumTracks().find((candidate) => candidate.id === trackId);
    if (track) {
      this.musicManager.selectedTrackId.set(trackId);
      this.hydratePadSamplesFromTrack(track);
    }
  }

  private clearDrumPattern() {
    const track = this.getDrumTrack();
    if (track)
      this.musicManager.removeNotes(
        track.id,
        track.notes.map((n) => n.id),
      );
  }

  toggleStep(padId: string, stepIndex: number, velocity?: number) {
    this.haptic.light();
    const pad = this.pads().find((p) => p.id === padId);
    if (!pad) return;

    const drumTrack = this.getDrumTrack();
    if (!drumTrack) return;

    const existingNote = drumTrack.notes.find(
      (n) => n.midi === pad.midi && n.step === stepIndex,
    );
    if (existingNote) {
      this.musicManager.removeNotes(drumTrack.id, [existingNote.id]);
    } else {
      this.musicManager.addNoteToTrack(drumTrack.id, {
        id: "drum_" + Date.now() + Math.random(),
        midi: pad.midi,
        step: stepIndex,
        length: 1,
        velocity: velocity ?? this.selectedDrumStyle().velocity,
        probability: 1.0,
        params: {
          ...pad.params,
          chokeGroup: this.padChokeGroup(pad),
          sampleBuffer: pad.sampleBuffer,
          sampleRefId: pad.sampleRefId,
        },
      });
    }
  }

  selectPad(id: string) {
    this.selectedPadId.set(id);
  }

  crossLinkSelectedPad() {
    const pad = this.selectedPad();
    if (!pad) return;
    const track = this.getDrumTrack();
    if (!track) {
      this.snack.info("Add a drum channel before opening the piano roll");
      return;
    }
    this.selectedPadId.set(pad.id);
    this.musicManager.selectedTrackId.set(track.id);
    const padNotes = track.notes.filter((n) => n.midi === pad.midi);
    if (padNotes.length === 0) {
      this.musicManager.requestCrossLink({
        view: "piano-roll",
        trackId: track.id,
        label: pad.name + " pad",
      });
    } else {
      const steps = padNotes.map((n) => n.step);
      this.musicManager.requestCrossLink({
        view: "piano-roll",
        trackId: track.id,
        noteRange: {
          startStep: Math.max(0, Math.floor(Math.min(...steps))),
          endStep: Math.ceil(Math.max(...steps)) + 1,
        },
        label: pad.name + " pad",
      });
    }
    this.haptic.medium();
  }

  getPadStep(padId: string, stepIdx: number) {
    const pad = this.pads().find((p) => p.id === padId);
    if (!pad) return { active: false, velocity: 0.8, probability: 1 };

    const note = this.getDrumTrack()?.notes.find(
      (n) => n.midi === pad.midi && n.step === stepIdx,
    );
    return {
      active: !!note,
      velocity: note?.velocity ?? 0.8,
      probability: note?.probability ?? 1.0,
      ratchet: Number((note?.params as any)?.ratchet ?? 1),
      slide: !!(note as any)?.isSlide,
      slideSemitones: Number((note as any)?.pitchBend ?? 2),
    };
  }

  /**
   * Toggle the 808 slide on the selected step. Turning it on glides from the
   * step's own pitch by the sheet's semitone bend; turning it off clears the
   * bend so the step stops detuned instead of lingering sharp or flat.
   */
  updateSelectedStepSlide(on: boolean): void {
    this.selectedStepSlide.set(on);
    const pad = this.selectedPad();
    const track = this.getDrumTrack();
    if (!pad || !track) return;
    const note = track.notes.find(
      (n) => n.midi === pad.midi && n.step === this.selectedStepIndex(),
    );
    if (note)
      this.musicManager.updateNote(
        track.id,
        note.id,
        on
          ? { isSlide: true, pitchBend: this.selectedStepSlideSemitones() }
          : { isSlide: false, pitchBend: 0 },
      );
  }

  /** Semitone bend for a sliding step (±12 = ±1 octave). */
  updateSelectedStepSlideSemitones(value: number): void {
    const semis = Math.max(-12, Math.min(12, Math.round(value)));
    this.selectedStepSlideSemitones.set(semis);
    if (!this.selectedStepSlide()) return;
    const pad = this.selectedPad();
    const track = this.getDrumTrack();
    if (!pad || !track) return;
    const note = track.notes.find(
      (n) => n.midi === pad.midi && n.step === this.selectedStepIndex(),
    );
    if (note) this.musicManager.updateNote(track.id, note.id, { pitchBend: semis });
  }

  isStepPlaying(pad: DrumPad) {
    const track = this.getDrumTrack();
    const currentStep = track ? this.musicManager.drumStepAt(
      track, this.audioEngine.visualStep(), this.audioEngine.visualPatternStep?.() ?? this.audioEngine.visualStep(),
    ) : null;
    return this.audioSession.isPlaying() && currentStep !== null &&
      !!track?.notes.find((n) => n.midi === pad.midi && Math.floor(n.step) === currentStep);
  }

  isGlobalStep(step: number) {
    const track = this.getDrumTrack();
    return !!track && this.musicManager.drumStepAt(
      track, this.audioEngine.visualStep(), this.audioEngine.visualPatternStep?.() ?? this.audioEngine.visualStep(),
    ) === step;
  }

  resolveStepIdx(stepIdx: number) {
    return stepIdx + this.currentBar() * 16;
  }

  togglePlay(): void {
    this.audioEngine.resume();
    if (!this.getDrumTrack()) {
      this.snack.info("Add a drum channel before starting playback");
      return;
    }
    this.audioSession.togglePlay();
    this.haptic.light();
  }

  /** Add the first drum channel so a fresh tab is playable, not just audible. */
  addDrumChannel(): void {
    const id = this.musicManager.addTrack("Drums", "trap-808-elite", "drum");
    if (!id) return;
    this.musicManager.applyTrackPatch(
      id,
      { drumPatternLength: 16 },
      "Add Drum Channel",
    );
    this.musicManager.selectedTrackId.set(id);
    this.haptic.medium();
    this.snack.success("Drum channel added · tap steps or generate a style");
  }

  /**
   * Phone actions select the step graph and bring it into view. Setting the
   * target alone looked like a dead toggle: the graph lives in the inspector,
   * which is below the grid on a phone.
   */
  focusGraph(target: "velocity" | "probability"): void {
    this.graphTarget.set(target);
    this.haptic.light();
    const host = this.hostRef.nativeElement;
    const body = host.querySelector<HTMLElement>(".dm-body");
    const strip = host.querySelector<HTMLElement>(".dm-vel-strip");
    if (!body || !strip) return;
    // Scroll only the instrument body. scrollIntoView() also scrolled the
    // window on a phone, lifting the transport bar off the bottom edge.
    const bodyRect = body.getBoundingClientRect();
    const stripRect = strip.getBoundingClientRect();
    const centered =
      body.scrollTop +
      (stripRect.top - bodyRect.top) -
      (body.clientHeight - stripRect.height) / 2;
    body.scrollTo({ top: Math.max(0, centered), behavior: "smooth" });
  }

  toggleMetronome(): void {
    this.audioEngine.resume();
    this.audioEngine.toggleMetronome();
  }

  nudgeTempo(delta: number): void {
    // Nudge the BPM the header shows, not a session value a map overrides.
    const next = Math.max(20, Math.min(300, this.effectiveTempo() + delta));
    this.commitTempo(next);
  }

  setTempo(bpm: number): void {
    this.commitTempo(bpm);
    this.showTempoMenu.set(false);
  }

  /**
   * The compact transport here writes the same engine signal the main transport
   * reads, so a BPM change needs a history command or Ctrl+Z silently skips it.
   * Nudges, presets and tap tempo are discrete edits, so no merge key.
   */
  private readonly history = inject(HistoryService);
  private commitTempo(next: number): void {
    const fromMap = commitTempoMarkerEdit(
      { tempoMap: this.tempoMap, history: this.history },
      this.playheadStep(),
      next,
    );
    if (fromMap !== null) return;
    const before = this.audioEngine.tempo();
    if (!Number.isFinite(next) || next === before) return;
    this.audioEngine.tempo.set(next);
    recordTempoChange(
      this.history,
      before,
      next,
      (value) => this.audioEngine.tempo.set(value),
    );
  }

  tapTempo(): void {
    const now = performance.now();
    this.tapTempoBuffer.update((buffer) => {
      const fresh = buffer.filter((tap) => tap > now - 2500);
      fresh.push(now);
      return fresh.slice(-8);
    });
    const guess = this.tapBpmGuess();
    if (guess !== null) {
      this.commitTempo(guess);
      this.haptic.light();
    } else {
      this.haptic.medium();
    }
  }

  evolveRhythm() {
    this.haptic.impact("heavy");
    const pad = this.selectedPad();
    if (!pad) return;
    for (let i = 0; i < this.polymeter(); i++) {
      if (Math.random() > 0.9) this.toggleStep(pad.id, i);
    }
  }

  generateGenre(genre: string) {
    this.haptic.medium();
    this.clearDrumPattern();
    const patterns: Record<number, number[]> = {
      36: [0, 8, 11, 24, 32],
      42: Array.from({ length: 32 }, (_, i) => i * 2),
      38: [4, 12, 20, 28],
    };
    Object.entries(patterns).forEach(([midi, steps]) => {
      steps.forEach((s) => this.toggleStep(`pad-${midi}`, s));
    });
    this.snack.success(`Pattern generated (genre: ${genre})`);
  }

  // ── Pro: Apply current AI Style across the whole kit ───────
  applyDrumStyle(): void {
    const style = this.selectedDrumStyle();
    this.haptic.heavy();
    this.clearDrumPattern();
    Object.entries(style.patterns).forEach(([midiStr, steps]) => {
      const padId = `pad-${midiStr}`;
      steps.forEach((s) => this.toggleStep(padId, s, style.velocity));
    });
    // Duplicate into bar 2 + 3 + 4 so the pattern fills all 64 steps
    const track = this.getDrumTrack();
    if (track) {
      const source = track.notes.filter((n) => n.step < 16);
      const offsetSteps = [16, 32, 48];
      offsetSteps.forEach((off) => {
        source.forEach((n) => {
          this.musicManager.addNoteToTrack(track.id, {
            id: "drum_" + Date.now() + Math.random(),
            midi: n.midi,
            step: n.step + off,
            length: n.length,
            velocity: n.velocity,
            probability: n.probability,
            isSlide: (n as any).isSlide,
            pitchBend: (n as any).pitchBend,
            params: { ...n.params },
          });
        });
      });
      // Authored 808 slides: the style names which bar steps glide, applied
      // across all four bars so the duplicated pattern slides everywhere.
      const semis = style.slideSemitones ?? 2;
      const full = this.getDrumTrack();
      for (const [midiStr, steps] of Object.entries(style.slides ?? {})) {
        const midi = Number(midiStr);
        full?.notes
          .filter((n) => n.midi === midi && steps.includes(n.step % 16))
          .forEach((n) => {
            this.musicManager.updateNote(track.id, n.id, {
              isSlide: true,
              pitchBend: semis,
            });
          });
      }
    }
    this.snack.success(
      `${style.emoji} ${style.label} pattern loaded · swing ${this.swingPercent()}%`,
    );
  }

  setDrumStyle(style: DrumStyle): void {
    this.selectedDrumStyle.set(style);
    this.haptic.light();
  }

  setSwing(pct: number): void {
    const track = this.getDrumTrack();
    if (!track || !Number.isFinite(pct)) return;
    this.musicManager.applyTrackPatch(
      track.id,
      { drumSwing: Math.max(0, Math.min(75, pct)) / 100 },
      "Set Drum Swing",
    );
    this.haptic.light();
  }

  // ── Pro: Generate pattern for the current pad using style ───
  generateForSelectedPad(): void {
    const pad = this.selectedPad();
    if (!pad) return;
    const style = this.selectedDrumStyle();
    const steps = style.patterns[pad.midi] ?? [];
    if (steps.length === 0) {
      this.snack.info(
        `${style.label} recipe has no ${pad.name} · try Generate Style`,
      );
      return;
    }
    // Replace existing hits on this pad
    const track = this.getDrumTrack();
    if (track) {
      const existing = track.notes.filter((n) => n.midi === pad.midi);
      this.musicManager.removeNotes(
        track.id,
        existing.map((n) => n.id),
      );
    }
    steps.forEach((s) => this.toggleStep(pad.id, s, style.velocity));
    this.haptic.medium();
    this.snack.success(`${pad.name} · ${style.label} recipe loaded`);
  }

  clearCurrentPad() {
    const pad = this.selectedPad();
    if (!pad) return;
    const track = this.getDrumTrack();
    if (track) {
      const notes = track.notes.filter((n) => n.midi === pad.midi);
      this.musicManager.removeNotes(
        track.id,
        notes.map((n) => n.id),
      );
    }
  }

  doublePattern() {
    const track = this.getDrumTrack();
    if (!track) return;
    const sourceNotes = track.notes.filter((n) => n.step < 32);
    sourceNotes.forEach((n) => {
      const exists = track.notes.find(
        (e) => e.midi === n.midi && e.step === n.step + 32,
      );
      if (!exists) {
        this.musicManager.addNoteToTrack(track.id, {
          id: "drum_" + Date.now() + Math.random(),
          midi: n.midi,
          step: n.step + 32,
          length: n.length,
          velocity: n.velocity,
          probability: n.probability,
          isSlide: (n as any).isSlide,
          pitchBend: (n as any).pitchBend,
          params: { ...n.params },
        });
      }
    });
  }

  humanize() {
    const track = this.getDrumTrack();
    if (!track) return;
    track.notes.forEach((n) => {
      const velocity = Math.min(
        1,
        Math.max(0.1, n.velocity + (Math.random() - 0.5) * 0.2),
      );
      this.musicManager.updateNote(track.id, n.id, { velocity });
    });
  }

  generateEuclidean(pulses: number, steps = 16) {
    const pad = this.selectedPad();
    if (!pad) return;
    const track = this.getDrumTrack();
    if (!track) return;
    steps = Math.min(steps, this.polymeter());
    pulses = Math.min(pulses, steps);
    const existing = track.notes.filter(
      (n) => n.midi === pad.midi && n.step < steps,
    );
    this.musicManager.removeNotes(
      track.id,
      existing.map((n) => n.id),
    );
    const pattern: boolean[] = Array(steps).fill(false);
    let bucket = 0;
    for (let i = 0; i < steps; i++) {
      bucket += pulses;
      if (bucket >= steps) {
        bucket -= steps;
        pattern[i] = true;
      }
    }
    pattern.forEach((active, i) => {
      if (active) {
        this.musicManager.addNoteToTrack(track.id, {
          id: "drum_" + Date.now() + Math.random(),
          midi: pad.midi,
          step: i,
          length: 1,
          velocity: 0.8,
          probability: 1.0,
          params: {
            ...pad.params,
            chokeGroup: this.padChokeGroup(pad),
            sampleBuffer: pad.sampleBuffer,
            sampleRefId: pad.sampleRefId,
          },
        });
      }
    });
  }

  randomizeAll() {
    this.clearDrumPattern();
    this.pads().forEach((p) => {
      for (let i = 0; i < this.polymeter(); i++) {
        if (Math.random() > 0.9) this.toggleStep(p.id, i);
      }
    });
  }

  // ── Pro: Drum Kit Swap API ────────────────────────────────────
  /** Apply a curated drum kit — re-tunes decay/cutoff/resonance/saturation
   *  on each pad so the entire kit takes on the new flavor. */
  applyKit(kitId: string): void {
    const kit = this.drumKits.find((k) => k.id === kitId);
    if (!kit) return;
    this.haptic.heavy();
    this.selectedKitId.set(kitId);
    const kitParams = kit.params as Record<
      number,
      {
        decay: number;
        cutoff: number;
        resonance: number;
        saturation: number;
        compression: number;
      }
    >;
    this.pads.update((ps) =>
      ps.map((p) => {
        const proxy = KIT_TYPE_PROXY[p.type];
        const k =
          kitParams[p.midi] ??
          (proxy === undefined ? undefined : kitParams[proxy]);
        if (!k) return p;
        return {
          ...p,
          params: {
            ...p.params,
            decay: k.decay,
            cutoff: k.cutoff,
            resonance: k.resonance,
            saturation: k.saturation,
            compression: k.compression,
          },
        };
      }),
    );
    for (const pad of this.pads()) {
      const proxy = KIT_TYPE_PROXY[pad.type];
      const k =
        kitParams[pad.midi] ??
        (proxy === undefined ? undefined : kitParams[proxy]);
      if (!k) continue;
      this.propagatePadParams(pad.midi, {
        decay: k.decay,
        cutoff: k.cutoff,
        resonance: k.resonance,
        saturation: k.saturation,
        compression: k.compression,
      });
    }
    this.snack.success(`${kit.glyph} ${kit.label} kit loaded · ${kit.hint}`);
  }

  // ── Pro: Take Manager API ─────────────────────────────────────
  /** Create a new take with the current kit. Stores the take slot. */
  createTake(): string {
    const id =
      "take-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    this.takeSlots.update((s) => ({
      ...s,
      takes: [
        ...s.takes,
        { id, createdAt: Date.now(), kitId: this.selectedKitId() },
      ],
    }));
    this.activeTakeId.set(id);
    this.haptic.heavy();
    this.snack.success("New take armed · record pattern variations to comp");
    return id;
  }

  selectTake(id: string): void {
    const slot = this.takeSlots().takes.find((t) => t.id === id);
    if (!slot) return;
    this.activeTakeId.set(id);
    this.applyKit(slot.kitId);
    this.haptic.medium();
    this.snack.info(`Take loaded · ${slot.kitId} kit`);
  }

  removeTake(id: string): void {
    this.takeSlots.update((s) => ({
      ...s,
      takes: s.takes.filter((t) => t.id !== id),
    }));
    if (this.activeTakeId() === id) {
      this.activeTakeId.set(this.takeSlots().takes[0]?.id ?? null);
    }
    this.haptic.medium();
  }

  // ── Step Probability & Velocity Graph ──────────────────────
  /** Edit the visible bar on pointer down and while dragging. */
  setStepGraphValue(event: PointerEvent): void {
    const strip = event.currentTarget as HTMLElement;
    const rect = strip.getBoundingClientRect();
    const track = this.getDrumTrack();
    const pad = this.selectedPad();
    if (!track || !pad || rect.width <= 0 || rect.height <= 0) return;
    const x = event.clientX - rect.left;
    if (x < 0 || x >= rect.width) return;
    const stepIdx = Math.min(15, Math.floor(x / (rect.width / 16)));
    if (this.currentBar() * 16 + stepIdx >= this.polymeter()) return;
    const value = Math.max(0.05, Math.min(1, 1 - (event.clientY - rect.top) / rect.height));
    const note = track.notes.find(
      (n) => n.midi === pad.midi && n.step === this.currentBar() * 16 + stepIdx,
    );
    if (!note) return;
    this.musicManager.updateNote(track.id, note.id,
      this.graphTarget() === "velocity" ? { velocity: value } : { probability: value });
    this.haptic.velocity(value);
  }

  onGraphPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    this.graphPointerId = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    this.setStepGraphValue(event);
  }

  onGraphPointerMove(event: PointerEvent): void {
    if (this.graphPointerId === event.pointerId) this.setStepGraphValue(event);
  }

  onGraphPointerUp(event: PointerEvent): void {
    if (this.graphPointerId === event.pointerId) this.graphPointerId = null;
  }

  // ── Fill / Variation Generator ────────────────────────────
  /** Generate a fill pattern in the last bar (steps 48-63) */
  generateFill(): void {
    const track = this.getDrumTrack();
    const pad = this.selectedPad();
    if (!track || !pad) return;
    this.haptic.heavy();
    // Clear existing last-bar hits for this pad
    const existing = track.notes.filter(
      (n) => n.midi === pad.midi && n.step >= 48,
    );
    this.musicManager.removeNotes(
      track.id,
      existing.map((n) => n.id),
    );
    // Generate a snare/hi-hat fill with increasing density
    for (let s = 48; s < 64; s++) {
      const density = (s - 48) / 16; // 0→1 increasing
      const hitChance = 0.3 + density * 0.5;
      if (Math.random() < hitChance) {
        const vel = 0.6 + density * 0.35 + Math.random() * 0.1;
        this.musicManager.addNoteToTrack(track.id, {
          id: "fill_" + Date.now() + Math.random(),
          midi: pad.midi,
          step: s,
          length: 1,
          velocity: Math.min(1, vel),
          probability: 1.0,
          params: {
            ...pad.params,
            chokeGroup: this.padChokeGroup(pad),
            sampleBuffer: pad.sampleBuffer,
            sampleRefId: pad.sampleRefId,
          },
        });
      }
    }
    this.snack.success(`${pad.name} fill generated in Bar 4`);
  }

  /** Generate a variation: randomly mutate 20% of existing hits */
  generateVariation(): void {
    const track = this.getDrumTrack();
    if (!track) return;
    this.haptic.medium();
    track.notes.filter((n) => n.step < this.polymeter()).forEach((n) => {
      if (Math.random() < 0.2) {
        // Toggle some hits off
        this.musicManager.removeNotes(track.id, [n.id]);
      } else if (Math.random() < 0.15) {
        // Nudge velocity
        this.musicManager.updateNote(track.id, n.id, {
          velocity: Math.max(
            0.1,
            Math.min(1, n.velocity + (Math.random() - 0.5) * 0.3),
          ),
        });
      }
    });
    // Add a few new random hits
    this.pads().forEach((p) => {
      for (let i = 0; i < 3; i++) {
        const s = Math.floor(Math.random() * this.polymeter());
        const exists = track.notes.find(
          (n) => n.midi === p.midi && n.step === s,
        );
        if (!exists && Math.random() > 0.6) {
          this.musicManager.addNoteToTrack(track.id, {
            id: "var_" + Date.now() + Math.random(),
            midi: p.midi,
            step: s,
            length: 1,
            velocity: 0.5 + Math.random() * 0.4,
            probability: 0.8,
            params: {
              ...p.params,
              sampleBuffer: p.sampleBuffer,
              sampleRefId: p.sampleRefId,
            },
          });
        }
      }
    });
    this.snack.success("Variation applied — 20% mutation + random accents");
  }

  updatePadParam(padId: string, param: string, value: number) {
    this.pads.update((ps) =>
      ps.map((p) =>
        p.id === padId ? { ...p, params: { ...p.params, [param]: value } } : p,
      ),
    );
    const pad = this.pads().find((p) => p.id === padId);
    if (pad) this.propagatePadParams(pad.midi, { [param]: value });
    this.haptic.light();
  }

  /** Keep existing pattern steps in step with their pad's current controls. */
  private propagatePadParams(
    midi: number,
    patch: Record<string, number>,
  ): void {
    const track = this.getDrumTrack();
    if (!track) return;
    for (const note of track.notes.filter((n) => n.midi === midi)) {
      this.musicManager.updateNote(track.id, note.id, {
        params: { ...(note.params ?? {}), ...patch },
      });
    }
  }

  readonly voiceCapOptions = [0, 1, 2, 4, 8] as const;

  /** Effective per-pad voice cap; 0 means the device budget only. */
  padVoiceCap(pad: DrumPad): number {
    const value = Number(pad.params?.maxVoices);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }

  /** Set a pad's own polyphony cap and stamp it onto its existing steps. */
  setPadVoiceCap(padId: string, cap: number): void {
    const pad = this.pads().find((p) => p.id === padId);
    if (!pad) return;
    const safe = this.voiceCapOptions.includes(cap as any) ? cap : 0;
    const voiceKey = safe > 0 ? `pad:${padId}` : undefined;
    this.pads.update((ps) =>
      ps.map((p) =>
        p.id === padId
          ? {
              ...p,
              params: {
                ...p.params,
                maxVoices: safe > 0 ? safe : undefined,
                voiceKey,
              },
            }
          : p,
      ),
    );
    const track = this.getDrumTrack();
    if (track) {
      const updates = track.notes.filter((n) => n.midi === pad.midi);
      for (const note of updates) {
        this.musicManager.updateNote(track.id, note.id, {
          params: {
            ...(note.params ?? {}),
            maxVoices: safe > 0 ? safe : undefined,
            voiceKey,
          },
        });
      }
    }
    this.haptic.light();
  }

  readonly chokeGroupOptions = [
    { value: 0, label: "OFF", title: "No choke — let this pad's tail overlap others" },
    { value: 1, label: "G1", title: "Choke group 1 — pads in this group cut each other off" },
    { value: 2, label: "G2", title: "Choke group 2 — pads in this group cut each other off" },
    { value: 3, label: "G3", title: "Choke group 3 — pads in this group cut each other off" },
    { value: 4, label: "G4", title: "Choke group 4 — pads in this group cut each other off" },
  ] as const;

  /** Effective choke group shown in the inspector; 0 means no choke. */
  padChokeGroupNumber(pad: DrumPad): number {
    return this.padChokeGroup(pad) ?? 0;
  }

  /** Set or clear a pad's choke group and re-label its existing steps. */
  setPadChokeGroup(padId: string, group: number): void {
    const pad = this.pads().find((p) => p.id === padId);
    if (!pad) return;
    const safe =
      Number.isInteger(group) && group >= 0 && group <= 4 ? group : 0;
    this.pads.update((ps) =>
      ps.map((p) =>
        p.id === padId
          ? { ...p, params: { ...p.params, chokeGroup: safe } }
          : p,
      ),
    );
    const track = this.getDrumTrack();
    if (track) {
      const updates = track.notes.filter((n) => n.midi === pad.midi);
      for (const note of updates) {
        this.musicManager.updateNote(track.id, note.id, {
          params: {
            ...(note.params ?? {}),
            chokeGroup: safe > 0 ? safe : undefined,
          },
        });
      }
    }
    this.haptic.light();
  }

  /**
   * Tap-to-audition entry point. Sound fires on pointer-down (not click) so
   * pads feel like real hardware — zero tap latency — and the inspector opens
   * at the same instant. Pointer pressure maps to strike velocity and the
   * haptic pulse tracks it (soft tap → subtle tick, hard hit → full rumble).
   */
  onPadPress(pad: DrumPad, event: PointerEvent): void {
    this.selectPad(pad.id);
    const velocity = this.resolvePadVelocity(event);
    this.triggerPad(pad, velocity);
    this.haptic.drumHit(velocity);
  }

  /**
   * Click fallback that keeps pads playable from the keyboard. Pointer
   * presses audition on pointerdown (zero tap latency), and the browser
   * still dispatches a click afterwards — so the click path must not
   * double-trigger for pointers. Keyboard activation (Enter/Space) fires a
   * click with `detail === 0`, which is the signal to sound the pad here.
   */
  onPadClick(pad: DrumPad, event: MouseEvent): void {
    this.selectPad(pad.id);
    if (event.detail === 0) {
      this.triggerPad(pad, 1);
      this.haptic.drumHit(1);
    }
  }

  /**
   * Map PointerEvent.pressure to a musical velocity. Neutral pressure (0.5 —
   * the value plain mouse/touch report) is a full strike; pen and force-touch
   * values scale down toward a soft tap at 0.25. Devices that report no
   * pressure always play at full velocity.
   */
  private resolvePadVelocity(event: PointerEvent): number {
    const pressure = event.pressure;
    if (!pressure || pressure <= 0) return 1;
    const centered = pressure / 0.5;
    return Math.max(0.25, Math.min(1, centered));
  }

  /**
   * Choke group for a pad.
   *
   * Open and closed hats are the same instrument struck two ways, so both sit
   * in group 1: hitting one silences the other instead of stacking tails. A
   * pad can override the group through its params (0/"" means "no group"),
   * which is what a kit with its own choke layout will set.
   */
  private padChokeGroup(pad: DrumPad): number | undefined {
    const explicit = pad.params?.chokeGroup;
    if (explicit !== undefined && explicit !== null && explicit !== "") {
      const value = Number(explicit);
      return Number.isFinite(value) && value > 0 ? value : undefined;
    }
    return /hat/i.test(pad.name) ? 1 : undefined;
  }

  triggerPad(pad: DrumPad, velocity = 1) {
    this.haptic.impact("light");
    const track = this.getDrumTrack();
    if (!track) return;
    this.audioEngine.resume();
    // Per-pad tune preview: the audition matches the sequencer, where the
    // same semitone offset rides into every scheduled voice (see playStep).
    const tuneRaw = Number(pad.params?.tune ?? 0);
    const tune = Number.isFinite(tuneRaw)
      ? Math.max(-24, Math.min(24, tuneRaw))
      : 0;
    const freq = 440 * Math.pow(2, (pad.midi - 69) / 12) * Math.pow(2, tune / 12);
    const sampleBuffer =
      pad.sampleBuffer ??
      (pad.sampleRefId
        ? this.musicManager.stemAudioCache?.get(pad.sampleRefId)
        : undefined);
    const voiceKey = `pad:${pad.id}`;
    const maxVoices = this.padVoiceCap(pad);
    if (sampleBuffer) {
      this.audioEngine.triggerSampler(
        track.id,
        sampleBuffer,
        this.audioEngine.ctx.currentTime,
        velocity,
        pad.params.pan,
        pad.params.decay || 0.3,
        1,
        0,
        0,
        0,
        0,
        48000,
        2,
        false,
        0,
        [],
        "linear",
        this.padChokeGroup(pad),
        voiceKey,
        maxVoices,
      );
    } else if (this.instruments.isSamplePreset(track.instrumentId)) {
      const playSample = () => {
        const sample = this.instruments.getPresetSample(track.instrumentId, pad.midi, velocity);
        if (!sample) return false;
        this.audioEngine.triggerSampler(
          track.id, sample.buffer, this.audioEngine.ctx.currentTime, velocity,
          pad.params.pan, sample.buffer.duration / sample.rate, sample.rate,
          0, 0, 0, 0, 48000, 2, false, 0, [], "linear",
          this.padChokeGroup(pad),
          voiceKey,
          maxVoices,
        );
        return true;
      };
      if (!playSample()) {
        void this.instruments.loadPresetSample(track.instrumentId, pad.midi, velocity)
          .then(() => { if (!playSample()) this.snack.warning(`No sample available for ${pad.name}`); })
          .catch(() => this.snack.warning(`No sample available for ${pad.name}`));
      }
    } else {
      this.audioEngine.triggerAttack(
        track.id,
        freq,
        this.audioEngine.ctx.currentTime,
        velocity,
        pad.params.decay || 0.3,
        1,
        pad.params.pan,
        0,
        0,
        {
          ...pad.params,
          chokeGroup: this.padChokeGroup(pad),
          voiceKey,
          maxVoices,
        },
      );
    }
  }

  openSamplePicker() {
    if (!this.selectedPad()) return;
    this.sampleInput?.nativeElement.click();
  }

  /**
   * Replace the selected pad's engine with a real decoded one-shot. The pad
   * name and tuning stay intact: a kick imported into KICK is still KICK, and
   * the live stepper now plays the sample instead of synthesising its MIDI
   * pitch. The file input is reset so importing the same file twice works.
   */
  async onSampleSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const pad = this.selectedPad();
    if (!file || !pad) return;
    await this.importSampleForPad(pad.id, file);
  }

  /** Highlight a pad while an audio file drags over it. */
  onPadDragOver(pad: DrumPad, event: DragEvent) {
    if (!event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (this.dragOverPadId() !== pad.id) this.dragOverPadId.set(pad.id);
  }

  /** Clear the highlight once the pointer leaves the pad. */
  onPadDragLeave(pad: DrumPad, event?: DragEvent) {
    const next = event?.relatedTarget as Node | null;
    const host = event?.currentTarget as HTMLElement | null;
    if (next && host?.contains(next)) return;
    if (this.dragOverPadId() === pad.id) this.dragOverPadId.set(null);
  }

  /** Load a dropped audio file into the pad under the pointer. */
  async onPadDrop(pad: DrumPad, event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    this.dragOverPadId.set(null);
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    this.selectPad(pad.id);
    await this.importSampleForPad(pad.id, file);
  }

  /** Validate, decode and assign one file to a specific pad. */
  private async importSampleForPad(padId: string, file: File) {
    const pad = this.pads().find((candidate) => candidate.id === padId);
    const track = this.getDrumTrack();
    if (!pad || !track) return;
    if (file.size > 32 * 1024 * 1024) {
      this.snack.error('One-shot is larger than 32 MB. Trim it before importing.');
      return;
    }

    this.sampleBusy.set(true);
    try {
      const audioBuffer = await this.audioEngine.ctx.decodeAudioData(
        await file.arrayBuffer(),
      );
      if (!Number.isFinite(audioBuffer.duration) || audioBuffer.duration <= 0) {
        throw new Error('The decoded sample is empty.');
      }
      if (audioBuffer.duration > 30) {
        throw new Error('One-shots are limited to 30 seconds. Trim the file first.');
      }
      if (this.getDrumTrack()?.id !== track.id) {
        this.snack.info('Drum channel changed — sample was not imported.');
        return;
      }
      const quality = this.sampleQualityFor(audioBuffer.sampleRate);
      const previousRefId = pad.sampleRefId;
      const sampleRefId = `drum-sample-${pad.id}-${Date.now().toString(36)}`;
      this.musicManager.stemAudioCache?.set(sampleRefId, audioBuffer);
      this.pads.update((pads) =>
        pads.map((candidate) =>
          candidate.id === pad.id
            ? {
                ...candidate,
                sampleBuffer: audioBuffer,
                sampleRefId,
                sampleName: file.name,
                sampleMeta: {
                  sampleRate: audioBuffer.sampleRate,
                  channels: audioBuffer.numberOfChannels,
                  duration: audioBuffer.duration,
                  quality,
                },
              }
            : candidate,
        ),
      );
      // Persist the descriptor before touching notes: one track update carries
      // the sample's stable identity through project save/load.
      this.syncPadSamplesToTrack();
      this.syncPadSampleRefToNotes(pad.id);
      if (previousRefId && previousRefId !== sampleRefId) {
        this.musicManager.stemAudioCache?.delete(previousRefId);
      }
      this.haptic.medium();
      this.snack.success(
        `${pad.name} loaded · ${quality} · ${audioBuffer.sampleRate / 1000} kHz`,
      );
    } catch (error: any) {
      this.snack.error(
        error?.message || 'Could not decode this one-shot. Use WAV, MP3, OGG, FLAC or M4A.',
      );
    } finally {
      this.sampleBusy.set(false);
    }
  }

  /** Export the selected pad's loaded PCM as a 24-bit delivery-ready WAV. */
  exportSelectedPadSample() {
    const pad = this.selectedPad();
    const buffer = pad?.sampleBuffer;
    if (!pad || !buffer) {
      this.snack.info('Import a one-shot first — this pad is still synthesis-only.');
      return;
    }
    try {
      const channels = Array.from(
        { length: buffer.numberOfChannels },
        (_, channel) => buffer.getChannelData(channel),
      );
      const blob = WavEncoder.encodeMultiChannel(
        channels,
        'wav-24',
        buffer.sampleRate,
        { dither: true },
      );
      const url = URL.createObjectURL(blob);
      const safeName = (pad.sampleName || pad.name)
        .replace(/\.[^.]+$/, '')
        .replace(/[^\w.-]+/g, '_')
        .slice(0, 48);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${safeName || 'one-shot'}_${pad.type}.wav`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.snack.success(`${pad.name} one-shot exported as 24-bit WAV`);
    } catch {
      this.snack.error('Could not encode this one-shot.');
    }
  }

  clearSelectedPadSample() {
    const pad = this.selectedPad();
    if (!pad) return;
    const previousRefId = pad.sampleRefId;
    this.pads.update((pads) =>
      pads.map((candidate) =>
        candidate.id === pad.id
          ? {
              ...candidate,
              sampleBuffer: undefined,
              sampleRefId: undefined,
              sampleName: undefined,
              sampleMeta: undefined,
            }
          : candidate,
      ),
    );
    this.syncPadSamplesToTrack();
    this.syncPadSampleRefToNotes(pad.id);
    if (previousRefId) {
      this.musicManager.stemAudioCache?.delete(previousRefId);
    }
    this.snack.info(`${pad.name} returned to its synth engine`);
  }

  /** Persist only the serializable identity of each imported pad sample. */
  private syncPadSamplesToTrack(): void {
    const track = this.getDrumTrack();
    if (!track) return;
    const drumPadSamples = this.pads()
      .filter((pad) => !!pad.sampleRefId)
      .map((pad) => ({
        id: pad.id,
        sampleRefId: pad.sampleRefId,
        sampleName: pad.sampleName,
        sampleMeta: pad.sampleMeta,
      }));
    this.musicManager.applyTrackPatch(
      track.id,
      { drumPadSamples } as any,
      'Update Drum One-Shots',
    );
  }

  /** Point every existing hit on this pad at the current (or cleared) sample. */
  private syncPadSampleRefToNotes(padId: string): void {
    const track = this.getDrumTrack();
    const pad = this.pads().find((candidate) => candidate.id === padId);
    if (!track || !pad) return;
    for (const note of track.notes.filter((n) => n.midi === pad.midi)) {
      const params = { ...(note.params ?? {}) };
      if (pad.sampleRefId) {
        params.sampleRefId = pad.sampleRefId;
        params.sampleName = pad.sampleName;
        params.sampleMeta = pad.sampleMeta;
      } else {
        delete params.sampleRefId;
        delete params.sampleName;
        delete params.sampleMeta;
      }
      delete params.sampleBuffer;
      this.musicManager.updateNote(track.id, note.id, { params });
    }
  }

  /**
   * Restore pad samples from the project track. New projects carry a
   * `drumPadSamples` descriptor; older saves fall back to sample refs embedded
   * in their drum notes.
   */
  private hydratePadSamplesFromTrack(track: any): void {
    const persisted = new Map<string, any>();
    for (const entry of Array.isArray(track.drumPadSamples)
      ? track.drumPadSamples
      : []) {
      if (entry?.id && entry?.sampleRefId) persisted.set(entry.id, entry);
    }
    const noteSamples = new Map<number, any>();
    for (const note of Array.isArray(track.notes) ? track.notes : []) {
      const refId = note?.params?.sampleRefId;
      if (!refId || noteSamples.has(note.midi)) continue;
      noteSamples.set(note.midi, {
        sampleRefId: refId,
        sampleName: note.params?.sampleName,
        sampleMeta: note.params?.sampleMeta,
      });
    }

    this.pads.update((pads) =>
      pads.map((pad) => {
        const entry = persisted.get(pad.id) ?? noteSamples.get(pad.midi);
        if (!entry) {
          return pad.sampleRefId
            ? {
                ...pad,
                sampleBuffer: undefined,
                sampleRefId: undefined,
                sampleName: undefined,
                sampleMeta: undefined,
              }
            : pad;
        }
        const buffer = this.musicManager.stemAudioCache?.get(
          entry.sampleRefId,
        );
        if (!buffer) {
          return pad.sampleRefId
            ? {
                ...pad,
                sampleBuffer: undefined,
                sampleRefId: undefined,
                sampleName: undefined,
                sampleMeta: undefined,
              }
            : pad;
        }
        if (
          pad.sampleRefId === entry.sampleRefId &&
          pad.sampleBuffer === buffer
        ) {
          return pad;
        }
        return {
          ...pad,
          sampleBuffer: buffer,
          sampleRefId: entry.sampleRefId,
          sampleName: entry.sampleName ?? pad.sampleName,
          sampleMeta: entry.sampleMeta ?? pad.sampleMeta,
        };
      }),
    );
  }

  formatSampleDuration(duration: number): string {
    return `${duration.toFixed(2)}s`;
  }

  private sampleQualityFor(sampleRate: number): 'STANDARD' | 'HIGH' | 'STUDIO' {
    if (sampleRate >= 48000) return 'STUDIO';
    if (sampleRate >= 44100) return 'HIGH';
    return 'STANDARD';
  }
}
