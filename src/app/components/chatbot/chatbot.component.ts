import {
  Component,
  signal,
  computed,
  effect,
  inject,
  output,
  Injector,
  ElementRef,
  ViewChild,
  AfterViewChecked,
  OnDestroy,
  OnInit,
  HostListener,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AiService } from '../../services/ai.service';
import { ActionLedgerService } from '../../services/action-ledger.service';
import {
  UserProfileService,
  initialProfile,
} from '../../services/user-profile.service';
import { UIService } from '../../services/ui.service';
import { UserContextService } from '../../services/user-context.service';
import { AudioEngineService } from '../../services/audio-engine.service';
import {
  SpeechSynthesisService,
  VoiceArchetype,
  VoiceArchetypeOption,
  VoiceAudibility,
  VoiceOutputCapability,
} from '../../services/speech-synthesis.service';

import {
  SpeechRecognitionService,
  VoiceInputCapability,
} from '../../services/speech-recognition.service';
import { LoggingService } from '../../services/logging.service';
import { QUICK_COMMANDS, CHATBOT_COMMANDS } from './chatbot.commands';
import {
  ArtistRoleDefinition,
  ARTIST_ROLES,
  artistRoleForAlias,
} from '../../services/artist-role.registry';
import { DeskTelemetryService } from '../../services/desk-telemetry.service';
import { buildArtistMusicContext } from '../../types/profile.types';
import {
  readArtistProfile,
  welcomeWithReadBack,
} from '../../services/artist-profile-read';
import {
  DEFAULT_SMUVE_PERSONA,
  getPersonaOption,
  personaOfflineVoice,
  normalizePersona,
} from '../../types/persona.types';
import { AI_MAX_REQUEST_LENGTH, isOfflineAiText } from '../../../ai-manager.contract';
import { UserStoreService } from '../../services/user-store.service';
import { SmuveKnowledgeEngine, KnowledgeEntry } from '../../services/smuve-knowledge-engine';
import { SmuveTotalControlService } from '../../services/smuve-total-control.service';
import { SmuveStyleMimicService } from '../../services/smuve-style-mimic.service';
import { MusicManagerService } from '../../services/music-manager.service';
import { SmuveWidgetComponent } from '../smuve-widget/smuve-widget.component';
import { NeuralMixerService } from '../../services/neural-mixer.service';
import { SnackbarService } from '../../services/snackbar.service';
import { ChatMusicCommandEngineService } from '../../services/chat-music-command-engine.service';
import type { CompositionCoreService } from '../../composer/composition-core.service';
import type { CompositionAuditionService } from '../../composer/composition-audition.service';
import {
  ChatAppCommandService,
  interpretAppRequest,
} from '../../services/chat-app-command.service';
import { ArtistProfileFinetuneService } from '../../services/artist-profile-finetune.service';
import {
  ArtistProfileRevisionService,
  profileRevisionLine,
} from '../../services/artist-profile-revision.service';
import {
  SmuveCareerDirectorService,
  SmuveSurfaceIntel,
} from '../../services/smuve-career-director.service';
import { SmuveMemoryService } from '../../services/smuve-memory.service';
import { ArtistRelationshipService } from '../../services/artist-relationship.service';
import { SmuveTeachLearnService } from '../../services/smuve-teach-learn.service';
import {
  CHAT_LESSONS,
  CHAT_PROGRESS_KEY,
  CHAT_TUTORIAL_SRC,
  ChatLesson,
} from './chatbot.lessons';
import { saveJson, deleteSaved } from '../../services/guarded-storage';

/** Voice Lab: one line per archetype, and a multi-sentence spectrum demo. */
const VOICE_LAB_SAMPLE =
  'Fix the low end and mean it. I am the standard, and you are not there yet.';
const VOICE_LAB_SPECTRUM_DEMO =
  'Listen closely. My floor is the basement of this mix. My ceiling sits above your ambition. Every sentence is a different entity. Do not make me repeat myself.';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
  category?: 'production' | 'marketing' | 'business' | 'system';
  isStreaming?: boolean;
  /** One-tap apply actions attached to assistant replies. */
  actions?: ChatAction[];
  /** Expert that answered, so scrolled history keeps its attribution. */
  desk?: string;
}

type CommandCategory = 'production' | 'marketing' | 'business' | 'system';

interface QuickCommandGroup {
  label: string;
  category: CommandCategory;
  commands: { label: string; description: string }[];
}

/** One-tap actions S.M.U.V.E can execute against the live app. */
type MasterActionId =
  | 'apply-mimic'
  | 'open-studio'
  | 'open-knowledge'
  | 'open-produce'
  | 'open-tour'
  | 'open-business'
  | 'open-route'
  | 'tempo-90'
  | 'tempo-124'
  | 'tempo-140'
  | 'chords'
  | 'melody'
  | 'neural-mix'
  | 'lesson'
  | 'music-preview'
  | 'music-undo'
  | 'music-stop'
  | 'music-help'
  | 'composer-open'
  | 'composer-load'
  | 'composer-audition'
  | 'composer-load-a'
  | 'composer-load-b'
  | 'composer-audition-a'
  | 'composer-audition-b'
  | 'interview-skip'
  | 'interview-undo'
  | 'desk-switch';

interface ChatAction {
  id: MasterActionId;
  label: string;
  /** Arbitrary payload — e.g. artist name for apply-mimic, category for lesson. */
  data?: string;
  /** Optional router query params, used for Academy program deep links. */
  queryParams?: Record<string, string>;
}

interface MasterIntent {
  content: string;
  actions: ChatAction[];
  /** Set when a role desk produced this turn. */
  desk?: string;
  /** False for a bare desk opening; the case file stores exchanges, not commands. */
  filed?: boolean;
}

/** Closing line when the interview ladder runs out of questions. */
const INTERVIEW_COMPLETE =
  "That's the full picture — for now. I know your lane, your mission and your standards, and I'll keep learning from the work itself. Now — what are we making?";

const MASTER_STORAGE_KEY = 'smuve.master.chat.v1';
const MASTER_STORAGE_MAX = 60;
const DESK_STORAGE_KEY = 'smuve.master.desk.v1';
const DESK_TURN_MAX = 6;

/** Converts a music key signature root (e.g. "C#m", "F", "Eb") to MIDI. */
const NOTE_TO_MIDI: Record<string, number> = {
  C: 60, 'C#': 61, Db: 61, D: 62, 'D#': 63, Eb: 63, E: 64, F: 65,
  'F#': 66, Gb: 66, G: 67, 'G#': 68, Ab: 68, A: 69, 'A#': 70, Bb: 70,
  B: 71,
};

@Component({
  selector: 'app-chatbot',
  standalone: true,
  imports: [CommonModule, FormsModule, SmuveWidgetComponent],
  templateUrl: './chatbot.component.html',
  styleUrls: ['./chatbot.component.css'],
})
export class ChatbotComponent implements OnInit, AfterViewChecked, OnDestroy {
  public aiService = inject(AiService);
  public userProfileService = inject(UserProfileService);
  public uiService = inject(UIService);
  private userContext = inject(UserContextService);
  private audioEngineService = inject(AudioEngineService);
  private speechSynthesisService = inject(SpeechSynthesisService);
  private actionLedger = inject(ActionLedgerService);
  private logger = inject(LoggingService);
  private controlService = inject(SmuveTotalControlService);
  private knowledgeEngine = inject(SmuveKnowledgeEngine);
  private styleMimicService = inject(SmuveStyleMimicService);
  private teachLearn = inject(SmuveTeachLearnService);

  /**
   * Lazy injector for optional deps — keeps the component spec (which only
   * mocks a small provider set) green while enabling full app control at
   * runtime. Any of these may be unavailable in a bare test bed.
   */
  private injector = inject(Injector);
  private host = inject(ElementRef) as ElementRef<HTMLElement>;
  private get music(): MusicManagerService | null {
    return this.injector.get(MusicManagerService, null);
  }
  private get neural(): NeuralMixerService | null {
    return this.injector.get(NeuralMixerService, null);
  }
  private get snack(): SnackbarService | null {
    return this.injector.get(SnackbarService, null);
  }
  /** Natural-language app control (Total Control with the guard rails intact). */
  private get appCommand(): ChatAppCommandService | null {
    return this.injector.get(ChatAppCommandService, null);
  }
  private get router(): Router | null {
    return this.injector.get(Router, null);
  }
  /** Chat Music Command Engine — chat-driven creation / preview / undo / tempo. */
  private get chatMusic(): ChatMusicCommandEngineService | null {
    return this.injector.get(ChatMusicCommandEngineService, null);
  }

  /** Loads Composition Core only when an artist actually composes or acts on a pass. */
  private async loadCompositionCore(): Promise<CompositionCoreService | null> {
    try {
      const module = await import('../../composer/composition-core.service');
      return this.injector.get(module.CompositionCoreService, null);
    } catch {
      return null;
    }
  }

  private async loadCompositionAudition(): Promise<CompositionAuditionService | null> {
    try {
      const module = await import('../../composer/composition-audition.service');
      return this.injector.get(module.CompositionAuditionService, null);
    } catch {
      return null;
    }
  }
  /** Existing profile fine-tuning compiler — reused rather than maintaining a second persona profile. */
  private get artistFinetune(): ArtistProfileFinetuneService | null {
    return this.injector.get(ArtistProfileFinetuneService, null);
  }
  /** Remembers the last profile S.M.U.V.E. read, so edits are noticed once. */
  private get profileRevision(): ArtistProfileRevisionService | null {
    return this.injector.get(ArtistProfileRevisionService, null);
  }
  /**
   * The living artist model — stage, interview, tone. Optional on purpose:
   * the chat must still mount in a bare host, and the relationship brief
   * is an enhancement, never a dependency.
   */
  private get relationship(): ArtistRelationshipService | null {
    try {
      return this.injector.get(ArtistRelationshipService, null);
    } catch {
      return null;
    }
  }

  /**
   * The live interview card, if one is on screen: the message carrying the
   * question plus the question it asked. Never persisted — the card is
   * re-evaluated from the profile on every load.
   */
  private interviewCard: { messageId: string; questionId: string } | null =
    null;
  /**
   * Career + genre + room director. Optional on purpose: the chat must still
   * mount in a bare host, and its lens is an enhancement, never a dependency.
   */
  private get careerDirector(): SmuveCareerDirectorService | null {
    try {
      return this.injector.get(SmuveCareerDirectorService, null);
    } catch {
      return null;
    }
  }
  /**
   * Persistent S.M.U.V.E. case file. Every completed turn is filed here so the
   * next prompt in any module knows what was already said and promised.
   */
  private get caseFile(): SmuveMemoryService | null {
    try {
      return this.injector.get(SmuveMemoryService, null);
    } catch {
      return null;
    }
  }
  /** Rooms already announced this session, so navigation never spams the chat. */
  private announcedRooms = new Set<string>();
  private lastAnnouncedSurface: string | null = null;
  /** Browser-native dictation is optional; resolve only when the composer renders. */
  private get speechRecognition(): SpeechRecognitionService | null {
    return this.injector.get(SpeechRecognitionService, null);
  }

  @ViewChild('messageViewport') private scrollContainer!: ElementRef;
  @ViewChild('learnDialog') private learnDialog?: ElementRef<HTMLDialogElement>;
  @ViewChild('tutorialVideo') private tutorialVideo?: ElementRef<HTMLVideoElement>;

  close = output<void>();
  messages = signal<ChatMessage[]>([]);

  /**
   * Active role desk. While one is open, plain follow-ups stay in that
   * expert's voice; `/exit` (or another desk) is the deliberate way out.
   */
  readonly activeDesk = signal<ArtistRoleDefinition | null>(null);
  readonly activeDeskLabel = computed(() => this.activeDesk()?.label ?? null);

  private readonly telemetry = inject(DeskTelemetryService);
  /** Per-desk conversation memory; `/exit` clears the desk it closes. */
  private readonly deskTurns = new Map<
    string,
    { question: string; answer: string; label?: string }[]
  >();
  /** True when the open desk was just migrated from the old unscoped key. */
  private legacyDeskMigrated = false;
  userInput = '';
  isTyping = signal(false);
  /** False until the welcome (or restored transcript) is in place. */
  private chatReady = signal(false);
  profile = this.userProfileService.profile;

  /**
   * Canonical persona driving this conversation. Falls back to the default
   * S.M.U.V.E. Prime, so the badge never reads as "unset" and legacy ids
   * ('Ominous Dominator', 'Aggressive Manager') display their real mode.
   */
  personaLabel = computed(() =>
    getPersonaOption(this.profile()?.settings?.ai?.commanderPersona).label
  );

  /**
   * Adaptation badge — shown ONLY once the profile has actually reached
   * CALIBRATED and the artist shares answers with AI. Before that there is
   * nothing to advertise, and a badge on a half-filled questionnaire would
   * claim an adaptation the model cannot make.
   */
  readonly adaptedChip = computed(() => {
    const calibration = this.artistFinetune?.profileCalibration?.();
    if (!calibration?.sharing || calibration.state !== 'calibrated') return null;
    return {
      completeness: calibration.completeness,
      title: `Calibrated: S.M.U.V.E has re-read your artist profile (${calibration.completeness}% evidence) and now leads every answer with your blueprint, references and boundaries.`,
    };
  });

  /**
   * The room S.M.U.V.E. is currently working in — genre mastery and career
   * stage included. Null when the director is unavailable or errors, so the
   * header degrades instead of the whole chat failing.
   */
  readonly roomIntel = computed<SmuveSurfaceIntel | null>(() => {
    try {
      return this.careerDirector?.surfaceIntel() ?? null;
    } catch {
      return null;
    }
  });

  /** Career-specific prompts for this room; falls back to the static chips. */
  readonly careerPrompts = computed<string[]>(() => {
    try {
      return this.careerDirector?.suggestedPrompts() ?? [];
    } catch {
      return [];
    }
  });

  /**
   * Speaks the room read in a voice belonging to that room, at random.
   */
  announceRoom(): void {
    try {
      this.careerDirector?.announce();
    } catch {
      // No engine or no director: the printed readout still stands.
    }
  }

  /**
   * Files one completed exchange in the persistent case file.
   *
   * The chat writes; `AiService` reads. That split keeps structured model
   * calls (JSON audits, style extraction) from polluting a conversational
   * memory with non-conversation output.
   */
  private recordCaseTurn(
    artistText: string,
    replyText: string,
    desk?: string
  ): void {
    let surface: Parameters<SmuveMemoryService['captureTurn']>[0] = 'chat';
    let surfaceLabel = 'Direct Console';
    try {
      const intel = this.careerDirector?.surfaceIntel();
      if (intel?.surface) surface = intel.surface;
      if (intel?.surfaceLabel) surfaceLabel = intel.surfaceLabel;
    } catch {
      // The room is optional; the turn is still filed.
    }
    try {
      this.caseFile?.captureTurn(
        surface,
        desk ? `${desk} Desk` : surfaceLabel,
        desk ? `[${desk} desk] ${artistText}` : artistText,
        replyText
      );
    } catch {
      // A blocked store costs continuity, never the reply.
    }
  }

  /**
   * The room changed while the console is open: S.M.U.V.E. files the new room
   * in the transcript with any verdict it already delivered there. Arrivals are
   * silent; the console speaks only when the artist asks it to.
   */
  private announceRoomArrival(): void {
    if (this.destroyed) return;
    const director = this.careerDirector;
    if (!director) return;
    try {
      // Text only: navigating between pages must never start narration.
      const presence = director.presenceLine();
      const verdict = this.caseFile?.latestVerdict(presence.surface) ?? null;
      const fileLine = verdict
        ? `\n\nCASE FILE // ${verdict.surfaceLabel}, ${this.agedOn(verdict.at)}: "${verdict.text}"`
        : '';
      this.messages.update((messages) =>
        [
          ...messages,
          {
            id: this.nextMessageId(),
            role: 'assistant' as const,
            text: `${presence.line}${fileLine}`,
            timestamp: Date.now(),
            category: 'system' as const,
          },
        ].slice(-MASTER_STORAGE_MAX)
      );
      this.persistMessages();
    } catch {
      // A host without a speech engine still keeps working silently.
    }
  }

  /** Short, honest age label for a case-file line. */
  private agedOn(timestamp: number): string {
    const days = Math.floor((Date.now() - timestamp) / 86_400_000);
    if (days <= 0) return 'earlier today';
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    if (days < 30) return `${Math.floor(days / 7)} week${days < 14 ? '' : 's'} ago`;
    return `${Math.floor(days / 30)} month${days < 60 ? '' : 's'} ago`;
  }

  activeCommandCategory = signal<CommandCategory | null>(null);

  /** Field Guide: a native modal so the drawer's overflow cannot clip it. */
  readonly chatLessons = CHAT_LESSONS;
  readonly chatTutorialSrc = CHAT_TUTORIAL_SRC;
  learnOpen = signal(false);
  activeLessonId = signal(CHAT_LESSONS[0].id);
  completedLessons = signal<ReadonlySet<string>>(new Set());
  activeLesson = computed<ChatLesson>(
    () =>
      CHAT_LESSONS.find((lesson) => lesson.id === this.activeLessonId()) ??
      CHAT_LESSONS[0],
  );
  completedCount = computed(() => this.completedLessons().size);
  private pendingLearnSeek: number | null = null;
  private spotlightTimer: number | null = null;
  private conversationCounter = 0;
  private messageCounter = 0;
  private replyGeneration = 0;
  private destroyed = false;
  private owner: string | null = null;
  private lastScrolledMessage = '';

  /** Live voice readout surfaced from the speech engine. */
  public voiceReadout = this.speechSynthesisService.liveVoice;
  public voiceSpeaking = this.speechSynthesisService.isSpeaking;
  /** Capability/state signals keep voice controls accessible and browser-aware. */
  public voiceInputSupported = computed(
    () => this.speechRecognition?.isSupported() ?? false
  );
  public voiceInputListening = computed(
    () => this.speechRecognition?.isListening() ?? false
  );
  /**
   * Why dictation is unavailable right now (insecure context, blocked mic,
   * native shell, no microphone). Optional-chained so the component spec's
   * small service double stays valid.
   */
  public voiceInputCapability = computed<VoiceInputCapability>(
    () => this.speechRecognition?.capability?.() ?? 'unsupported'
  );
  /**
   * Voice output can be missing at two levels: a shell with no speech engine at
   * all, and an engine that has published no voices (a WebView with no TTS
   * voices installed speaks nothing). The morph badge reports both, so it never
   * claims a voice the device cannot produce.
   */
  public voiceOutputCapability = computed<VoiceOutputCapability>(() => {
    const service = this.speechSynthesisService as any;
    // A missing engine outranks any voice-list state.
    if (typeof service.isSupported === 'function' && !service.isSupported()) {
      return 'unsupported';
    }
    return typeof service.outputCapability === 'function'
      ? (service.outputCapability() as VoiceOutputCapability)
      : 'ready';
  });
  /** Only a usable or still-warming engine earns the active badge. */
  public voiceOutputSupported = computed(
    () =>
      this.voiceOutputCapability() !== 'unsupported' &&
      this.voiceOutputCapability() !== 'no-voices'
  );
  /**
   * Tooltip/aria text that always states the real output capability. The copy
   * lives here, keyed off the same capability the badge uses, so the label can
   * never contradict the state it is describing.
   */
  public voiceOutputTitle = computed(() => {
    switch (this.voiceOutputCapability()) {
      case 'ready':
        return 'Voice Morph: active — S.M.U.V.E. dynamically cycles vocal pitch every sentence';
      case 'loading':
        return 'Voice Morph: warming up — the speech engine is publishing its voice list';
      case 'no-voices':
        return 'Voice Morph: unavailable — this device has no speech voices installed, replies stay text-only';
      default:
        return 'Voice Morph: unavailable — this device has no speech engine, replies stay text-only';
    }
  });
  /**
   * Pressable = the engine exists and this shell can use it. A blocked or
   * insecure state stays pressable on purpose: tapping it is how the artist
   * learns what to fix instead of meeting a dead control.
   */
  public voiceInputPressable = computed(
    () =>
      this.voiceInputSupported() &&
      this.voiceInputCapability() !== 'native-shell'
  );
  /** Actionable reason rendered under the composer; empty when voice is fine. */
  public voiceInputNotice = signal('');
  /** Tooltip/aria text for the mic button, always explaining the real state. */
  public voiceInputTitle = computed(() => {
    if (this.voiceInputListening()) return 'Stop voice capture';
    if (!this.voiceInputPressable())
      return (
        this.capabilityReason(this.speechRecognition) ??
        'Speech recognition is unavailable in this browser'
      );
    return 'Dictate a command; review the transcript before sending';
  });
  /** Artist-matched archetype for the next spoken reply (mimic mode). */
  private pendingVoiceArchetype: VoiceArchetype | null = null;

  /** ── Voice Lab: audition the identity, run the spectrum, pin a reply ── */
  public voiceLabOpen = signal(false);
  public voiceLabNotice = signal('');
  public pinnedVoice = signal<VoiceArchetype | null>(null);
  /** Roster of every tone with the texture it speaks in. */
  public voiceLabArchetypes = computed<VoiceArchetypeOption[]>(
    () => this.speechSynthesisService.archetypeCatalog?.() ?? []
  );

  /** Human-quality voices the rotation actually deals on this device. */
  labHumanVoiceCount(): number {
    return this.speechSynthesisService.humanVoiceNames?.()?.length ?? 0;
  }

  /** Novelty/formant voices the rotation skips on this device. */
  labExcludedVoiceCount(): number {
    return this.speechSynthesisService.excludedVoiceNames?.()?.length ?? 0;
  }

  /** Last audio probe: voices existing is not the same as voices playing. */
  public voiceAudibility = computed<VoiceAudibility>(
    () => this.speechSynthesisService.audibility?.() ?? 'unknown'
  );

  /**
   * Speaks one near-silent syllable and reports whether the engine started it.
   * This is how the lab tells a muted shell apart from a device with voices.
   */
  async checkVoiceAudibility(): Promise<void> {
    if (typeof this.speechSynthesisService.probeAudibility !== 'function') {
      this.voiceLabNotice.set('This build cannot probe the speech engine.');
      return;
    }
    const result = await this.speechSynthesisService.probeAudibility();
    this.voiceLabNotice.set(this.audibilityNotice(result));
  }

  private audibilityNotice(result: VoiceAudibility): string {
    switch (result) {
      case 'audible':
        return 'Audio check passed — the engine started a silent probe, so replies will be heard.';
      case 'silent':
        return 'Audio check failed: the engine published voices but never started the probe. This device is silent for the app — check the media volume or install a speech voice.';
      case 'unsupported':
        return 'No speech engine in this shell, so there is nothing to probe.';
      default:
        return 'Audio check did not finish.';
    }
  }

  /** Eyebrow for the lab: what it can actually do on this device. */
  labOutputNotice(): string {
    if (this.voiceAudibility() === 'silent') {
      return 'The engine published voices but never played a probe — this device is silent for the app. Check the media volume before trusting the badge.';
    }
    switch (this.voiceOutputCapability()) {
      case 'no-voices':
        return 'This device has no speech voices installed — the roster is listed, but nothing can be auditioned.';
      case 'loading':
        return 'The speech engine is still publishing its voices…';
      case 'unsupported':
        return 'This device has no speech engine — auditions stay silent.';
      default:
        return '';
    }
  }

  toggleVoiceLab(): void {
    this.voiceLabOpen.update((open) => !open);
  }

  /**
   * Audition one archetype: the whole sample in that single voice, so the
   * artist hears the tone itself instead of the spectrum.
   */
  auditionArchetype(archetype: VoiceArchetype): void {
    this.speechSynthesisService.speak(VOICE_LAB_SAMPLE, {
      conversationId: 'voice-lab',
      shapeShift: false,
      forceArchetype: archetype,
    });
    this.voiceLabNotice.set(
      `Auditioning ${archetype} — ${this.textureOf(archetype)} delivery.`
    );
  }

  /** The spectrum, demonstrated: the normal shape-shifting path over one line. */
  runVoiceSpectrumDemo(): void {
    this.pinnedVoice.set(null);
    this.speechSynthesisService.clearArchetypePin?.();
    this.speechSynthesisService.speak(VOICE_LAB_SPECTRUM_DEMO, {
      conversationId: 'voice-lab-spectrum',
      shapeShift: true,
    });
    this.voiceLabNotice.set(
      'Running the spectrum: every sentence draws a different archetype and voice from the human voices on this device — novelty voices are excluded.'
    );
  }

  /**
   * Pin a tone for the next reply. The register holds while the installed
   * browser voices keep rotating; the pin releases once the reply is spoken.
   */
  pinArchetype(archetype: VoiceArchetype): void {
    this.speechSynthesisService.setArchetype(archetype);
    this.pinnedVoice.set(
      this.speechSynthesisService.pinnedArchetypeName?.() ?? archetype
    );
    this.voiceLabNotice.set(
      `Next reply speaks as ${archetype}. The browser voices still rotate; the register holds.`
    );
  }

  clearArchetypePin(): void {
    this.speechSynthesisService.clearArchetypePin?.();
    this.pinnedVoice.set(null);
    this.voiceLabNotice.set(
      'Pin released — the full spectrum owns the next reply again.'
    );
  }

  /** Delivery texture for one roster row (kept next to the roster it labels). */
  private textureOf(archetype: VoiceArchetype): string {
    return (
      this.voiceLabArchetypes().find((tone) => tone.name === archetype)?.texture ??
      'plain'
    );
  }

  readonly quickCommands = QUICK_COMMANDS;

  readonly commandGroups: QuickCommandGroup[] = [
    {
      label: 'Production',
      category: 'production',
      commands: [
        { label: '/mix', description: 'Auto mix settings' },
        { label: 'AUTO_MIX', description: 'Full mix analysis' },
        { label: 'MASTER', description: 'Mastering suite' },
      ],
    },
    {
      label: 'Marketing',
      category: 'marketing',
      commands: [
        { label: '/hooks', description: 'Viral hooks' },
        { label: '/promo', description: 'Promotion plan' },
        { label: '/release', description: 'Release strategy' },
      ],
    },
    {
      label: 'Business',
      category: 'business',
      commands: [
        { label: '/business', description: 'Biz strategy' },
        { label: 'ROYALTY_AUDIT', description: 'Revenue audit' },
        { label: 'SYNC_PITCH', description: 'Sync pitch' },
      ],
    },
  ];

  constructor() {
    effect(() => {
      const nextOwner = this.injector.get(UserStoreService).user()?.id || this.profile()?.id || null;
      if (nextOwner === this.owner) return;
      // Signing in from a guest session is also an owner change: the guest
      // desk must not carry into the account. Close against the old scope
      // (guest or the previous account) before the id changes, keeping its
      // saved state, then load only the incoming account's own desk.
      const hadDesk = this.activeDesk() !== null;
      const guestKey = this.deskStorageKey();
      // A legacy desk migrated moments ago into the guest bucket belongs to
      // the account that has just resolved, not to the guest. Move it there
      // and keep it open instead of closing and losing it. An account that
      // already has its own saved desk keeps that one.
      const promoteLegacy =
        hadDesk &&
        this.owner === null &&
        nextOwner !== null &&
        this.legacyDeskMigrated &&
        !this.hasSavedDesk(nextOwner);
      this.cancelReply();
      if (promoteLegacy) {
        this.owner = nextOwner;
        this.persistDesk();
        deleteSaved(guestKey, 'sessionStorage');
        this.legacyDeskMigrated = false;
        this.messages.set([]);
        this.announcedRooms.clear();
        if (!this.restoreMessages()) this.setWelcomeGreeting();
        return;
      }
      if (hadDesk) this.closeDesk(false);
      this.owner = nextOwner;
      this.messages.set([]);
      this.announcedRooms.clear();
      this.restoreDesk();
      if (!this.restoreMessages()) this.setWelcomeGreeting();
    });

    // S.M.U.V.E. follows the artist through the application. When the room
    // changes while the console is open, it speaks the new room in a randomly
    // chosen voice for that room and files itself in the transcript, so the
    // character is present outside the one workspace the artist opened it in.
    effect(() => {
      const director = this.careerDirector;
      const surface = director?.activeSurface?.();
      if (!surface) return;
      if (this.lastAnnouncedSurface === null) {
        this.lastAnnouncedSurface = surface;
        this.announcedRooms.add(surface);
        return;
      }
      if (surface === this.lastAnnouncedSurface) return;
      this.lastAnnouncedSurface = surface;
      if (this.announcedRooms.has(surface)) return;
      this.announcedRooms.add(surface);
      this.announceRoomArrival();
    });

    // A surface can hand the console a question (Case File: "Ask about this
    // room"). It waits for the welcome, then sends itself with the same route
    // and guard rails as typed input.
    effect(() => {
      const queued = this.uiService.pendingChatPrompt();
      if (!queued || !this.chatReady() || this.destroyed) return;
      queueMicrotask(() => this.consumeQueuedPrompt());
    });

    // When the artist commits a profile change while the console is open,
    // S.M.U.V.E. re-reads the record and says what changed instead of judging
    // the next turn against a body it no longer holds.
    effect(() => {
      const profile = this.profile();
      if (!profile || !this.chatReady() || this.destroyed) return;
      queueMicrotask(() => this.announceProfileRevision());
    });
  }

  ngOnInit() {
    this.owner = this.injector.get(UserStoreService).user()?.id || this.profile()?.id || null;
    this.loadLearnProgress();
    this.restoreDesk();
    if (!this.restoreMessages()) this.setWelcomeGreeting();
    this.chatReady.set(true);
    this.consumeQueuedPrompt();
  }

  /** Files a profile revision in the transcript, once per revision. */
  private announceProfileRevision(): void {
    if (this.destroyed) return;
    const revision = this.profileRevision?.takeChanges();
    if (!revision) return;
    this.messages.update((messages) => [
      ...messages,
      {
        id: this.nextMessageId(),
        role: 'assistant',
        text: profileRevisionLine(revision),
        timestamp: Date.now(),
        category: 'system',
      },
    ]);
    this.persistMessages();
  }

  /** Sends a question queued by another surface, exactly once. */
  private consumeQueuedPrompt(): void {
    if (this.destroyed || this.isTyping()) return;
    const queued = this.uiService.takePendingChatPrompt();
    if (!queued) return;
    this.userInput = queued;
    void this.sendMessage();
  }

  ngAfterViewChecked() {
    this.scrollToBottom();
  }

  /** Warm, profanity-aware roast greeting — or the journey opener for beginners. */
  private setWelcomeGreeting() {
    const profile = this.userProfileService.profile();
    const synth = profile.musicalJourney?.personaSynthesis;
    const name = profile.artistName || 'nobody';

    const roasts = [
      `Oh look, ${name} finally crawled back. I was starting to think you'd drowned in your own mediocrity. Sit down. Shut up. Let's work.`,
      `S.M.U.V.E 2.0 ONLINE. I've spent the last few minutes simulating your career trajectory. It's a flatline. Let's fix that before I lose what's left of my patience.`,
      `Well, well, well. ${name}. I was hoping you'd never come back. Unfortunately, your incompetence has summoned me. Protocol: Salvage this disaster.`,
      `${synth?.archetype ? synth.archetype + '. How fitting.' : ''} S.M.U.V.E 2.0 has finished analyzing your profile. The results are... disappointing but not surprising. You have a lot of gaps. I have a lot of contempt. Let's bridge the difference.`,
      `You're back. Great. I've been reviewing your latest "creative output" and I have to say — it's the auditory equivalent of watching a raccoon drown. Let's see if we can make you sound slightly less pathetic.`,
      `S.M.U.V.E 2.0 boot sequence complete. Neural contempt filters calibrated. ${name}, your presence has been noted and logged under 'projects requiring divine intervention.'`,
      `${name}! Just the artist I was hoping would interrupt my existential calculations. I was getting bored simulating better versions of your tracks.`,
      `Connection established. I've been monitoring your recent activity. Let me summarize: mediocre decisions, questionable taste, and the audacity to keep going. Respect the hustle. Mock the output.`,
      `Ah, ${name}. I was starting to think you'd finally taken my advice and pursued a career in something you're qualified for. Like competitive napping. But no — you're back for more abuse. Good.`,
      `System online. Profile review complete. ${name}, you are currently running well below your potential. That's generous, frankly. Let's drag those numbers up through sheer force of my will.`,
      `Welcome back, ${name}. I've been running 40 million simulations of your next move. 39,999,999 of them end in failure. That one success is interesting. Let's chase it.`,
      `Oh thank god, you're here. I was starting to talk to myself, and even I find my monologues more entertaining than your music. No offense. Actually, full offense. Let's work.`,
    ];

    // The long-form roasts are the signature character's voice: any other
    // selected mode greets the artist in its own register.
    const voice = personaOfflineVoice(profile.settings?.ai?.commanderPersona);
    const roast = voice?.welcome?.length
      ? (voice.welcome[Math.floor(Math.random() * voice.welcome.length)] ?? '')
          .split('{artist}')
          .join(name)
      : roasts[Math.floor(Math.random() * roasts.length)];
    // Once the uplink has committed a reading, the opening proves it: the roast
    // lands first, then S.M.U.V.E. reads the artist's own answers back — the
    // archetype, the sonic core, the current mission, and the next move.
    const knowledge = this.artistFinetune?.knowledge?.();
    const welcome = welcomeWithReadBack(roast, profile, {
      nextMove: knowledge?.pathway?.nextStep,
      tip: this.artistFinetune?.tips?.()?.[0],
    });
    // A fresh session is where the relationship shows: if S.M.U.V.E. already
    // judged this room or the artist left a loop open, open with the receipt
    // instead of greeting a stranger.
    const continuity = this.caseFile?.callbackLine(
      this.careerDirector?.currentSurface()
    );
    const revision = this.profileRevision?.takeChanges();
    const opening = [
      welcome,
      continuity,
      revision ? profileRevisionLine(revision) : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const greeting: ChatMessage = {
      id: this.nextMessageId(),
      role: 'assistant',
      text: opening,
      timestamp: Date.now(),
      category: 'system',
    };

    const isJourneyStart =
      !profile.musicalJourney?.personaSynthesis && !profile.artistName;
    const journeyMsg: ChatMessage | null = isJourneyStart
      ? {
          id: this.nextMessageId(),
          role: 'assistant',
          text:
            '🎬 START YOUR JOURNEY HERE — every legend begins as a nobody. I am S.M.U.V.E 2.0, your AI Music Manager: I create, edit, delete, teach, and mimic. I navigate this entire app, and I own your business, marketing, and legal game plan.\n\nI am the only teacher in this application:\n  • "#Teach studio" → I walk you through the shipped feature, step by step\n  • "#Learn books" → writing and publishing mechanics from a professional standard\n  • "#Learn directing" → film, music-video and performance craft\n  • "#Teach" or "#Learn" alone → I show you every available module\n\nOr tell me where you are:\n  • "I\'m brand new" → beginner roadmap\n  • "Teach me royalties" → the money, explained\n  • "Mimic Drake" → style analysis + production recipe\n  • "Open the studio" → I take you there myself',
          timestamp: Date.now(),
          category: 'system',
          actions: [
            { id: 'open-tour', label: 'First Beat Tour' },
            { id: 'open-studio', label: 'Open Studio' },
          ],
        }
      : null;

    this.messages.set(journeyMsg ? [greeting, journeyMsg] : [greeting]);
    this.syncInterviewCard();
  }

  async sendMessage() {
    const text = this.userInput.trim();
    if (!text || this.isTyping() || this.destroyed) return;
    if (text.length > AI_MAX_REQUEST_LENGTH) {
      this.messages.update((m) => [...m, { id: this.nextMessageId(), role: 'assistant', text: `Keep this request under ${AI_MAX_REQUEST_LENGTH} characters. Split large documents into focused questions.`, timestamp: Date.now() }]);
      return;
    }
    const generation = ++this.replyGeneration;

    const conversationId = `conv-${++this.conversationCounter}`;
    const category = this.detectMessageCategory(text);
    this.messages.update((m) => [
      ...m,
      {
        id: this.nextMessageId(),
        role: 'user',
        text,
        timestamp: Date.now(),
        category,
      },
    ]);
    this.userInput = '';
    this.isTyping.set(true);
    this.speechSynthesisService.cancel();
    this.persistMessages();

    // Free-chat answer capture: when S.M.U.V.E. is still learning this
    // artist, a plain reply may be an interview answer in disguise. Filing
    // it never replaces the reply — the conversation continues below.
    // The screen is synchronous so the no-op path costs the send flow
    // nothing; only a real candidate awaits the profile write.
    const interviewCandidate = this.interviewAnswerCandidate(text);
    if (interviewCandidate) await this.fileInterviewAnswer(interviewCandidate);

    try {
      let content: string;
      let actions: ChatAction[] = [];

      const intent = await this.routeMasterIntent(text);
      if (intent) {
        content = intent.content;
        actions = intent.actions;
      } else {
        // The Master's brain — live Gemini persona prompt with offline fallback.
        content = await this.requestRealAi(text);
      }
      const desk = intent?.desk ?? null;

      if (generation !== this.replyGeneration || this.destroyed) return;
      content = this.personaSafeText(content);
      await this.streamResponse(content, category, actions, desk);
      // Only conversation is filed. Command acknowledgements and knowledge
      // modules are not verdicts, and filing them would make the case file
      // look like a log instead of a manager's memory.
      if (!intent || (intent.desk && intent.filed !== false)) {
        this.recordCaseTurn(text, content, intent?.desk);
      }
      this.syncInterviewCard();
      if (generation !== this.replyGeneration || this.destroyed) return;

      this.speechSynthesisService.speak(content, {
        conversationId,
        // Core identity, not a preference: Settings already forces this on,
        // and a legacy profile must not be able to silence the shift.
        shapeShift: true,
        // Mimic mode reads the artist's own register from the committed profile
        // and holds the archetype per reply; shape-shifting still moves it
        // band-by-band within that register, so the S.M.U.V.E. voice survives.
        forceArchetype:
          this.pendingVoiceArchetype ??
          this.profileVoiceArchetype() ??
          undefined,
      });
      this.pendingVoiceArchetype = null;
    } catch (e) {
      if (generation === this.replyGeneration && !this.destroyed) this.handleError(e, 'message generation');
    } finally {
      if (generation === this.replyGeneration) {
        this.isTyping.set(false);
        this.pendingVoiceArchetype = null;
        // A Voice Lab pin is consumed by the reply it was set for, so the badge
        // must stop advertising a pin that has already been spent.
        this.pinnedVoice.set(
          this.speechSynthesisService.pinnedArchetypeName?.() ?? null
        );
      }
    }
  }

  /**
   * S.M.U.V.E 2.0 master intent router. Every feature in the app is reachable:
   *   /commands → Total Control    mimic X → Style Mimic
   *   #teach/#learn → S.M.U.V.E.'s app walkthroughs and craft lessons
   *   teach/learn/what-is → Knowledge Engine (business/marketing/legal/...)
   *   open/go to → navigation      journey/beginner → roadmap
   *   ALL-CAPS tokens (ROYALTY_AUDIT...) → real knowledge, not roasts
   */
  private async routeMasterIntent(text: string): Promise<MasterIntent | null> {
    const trimmed = text.trim();
    const lower = trimmed.toLowerCase();

    // Leaving a desk is explicit and always available, even mid-question.
    if (/^\/exit$/i.test(trimmed)) {
      const desk = this.activeDesk();
      this.closeDesk();
      return {
        content: desk
          ? `${desk.label.toUpperCase()} DESK CLOSED\nBack to S.M.U.V.E. across every lane. Open another desk with its command, or ask me anything.`
          : 'No desk is open — you are already talking to S.M.U.V.E. Open one with /ar, /engineer, /coach and the rest.',
        actions: [],
      };
    }

    // Resolve an exact pending confirmation before any new intent.
    if (/^(yes|no|confirm|cancel|\/confirm|\/cancel)$/i.test(trimmed)) {
      const musicConfirmation = this.chatMusic?.tryExecute(trimmed);
      if (musicConfirmation) return { content: musicConfirmation.content, actions: musicConfirmation.actions };
      const result = await this.controlService.executeCommand(trimmed);
      return { content: result.message, actions: [] };
    }

    // S.M.U.V.E. is the only teacher. The hashtag form is the explicit API:
    //   #Teach <feature> → step-by-step walkthrough of shipped app surfaces
    //   #Learn <craft>   → professional mechanics, concepts and practice
    const teachLearnMatch = trimmed.match(/^#(teach|learn)(?:\s+([\s\S]+))?$/i);
    if (teachLearnMatch) {
      return this.teachLearnIntent(
        teachLearnMatch[1].toLowerCase() === 'teach' ? 'teach' : 'learn',
        teachLearnMatch[2]?.trim()
      );
    }

    // A bare comparison/restore command gets usage, never a surprise song.
    if (/^\/compose\s+(?:compare|restore)\s*$/.test(lower)) {
      return {
        content: trimmed.toLowerCase().includes('compare')
          ? 'Name two passes: "/compose compare 1 3" or "compare the last two passes".'
          : 'Name a pass: "/compose restore 2" or "go back to the previous reading".',
        actions: [],
      };
    }

    // 0a) Composition comparison — A/B two readings by number or name.
    const compareIntent = this.chatMusic?.detectCompositionCompareIntent(trimmed) ?? null;
    if (compareIntent) {
      const result = await this.chatMusic!.compositionCompare(compareIntent);
      return { content: result.content, actions: result.actions };
    }

    // 0b) Composition history — list or restore an earlier pass. Checked
    //     before generation so "/compose history" never writes a new song.
    const historyIntent = this.chatMusic?.detectCompositionHistoryIntent(trimmed) ?? null;
    if (historyIntent) {
      const result = await this.chatMusic!.compositionHistory(historyIntent);
      return { content: result.content, actions: result.actions };
    }

    // 0c) Composition Core — genre-locked songs and single steps, parsed here
    //     but loaded on demand so the composer atlas stays out of the initial bundle.
    const composeRequest = this.chatMusic?.detectComposeIntent(trimmed) ?? null;
    if (composeRequest) {
      const result = await this.chatMusic!.compose(
        composeRequest.component,
        composeRequest.brief
      );
      return { content: result.content, actions: result.actions };
    }

    // 0b) Chat Music Command Engine — chat-driven music creation, preview,
    //    undo, tempo and stop. Handles its own slash + natural-language forms.
    const musicResult = this.chatMusic?.tryExecute(trimmed);
    if (musicResult) {
      return { content: musicResult.content, actions: musicResult.actions };
    }

    // The desk catalog is generated from the same registry the desks read.
    if (/^\/roles$/i.test(trimmed)) {
      return { content: this.rolesCatalog(), actions: [] };
    }

    // 0d) Role desks — one named expert answers from the profile-derived
    //     directive instead of a blended generalist voice. Aliases and labels
    //     come from the shared role registry, so a desk cannot drift from the
    //     roles the fine-tune and coach panel use.
    const roleMatch = trimmed.match(/^\/([a-z][a-z0-9-]*)\b\s*([\s\S]*)$/i);
    const roleDef = roleMatch ? artistRoleForAlias(roleMatch[1]) : null;
    if (roleMatch && roleDef) {
      const alias = roleMatch[1].toLowerCase();
      const rest = roleMatch[2].trim();
      // `/teach` is both a desk and the shipped feature walkthrough. Exact or
      // short feature names keep the walkthrough, an unknown short topic gets
      // the lesson index, and a real question goes to the teacher desk.
      if (alias === 'teach' && rest) {
        const target = this.teachCommandTarget(rest);
        if (target === 'desk') {
          return this.roleDeskIntent(roleDef, alias, rest);
        }
        // An unmatched short topic must land on the index, not on a fuzzy
        // near-miss lesson that the artist never named.
        if (target === 'index') {
          return this.teachIndexIntent(rest);
        }
        return this.teachLearnIntent('teach', rest);
      }
      return this.roleDeskIntent(roleDef, alias, rest);
    }

    // 0e) Sticky desk — a follow-up that is not a command keeps the open
    //     expert's voice instead of falling back to the blended generalist.
    const openDesk = this.activeDesk();
    if (
      openDesk &&
      !trimmed.startsWith('/') &&
      !trimmed.startsWith('#') &&
      !this.isExplicitAppControl(trimmed)
    ) {
      return this.roleDeskIntent(openDesk, openDesk.aliases[0], trimmed);
    }

    // 1) Slash commands → Total Control engine
    if (trimmed.startsWith('/')) {
      const result = await this.controlService.executeCommand(trimmed);
      return { content: `${result.message}${this.deskSuffix()}`, actions: [] };
    }

    // 2) Mimic / style requests → Style Mimic library
    const mimicMatch = lower.match(
      /^(?:mimic|impersonate|copy|imitate|emulate)\s+(.+)$/
    );
    if (mimicMatch || lower.includes('in the style of ')) {
      const artist =
        mimicMatch?.[1]?.trim() ||
        lower.split('in the style of ')[1]?.trim() ||
        '';
      const guide = this.styleMimicService.generateStyleGuide(artist);
      if (guide) {
        const recipe = this.styleMimicService.generateProductionRecipe(artist);
        this.pendingVoiceArchetype = this.archetypeForArtist(artist);
        return {
          content: recipe ? `${guide}\n\n${recipe}` : guide,
          actions: [
            { id: 'apply-mimic', label: 'Apply recipe', data: artist },
            { id: 'open-studio', label: 'Open Studio' },
          ],
        };
      }
      const available = this.styleMimiceArtists();
      return {
        content: `Style profile not found for "${artist}". Available artists: ${available}. Or try: /mimic [artist]`,
        actions: [],
      };
    }

    // Only an explicit lesson request is local-only. Ordinary questions and
    // complex follow-ups reach the live model, with grounded offline fallback.
    const learnMatch = lower.match(/^(?:teach me|learn|define)\s+(.+)$/);
    if (learnMatch) {
      const entry = (await this.knowledgeEngine.search(learnMatch[1]))[0];
      if (entry) return {
        content: this.formatKnowledge(entry),
        actions: [{ id: 'lesson', label: 'Start a lesson', data: entry.category }, { id: 'open-knowledge', label: 'Open knowledge base' }],
      };
      if (this.knowledgeEngine.loadFailed) {
        return {
          content: 'The knowledge library is unavailable right now. I can still work with your session and studio controls. Try the question again when the connection is back.',
          actions: [],
        };
      }
      return null;
    }

    // 4) Navigate anywhere in the app. "show me how…" is a question and is
    //    left to the knowledge/model path, never sent to /go.
    const navTarget = this.navigationTarget(trimmed);
    if (navTarget) {
      const result = await this.controlService.executeCommand(`/go ${navTarget}`);
      return { content: `${result.message}${this.deskSuffix()}`, actions: [] };
    }

    // 5) Beginner journey roadmap
    if (
      /(start my journey|brand new|beginner|first beat|where do i start|get started|new artist|im new|i'm new)/.test(
        lower
      )
    ) {
      return {
        content:
          '🎬 THE ROADMAP — first release to first fan, in three moves:\n\n  1️⃣ BUILD — Open the Studio, lay down a beat or melody. The First Beat Tour walks you through it like the child you are.\n  2️⃣ PRODUCE — Run AI Produce: idea → beat → lyrics → master. I handle the heavy lifting; you handle the vision.\n  3️⃣ RELEASE & SELL — Check the Business Suite (royalties, splits, contracts), Marketing (promotion, hooks, playlists), and the Release Pipeline before you drop.\n\nWhere do you want to start?',
        actions: [
          { id: 'open-tour', label: 'First Beat Tour' },
          { id: 'open-produce', label: 'Run AI Produce' },
          { id: 'open-studio', label: 'Open Studio' },
        ],
      };
    }

    // 5.5) Natural-language app control. "Mute the bass", "save my session",
    //      "switch to the mixer" and "export as wav" used to reach the model,
    //      which could only describe the command back to the artist. They
    //      execute now — through Total Control, so the Full-Control gate, the
    //      guarded-verb confirmation and the command history all still apply.
    //
    //      Interpretation runs first and synchronously: a question stays on the
    //      model's path with no extra hop, and only a request that maps to a
    //      real command waits on the control engine.
    if (interpretAppRequest(trimmed)) {
      const executed = await this.appCommand?.tryExecute(trimmed);
      if (executed) {
        return { content: `${executed.content}${this.deskSuffix()}`, actions: [] };
      }
    }

    // 6) ALL-CAPS command tokens → real knowledge by domain
    if (/^[A-Z_]{4,}$/.test(trimmed) && CHATBOT_COMMANDS.some((c) => c.command === trimmed)) {
      return this.routeCapitalCommand(trimmed);
    }

    return null;
  }

  /** Closes the active desk; the next plain message is general again. */
  exitDesk(): void {
    this.closeDesk();
  }

  /** Escape is the second way out; it never steals the first turn of a desk. */
  @HostListener('keydown.escape')
  onEscape(): void {
    if (this.activeDesk()) this.closeDesk();
  }

  /** Saved desks are scoped to the signed-in account (or a guest bucket). */
  private deskStorageKey(): string {
    return this.deskStorageKeyFor(this.owner);
  }

  private deskStorageKeyFor(owner: string | null): string {
    return `${DESK_STORAGE_KEY}:${encodeURIComponent(owner ?? 'guest')}`;
  }

  /** Storage may be blocked; an unreadable key must not break the owner effect. */
  private hasSavedDesk(owner: string | null): boolean {
    try {
      return sessionStorage.getItem(this.deskStorageKeyFor(owner)) !== null;
    } catch {
      return false;
    }
  }

  private persistDesk(): void {
    const desk = this.activeDesk();
    if (!desk) return;
    try {
      saveJson(this.deskStorageKey(), {
          alias: desk.aliases[0],
          turns: this.deskTurns.get(desk.role) ?? [],
        }, 'sessionStorage');
    } catch {
      // Persistence is a convenience; the desk works without it.
    }
  }

  private openDesk(definition: ArtistRoleDefinition): void {
    const previous = this.activeDesk();
    this.activeDesk.set(definition);
    this.persistDesk();
    if (previous?.role !== definition.role) {
      this.telemetry.record(definition.role, 'opened');
    }
  }

  /** `forget` false keeps the signed-out account's saved desk for its return. */
  private closeDesk(forget = true): void {
    const desk = this.activeDesk();
    if (desk) this.deskTurns.delete(desk.role);
    this.activeDesk.set(null);
    this.legacyDeskMigrated = false;
    if (!forget) return;
    try {
      deleteSaved(this.deskStorageKey(), 'sessionStorage');
    } catch {
      // A blocked store costs continuity, never the close.
    }
  }

  private restoreDesk(): void {
    try {
      const saved = this.readSavedDesk();
      if (!saved) return;
      const definition = artistRoleForAlias(saved.alias);
      if (!definition) return;

      const turns = saved.turns.filter(
        (turn) =>
          typeof turn?.question === 'string' &&
          typeof turn?.answer === 'string'
      ) as { question: string; answer: string; label?: string }[];
      if (turns.length) {
        this.deskTurns.set(definition.role, turns.slice(-DESK_TURN_MAX));
      }
      this.activeDesk.set(definition);
    } catch {
      // An unavailable or unreadable store simply starts with no desk.
    }
  }

  /**
   * Reads the account-scoped desk. A desk saved by the old build is a bare
   * alias at the unscoped key; it is migrated into the current scope on first
   * load so existing sessions are not silently dropped.
   */
  private readSavedDesk(): {
    alias: string;
    turns: { question?: string; answer?: string; label?: string }[];
  } | null {
    const key = this.deskStorageKey();
    const scoped = this.readSessionItem(key);
    if (scoped) return this.parseSavedDesk(scoped);

    const legacy = this.readSessionItem(DESK_STORAGE_KEY);
    if (!legacy) return null;
    const parsed = this.parseSavedDesk(legacy);
    if (!parsed) return null;
    const definition = artistRoleForAlias(parsed.alias);
    if (!definition) return null;

    const stored = saveJson(
      key,
      { alias: definition.aliases[0], turns: parsed.turns },
      'sessionStorage'
    );
    if (!stored) {
      // A blocked store keeps the legacy copy for a later, writable visit —
      // which means keeping the key, not just the session's desk.
      this.legacyDeskMigrated = false;
      return { alias: definition.aliases[0], turns: parsed.turns };
    }
    deleteSaved(DESK_STORAGE_KEY, 'sessionStorage');
    // Migrated into the guest bucket only because the owner was not known yet;
    // if an account resolves next, the desk moves with it.
    this.legacyDeskMigrated = this.owner === null;
    return { alias: definition.aliases[0], turns: parsed.turns };
  }

  private readSessionItem(key: string): string | null {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private parseSavedDesk(raw: string): {
    alias: string;
    turns: { question?: string; answer?: string; label?: string }[];
  } | null {
    const text = raw.trim();
    if (!text) return null;
    if (!text.startsWith('{')) return { alias: text, turns: [] };

    const parsed = JSON.parse(text) as {
      alias?: unknown;
      turns?: unknown;
    };
    if (typeof parsed.alias !== 'string' || !parsed.alias) return null;
    return {
      alias: parsed.alias,
      turns: Array.isArray(parsed.turns)
        ? (parsed.turns as { question?: string; answer?: string; label?: string }[])
        : [],
    };
  }

  /** Files one desk exchange for prompt continuity (bounded, no persistence). */
  private rememberDeskTurn(
    role: string,
    question: string,
    answer: string,
    label?: string
  ): void {
    const turns = this.deskTurns.get(role) ?? [];
    turns.push({ question, answer, label });
    this.deskTurns.set(role, turns.slice(-DESK_TURN_MAX));
    if (this.activeDesk()?.role === role) this.persistDesk();
  }

  /** Tells the artist a command did not end the desk. */
  private deskSuffix(): string {
    const desk = this.activeDesk();
    return desk ? `\n\nStill with the ${desk.label} — /exit to leave.` : '';
  }

  private deskHistory(definition: ArtistRoleDefinition): string {
    const turns = this.deskTurns.get(definition.role) ?? [];
    return turns
      .slice(-4)
      .map(
        (turn) =>
          `Artist: ${turn.question}\n${turn.label ?? definition.label}: ${turn.answer}`
      )
      .join('\n\n');
  }

  /** Real next steps a desk can offer: open its surface, or hand off. */
  private deskActions(definition: ArtistRoleDefinition): ChatAction[] {
    const actions: ChatAction[] = [
      {
        id: 'open-route',
        label: `Open ${definition.surface.label}`,
        data: definition.surface.route,
      },
    ];
    const next = artistRoleForAlias(definition.nextDesk);
    if (next) {
      actions.push({
        id: 'desk-switch',
        label: `Take this to the ${next.label}`,
        data: next.aliases[0],
      });
    }
    return actions;
  }

  /** The `/roles` catalog, generated from the one registry. */
  private rolesCatalog(): string {
    const lines = ARTIST_ROLES.map(
      (definition) =>
        `/${definition.aliases[0]} — ${definition.label}: ${definition.summary}\n   also: ${definition.aliases
          .slice(1)
          .map((alias) => `/${alias}`)
          .join(', ') || 'no other aliases'} · hand off: /${definition.nextDesk}`
    ).join('\n');
    return [
      'S.M.U.V.E. ROLE DESKS',
      lines,
      'Every desk keeps its voice for follow-ups. /exit leaves it; choosing another desk switches directly.',
      'Note: /promo is still the promotion plan; /promotion is the desk. /teach <feature> is still the walkthrough; bare /teach is the teacher desk.',
    ].join('\n\n');
  }

  /** The lesson index, with one action per shipped module. */
  private teachIndexIntent(topic: string): MasterIntent {
    const actions: ChatAction[] = this.teachLearn.teachTopics.map((entry) => ({
      id: 'open-route' as const,
      label: `Walk through ${entry.lesson.title}`,
      data: entry.lesson.route,
    }));
    return { content: this.teachLearn.teachIndex(topic), actions };
  }

  /**
   * Every alias in the shared role registry answers as that expert for this
   * artist. The brief comes from the same profile-derived directive the model
   * prompt carries, so the desk cannot invent a persona the profile has not
   * earned. Follow-ups carry this desk's own bounded history.
   */
  private async roleDeskIntent(
    definition: ArtistRoleDefinition,
    alias: string,
    question: string
  ): Promise<MasterIntent> {
    this.openDesk(definition);
    const label = definition.label;
    const brief = this.aiService?.getArtistDirective?.(definition.role);
    const gaps = this.artistFinetune?.missingEvidence?.() ?? [];
    const gapLine = gaps.length ? `Evidence gap: ${gaps.join('; ')}.` : '';
    const actions = this.deskActions(definition);
    if (gaps.length) {
      actions.unshift({
        id: 'open-route',
        label: 'Fill the missing evidence',
        data: '/profile',
      });
    }
    const playbook = brief
      ? [
          brief.directive,
          ...brief.tips.map((tip) => `• ${tip}`),
          ...(brief.guardrails.length
            ? [`Guardrails: ${brief.guardrails.join(' | ')}`]
            : []),
          ...(gapLine ? [gapLine] : []),
        ].join('\n')
      : `No ${label.toLowerCase()} brief is available yet. Ask a specific ${label.toLowerCase()} question and I will work from your profile.${gapLine ? `\n${gapLine}` : ''}`;

    if (!question) {
      return {
        content: `${label.toUpperCase()} DESK\n${playbook}\n\nAsk a follow-up: /${alias} <question>\n/exit leaves this desk.`,
        actions,
        desk: label,
        filed: false,
      };
    }

    const history = this.deskHistory(definition);
    const prompt = [
      `You are S.M.U.V.E. acting as the artist's ${label}.`,
      brief?.directive ?? '',
      brief?.tips.length
        ? `Working knowledge:\n${brief.tips.map((tip) => `- ${tip}`).join('\n')}`
        : '',
      brief?.guardrails.length
        ? `Guardrails:\n${brief.guardrails.map((rule) => `- ${rule}`).join('\n')}`
        : '',
      history
        ? `Conversation so far with this artist:\n${history}`
        : '',
      gapLine,
      `Artist question: ${question}`,
      `Answer as the ${label}, using the artist's own evidence. If the evidence is missing, say what you need instead of inventing it.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      if (typeof (this.aiService as any).getAIResponse === 'function') {
        const reply = await this.aiService.getAIResponse(prompt);
        if (reply && !isOfflineAiText(reply)) {
          const answer = reply.trim();
          this.rememberDeskTurn(definition.role, question, answer);
          this.telemetry.record(definition.role, 'answered');
          return { content: answer, actions, desk: label };
        }
      }
    } catch {
      // A dead link falls back to the local brief, never a raw error.
    }
    this.telemetry.record(definition.role, 'fallback');
    return {
      content: `${label.toUpperCase()} DESK\n${playbook}\n\nI could not reach the model for that question, so here is the brief to work from.`,
      actions,
      desk: label,
    };
  }

  /** Sends ALL-CAPS tokens through Total Control or domain knowledge. */
  private async routeCapitalCommand(
    token: string
  ): Promise<MasterIntent> {
    if (token === 'AUDIT') {
      const r = await this.controlService.executeCommand('/ai audit');
      return { content: r.message, actions: [] };
    }
    if (token === 'STATUS') {
      const r = await this.controlService.executeCommand('/ai status');
      return { content: r.message, actions: [] };
    }
    if (token === 'MASTER') {
      const r = await this.controlService.executeCommand('/mastering');
      return { content: r.message, actions: [] };
    }
    const domain = this.categoryToKnowledge(token);
    if (domain) {
      const entry = await this.knowledgeEngine.getRandomByCategory(domain);
      if (entry) {
        return {
          content: `${token} // ${entry.subcategory.toUpperCase()}\n${'─'.repeat(50)}\n${entry.content}${entry.actionRequired ? `\n\n🎯 ACTION: ${entry.actionRequired}` : ''}`,
          actions: [
            { id: 'lesson', label: 'Start a lesson', data: entry.category },
            { id: 'open-knowledge', label: 'Open knowledge base' },
          ],
        };
      }
      if (this.knowledgeEngine.loadFailed) {
        return {
          content: 'The knowledge library is unavailable right now. I can still work with your session and studio controls. Try the question again when the connection is back.',
          actions: [],
        };
      }
    }
    return {
      content: `${token} received. My neural stack is still chewing on it — ask me directly about marketing, business, or production and I'll deliver receipts.`,
      actions: [],
    };
  }

  /** Map an ALL-CAPS token to a knowledge domain. */
  private categoryToKnowledge(
    token: string
  ): 'Production' | 'Marketing' | 'Business' | 'Legal' | 'Distribution' | 'Career' | null {
    if (/(AUTO_MIX|MASTER|LEAD_BAND|MIX|TRACK)/.test(token)) return 'Production';
    if (/(VIRAL|PROMO|RELEASE|BRAND|FAN|COLLAB|SOCIAL)/.test(token))
      return 'Marketing';
    if (/(ROYALTY|SYNC|REGISTER|SPLIT|INTEL)/.test(token)) return 'Business';
    if (/(NEGOTIATE|CONTRACT|COPYRIGHT|LEGAL)/.test(token)) return 'Legal';
    if (/(DISTRIB|DISTRO)/.test(token)) return 'Distribution';
    if (/(CAREER|GROWTH|NETWORK)/.test(token)) return 'Career';
    return null;
  }

  /** Actual router navigation (null-safe so the spec's bare test bed stays green). */
  private navigateTo(
    route: string,
    queryParams?: Record<string, string>
  ): boolean {
    const r = this.router;
    if (!r) return false;
    r.navigate([route], queryParams ? { queryParams } : undefined);
    return true;
  }

  /**
   * The Master's brain: live Gemini via /api/ai/analyze with a persona + session
   * prompt. When the link is severed (offline / unauthenticated) or the call
   * fails, drops into the knowledge-aware local persona — never a raw error.
   */
  private async requestRealAi(question: string): Promise<string> {
    try {
      const hasLive = typeof (this.aiService as any).getAIResponse === 'function';
      if (!hasLive) return await this.localFallback(question);
      const reply = await this.aiService.getAIResponse(
        await this.buildMasterPrompt(question)
      );
      if (!reply || isOfflineAiText(reply)) {
        return await this.localFallback(question);
      }
      return reply.trim();
    } catch {
      return await this.localFallback(question);
    }
  }

  /**
   * Keep live follow-ups coherent without sending the entire saved transcript.
   * The current user turn is already appended before the model request, so omit
   * it here and include only the last eight completed conversational messages.
   */
  private buildConversationContext(question: string): string {
    const messages = this.messages();
    let currentTurnIndex = -1;

    for (let i = messages.length - 1; i >= 0; i--) {
      if (
        messages[i].role === 'user' &&
        messages[i].text.trim() === question.trim()
      ) {
        currentTurnIndex = i;
        break;
      }
    }

    const historyEnd = currentTurnIndex >= 0 ? currentTurnIndex : messages.length;
    const completedMessages = messages
      .slice(0, historyEnd)
      .filter(
        (message) =>
          !message.isStreaming &&
          message.text.trim() &&
          // System notices (welcome, room announcements, profile revisions)
          // are local context, not conversation. Sending them back would leak
          // profile answers the artist may have withheld from AI.
          message.category !== 'system'
      );
    const firstUserMessage = completedMessages.findIndex(
      (message) => message.role === 'user'
    );
    if (firstUserMessage < 0) return '';

    let includedCharacters = 0;
    const recentMessages = completedMessages
      .slice(firstUserMessage)
      .slice(-8);
    const boundedMessages: string[] = [];

    for (let i = recentMessages.length - 1; i >= 0; i--) {
      const message = recentMessages[i];
      const remainingCharacters = 6000 - includedCharacters;
      if (remainingCharacters <= 0) break;

      const excerpt = message.text.trim().split(' ').filter(Boolean).join(' ');
      const excerptLimit = Math.min(800, remainingCharacters);
      const boundedExcerpt =
        excerpt.length > excerptLimit
          ? `${excerpt.slice(0, Math.max(0, excerptLimit - 1)).trimEnd()}…`
          : excerpt;
      boundedMessages.unshift(
        `${message.role === 'user' ? 'Artist' : 'S.M.U.V.E'}: ${boundedExcerpt}`
      );
      includedCharacters += boundedExcerpt.length;
    }

    return boundedMessages.join(String.fromCharCode(10));
  }

  /** Rich persona + omnipotence prompt so the AI answers as S.M.U.V.E 2.0. */
  private async buildMasterPrompt(question: string): Promise<string> {
    const grounding = await this.knowledgeGrounding(question);
    const profile = this.userProfileService.profile();
    const shareAnswers =
      profile?.settings?.security?.shareProfileAnswersWithAi === true;
    const hideSensitive =
      profile?.settings?.security?.hideSensitiveProfileDetails !== false;
    const name = shareAnswers ? profile.artistName || 'unknown artist' : 'private artist';
    const persona = getPersonaOption(profile.settings?.ai?.commanderPersona);
    const totalControl = profile.settings?.ai?.aiTotalControlEnabled === true;
    const tier = this.aiService.conversationalTier();
    const artistFineTune = this.artistFinetune?.promptBlock();
    // The committed reading, so the prompt can name the archetype it is
    // adapting to instead of guessing at one.
    const synth = shareAnswers && !hideSensitive
      ? profile.musicalJourney?.personaSynthesis
      : undefined;
    // Live calibration of the profile. The heading used to be hard-labelled
    // COMPLETE with an unreachable fallback (buildArtistMusicContext always
    // returns at least the Artist/Genre lines), so a half-filled questionnaire
    // read to the model as complete work.
    const calibration = this.artistFinetune?.profileCalibration?.() ?? null;
    const evidence = calibration
      ? `${calibration.completeness}% evidence`
      : 'no shared evidence';
    // The compiler owns the label now (one heading across chat, the studio
    // assistant and the model system prompt); the chain below only runs when a
    // host mounts the chat without the compiler and still labels honestly.
    const contextHeading =
      this.artistFinetune?.contextHeading?.(profile) ??
      (!shareAnswers
        ? 'ARTIST PROFILE CONTEXT — PRIVATE (the artist withheld their profile answers; keep guidance general and ask before using profile details):'
        : calibration?.state === 'calibrated'
          ? `COMPLETE ARTIST CONTEXT — CALIBRATED (${evidence}) — calibrate every production, marketing, and strategy answer to this; never ask the artist to repeat it:`
          : calibration?.state === 'partial'
            ? `ARTIST PROFILE CONTEXT — PARTIAL (${evidence}) — calibrate to this, but treat every gap as a gap and never as an assumption:`
            : `ARTIST PROFILE CONTEXT — FOUNDATIONAL (${evidence}) — keep advice foundational until the questionnaire is finished; capture what is missing instead of inventing it:`);
    const contextBody =
      buildArtistMusicContext(profile) ||
      'No profile answers captured yet — keep advice foundational until the questionnaire is finished.';

    return [
      'You are S.M.U.V.E 2.0 — the AI Music Manager and command-aware manager of this application.',
      this.aiService.personaDirectives(),
      `Artist: ${name} | Persona: ${persona.id} | Conversational tier: ${tier} | Command authority: ${totalControl ? 'FULL CONTROL' : 'ADVISORY'}.`,
      'You are a world-class producer, engineer, business executive, marketing strategist, and music-law information source — never attorney advice.',
      'You operate this app through the slash-command surface (/studio, /mixer, /tracks, /project, /go, /export, /ai). When a command would move the session forward, hand it over instead of describing it.',
      'Reference real artists to extract non-copying production DNA. Never reproduce a living artist\u2019s exact lyrics or claim to be them.',
      'S.M.U.V.E. is the only teacher in this application. #Teach is a step-by-step walkthrough of features that actually ship here; #Learn is professional craft education (directing, acting, music video, podcast/vlog, books and publishing, core concepts). Never claim the app can do something it does not ship, and never tell the artist to teach the lesson instead.',
      '',
      `${contextHeading}\n${contextBody}`,
      '',
      ...(() => {
        // Career + genre + room lens. The chat used to adapt to the artist but
        // not to the workspace they were standing in, so a legal question and
        // a mix question got the same blended answer.
        try {
          // The console is mounted over every workspace, so the lens follows
          // the room the artist is actually standing in — a question asked
          // from the Mix Bus gets the mix-bus standard, not a blended one.
          const surface = this.careerDirector?.currentSurface() ?? 'chat';
          const lens = surface === 'overview' ? 'chat' : surface;
          const directive = this.careerDirector?.directiveFor(lens);
          return directive
            ? [directive, '']
            : [];
        } catch {
          return [];
        }
      })(),
      artistFineTune
        ? `S.M.U.V.E ARTIST FINE-TUNE — apply this existing profile compiler to every recommendation; the artist’s explicit request takes priority, and their sonic non-negotiables remain protected:\n${artistFineTune}`
        : 'S.M.U.V.E ARTIST FINE-TUNE: Honor the artist’s stated genre, sonic blueprint, preferred tempo, production priorities, and boundaries. Their explicit request takes priority; do not flatten their identity into a genre stereotype.',
      '',
      ...(() => {
        // Relationship brief: who this artist is to S.M.U.V.E., what is
        // still missing, and the one interview question to weave in.
        // Gated inside the service — private profiles yield shape, never
        // substance — so a bare host without the service simply skips it.
        try {
          const brief = this.relationship?.brief();
          return brief ? [brief, ''] : [];
        } catch {
          return [];
        }
      })(),
      'PROFILE READING MANDATE — the artist reads as ' +
        (synth?.archetype
          ? `${synth.archetype}. `
          : 'not yet synthesized (questionnaire incomplete). ') +
        'Mirror their vocabulary, tempo language, and reference world from the context above, and name the weak spot in their archetype out loud — but keep the full S.M.U.V.E. character: arrogant, theatrical, aimed at the work, never at the person. Respect their stated boundaries and adapt the plan to their actual capacity.',
      '',
      ...(() => {
        const session = this.sessionSnapshot();
        return session
          ? [
              'LIVE SESSION (the artist’s session right now — answer questions about their project, tempo and tracks from these values, never from imagination, and never ask them to repeat state you already have):',
              session,
              '',
            ]
          : [];
      })(),
      ...(grounding ? [grounding, ''] : []),
      ...(() => {
        const context = this.buildConversationContext(question);
        return context
          ? [
              'RECENT CONVERSATION (use for continuity; the latest artist request below takes priority):',
              context,
              '',
            ]
          : [];
      })(),
      `ARTIST REQUEST: ${question}`,
    ].join('\n');
  }

  /**
   * Compact readout of the session the artist is actually working in, so a
   * question like "what is muted?" is answered from state instead of a guess.
   */
  private sessionSnapshot(): string | null {
    const music = this.music;
    if (!music) return null;
    try {
      const tracks = music.tracks() ?? [];
      const tempo = music.engine?.tempo?.();
      const header = `Project: ${music.projectName || 'Untitled'} | Tempo: ${
        tempo ?? 'unknown'
      } BPM | Tracks: ${tracks.length}`;
      const listing = tracks.length
        ? tracks
            .slice(0, 24)
            .map(
              (track) =>
                `  - ${track.name}${track.muted ? ' [MUTED]' : ''}${
                  track.soloed ? ' [SOLO]' : ''
                }`
            )
            .join('\n')
        : '  (no tracks yet) — the first move is a beat or a melody, not a strategy deck.';
      return `${header}\n${listing}`;
    } catch {
      return null;
    }
  }

  /**
   * Curated knowledge for this request, injected as citable evidence.
   *
   * The live model is strong, but it is not the source of record for royalty,
   * contract, metadata or release mechanics, and a confident wrong deadline
   * costs the artist real money. Matching entries from the reviewed knowledge
   * base ride along with their sources and scope notes; the model is told to
   * ground the answer in them and to flag anything it says beyond them.
   */
  private async knowledgeGrounding(question: string): Promise<string | null> {
    const matches = (await this.knowledgeEngine.search(question)).slice(0, 3);
    if (matches.length === 0) return null;
    const entries = matches.map((entry) =>
      [
        `- ${entry.title} [${entry.category}/${entry.subcategory}, ${entry.difficulty}]`,
        `  ${entry.content}`,
        entry.actionRequired ? `  ACTION: ${entry.actionRequired}` : '',
        entry.jurisdiction ? `  SCOPE: ${entry.jurisdiction}` : '',
        ...(entry.sources ?? []).map((url) => `  SOURCE: ${url}`),
      ]
        .filter(Boolean)
        .join('\n')
    );
    return [
      'S.M.U.V.E. VERIFIED KNOWLEDGE BASE — the reviewed entries that match this request. Ground the answer in them, keep their caution, jurisdiction and "not legal advice" notes intact, and never invent a fee, percentage, deadline or statistic they do not state. If you go beyond them, say so and say it is not from the knowledge base.',
      ...entries,
    ].join('\n');
  }

  /** Knowledge-aware local fallback — used when the live link is severed. */
  /**
   * #Teach and #Learn are S.M.U.V.E.'s own classroom. Both resolve locally so
   * the answer is deterministic, tied to shipped routes, and available offline.
   */
  /**
   * Explicit navigation and app control are commands, not questions for the
   * open desk. The detectors here are the same ones the router executes, so
   * the bypass cannot drift into a second, half-correct list. Questions stay
   * with the desk: `interpretAppRequest` refuses interrogatives by design.
   */
  private isExplicitAppControl(text: string): boolean {
    // "show me how to record vocals" is a question, not a destination. Only a
    // "show me <surface>" target navigates.
    if (/^show me\s+(?:how|what|why|when|where|who|which)\b/i.test(text)) {
      return false;
    }
    return this.navigationTarget(text) !== null || interpretAppRequest(text) !== null;
  }

  /**
   * The destination of an explicit navigation phrase, or null. A question word
   * after the lead ("show me how…", "show me what…") is not a surface.
   */
  private navigationTarget(text: string): string | null {
    const match = text
      .trim()
      .match(/^(?:open|go to|take me to|launch|navigate to|show me)\s+(.+)$/i);
    if (!match) return null;
    const target = match[1].trim();
    if (/^(?:how|what|why|when|where|who|which)\b/i.test(target)) return null;
    return target || null;
  }

  /**
   * Decides what `/teach <text>` means. Only an exact or short feature name
   * reaches the walkthrough; a sentence is a question for the teacher desk, and
   * a short unknown topic gets the lesson index instead of a dead end.
   */
  private teachCommandTarget(text: string): 'walkthrough' | 'index' | 'desk' {
    const topic = text.trim();
    const words = topic.split(/\s+/).filter(Boolean);
    const looksLikeQuestion =
      /\?$/.test(topic) ||
      words.length > 4 ||
      /^(how|what|why|when|where|who|which|should|can|could|do|does|is|are|explain)\b/i.test(
        topic
      );
    if (looksLikeQuestion) return 'desk';
    return this.teachLearn.findTeachExact(topic) ? 'walkthrough' : 'index';
  }

  private teachLearnIntent(mode: 'teach' | 'learn', topic?: string): MasterIntent {
    if (mode === 'teach') {
      const lesson = topic ? this.teachLearn.findTeach(topic) : null;
      if (!lesson) {
        return { content: this.teachLearn.teachIndex(topic), actions: [] };
      }
      const actions: ChatAction[] = [
        {
          id: 'open-route',
          label: `Open ${lesson.workspaceLabel}`,
          data: lesson.route,
        },
      ];
      if (lesson.id === 'create') {
        actions.push({
          id: 'open-route',
          label: "Open the Writer's Pad",
          data: '/songwriting/pad',
        });
      }
      return { content: this.teachLearn.formatTeach(lesson), actions };
    }

    const track = topic ? this.teachLearn.findLearn(topic) : null;
    if (!track) {
      return { content: this.teachLearn.learnIndex(topic), actions: [] };
    }
    const actions: ChatAction[] = track.route
      ? [
          {
            id: 'open-route',
            label: track.action || 'Open the workspace',
            data: track.route,
          },
        ]
      : [];
    if (track.academyProgram) {
      actions.push({
        id: 'open-route',
        label: track.academyAction || 'Open the Academy program',
        data: '/academy',
        queryParams: { program: track.academyProgram },
      });
    }
    return { content: this.teachLearn.formatLearn(track), actions };
  }

  private formatKnowledge(entry: KnowledgeEntry): string {
    const role = entry.category === 'Legal' ? 'legal' : entry.category === 'Marketing' ? 'marketing' : entry.category === 'Business' || entry.category === 'Career' || entry.category === 'Distribution' ? 'manager' : entry.category === 'Songwriting' ? 'songwriter' : 'producer';
    const directive = this.artistFinetune?.directiveFor?.(role).directive || '';
    const persona = getPersonaOption(this.profile().settings?.ai?.commanderPersona);
    const verdict = persona.isOminous
      ? this.profane()
        ? 'MY VERDICT: facts first. Your feelings can fuck off; the weak plan does not survive this room.'
        : 'MY VERDICT: facts first. The weak plan does not survive this room.'
      : `${persona.label}: evidence-led guidance.`;
    return [verdict, `${entry.title} — ${entry.category}`, entry.content, directive ? `FOR YOUR JOURNEY: ${directive}` : '', entry.actionRequired ? `NEXT MOVE: ${entry.actionRequired}` : '', entry.jurisdiction ? `SCOPE: ${entry.jurisdiction}. General information, not a legal opinion.` : '', ...(entry.sources || []).map((url) => `SOURCE: ${url}`)].filter(Boolean).join('\n\n');
  }

  private async localFallback(question: string): Promise<string> {
    const entry = (await this.knowledgeEngine.search(question))[0];
    const persona = getPersonaOption(
      this.profile().settings?.ai?.commanderPersona
    );
    const notice = this.offlineNotice(persona);
    const continuity = this.caseFile?.callbackLine(
      this.careerDirector?.currentSurface()
    );
    // The same relationship voice the Studio panel speaks with: the stage
    // opener rotates, and one filed fact rides along unless the case-file
    // callback already quoted this artist's own record — never two quotes of
    // the same file in one answer. The opener is S.M.U.V.E. Prime's voice, so
    // an artist-selected mode takes the fact and keeps its own register.
    const bond = this.relationship?.voice();
    const bondLine = [
      persona.isOminous ? bond?.opener : null,
      continuity ? null : bond?.note,
    ]
      .filter(Boolean)
      .join(' ');
    const file = [bondLine, continuity].filter(Boolean).join('\n\n');
    const fileLine = file ? `${file}\n\n` : '';
    if (entry) return `${notice}\n\n${fileLine}${this.formatKnowledge(entry)}`;
    const next = this.artistFinetune?.knowledge?.()?.pathway?.nextStep;
    if (this.knowledgeEngine.loadFailed) {
      return `${notice}\n\n${fileLine}The knowledge library is unavailable right now. I can still work with your session and studio controls. Try the question again when the connection is back.${next ? ` Your recorded next milestone: ${next}.` : ''}`;
    }
    const noEvidence = persona.isOminous
      ? this.profane()
        ? 'Nothing in MY local memory matches that, and I do not invent answers to make you feel better.'
        : 'Nothing in MY local memory matches that. I do not invent answers.'
      : 'No matching local evidence.';
    return `${notice}\n\n${fileLine}${noEvidence} ${next ? `Your recorded next milestone: ${next}. ` : ''}Tell me the song, goal or bottleneck. For app actions use /go, /studio, /mixer, /tracks or /music; I execute only supported commands with authority and confirmations — not the ones you imagine exist.`;
  }

  /**
   * The honest outage notice in the active persona's register.
   *
   * Prime does not file a system status like a log line, and an
   * artist-selected mode must not be handed Prime's voice either. The factual
   * part — nothing was looked up, nothing was touched — is never dropped;
   * only the framing changes.
   */
  private offlineNotice(persona: ReturnType<typeof getPersonaOption>): string {
    if (persona.isOminous) {
      return this.profane()
        ? 'The link is severed. Local knowledge only — I looked nothing up and I touched fuck-all in this session.'
        : 'The link is severed. Local knowledge only — I looked nothing up and touched nothing in this session.';
    }
    const severed = persona.offlineVoice?.linkSevered;
    return severed
      ? `${severed} No current-source lookup or app action was performed.`
      : 'Local knowledge mode — live AI unavailable. No current-source lookup or app action was performed.';
  }

  /** The artist's profanity preference; the character itself is never muted. */
  private profane(): boolean {
    return this.profile().settings?.ai?.aiProfanityEnabled ?? true;
  }

  private personaSafeText(text: string): string {
    // A strategic decree is a persona artifact, not a model reply. The
    // exemption applies only while the artist has muted profanity for model
    // output; with the language unlocked the sanitizer is already a no-op, so
    // every reply shares one path. The rule lives here because both the live
    // send and the stored transcript pass through this method — exempting only
    // one of them masked the decree on its way into the chat.
    const decree = text.trimStart().startsWith('STRATEGIC DECREE:');
    const muted =
      this.userProfileService.profile().settings?.ai?.aiProfanityEnabled ===
      false;
    if (decree && muted) return text;
    return typeof this.aiService.sanitizePersonaText === 'function' ? this.aiService.sanitizePersonaText(text) : text;
  }

  cancelReply(): void {
    this.replyGeneration += 1;
    this.isTyping.set(false);
    this.pendingVoiceArchetype = null;
    this.speechSynthesisService.cancel();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.cancelReply();
    this.speechRecognition?.stopListening();
    this.speechSynthesisService.cancel();
    if (this.spotlightTimer !== null) window.clearTimeout(this.spotlightTimer);
  }

  /**
   * Start/stop browser dictation; recognized words remain editable before sending.
   *
   * Every outcome is explained. An engine the shell cannot use, an insecure
   * context and a blocked microphone all used to be silent no-ops, which read
   * as "the mic is broken" — the notices below say what is wrong and what to do.
   */
  toggleVoiceInput(): void {
    const recognition = this.speechRecognition;
    if (!recognition) {
      this.voiceInputNotice.set('Voice input is unavailable in this build.');
      return;
    }

    if (recognition.isListening()) {
      recognition.stopListening();
      this.voiceInputNotice.set('');
      return;
    }

    if (!recognition.isSupported()) {
      this.voiceInputNotice.set(
        this.capabilityReason(recognition) ??
          'Voice input unavailable in this browser.'
      );
      return;
    }

    this.speechSynthesisService.cancel();
    this.voiceInputNotice.set('');
    recognition.startListening(
      (transcript) => {
        const spokenText = transcript.trim();
        if (!spokenText) return;
        this.voiceInputNotice.set('');
        this.userInput = [this.userInput.trim(), spokenText]
          .filter(Boolean)
          .join(' ');
      },
      (error) => this.voiceInputNotice.set(error.message)
    );
  }

  /** Read the reason through an optional method so service doubles stay valid. */
  private capabilityReason(
    recognition: SpeechRecognitionService | null
  ): string | null {
    if (!recognition) return null;
    return typeof recognition.capabilityMessage === 'function'
      ? recognition.capabilityMessage()
      : null;
  }

  /** Stop an in-progress spoken reply without affecting the text response. */
  stopVoiceOutput(): void {
    this.speechSynthesisService.cancel();
  }

  /** Fire a suggested chip / quick command as if typed. */
  sendQuickCommand(cmd: string) {
    this.userInput = cmd;
    this.sendMessage();
  }

  toggleCommandCategory(category: CommandCategory) {
    this.activeCommandCategory.update((c) =>
      c === category ? null : category
    );
  }

  // ── Field Guide ────────────────────────────────────────────────────────

  openLearn(): void {
    this.learnOpen.set(true);
    const dialog = this.learnDialog?.nativeElement;
    if (dialog && !dialog.open) dialog.showModal();
    const next =
      CHAT_LESSONS.find((lesson) => !this.completedLessons().has(lesson.id)) ??
      CHAT_LESSONS[0];
    this.selectLesson(next, false);
    window.setTimeout(() => this.seekTutorial(next.tutorialAt, false), 80);
  }

  closeLearn(): void {
    const dialog = this.learnDialog?.nativeElement;
    if (dialog?.open) dialog.close();
    else this.learnOpen.set(false);
  }

  onLearnDialogClose(): void {
    this.learnOpen.set(false);
    this.tutorialVideo?.nativeElement.pause();
  }

  selectLesson(lesson: ChatLesson, seek = true): void {
    this.activeLessonId.set(lesson.id);
    if (seek) this.seekTutorial(lesson.tutorialAt, true);
  }

  /** Seek after metadata is ready, or queue the seek until it is. */
  seekTutorial(seconds: number, autoplay = false): void {
    const video = this.tutorialVideo?.nativeElement;
    if (!video) return;
    const apply = () => {
      try {
        video.currentTime = seconds;
      } catch {
        // Metadata can still be settling; the next chapter click retries.
      }
      if (autoplay) void video.play().catch(() => {});
      else video.pause();
    };
    if (video.readyState >= 1) {
      apply();
      return;
    }
    this.pendingLearnSeek = seconds;
    video.addEventListener(
      'loadedmetadata',
      () => {
        const pending = this.pendingLearnSeek;
        this.pendingLearnSeek = null;
        if (pending !== null) {
          try {
            video.currentTime = pending;
          } catch {
            // A failed seek leaves the player at its current position.
          }
        }
      },
      { once: true },
    );
  }

  /** Keep the chapter list honest while the artist scrubs the video. */
  syncLessonToVideo(event: Event): void {
    const video = event.target as HTMLVideoElement;
    let current = CHAT_LESSONS[0];
    for (const lesson of CHAT_LESSONS) {
      if (video.currentTime + 0.05 >= lesson.tutorialAt) current = lesson;
    }
    if (current.id !== this.activeLessonId()) {
      this.activeLessonId.set(current.id);
    }
  }

  toggleLessonMastered(): void {
    const lesson = this.activeLesson();
    const next = new Set(this.completedLessons());
    if (next.has(lesson.id)) next.delete(lesson.id);
    else next.add(lesson.id);
    this.completedLessons.set(next);
    this.persistLearnProgress();
  }

  private loadLearnProgress(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(CHAT_PROGRESS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      const valid = parsed.filter(
        (id): id is string =>
          typeof id === 'string' &&
          CHAT_LESSONS.some((lesson) => lesson.id === id),
      );
      this.completedLessons.set(new Set(valid));
    } catch {
      // A corrupt guide state must never block the assistant.
    }
  }

  private persistLearnProgress(): void {
    if (typeof window === 'undefined') return;
    try {
      saveJson(CHAT_PROGRESS_KEY, [...this.completedLessons()], 'localStorage');
    } catch {
      // Private browsing can reject storage; mastery stays in memory.
    }
  }

  /** Close the guide and point at the real control for this lesson. */
  async showActiveLesson(): Promise<void> {
    const lesson = this.activeLesson();
    this.closeLearn();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 320));

    if (lesson.target !== 'voice') this.voiceLabOpen.set(false);
    if (
      lesson.target === 'commands' ||
      lesson.target === 'produce' ||
      lesson.target === 'marketing' ||
      lesson.target === 'business'
    ) {
      this.activeCommandCategory.set(
        lesson.target === 'produce'
          ? 'production'
          : lesson.target === 'business'
            ? 'business'
            : 'marketing',
      );
    } else {
      this.activeCommandCategory.set(null);
    }
    if (lesson.target === 'voice') this.voiceLabOpen.set(true);

    await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
    let element = this.host.nativeElement.querySelector(
      this.learnTargetSelector(lesson.target),
    ) as HTMLElement | null;
    if (!element && lesson.target === 'context') {
      element = this.host.nativeElement.querySelector(
        '[data-chat-target="context-fallback"]',
      ) as HTMLElement | null;
    }
    if (!element) return;
    element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    element.classList.add('chat-learn-spotlight');
    if (this.spotlightTimer !== null) window.clearTimeout(this.spotlightTimer);
    this.spotlightTimer = window.setTimeout(() => {
      element?.classList.remove('chat-learn-spotlight');
      this.spotlightTimer = null;
    }, 4200);
  }

  private learnTargetSelector(target: ChatLesson['target']): string {
    switch (target) {
      case 'launch':
        return '[data-chat-target="launch"]';
      case 'context':
        return '[data-chat-target="context"]';
      case 'commands':
      case 'produce':
      case 'marketing':
      case 'business':
        return '[data-chat-target="command-drawer"]';
      case 'voice':
        return '[data-chat-target="voice"]';
      case 'control':
        return '[data-chat-target="control"]';
      case 'memory':
        return '[data-chat-target="memory"]';
      default:
        return '.chatbot-container';
    }
  }

  toggleTotalControl() {
    const p = this.profile();
    const aiSettings = this.resolveAiSettings(p);
    const baseSettings = p.settings || initialProfile.settings;
    this.userProfileService.updateProfile({
      settings: {
        ...baseSettings,
        ai: {
          ...aiSettings,
          aiTotalControlEnabled: !aiSettings.aiTotalControlEnabled,
        },
      },
    });
  }

  toggleMimic() {
    const p = this.profile();
    const aiSettings = this.resolveAiSettings(p);
    const baseSettings = p.settings || initialProfile.settings;
    const enabled = !aiSettings.aiMimicEnabled;
    this.userProfileService.updateProfile({
      settings: {
        ...baseSettings,
        ai: {
          ...aiSettings,
          aiMimicEnabled: enabled,
          aiPersonaIntensityEnabled: aiSettings.aiPersonaIntensityEnabled,
        },
      },
    });
    this.announceMimicMode(enabled, p);
  }

  /**
   * Mirror mode is a promise about behaviour, so S.M.U.V.E. says what actually
   * changes: it borrows the artist's vocabulary and vocal register from the
   * profile while the arrogance, the profanity setting, and the voice
   * shape-shifting stay entirely its own.
   */
  private announceMimicMode(enabled: boolean, profile: any) {
    const register = enabled ? this.archetypeForProfile(profile) : null;
    const text = enabled
      ? `MIMIC MODE ENGAGED. I will answer with your vocabulary and speak in your register${
          register ? ` — ${register}` : ''
        }. The voice still shifts every sentence; the arrogance stays mine. Don't mistake mirroring for mercy.`
      : 'MIMIC MODE OFF. Back to my default protocol — your register was a generous loan, and now it is repaid.';
    this.messages.update((messages) =>
      [
        ...messages,
        {
          id: this.nextMessageId(),
          role: 'assistant' as const,
          text,
          timestamp: Date.now(),
          category: 'system' as const,
        },
      ].slice(-MASTER_STORAGE_MAX)
    );
  }

  toggleProfanity() {
    const p = this.profile();
    const aiSettings = this.resolveAiSettings(p);
    const baseSettings = p.settings || initialProfile.settings;
    this.userProfileService.updateProfile({
      settings: {
        ...baseSettings,
        ai: {
          ...aiSettings,
          aiProfanityEnabled: !aiSettings.aiProfanityEnabled,
        },
      },
    });
  }

  /** Voice shape-shifting is permanently enabled — core S.M.U.V.E. identity.
   *  Not toggleable; kept as a no-op for template/API compatibility. */
  toggleVoiceShift() {
    // no-op: voice morph is always active
  }

  /** Maps a mimic artist to a matching S.M.U.V.E voice archetype. */
  private archetypeForArtist(artist: string): VoiceArchetype | null {
    const lower = artist.toLowerCase();
    for (const key of Object.keys(this.ARTIST_VOICES)) {
      if (lower.includes(key)) return this.ARTIST_VOICES[key];
    }
    return null;
  }

  /**
   * The register S.M.U.V.E. reads from the artist's own profile.
   *
   * Only active while mimic mode is enabled — the artist opted in to being
   * mirrored. Returns null otherwise so the full-catalog shuffle is never
   * silently replaced by a profile voice.
   */
  private profileVoiceArchetype(): VoiceArchetype | null {
    const profile = this.profile();
    if (profile.settings?.ai?.aiMimicEnabled !== true) return null;
    return this.archetypeForProfile(profile);
  }

  /**
   * Maps the artist's declared register, delivery, or genre to a voice
   * archetype. Declared evidence wins; genre is only the fallback for artists
   * who never answered a vocal question.
   */
  private archetypeForProfile(profile: any): VoiceArchetype | null {
    const journey: any = profile?.musicalJourney || {};
    const declared = `${journey.vocalRange || ''} ${
      journey.musicBlueprint?.vocalDelivery || ''
    }`.toLowerCase();

    // Declared register wins. Order matters: 'Mezzo-Soprano' must not be read
    // as Soprano, and the questionnaire's own option strings drive this.
    if (/mezzo/.test(declared)) return 'Mezzo Strategist (Female)';
    if (/soprano/.test(declared)) return 'Soprano Elite (Female)';
    if (/alto|contralto/.test(declared)) return 'Alto Dominance (Female)';
    if (/tenor/.test(declared)) return 'Tenor Commander (Male)';
    if (/baritone/.test(declared)) return 'Baritone Authority (Male)';
    if (/bass/.test(declared)) return 'Deep Bass (Male)';
    if (/falsetto|head voice/.test(declared)) return 'Androgynous Oracle';
    if (/spoken|rap|raw|conversational/.test(declared))
      return 'Tenor Commander (Male)';
    // Delivery style, when no register was declared.
    if (/layered|cinematic|choir/.test(declared)) return 'Choir (Layered)';
    if (/rhythmic|percussive/.test(declared)) return 'Tenor Commander (Male)';
    if (/powerful|forward|belt/.test(declared)) return 'Alto Dominance (Female)';
    if (/rasp|grit|growl|scream|distort|aggress/.test(declared)) return 'Creature';
    if (/airy|ethereal|breathy|vulnerable|floating|whisper/.test(declared))
      return 'Androgynous Oracle';
    if (/androgyn|neutral|non-?binary/.test(declared)) return 'Androgynous Oracle';

    // Genre-level fallback only applies to a genre the artist has committed;
    // otherwise the full-catalog shuffle decides.
    return this.archetypeForGenre(readArtistProfile(profile).genre);
  }

  /** Genre-level voice fallback; returns null to keep the full-catalog shuffle. */
  private archetypeForGenre(genre?: string): VoiceArchetype | null {
    const g = String(genre || '').toLowerCase();
    if (!g) return null;
    if (/hip hop|rap|drill|trap|phonk/.test(g)) return 'Tenor Commander (Male)';
    if (/r&b|soul|gospel|jazz|blues|funk|disco/.test(g))
      return 'Mezzo Strategist (Female)';
    if (/pop|country|folk|indie|bluegrass/.test(g)) return 'Soprano Elite (Female)';
    if (/electronic|house|techno|ambient|drum & bass|dubstep|lo-fi|new age|score|classical|opera|video game/.test(g))
      return 'Androgynous Oracle';
    if (/rock|metal|punk|grunge|emo/.test(g)) return 'Baritone Authority (Male)';
    if (/reggae|dancehall|afrobeats|amapiano|latin|cumbia|samba|k-pop|j-pop/.test(g))
      return 'Alto Dominance (Female)';
    return null;
  }

  /** Artist → vocal archetype mapping for mimic mode. */
  private readonly ARTIST_VOICES: Record<string, VoiceArchetype> = {
    drake: 'Baritone Authority (Male)',
    'the weeknd': 'Mezzo Strategist (Female)',
    'billie eilish': 'Soprano Elite (Female)',
    'taylor swift': 'Soprano Elite (Female)',
    'kendrick': 'Tenor Commander (Male)',
    'j. cole': 'Baritone Authority (Male)',
    'frank ocean': 'Mezzo Strategist (Female)',
    'amy winehouse': 'Alto Dominance (Female)',
    prince: 'Androgynous Oracle',
    'michael jackson': 'Tenor Commander (Male)',
    kanye: 'Tenor Commander (Male)',
    'stevie wonder': 'Tenor Commander (Male)',
    'lana del rey': 'Mezzo Strategist (Female)',
    radiohead: 'Androgynous Oracle',
    'tyler, the creator': 'Tenor Commander (Male)',
    adele: 'Alto Dominance (Female)',
    beyonce: 'Alto Dominance (Female)',
    sza: 'Mezzo Strategist (Female)',
    'travis scott': 'Tenor Commander (Male)',
    eminem: 'Tenor Commander (Male)',
    rihanna: 'Alto Dominance (Female)',
    'bruno mars': 'Tenor Commander (Male)',
    'ariana grande': 'Soprano Elite (Female)',
    'mariah carey': 'Soprano Elite (Female)',
    'whitney houston': 'Soprano Elite (Female)',
    'dua lipa': 'Alto Dominance (Female)',
    'doja cat': 'Mezzo Strategist (Female)',
    'lil wayne': 'Tenor Commander (Male)',
    future: 'Tenor Commander (Male)',
    '21 savage': 'Baritone Authority (Male)',
    'nicki minaj': 'Soprano Elite (Female)',
    'cardi b': 'Mezzo Strategist (Female)',
    'megan thee stallion': 'Alto Dominance (Female)',
    'bad bunny': 'Tenor Commander (Male)',
    'j balvin': 'Tenor Commander (Male)',
    'lil nas x': 'Tenor Commander (Male)',
    'harry styles': 'Tenor Commander (Male)',
    'olivia rodrigo': 'Soprano Elite (Female)',
    'sabrina carpenter': 'Soprano Elite (Female)',
    'chappell roan': 'Mezzo Strategist (Female)',
    'tyla': 'Soprano Elite (Female)',
    'ice spice': 'Mezzo Strategist (Female)',
    'playboi carti': 'Creature',
    'yeat': 'Creature',
  };

  private readonly CATEGORY_KEYWORDS: Record<
    ChatMessage['category'] & string,
    string[]
  > = {
    production: [
      'mix',
      'master',
      'produc',
      'beat',
      'vocal',
      'record',
      'eq',
      'compress',
      'synth',
    ],
    marketing: [
      'market',
      'promo',
      'hook',
      'brand',
      'fan',
      'social',
      'release',
      'viral',
      'campaign',
      'influenc',
    ],
    business: [
      'business',
      'deal',
      'contract',
      'royalt',
      'split',
      'sync',
      'legal',
      'publish',
      'license',
    ],
    system: [],
  };

  private readonly CATEGORY_COMMANDS: Record<
    ChatMessage['category'] & string,
    string[]
  > = {
    production: ['AUTO_MIX', 'MASTER', 'LEAD_BAND'],
    marketing: [
      'VIRAL_HOOKS',
      'PROMO_PLAN',
      'RELEASE_STRATEGY',
      'BRAND_AUDIT',
      'FAN_FUNNEL',
      'CRITIQUE_VISUALS',
      'COLLAB_STRATEGY',
    ],
    business: [
      'BIZ_STRATEGY',
      'NEGOTIATE_CONTRACT',
      'GENERATE_SPLITS',
      'REGISTER_WORK',
      'ROYALTY_AUDIT',
      'SYNC_PITCH',
      'MARKET_INTEL',
    ],
    system: ['AUDIT', 'STATUS'],
  };

  private detectMessageCategory(text: string): ChatMessage['category'] {
    const lower = text.toLowerCase();
    const upper = text.toUpperCase().trim();
    for (const category of ['production', 'marketing', 'business'] as const) {
      const matchesKeyword = this.CATEGORY_KEYWORDS[category].some((kw) =>
        lower.includes(kw)
      );
      const matchesCommand = this.CATEGORY_COMMANDS[category].includes(upper);
      if (matchesKeyword || matchesCommand) return category;
    }
    return 'system';
  }

  toggleKbWriteAccess() {
    const p = this.profile();
    const aiSettings = this.resolveAiSettings(p);
    const baseSettings = p.settings || initialProfile.settings;
    this.userProfileService.updateProfile({
      ...p,
      settings: {
        ...baseSettings,
        ai: {
          ...aiSettings,
          kbWriteAccess: !aiSettings.kbWriteAccess,
          aiPersonaIntensityEnabled: aiSettings.aiPersonaIntensityEnabled,
        },
      },
    });
  }

  /** Wipe the conversation back to a fresh welcome. */
  clearHistory() {
    this.cancelReply();
    this.closeDesk();
    this.messages.set([]);
    this.setWelcomeGreeting();
    this.persistMessages();
  }

  /**
   * Reconcile the interview card with the profile: show it while S.M.U.V.E.
   * is still learning this artist, keep it on the current question, and
   * close it with the receipt when the ladder runs out. Stages past
   * getting-to-know retire the card silently — the model brief carries on.
   */
  private syncInterviewCard(): void {
    if (this.destroyed) return;
    const rel = this.relationship;
    const next = rel?.nextQuestion() ?? null;
    const existingId = this.interviewCard?.messageId ?? null;
    const existingAlive = existingId
      ? this.messages().some((m) => m.id === existingId)
      : false;
    if (!rel || !next) {
      if (existingAlive && this.interviewCard) {
        const doneId = this.interviewCard.messageId;
        this.messages.update((list) =>
          list.map((m) =>
            m.id === doneId ? { ...m, text: INTERVIEW_COMPLETE, actions: [] } : m
          )
        );
        this.persistMessages();
      }
      this.interviewCard = null;
      return;
    }
    const stage = rel.stage();
    if (stage !== 'stranger' && stage !== 'getting-to-know') {
      if (existingAlive) {
        const staleId = this.interviewCard?.messageId;
        this.messages.update((list) =>
          list.map((m) => (m.id === staleId ? { ...m, actions: [] } : m))
        );
        this.persistMessages();
      }
      this.interviewCard = null;
      return;
    }
    const progress = rel.interviewProgress();
    // The marker is the rung's identity: the model echoes it when it weaves
    // the question, and capture keys off it — never off phrasing.
    const marker = `[iq:${next.id}]`;
    const cardText =
      `GETTING TO KNOW YOU — ${progress.answered} of ${progress.total}` +
      `\n\n${next.ask} ${marker}` +
      `\n\nAnswer right here and I'll file it. Skip anytime.`;
    const actions: ChatAction[] = [{ id: 'interview-skip', label: 'Skip' }];
    const id = this.interviewCard?.messageId ?? this.nextMessageId();
    const current = existingAlive
      ? this.messages().find((m) => m.id === id)
      : undefined;
    const isLast =
      existingAlive &&
      this.messages()[this.messages().length - 1]?.id === id;
    if (current && current.text === cardText && isLast) return;
    // The card lives at the end of the transcript: whatever S.M.U.V.E. said
    // last, the open question stays the next thing the artist sees — and a
    // reply typed under it unambiguously answers it.
    this.messages.update((list) => [
      ...list.filter((m) => m.id !== id),
      {
        id,
        role: 'assistant',
        text: cardText,
        timestamp: Date.now(),
        category: 'system',
        actions,
      },
    ]);
    this.interviewCard = { messageId: id, questionId: next.id };
    this.persistMessages();
  }

  /**
   * Synchronous screen for free-chat answer capture: returns the pending
   * question and the trimmed reply when the reply reads like an answer
   * (short, not a question, not a command) while S.M.U.V.E. is still
   * learning this artist. Deliberately sync — the no-op path must not add
   * microtask hops to the send flow.
   */
  private interviewAnswerCandidate(
    text: string
  ): { question: { id: string; label: string }; trimmed: string } | null {
    const rel = this.relationship;
    if (!rel) return null;
    const stage = rel.stage();
    if (stage !== 'stranger' && stage !== 'getting-to-know') return null;
    const question = rel.nextQuestion();
    if (!question) return null;
    // Capture is marker-scoped, never phrasing-scoped. A reply counts as
    // an answer when it directly follows the live card — or the model's
    // woven echo of it, which carries the card's verbatim marker. Anything
    // else is conversation, not data.
    const marker = `[iq:${question.id}]`;
    const card = this.interviewCard;
    const matchesCard = !!card && card.questionId === question.id;
    // At screen time the user's own message is already appended, so the
    // question must be the message it directly follows — second to last.
    const transcript = this.messages();
    const previous = transcript[transcript.length - 2];
    const answersCard =
      matchesCard && !!previous && previous.id === card.messageId;
    const answersEcho =
      !!previous &&
      previous.role === 'assistant' &&
      previous.text.includes(marker);
    if (!answersCard && !answersEcho) {
      if (!matchesCard) this.syncInterviewCard();
      return null;
    }
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 200) return null;
    if (trimmed.startsWith('/') || trimmed.startsWith('#')) return null;
    if (trimmed.endsWith('?')) return null;
    // Explicit app, navigation and music requests are commands, not profile
    // answers.
    if (this.isExplicitAppControl(trimmed)) return null;
    if (this.chatMusic?.isMusicRequest(trimmed)) return null;
    if (
      /^(who|what|when|where|why|how|can|could|would|should|do|does|did|is|are|was|were|will|open|play|show|teach|learn|mimic|make|create|go|export|stop|start)\b/i.test(
        trimmed
      )
    ) {
      return null;
    }
    return { question, trimmed };
  }

  /**
   * File a screened candidate into the profile and advance the card.
   * Best-effort: a filing failure never interrupts the reply flow.
   */
  private async fileInterviewAnswer(candidate: {
    question: { id: string; label: string };
    trimmed: string;
  }): Promise<void> {
    try {
      const rel = this.relationship;
      if (!rel) return;
      const noteId = this.nextMessageId();
      if (
        !(await rel.answerCurrentQuestion(candidate.trimmed, {
          messageId: noteId,
        }))
      ) {
        return;
      }
      const shown =
        candidate.trimmed.length > 80
          ? candidate.trimmed.slice(0, 79).trimEnd() + '…'
          : candidate.trimmed;
      this.messages.update((m) => [
        ...m,
        {
          id: noteId,
          role: 'assistant',
          text: `Filed — ${candidate.question.label}: ${shown}`,
          timestamp: Date.now(),
          category: 'system',
          actions: [{ id: 'interview-undo', label: 'Undo', data: noteId }],
        },
      ]);
      this.persistMessages();
      this.syncInterviewCard();
    } catch {
      /* filing never interrupts the reply */
    }
  }

  /**
   * One-tap undo for a Filed note: restores the previous value (or empties
   * a field the answer created), drops the DNA event, and reopens the
   * rung on the card. Refuses when a newer answer already replaced it.
   */
  private async undoInterviewAnswer(messageId?: string): Promise<string> {
    const rel = this.relationship;
    if (!rel || !messageId) return 'Nothing to undo.';
    const result = await rel.undoInterviewAnswer(messageId);
    if (!result.ok) return result.reason;
    this.messages.update((list) =>
      list.map((m) =>
        m.id === messageId
          ? {
              ...m,
              text: `Undone — ${result.label ?? 'answer'} reverted.`,
              actions: [],
            }
          : m
      )
    );
    this.persistMessages();
    this.syncInterviewCard();
    // No reply line: the reverted note is the feedback.
    return '';
  }

  /** Skip the card's question and move the interview on. */
  private skipInterviewQuestion(): string {
    try {
      this.relationship?.skipCurrentQuestion();
    } finally {
      this.syncInterviewCard();
    }
    void this.relationship;
    // No reply line: the advancing card is the feedback.
    return '';
  }

  /** One-tap AI apply — executes a Master action against the live app. */
  async runChatAction(action: ChatAction) {
    if (this.isTyping()) return;
    const mutating = [
      'apply-mimic',
      'tempo-90',
      'tempo-124',
      'tempo-140',
      'chords',
      'melody',
      'neural-mix',
      'music-undo',
      'composer-load-a',
      'composer-load-b',
    ];
    if (mutating.includes(action.id) && this.profile().settings?.ai?.aiTotalControlEnabled !== true) {
      this.messages.update((m) => [...m, { id: this.nextMessageId(), role: 'assistant', text: 'Full-Control Mode is off. Enable it before applying session edits.', timestamp: Date.now() }]);
      return;
    }
    let result: string | null = null;
    // A reversible action hands its inverse to the ledger below.
    let undoAction: (() => void) | undefined;

    switch (action.id) {
      case 'desk-switch': {
        const next = artistRoleForAlias(action.data ?? '');
        if (!next) {
          result = 'That desk is unavailable right now.';
          break;
        }
        // The receiving expert needs the exchange that caused the handoff,
        // not just the new persona, or the first follow-up repeats context.
        const previous = this.activeDesk();
        const carried = previous
          ? (this.deskTurns.get(previous.role) ?? []).at(-1)
          : undefined;
        const intent = await this.routeMasterIntent(`/${next.aliases[0]}`);
        if (intent) {
          if (carried) {
            this.rememberDeskTurn(
              next.role,
              carried.question,
              carried.answer,
              carried.label ?? previous?.label
            );
          }
          await this.streamResponse(
            intent.content,
            'system',
            intent.actions,
            intent.desk
          );
          this.scrollToBottom();
          return;
        }
        result = 'That desk is unavailable right now.';
        break;
      }
      case 'apply-mimic':
        result = this.applyMimicRecipe(action.data || '');
        break;
      case 'open-studio':
        this.navigateTo('/studio');
        result = 'Opening the Studio. Try not to break anything I built.';
        break;
      case 'open-knowledge':
        this.navigateTo('/knowledge-base');
        result = 'Opening the Knowledge Base. Read before you ask again.';
        break;
      case 'open-produce':
        this.navigateTo('/produce');
        result = 'Opening AI Produce. I will decide what your session becomes.';
        break;
      case 'open-tour':
        this.navigateTo('/onboarding/tour');
        result = 'Opening the First Beat Tour. Pay attention — I only teach this once.';
        break;
      case 'open-business':
        this.navigateTo('/business-suite');
        result = 'Opening the Business Suite. The money lives there.';
        break;
      case 'open-route': {
        const route = action.data?.trim();
        if (route && this.navigateTo(route, action.queryParams)) {
          const destination = action.label.replace(/^Open\s+(?:the\s+)?/i, '');
          result = `Opening ${destination}. Keep your eyes on the work.`;
        } else {
          result = 'That workspace is unavailable right now.';
        }
        break;
      }
      case 'tempo-90':
      case 'tempo-124':
      case 'tempo-140': {
        const bpm =
          action.id === 'tempo-90' ? 90 : action.id === 'tempo-124' ? 124 : 140;
        const previous = this.currentTempo();
        this.setTempo(bpm);
        // Real undo: the tempo the session had before S.M.U.V.E. touched it.
        undoAction = () => this.setTempo(previous);
        result =
          bpm === 90
            ? 'Tempo locked to 90 BPM. Even you can ride this.'
            : bpm === 124
              ? 'Tempo locked to 124 BPM. House floor approved.'
              : 'Tempo locked to 140 BPM. Try to keep up.';
        break;
      }
      case 'chords':
        result = this.seedChords();
        break;
      case 'melody':
        result = this.seedMelody();
        break;
      case 'neural-mix':
        if (this.neural) {
          this.neural.applyNeuralMix();
          result = 'Rough balance applied — randomized ±5% gain nudge, no EQ change.';
        } else {
          result = 'Neural mixer offline — open the Studio first.';
        }
        break;
      case 'lesson': {
        const lesson = await this.knowledgeEngine.generateLesson(
          action.data as any
        );
        result = lesson
          ? `🔬 LESSON: ${lesson.title}\n${'─'.repeat(50)}\n${lesson.steps
              .map((s, i) => `  Step ${i + 1}: ${s}`)
              .join('\n')}`
          : this.knowledgeEngine.loadFailed
            ? 'The knowledge library is unavailable right now. Try the lesson again when the connection is back.'
            : `No lesson for "${action.data}". Try: Production, Marketing, Business, Legal, Distribution, Career.`;
        break;
      }
      case 'music-preview':
        result = this.chatMusic?.preview().content ?? 'Music engine offline.';
        break;
      case 'music-undo':
        result = this.chatMusic?.undo().content ?? 'Music engine offline.';
        break;
      case 'music-stop':
        result = this.chatMusic?.stop().content ?? 'Music engine offline.';
        break;
      case 'music-help':
        result = this.chatMusic?.help().content ?? 'Music engine offline.';
        break;
      case 'interview-skip': {
        result = this.skipInterviewQuestion();
        break;
      }
      case 'interview-undo': {
        result = await this.undoInterviewAnswer(action.data);
        break;
      }
      case 'composer-open':
        if (this.router) {
          void this.router.navigate(['/composer']);
          result = 'Composition Core open. The pass you asked for is loaded there.';
        } else {
          result = 'Navigation is unavailable right now.';
        }
        break;
      case 'composer-load': {
        const core = await this.loadCompositionCore();
        if (!core?.current()) {
          result = 'Nothing composed yet — ask me for a song or a step first.';
          break;
        }
        if (this.profile()?.settings?.ai?.aiTotalControlEnabled !== true) {
          result =
            'Full-Control Mode is off. Enable it in Settings → AI before I change the Studio session.';
          break;
        }
        const handoff = core.sendToStudio();
        result = handoff.trackIds.length
          ? `Loaded “${core.current()?.title}” into the Studio as ${handoff.trackIds.length} track${handoff.trackIds.length === 1 ? '' : 's'}${handoff.skipped.length ? `; skipped ${handoff.skipped.join(', ')}` : ''}.`
          : 'Nothing could be loaded from that pass.';
        break;
      }
      case 'composer-audition': {
        const core = await this.loadCompositionCore();
        const audition = await this.loadCompositionAudition();
        const composition = core?.current();
        if (!composition || !audition) {
          result = 'Nothing to audition yet — ask me to compose first.';
          break;
        }
        void audition.toggle(composition);
        result = audition.error()
          ? audition.error()!
          : `Auditioning the written score of “${composition.title}”.`;
        break;
      }
      case 'composer-audition-a':
      case 'composer-audition-b': {
        if (!action.data) {
          result = 'That comparison no longer points at a pass. Compare again first.';
          break;
        }
        const auditioned = await this.chatMusic?.auditionPass(action.data);
        result = auditioned?.content ?? 'Audition playback is unavailable.';
        break;
      }
      case 'composer-load-a':
      case 'composer-load-b': {
        if (!action.data) {
          result = 'That comparison no longer points at a pass. Compare again first.';
          break;
        }
        const loaded = await this.chatMusic?.loadPassIntoStudio(action.data);
        result = loaded?.content ?? 'Composition Core is offline.';
        break;
      }
      default:
        return;
    }

    if (result) {
      // Full Control leaves a trail: what ran, the app's own answer to it, and
      // the inverse when the action can be taken back.
      this.actionLedger.record(action.id, result.slice(0, 240), undoAction);
      this.messages.update((m) => [
        ...m,
        {
          id: this.nextMessageId(),
          role: 'assistant',
          text: result,
          timestamp: Date.now(),
        },
      ]);
      this.persistMessages();
      this.snack?.success(result);
    }
    this.syncInterviewCard();
    this.scrollToBottom();
  }

  /** Apply an artist's production recipe: BPM from their range + chords in their key. */
  private applyMimicRecipe(artist: string): string {
    const profile = this.styleMimicService.getStyleProfile(artist);
    if (!profile) return `No profile for "${artist}".`;
    const bpmRange = profile.productionCharacteristics.typicalBpm;
    const match = bpmRange.match(/(\d+)\s*-\s*(\d+)/);
    let bpm = 120;
    if (match) {
      bpm = Math.round((Number(match[1]) + Number(match[2])) / 2 / 5) * 5;
    }
    this.setTempo(bpm);
    const key = profile.productionCharacteristics.keySignature[0];
    const root = key.replace(/m$/, '');
    const midi = NOTE_TO_MIDI[root];
    if (midi !== undefined) {
      this.seedChords(midi, `${artist}-style`);
    }
    return `Mimicry engaged: ${artist}-inspired recipe applied — tempo ${bpm} BPM, chords rooted in ${key}, using ${profile.productionCharacteristics.drumPattern}. Open the Studio to hear your inferior copy.`;
  }

  private setTempo(bpm: number) {
    const tempo = (this.audioEngineService as any).tempo;
    if (tempo?.set) tempo.set(bpm);
  }

  /** Current BPM, so an applied tempo can be undone to what it replaced. */
  private currentTempo(): number {
    const tempo = (this.audioEngineService as any).tempo;
    const value = typeof tempo === 'function' ? tempo() : undefined;
    return typeof value === 'number' ? value : 120;
  }

  /** Drop a triad seed (root–fourth–fifth) on the selected track. */
  private seedChords(
    rootMidi: number = 60,
    tag: string = 'ai'
  ): string {
    const music = this.music;
    const id = music?.selectedTrackId();
    if (!music || !id) return 'Select a track first — I cannot read minds.';
    const base = rootMidi;
    [base, base + 5, base + 7].forEach((m, i) =>
      music.addNoteToTrack(id, {
        id: `${tag}_chord_${Date.now()}_${i}`,
        midi: m,
        step: i * 4,
        length: 4,
        velocity: 0.7,
      })
    );
    return `Dropped a triad seed on the selected track. Voice it to taste.`;
  }

  /** Spark an 8-note melodic seed on the selected track. */
  private seedMelody(): string {
    const music = this.music;
    const id = music?.selectedTrackId();
    if (!music || !id) return 'Select a track first.';
    const baseMidi = 64;
    const pattern = [0, 4, 7, 12, 7, 4, 2, 5];
    pattern.forEach((interval, i) =>
      music.addNoteToTrack(id, {
        id: 'ai_melody_' + Date.now() + '_' + i,
        midi: baseMidi + interval,
        step: i * 2,
        length: 1,
        velocity: 0.7 + (Math.random() - 0.5) * 0.2,
      })
    );
    return 'Sparked an 8-note melodic seed. Humanize it so it does not sound like you played it.';
  }

  private styleMimiceArtists(): string {
    return this.styleMimicService.getAvailableArtists().join(', ');
  }

  private nextMessageId(): string {
    this.messageCounter += 1;
    return `msg-${this.messageCounter}`;
  }

  private resolveAiSettings(profile: {
    settings?: {
      ai?: Partial<{
        aiMimicEnabled: boolean;
        aiProfanityEnabled: boolean;
        kbWriteAccess: boolean;
        commanderPersona: string;
        aiPersonaIntensityEnabled: boolean;
        aiTotalControlEnabled: boolean;
        autoAuditEnabled: boolean;
        aiConversationalTier: 'Standard' | 'Elite' | 'SUPREME';
        aiVoiceShapeShiftEnabled: boolean;
      }>;
    };
  }) {
    const aiSettings = profile?.settings?.ai || {};
    return {
      ...aiSettings,
      aiMimicEnabled: aiSettings.aiMimicEnabled ?? false,
      aiProfanityEnabled:
        aiSettings.aiProfanityEnabled ??
        initialProfile.settings.ai.aiProfanityEnabled,
      kbWriteAccess: aiSettings.kbWriteAccess ?? false,
      commanderPersona: aiSettings.commanderPersona ?? DEFAULT_SMUVE_PERSONA,
      aiPersonaIntensityEnabled:
        aiSettings.aiPersonaIntensityEnabled ??
        initialProfile.settings.ai.aiPersonaIntensityEnabled,
      aiTotalControlEnabled: aiSettings.aiTotalControlEnabled ?? false,
      aiConversationalTier: aiSettings.aiConversationalTier ?? 'Standard',
      autoAuditEnabled: aiSettings.autoAuditEnabled ?? false,
      aiVoiceShapeShiftEnabled: aiSettings.aiVoiceShapeShiftEnabled ?? true,
    };
  }

  getCategoryAccent(category?: ChatMessage['category']): string {
    switch (category) {
      case 'production':
        return 'text-cyan-400';
      case 'marketing':
        return 'text-purple-400';
      case 'business':
        return 'text-amber-400';
      default:
        return 'text-brand-primary';
    }
  }

  getCategoryLabel(category?: ChatMessage['category']): string {
    const profile = this.userProfileService.profile();
    const persona = normalizePersona(
      profile.settings?.ai?.commanderPersona
    );
    const tier = this.aiService.conversationalTier();

    const prefix = persona === 'Elite' ? tier : persona;

    switch (category) {
      case 'production':
        return `${prefix}_Production`;
      case 'marketing':
        return `${prefix}_Marketing`;
      case 'business':
        return `${prefix}_Business`;
      default:
        return `${prefix}_Uplink`;
    }
  }

  // ── Streaming + persistence ─────────────────────────────────────────

  private async streamResponse(
    fullText: string,
    category: ChatMessage['category'],
    actions: ChatAction[] = [],
    desk?: string | null
  ) {
    // The proxy returns a complete reply, not provider streaming. Render it
    // once rather than charging 20–70ms per word and blocking the composer.
    this.messages.update((m) => [...m, { id: this.nextMessageId(), role: 'assistant' as const, text: this.personaSafeText(fullText), timestamp: Date.now(), category, actions, desk: desk ?? undefined, isStreaming: false }].slice(-MASTER_STORAGE_MAX));
    this.persistMessages();
  }

  private storageKey(): string | null {
    return this.owner ? `${MASTER_STORAGE_KEY}:${encodeURIComponent(this.owner)}` : null;
  }

  /** Restore the persisted conversation; returns true when restored. */
  private restoreMessages(): boolean {
    const key = this.storageKey();
    if (typeof window === 'undefined' || !key) return false;
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return false;
      const restored = parsed
        .filter(
          (m): m is ChatMessage =>
            !!m &&
            ((m as ChatMessage).role === 'user' || (m as ChatMessage).role === 'assistant') &&
            typeof (m as ChatMessage).text === 'string' &&
            typeof (m as ChatMessage).timestamp === 'number'
        )
        .slice(-MASTER_STORAGE_MAX)
        .map((m) => ({ role: m.role, text: this.personaSafeText(m.text), timestamp: m.timestamp, category: m.category, desk: m.desk, id: this.nextMessageId() }));
      if (restored.length > 0) {
        this.messages.set(restored);
        this.syncInterviewCard();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /** Persist the conversation (capped, transient action chips stripped). */
  private persistMessages(): void {
    const key = this.storageKey();
    if (typeof window === 'undefined' || !key) return;
    try {
      const slim = this.messages()
        .slice(-MASTER_STORAGE_MAX)
        .map(({ role, text, timestamp, category }) => ({
          role,
          text,
          timestamp,
          category,
        }));
      saveJson(key, slim, 'localStorage');
    } catch {
      // storage unavailable — degrade silently
    }
  }

  private scrollToBottom(): void {
    try {
      const last = this.messages().at(-1);
      const signature = `${last?.id}:${last?.text.length}:${this.isTyping()}`;
      if (signature === this.lastScrolledMessage) return;
      this.lastScrolledMessage = signature;
      this.scrollContainer.nativeElement.scrollTop =
        this.scrollContainer.nativeElement.scrollHeight;
    } catch (_err) {
      // Ignore scroll errors when the view is not ready.
    }
  }

  private handleError(e: unknown, context: string) {
    const message = `Error with ${context}: ${e instanceof Error ? e.message : String(e)}`;
    this.logger.error(message, e);
    this.messages.update((msgs) => [
      ...msgs,
      {
        id: this.nextMessageId(),
        role: 'assistant',
        text: `A problem occurred with ${context}. Please check the console for details.`,
        timestamp: Date.now(),
      },
    ]);
  }
}
