import { Injectable, Injector, inject } from '@angular/core';
import {
  MusicManagerService,
  TrackNote,
  TrackModel,
} from './music-manager.service';
import { AudioEngineService } from './audio-engine.service';
import { SpeechSynthesisService } from './speech-synthesis.service';
import { UserProfileService } from './user-profile.service';
import { readArtistProfile } from './artist-profile-read';
import {
  InstrumentPreset,
  InstrumentsService,
  PresetSample,
  scheduleOfflinePresetSample,
} from './instruments.service';
import { beatPackForGenre } from './beat-sample-packs';
import type { CompositionCoreService } from '../composer/composition-core.service';
import type { ComponentKind, Composition } from '../composer/composer.types';
import { comparePasses } from '../composer/composition-compare';

/**
 * Chat Music Command Engine — S.M.U.V.E 2.0's chat-driven music surface.
 *
 * Turns natural-language and slash input into real Studio edits:
 *   "make a beat at 140 in C minor"  → drums + bass + chords + melody tracks
 *   "play C - Am - F - G"            → chord progression on the chords track
 *   "drop some drums" / "bassline in A minor" / "melody in E major"
 *   "preview" / "play it"            → offline-rendered audition through the engine
 *   "stop"                           → halts preview playback
 *   "undo"                           → restores the previous track state
 *   "set tempo 90"                   → locks the transport BPM
 *
 * Every mutating command pushes a snapshot (affected track notes + tempo) onto
 * an undo stack, so `undo` is always safe. Results are written in short,
 * speak-friendly sentences so the chatbot's voice layer reads them aloud.
 */

export type ChatMusicActionId =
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
  | 'composer-audition-b';

export interface ChatMusicAction {
  id: ChatMusicActionId;
  label: string;
  /** E.g. the exact pass id a load action targets. */
  data?: string;
}

export interface ChatMusicResult {
  content: string;
  actions: ChatMusicAction[];
  /** Sample-library shelf a generated beat was built from. */
  packLabel?: string;
}

export interface ComposeIntent {
  component: ComponentKind;
  /** The artist's own words, passed through as creative direction. */
  brief: string;
}

export type CompositionHistoryIntent =
  | { kind: 'list' }
  /** Positive offsets move to older readings; negative to newer. */
  | { kind: 'relative'; offset: number }
  /** 1-based, newest first. */
  | { kind: 'index'; index: number };

export type CompareSelector =
  | { kind: 'index'; index: number }
  | { kind: 'relative'; offset: number }
  | { kind: 'title'; query: string };

export interface ComposeCompareIntent {
  a: CompareSelector;
  b: CompareSelector;
}

export interface ChatMusicOptions {
  /** When true, the confirmation is also spoken via SpeechSynthesisService. */
  speak?: boolean;
}

interface UndoEntry {
  label: string;
  tempo?: number;
  notes: { trackId: string; notes: TrackNote[] }[];
  /** Track instruments the command swapped, so undo restores the old patch. */
  instruments?: { trackId: string; instrumentId: string }[];
  /** Tracks created by this command, so undo can remove them again. */
  createdTrackIds?: string[];
  /** Selection before the command changed it by creating a track. */
  selectedTrackId?: string | null;
}

/** Instrument family of a note, so the preview keeps its timbre. */
type NoteVoice = 'kick' | 'snare' | 'hat' | 'perc' | 'bass' | 'chords' | 'melody';

interface NoteEvent {
  midi: number;
  start: number; // seconds
  duration: number; // seconds
  velocity: number;
  voice: NoteVoice;
  /** Studio preset backing the track, so the preview can play its sample. */
  presetId: string;
}

// ── Music theory helpers ────────────────────────────────────────────────────

const NOTE_INDEX: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Chord quality → semitone intervals from the root. */
const CHORD_INTERVALS: Record<string, number[]> = {
  '': [0, 4, 7],
  maj: [0, 4, 7],
  major: [0, 4, 7],
  M: [0, 4, 7],
  m: [0, 3, 7],
  min: [0, 3, 7],
  minor: [0, 3, 7],
  maj7: [0, 4, 7, 11],
  M7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  min7: [0, 3, 7, 10],
  '7': [0, 4, 7, 10],
  dom7: [0, 4, 7, 10],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  '5': [0, 7],
  power: [0, 7],
};

interface ParsedKey {
  root: number; // 0-11
  minor: boolean;
  label: string;
}

interface ParsedChord {
  root: number; // 0-11
  intervals: number[];
  label: string;
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

/** Recognized names are normalized for groove selection; unknown names retain their label and use a neutral pocket. */
const GENRE_ALIASES: Array<{ alias: string; genre: string }> = [
  { alias: 'drum and bass', genre: 'drum and bass' },
  { alias: 'dnb', genre: 'drum and bass' },
  { alias: 'd&b', genre: 'drum and bass' },
  { alias: 'jersey club', genre: 'jersey club' },
  { alias: 'uk garage', genre: 'uk garage' },
  { alias: 'afro house', genre: 'afro house' },
  { alias: 'deep house', genre: 'deep house' },
  { alias: 'future bass', genre: 'future bass' },
  { alias: 'new jack swing', genre: 'new jack swing' },
  { alias: 'bossa nova', genre: 'bossa nova' },
  { alias: 'k-pop', genre: 'k-pop' },
  { alias: 'j-pop', genre: 'j-pop' },
  { alias: 'hyperpop', genre: 'hyperpop' },
  { alias: 'synthwave', genre: 'synthwave' },
  { alias: 'cloud rap', genre: 'cloud rap' },
  { alias: 'emo rap', genre: 'emo rap' },
  { alias: 'uk drill', genre: 'uk drill' },
  { alias: 'jersey drill', genre: 'jersey drill' },
  { alias: 'soca', genre: 'soca' },
  { alias: 'gqom', genre: 'gqom' },
  { alias: 'highlife', genre: 'highlife' },
  { alias: 'bossa nova', genre: 'bossa nova' },
  { alias: 'cumbia', genre: 'cumbia' },
  { alias: 'flamenco', genre: 'flamenco' },
  { alias: 'tango', genre: 'tango' },
  { alias: 'worship', genre: 'worship' },
  { alias: 'experimental', genre: 'experimental' },
  { alias: 'new age', genre: 'new age' },
  { alias: 'shoegaze', genre: 'shoegaze' },
  { alias: 'jungle', genre: 'jungle' },
  { alias: 'bhangra', genre: 'bhangra' },
  { alias: 'samba', genre: 'samba' },
  { alias: 'brazilian funk', genre: 'brazilian funk' },
  { alias: 'jersey club', genre: 'jersey club' },
  { alias: 'uk garage', genre: 'uk garage' },
  { alias: 'boom bap', genre: 'boom bap' },
  { alias: 'neo soul', genre: 'neo soul' },
  { alias: 'alt country', genre: 'alt country' },
  { alias: 'alternative rock', genre: 'alternative rock' },
  { alias: 'indie rock', genre: 'indie rock' },
  { alias: 'hard rock', genre: 'hard rock' },
  { alias: 'heavy metal', genre: 'heavy metal' },
  { alias: 'afrobeats', genre: 'afrobeats' },
  { alias: 'afrobeat', genre: 'afrobeats' },
  { alias: 'amapiano', genre: 'amapiano' },
  { alias: 'reggaeton', genre: 'reggaeton' },
  { alias: 'dancehall', genre: 'dancehall' },
  { alias: 'classical', genre: 'classical' },
  { alias: 'orchestral', genre: 'orchestral' },
  { alias: 'ambient', genre: 'ambient' },
  { alias: 'shoegaze', genre: 'shoegaze' },
  { alias: 'breakbeat', genre: 'breakbeat' },
  { alias: 'dubstep', genre: 'dubstep' },
  { alias: 'grime', genre: 'grime' },
  { alias: 'phonk', genre: 'phonk' },
  { alias: 'drill', genre: 'drill' },
  { alias: 'gospel', genre: 'gospel' },
  { alias: 'country', genre: 'country' },
  { alias: 'bluegrass', genre: 'bluegrass' },
  { alias: 'reggae', genre: 'reggae' },
  { alias: 'salsa', genre: 'salsa' },
  { alias: 'bachata', genre: 'bachata' },
  { alias: 'latin', genre: 'latin' },
  { alias: 'jazz', genre: 'jazz' },
  { alias: 'swing', genre: 'jazz' },
  { alias: 'funk', genre: 'funk' },
  { alias: 'disco', genre: 'disco' },
  { alias: 'house', genre: 'house' },
  { alias: 'techno', genre: 'techno' },
  { alias: 'trance', genre: 'trance' },
  { alias: 'electronic', genre: 'electronic' },
  { alias: 'r&b', genre: 'r&b' },
  { alias: 'rnb', genre: 'r&b' },
  { alias: 'soul', genre: 'soul' },
  { alias: 'rock', genre: 'rock' },
  { alias: 'metal', genre: 'metal' },
  { alias: 'punk', genre: 'punk' },
  { alias: 'pop', genre: 'pop' },
  { alias: 'hip hop', genre: 'hip hop' },
  { alias: 'hiphop', genre: 'hip hop' },
  { alias: 'rap', genre: 'hip hop' },
  { alias: 'trap', genre: 'trap' },
  { alias: 'lo-fi', genre: 'lofi' },
  { alias: 'lo fi', genre: 'lofi' },
  { alias: 'lofi', genre: 'lofi' },
  { alias: 'folk', genre: 'folk' },
  { alias: 'acoustic', genre: 'acoustic' },
];

/** Roman numeral → scale degree (0-indexed) + implied quality. */
const NUMERAL_DEGREE: Record<string, number> = {
  I: 0,
  II: 1,
  III: 2,
  IV: 3,
  V: 4,
  VI: 5,
  VII: 6,
};

@Injectable({ providedIn: 'root' })
export class ChatMusicCommandEngineService {
  private injector = inject(Injector);
  private music = inject(MusicManagerService);
  private audio = inject(AudioEngineService);
  private speech = inject(SpeechSynthesisService);
  private profileService = inject(UserProfileService, { optional: true });
  private instruments = inject(InstrumentsService);

  /** Decoded factory samples, shared across previews of the same preset. */
  private readonly sampleCache = new Map<string, AudioBuffer>();

  private currentProfile() {
    return this.profileService?.profile() ?? null;
  }

  /**
   * The artist's committed genre. The untouched default is not an answer, so a
   * new profile falls back to the session's neutral beat pack instead of being
   * told its beat is Hip Hop.
   */
  private committedGenre(): string | undefined {
    return readArtistProfile(this.currentProfile()).genre || undefined;
  }

  private readonly undoStack: UndoEntry[] = [];
  private generationCounter = 0;
  /**
   * Rotates the musical choices (groove fill, bass shape, progression, hook,
   * fallback key) so no two readings of a beat come out the same.
   */
  private beatVariation = 0;
  private pendingClear: { input: string; state: string; expires: number } | null = null;

  /** Last mutation label — used by preview()/undo() messaging. */
  private lastCommandLabel = '';

  /**
   * Pure screen for whether the music router would claim this text: the
   * composition intents or the slash/natural command families. It never
   * mutates the session and ignores pending confirmations, so the chatbot can
   * keep music requests out of interview answer capture.
   */
  isMusicRequest(input: string): boolean {
    const trimmed = (input || '').trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase().replace(/\s+/g, ' ');
    if (
      this.detectCompositionCompareIntent(trimmed) ||
      this.detectCompositionHistoryIntent(trimmed) ||
      this.detectComposeIntent(trimmed)
    ) {
      return true;
    }
    if (
      !lower.startsWith('/') &&
      /^(?:what|why|how|when|where|which|who|explain|teach|tell|discuss|should|could|can|do|does|is|are|i\s+(?:want to know|wonder)|don['’]?t|do not)\b/.test(
        lower
      )
    ) {
      return false;
    }
    if (
      /^(?:play|make|drop|give me)\s+(?:the\s+)?(?:mixer|console|studio|master|track list)\b/.test(
        lower
      )
    ) {
      return false;
    }
    if (
      /^\/(?:music|make|drums?|bass(?:line)?|chords|melody|tempo|bpm)(?:\s|$)/.test(
        lower
      )
    ) {
      return true;
    }
    if (
      /^\/(?:preview|play|stop|undo)(?:\s+(?:it|music))?$/.test(lower) ||
      /^\/clear[- ]music$/.test(lower)
    ) {
      return true;
    }
    if (
      /^(?:preview(?: it)?|play (?:it|that|the beat|my beat|the track|the music)|let me hear it|hear it|stop(?: the music| playback| the beat)?|cut the sound)$/.test(
        lower
      ) ||
      /^(?:undo(?: that| last| it)?|take that back)$/.test(lower)
    ) {
      return true;
    }
    const creationLead =
      /^(?:make|create|build|play|drop|cook up|give me|add|write|set|tempo|bass(?:line)?|bass line|chords?|progression|melody|lead line|riff|drums?|clear|wipe|erase)\b/.test(
        lower
      );
    const musicNoun =
      /\b(?:beat|beats|banger|loop|track|idea|vibe|instrumental|drums?|bass|bassline|bass line|chords?|progression|melody|lead line|riff|tempo|bpm|music|pattern|notes)\b/.test(
        lower
      );
    if (creationLead && musicNoun) return true;
    if (
      /^(?:play|play the chords|give me)\s+/.test(lower) &&
      /(?:^|\s)[a-g](?:#|b)?(?:\s*(?:major|maj|minor|min|m))?(?:\s|$)/.test(
        lower
      )
    ) {
      return true;
    }
    return /(?:clear|wipe|erase)\s+(?:the\s+)?(?:music|pattern|tracks|notes)/.test(
      lower
    );
  }

  /**
   * Parse + execute a chat message. Returns null when the message is not a
   * music command so the chatbot can fall through to its other intents.
   */
  tryExecute(input: string, options?: ChatMusicOptions): ChatMusicResult | null {
    const trimmed = (input || '').trim();
    if (!trimmed) return null;

    const lower = trimmed.toLowerCase();
    if (/^(?:no|cancel|\/cancel)$/.test(lower) && this.pendingClear) {
      this.pendingClear = null;
      return { content: 'Cancelled. The notes stay.', actions: [] };
    }
    if (/^(?:yes|confirm|\/confirm)$/.test(lower) && this.pendingClear) {
      const pending = this.pendingClear;
      this.pendingClear = null;
      if (pending.expires < Date.now() || pending.state !== this.mutationState() || this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) {
        return { content: 'Confirmation expired or the session/authority changed. Request the clear again.', actions: [] };
      }
      return this.clearMusic();
    }
    this.pendingClear = null;
    // A question or discussion is never authorization to edit a session.
    if (!lower.startsWith('/') && /^(?:what|why|how|when|where|which|who|explain|teach|tell|discuss|should|could|can|do|does|is|are|i\s+(?:want to know|wonder)|don['’]?t|do not)\b/.test(lower)) return null;
    if (/^(?:play|make|drop|give me)\s+(?:the\s+)?(?:mixer|console|studio|master|track list)\b/.test(lower)) return null;
    const musicIntent = /^\/(?:make|drums?|bass(?:line)?|chords|melody|tempo|bpm|clear[- ]music)(?:\s|$)/.test(lower)
      || (/^(?:make|create|build|play|drop|cook up|give me|add|write|set|tempo|bass(?:line)?|chords|melody|drums|clear|wipe|erase)\b/.test(lower) && /\b(?:beat|beats|drums?|bass|bassline|chords?|progression|melody|riff|tempo|bpm|music|pattern|notes)\b/.test(lower));
    const observational = /^(?:\/)?(?:preview(?: it)?|play (?:it|that|the beat|my beat|the track|the music)|let me hear it|hear it|stop(?: the music| playback| the beat| music)?|cut the sound|music(?: help| \?)?)$/.test(lower);
    if (musicIntent && !observational && this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) {
      return { content: 'Full-Control Mode is off. Enable it in Settings → AI before I change music. Ask a question for advice instead.', actions: [] };
    }
    if (/^(?:\/clear[- ]music|(?:clear|wipe|erase)\s+(?:the\s+)?(?:music|pattern|tracks|notes))(?:\s|$)/.test(lower)) {
      this.pendingClear = { input: trimmed, state: this.mutationState(), expires: Date.now() + 60_000 };
      return { content: 'Clear the music-track notes? Type /confirm within 60 seconds or /cancel. No notes changed yet.', actions: [] };
    }
    const slash = this.trySlashCommand(trimmed);
    if (slash) {
      if (options?.speak) this.announce(slash.content);
      return slash;
    }

    const natural = this.tryNaturalCommand(trimmed);
    if (natural) {
      if (options?.speak) this.announce(natural.content);
      return natural;
    }
    return null;
  }

  // ── Public action surface (used by chatbot one-tap chips) ─────────────────

  preview(): ChatMusicResult {
    const events = this.collectLastEvents();
    if (events.length === 0) {
      return {
        content:
          'Nothing to preview yet — make a beat, drop some drums, or play a chord progression first.',
        actions: [{ id: 'music-help', label: 'Music commands' }],
      };
    }
    const bpm = this.currentTempo();
    if (!window.OfflineAudioContext) {
      return {
        content:
          'Preview engine offline — open the Studio for playback, or say "undo" to rewind instead.',
        actions: [{ id: 'music-undo', label: 'Undo' }],
      };
    }
    // Render off the main thread, then audition through the monitor gain.
    void this.renderToBuffer(events, bpm)
      .then((buffer) => this.audio.playAudition(buffer))
      .catch(() => undefined);
    return {
      content: `Previewing the ${this.lastCommandLabel || 'session'} — ${events.length} notes at ${bpm} BPM. Listen close.`,
      actions: [
        { id: 'music-stop', label: 'Stop' },
        { id: 'music-undo', label: 'Undo' },
      ],
    };
  }

  stop(): ChatMusicResult {
    this.audio.stopAudition();
    return {
      content: 'Playback halted. Silence restored.',
      actions: [{ id: 'music-preview', label: 'Preview' }],
    };
  }

  undo(): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. Enable it before undoing session edits.', actions: [] };
    const entry = this.undoStack.pop();
    if (!entry) {
      return {
        content: 'Nothing to undo — the history is clean.',
        actions: [],
      };
    }
    // A command that created tracks must remove those tracks as part of its
    // own undo transaction. Otherwise "undo" leaves empty Drums/Bass/etc.
    // channels behind and the assistant falsely claims the session is exact.
    if (entry.createdTrackIds?.length) {
      const created = new Set(entry.createdTrackIds);
      this.music.tracks.update((ts) => ts.filter((track) => !created.has(track.id)));
    }
    for (const change of entry.instruments ?? []) {
      this.music.setInstrument(change.trackId, change.instrumentId);
    }
    for (const snap of entry.notes) {
      this.music.tracks.update((ts) =>
        ts.map((t) =>
          t.id === snap.trackId ? { ...t, notes: [...snap.notes] } : t
        )
      );
    }
    if (entry.tempo !== undefined) {
      this.music.engine.tempo.set(entry.tempo);
    }
    if (entry.selectedTrackId !== undefined) {
      this.music.selectedTrackId.set(entry.selectedTrackId);
    }
    this.lastCommandLabel = entry.label;
    return {
      content: `Undone: ${entry.label}. The session is exactly as it was before — don't make me do that again.`,
      actions: [{ id: 'music-preview', label: 'Preview' }],
    };
  }

  help(): ChatMusicResult {
    return {
      content: [
        '🎛 CHAT MUSIC ENGINE — say it, I build it:',
        '  • "make a beat at 140 in C minor" — full kit: drums, bass, chords, melody',
        '  • "play C - Am - F - G" — chord progression',
        '  • "drop some drums" / "bassline in A minor" / "melody in E major"',
        '  • "/compose" or "/compose bassline" — write from your committed genre, mid-session',
        '  • "go back to the previous reading" — restore an earlier pass',
        '  • "compare pass 1 and pass 3" — A/B two readings without restoring',
        '  • "set tempo 90" — lock the BPM',
        '  • "preview" / "play it" — hear what I made',
        '  • "undo" — rewind the last edit',
        '  • "stop" — cut playback',
        '',
        'Slash forms: /compose, /compose melody, /compose history, /compose restore 2, /make, /drums, /bass, /chords, /melody, /tempo 128, /preview, /undo, /stop.',
      ].join('\n'),
      actions: [{ id: 'music-preview', label: 'Preview' }],
    };
  }

  // ── Composition comparison ────────────────────────────────────────────────

  /**
   * Recognizes "compare pass 1 and 3", "/compose compare 2 4" and named asks.
   * Comparison never restores; it only reports what moved.
   */
  detectCompositionCompareIntent(text: string): ComposeCompareIntent | null {
    const lower = text.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!lower) return null;
    if (/^(?:what|why|how|when|where|which|who|explain|teach|tell|discuss|should|could|can|do|does|is|are)\b/.test(lower)) {
      return null;
    }

    let rest: string | null = null;
    if (lower.startsWith('/compose compare ')) {
      rest = lower.slice('/compose compare '.length).trim();
    } else if (/^(?:compare|a\/b)\b/.test(lower)) {
      rest = lower.replace(/^(?:compare|a\/b)\s*/, '').trim();
    }
    if (!rest) return null;

    if (
      /^(?:my\s+)?(?:the\s+)?(?:last|latest)\s+(?:two|2)\s+(?:passes|readings|versions|compositions|arrangements)$/.test(
        rest
      )
    ) {
      return { a: { kind: 'index', index: 2 }, b: { kind: 'index', index: 1 } };
    }

    const pair = rest.match(/^#?(\d+)\s+#?(\d+)$/);
    const parts = pair
      ? [pair[1], pair[2]]
      : rest.split(/\s+(?:and|with|to|vs\.?|against)\s+/i);
    if (parts.length !== 2) return null;

    const a = this.parseCompareSelector(parts[0]);
    const b = this.parseCompareSelector(parts[1]);
    return a && b ? { a, b } : null;
  }

  private parseCompareSelector(raw: string): CompareSelector | null {
    const part = raw.trim().replace(/[?.!,]+$/, '').trim();
    if (!part) return null;

    const quoted = part.match(/^["“'](.+)["”']$/);
    if (quoted) return { kind: 'title', query: quoted[1].trim() };

    const numeric = part.match(
      /^(?:the\s+)?(?:pass|reading|version|composition|arrangement)?\s*#?(\d+)$/
    );
    if (numeric) return { kind: 'index', index: Number(numeric[1]) };

    if (/^(?:the\s+)?(?:current|latest|newest)(?:\s+(?:pass|reading|version|composition|one))?$/.test(part)) {
      return { kind: 'relative', offset: 0 };
    }
    if (/^(?:the\s+)?(?:previous|last|earlier)(?:\s+(?:pass|reading|version|composition|one))?$/.test(part)) {
      return { kind: 'relative', offset: 1 };
    }
    if (/^(?:the|my|current|latest|newest|previous|last|earlier)\b/.test(part)) return null;
    if (part.length >= 2) return { kind: 'title', query: part };
    return null;
  }

  /** Reports A/B differences without changing what is on the desk. */
  async compositionCompare(intent: ComposeCompareIntent): Promise<ChatMusicResult> {
    const core = await this.loadCompositionCore();
    if (!core) {
      return { content: 'Composition Core is offline in this build.', actions: [] };
    }
    const history = core.passHistory();
    if (history.length < 2) {
      return {
        content:
          'I need at least two passes from this session to compare. Compose another reading first.',
        actions: [],
      };
    }

    const currentIndex = history.findIndex((pass) => pass.composition === core.current());
    const resolve = (
      selector: CompareSelector
    ): { index: number } | { error: string } => {
      if (selector.kind === 'index') {
        const index = selector.index - 1;
        return index >= 0 && index < history.length
          ? { index }
          : {
              error: `There is no pass ${selector.index}. I kept ${history.length} this session.`,
            };
      }
      if (selector.kind === 'relative') {
        const base = currentIndex >= 0 ? currentIndex : 0;
        const index = base + selector.offset;
        return index >= 0 && index < history.length
          ? { index }
          : { error: 'That reading is outside the history I kept.' };
      }

      const query = selector.query.toLowerCase();
      const matches = history
        .map((pass, index) => ({ pass, index }))
        .filter(({ pass }) => pass.composition.title.toLowerCase().includes(query));
      if (!matches.length) {
        return { error: `No pass title matches “${selector.query}”.` };
      }
      if (matches.length > 1) {
        const list = matches
          .map(({ pass, index }) => `${index + 1}. ${pass.composition.title} (${pass.composition.variation})`)
          .join(', ');
        return {
          error: `“${selector.query}” matches ${matches.length} passes: ${list}. Use numbers instead.`,
        };
      }
      return { index: matches[0].index };
    };

    const a = resolve(intent.a);
    if ('error' in a) return { content: a.error, actions: [] };
    const b = resolve(intent.b);
    if ('error' in b) return { content: b.error, actions: [] };

    const comparison = comparePasses(history[a.index], history[b.index]);
    const brief = (text: string) => (text === '—' ? 'none' : `“${text}”`);
    return {
      content: [
        `🎼 A/B COMPARE — pass ${a.index + 1} vs pass ${b.index + 1}`,
        `A · ${comparison.a.title} (${comparison.a.variation}) · ${comparison.a.bpm} BPM · ${comparison.a.keyLabel} · ${comparison.a.bars} bars`,
        `B · ${comparison.b.title} (${comparison.b.variation}) · ${comparison.b.bpm} BPM · ${comparison.b.keyLabel} · ${comparison.b.bars} bars`,
        `Moved in B: ${comparison.delta.join(' · ')}`,
        `A brief: ${brief(comparison.a.brief)}`,
        `B brief: ${brief(comparison.b.brief)}`,
        'Nothing was restored. Say which pass number you want on the desk.',
      ].join('\n'),
      actions: [
        { id: 'composer-audition-a', label: 'Audition A', data: history[a.index].id },
        { id: 'composer-audition-b', label: 'Audition B', data: history[b.index].id },
        { id: 'composer-load-a', label: 'Load A into Studio', data: history[a.index].id },
        { id: 'composer-load-b', label: 'Load B into Studio', data: history[b.index].id },
        { id: 'composer-open', label: 'Open Composition Core' },
      ],
    };
  }

  /** Auditions one side of a comparison without restoring or loading it. */
  async auditionPass(passId: string): Promise<ChatMusicResult> {
    const core = await this.loadCompositionCore();
    if (!core) {
      return { content: 'Composition Core is offline in this build.', actions: [] };
    }
    const pass = core.passHistory().find((entry) => entry.id === passId);
    if (!pass) {
      return {
        content: 'That pass is no longer in history. Compare again and pick a side.',
        actions: [],
      };
    }
    const audition = await this.loadCompositionAudition();
    if (!audition) {
      return { content: 'Audition playback is unavailable in this browser.', actions: [] };
    }

    await audition.start(pass.composition);
    if (audition.error()) {
      return { content: audition.error()!, actions: [] };
    }
    return {
      content: `Auditioning “${pass.composition.title}” (${pass.composition.variation}). The pass on the desk is untouched.`,
      actions: [],
    };
  }

  /** Loads a specific pass into the Studio without navigating away from chat. */
  async loadPassIntoStudio(passId: string): Promise<ChatMusicResult> {
    const core = await this.loadCompositionCore();
    if (!core) {
      return { content: 'Composition Core is offline in this build.', actions: [] };
    }
    const pass = core.passHistory().find((entry) => entry.id === passId);
    if (!pass) {
      return {
        content: 'That pass is no longer in history. Compare again and pick a side.',
        actions: [],
      };
    }

    core.restorePass(pass);
    const handoff = core.sendToStudio({ navigate: false });
    if (!handoff.trackIds.length) {
      return {
        content: `“${pass.composition.title}” could not be loaded — the Studio may be at its track limit.`,
        actions: [],
      };
    }
    return {
      content: `Loaded “${pass.composition.title}” (${pass.composition.variation}) into the Studio as ${handoff.trackIds.length} track${handoff.trackIds.length === 1 ? '' : 's'}${
        handoff.skipped.length ? `; skipped ${handoff.skipped.join(', ')}` : ''
      }. You are still in the conversation.`,
      actions: [{ id: 'composer-open', label: 'Open Composition Core' }],
    };
  }

  // ── Composition history ───────────────────────────────────────────────────

  /**
   * Recognizes asks for earlier composition readings. Kept separate from
   * generation so "/compose history" can never be mistaken for a new song.
   */
  detectCompositionHistoryIntent(text: string): CompositionHistoryIntent | null {
    const lower = text.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!lower) return null;
    if (/^(?:what|why|how|when|where|which|who|explain|teach|tell|discuss|should|could|can|do|does|is|are)\b/.test(lower)) {
      return null;
    }

    const noun = /\b(?:reading|pass|version|composition|arrangement)s?\b/;

    if (
      /^\/compose\s+(?:history|list|passes|readings)\b/.test(lower) ||
      (/^(?:show|list|display)\b/.test(lower) && /\b(?:history|passes|readings)\b/.test(lower))
    ) {
      return { kind: 'list' };
    }

    const restoreIndex =
      lower.match(/^\/compose\s+(?:restore|load)\s+#?(\d+)$/) ??
      lower.match(
        /^(?:restore|load|bring back|switch to)\s+(?:the\s+)?(?:pass|reading|version|composition|arrangement)\s*#?(\d+)$/
      ) ??
      lower.match(
        /^(?:restore|load|bring back|switch to)\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)\s+(?:pass|reading|version|composition|arrangement)$/
      );
    if (restoreIndex) {
      return { kind: 'index', index: Number(restoreIndex[1]) };
    }

    if (/\b(?:go|take me|step|move)\s+back\b/.test(lower) && noun.test(lower)) {
      return { kind: 'relative', offset: this.historyCount(lower) ?? 1 };
    }
    if (/\b(?:\d+|one|two|three|four|five|six|seven|eight|nine)\s+(?:readings|passes|versions|compositions|arrangements)\s+back\b/.test(lower)) {
      return { kind: 'relative', offset: this.historyCount(lower) ?? 1 };
    }
    if (/\b(?:previous|last|earlier)\s+(?:reading|pass|version|composition|arrangement)\b/.test(lower)) {
      return { kind: 'relative', offset: this.historyCount(lower) ?? 1 };
    }
    if (
      (/\b(?:go|take me|step|move)\s+forward\b/.test(lower) && noun.test(lower)) ||
      /\b(?:next|following|newer)\s+(?:reading|pass|version|composition|arrangement)\b/.test(lower)
    ) {
      return { kind: 'relative', offset: -(this.historyCount(lower) ?? 1) };
    }
    return null;
  }

  /** "two" in "go back two readings" also lands here; defaults to one. */
  private historyCount(text: string): number | null {
    const numeric =
      text.match(/\b(\d+)\s+(?:readings|passes|versions|compositions|arrangements)\b/) ??
      text.match(/\bback\s+(\d+)\b/);
    if (numeric) return Math.max(1, Number(numeric[1]));
    const words: Record<string, number> = {
      one: 1,
      two: 2,
      three: 3,
      four: 4,
      five: 5,
      six: 6,
      seven: 7,
      eight: 8,
      nine: 9,
    };
    const word = text.match(/\b(one|two|three|four|five|six|seven|eight|nine)\b/);
    return word ? words[word[1]] ?? null : null;
  }

  /** Lists or restores a pass without leaving the conversation. */
  async compositionHistory(intent: CompositionHistoryIntent): Promise<ChatMusicResult> {
    const core = await this.loadCompositionCore();
    if (!core) {
      return { content: 'Composition Core is offline in this build.', actions: [] };
    }
    const history = core.passHistory();
    if (!history.length) {
      return {
        content:
          'No passes in history yet. Ask me to compose a song or a step first, then I can take you back.',
        actions: [],
      };
    }

    const currentIndex = history.findIndex((pass) => pass.composition === core.current());
    if (intent.kind === 'list') {
      return {
        content: [
          `🎼 PASS HISTORY — ${history.length} kept on this device`,
          ...history.map(
            (pass, index) =>
              `${index === currentIndex ? '▸' : ' '} ${index + 1}. ${pass.composition.title} — ${pass.composition.variation}, ${pass.composition.bpm} BPM${pass.brief ? ` · “${this.shortBrief(pass.brief)}”` : ''}`
          ),
          'Say "go back to the previous reading" or "/compose restore 2".',
        ].join('\n'),
        actions: [{ id: 'composer-open', label: 'Open Composition Core' }],
      };
    }

    const targetIndex =
      intent.kind === 'index'
        ? intent.index - 1
        : (currentIndex >= 0 ? currentIndex : -1) + intent.offset;
    if (targetIndex < 0) {
      return {
        content: 'That is already the newest reading on the desk. Ask for a new variation instead.',
        actions: [],
      };
    }
    if (targetIndex >= history.length) {
      return {
        content: `I only kept ${history.length} pass${history.length === 1 ? '' : 'es'} this session — that is further back than I can take you.`,
        actions: [],
      };
    }

    const target = history[targetIndex];
    core.restorePass(target);
    return {
      content: `Restored pass ${targetIndex + 1} of ${history.length} — the ${target.composition.variation} reading.\n${this.describeComposition(target.composition)}`,
      actions: [
        { id: 'composer-audition', label: 'Audition' },
        { id: 'composer-load', label: 'Load into Studio' },
        { id: 'composer-open', label: 'Open Composition Core' },
      ],
    };
  }

  private shortBrief(brief: string): string {
    const clean = brief.replace(/\s+/g, ' ').trim();
    return clean.length > 46 ? `${clean.slice(0, 45)}…` : clean;
  }

  // ── Composition Core (genre-locked) ───────────────────────────────────────

  /**
   * Recognizes `/compose …` and explicit asks like "write me a bassline in my
   * genre". A bare "compose" means a complete song. Questions and general
   * discussion never generate — the chatbot answers those.
   *
   * Parsing stays in this eagerly-loaded service so the composer engine (and
   * its 66-genre atlas) is only fetched when an artist actually composes.
   */
  detectComposeIntent(text: string): ComposeIntent | null {
    const lower = text.toLowerCase().replace(/\s+/g, ' ').trim();
    let component: ComponentKind | null = null;

    if (lower === '/compose' || lower === '/compose song' || lower === '/compose full song') {
      component = 'full-song';
    } else if (lower.startsWith('/compose ')) {
      component = this.componentFromWords(lower.slice(9)) ?? 'full-song';
    } else if (/^compose\b/.test(lower)) {
      component = this.componentFromWords(lower.replace(/^compose/, '')) ?? 'full-song';
    } else if (
      /\b(?:write|make|build|generate|give me)\b.*\b(?:complete|full|whole)\s+(?:song|arrangement|instrumental|track)\b/.test(lower)
    ) {
      component = 'full-song';
    } else if (
      /\b(?:write|make|build|generate|give me)\b.*\b(?:bassline|melody|chords?|drum pattern|drums|kick|hats|snare|percussion|arp|loop|transition|counter[- ]melody)\b.*\b(?:my genre|my sound|my profile|my style|for me)\b/.test(lower)
    ) {
      component = this.componentFromWords(lower);
    }

    return component ? { component, brief: text.trim() } : null;
  }

  private componentFromWords(text: string): ComponentKind | null {
    const words = text.toLowerCase();
    if (/\b(?:arrangement|arrange|structure|form)\b/.test(words)) return 'arrangement';
    if (/\b(?:bassline|bass line|bass)\b/.test(words)) return 'bassline';
    if (/\b(?:counter[- ]melody|countermelody)\b/.test(words)) return 'counter-melody';
    if (/\b(?:melody|topline|hook|lead line|riff)\b/.test(words)) return 'melody';
    if (/\b(?:chords?|progression|harmony)\b/.test(words)) return 'chords';
    if (/\b(?:arp|arpeggio)\b/.test(words)) return 'arp';
    if (/\b(?:kick|808|sub hit)\b/.test(words)) return 'kick';
    if (/\b(?:snare|clap)\b/.test(words)) return 'snare';
    if (/\b(?:hats?|hi[- ]?hats?|shaker)\b/.test(words)) return 'hats';
    if (/\b(?:percussion|perc|toms?|ride|congas?)\b/.test(words)) return 'percussion';
    if (/\b(?:drums?|drum pattern|groove)\b/.test(words)) return 'drums';
    if (/\b(?:loop|8[- ]bar loop|loop pass)\b/.test(words)) return 'loop';
    if (/\b(?:transition|riser|build|fill|turnaround)\b/.test(words)) return 'transition';
    if (/\b(?:song|track|beat|instrumental|full pass|whole thing|complete)\b/.test(words)) return 'full-song';
    return null;
  }

  private async loadCompositionAudition(): Promise<{
    playing: () => boolean;
    error: () => string | null;
    stop: () => void;
    toggle: (composition: Composition) => Promise<void>;
    start: (composition: Composition) => Promise<void>;
  } | null> {
    try {
      const module = await import('../composer/composition-audition.service');
      return this.injector.get(module.CompositionAuditionService, null);
    } catch {
      return null;
    }
  }

  /** Loads the composition engine only when a pass is actually requested. */
  private async loadCompositionCore(): Promise<CompositionCoreService | null> {
    try {
      const module = await import('../composer/composition-core.service');
      return this.injector.get(module.CompositionCoreService, null);
    } catch {
      return null;
    }
  }

  /** Builds the pass on demand, loading the composition engine lazily. */
  async compose(component: ComponentKind, brief = ''): Promise<ChatMusicResult> {
    const core = await this.loadCompositionCore();
    if (!core) {
      return {
        content: 'Composition Core is offline in this build, so I cannot write that pass.',
        actions: [],
      };
    }
    const gate = core.gate();
    if (!gate.ready) {
      return {
        content: [
          '🔒 I do not write for an unread artist. The Composition Core stays locked until the profile is committed:',
          ...gate.blockers.map((blocker) => `  • ${blocker.label} — ${blocker.detail}`),
          'Commit the profile, then ask again.',
        ].join('\n'),
        actions: [],
      };
    }

    core.ensureGenreSelected();
    if (brief) core.setBrief(brief);
    const composition = core.generateStep(component);
    if (!composition) {
      return {
        content: core.error() ?? 'That pass did not generate. Try again.',
        actions: [],
      };
    }
    return {
      content: this.describeComposition(composition),
      actions: [
        { id: 'composer-audition', label: 'Audition' },
        { id: 'composer-load', label: 'Load into Studio' },
        { id: 'composer-open', label: 'Open Composition Core' },
      ],
    };
  }

  /** Short, speak-friendly summary — the score lives in Composition Core. */
  private describeComposition(composition: Composition): string {
    const headline = composition.component === 'full-song'
      ? 'COMPLETE SONG'
      : composition.componentLabel.toUpperCase();
    const form = composition.sections
      .map((section) => `${section.label} ${section.bars}`)
      .join(' → ');
    const parts = composition.parts
      .filter((part) => !part.reference)
      .slice(0, 5)
      .map((part) => `${part.name} (${part.range})`)
      .join(', ');
    const time = `${Math.floor(composition.durationSeconds / 60)}:${String(
      composition.durationSeconds % 60
    ).padStart(2, '0')}`;

    const partCount = composition.parts.filter((part) => !part.reference).length;

    return [
      `🎼 ${headline} — “${composition.title}”`,
      `${composition.genreLabel} · ${composition.bpm} BPM · ${composition.keyLabel} ${composition.modeLabel} · ${composition.grooveName}`,
      `${composition.totalBars} bars · ${time} · ${partCount} part${partCount === 1 ? '' : 's'}`,
      form ? `Form: ${form}` : '',
      parts ? `Pass: ${parts}` : '',
      composition.theory[0] ? `Theory: ${composition.theory[0]}` : '',
      composition.rationale[0] ? `Why: ${composition.rationale[0]}` : '',
      composition.rationale.find((line) => line.startsWith('Brief:')) ?? '',
      'Audition it here, load it into the Studio, or open the Composition Core to shape it. Nothing touched your session yet.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // ── Slash commands ────────────────────────────────────────────────────────

  private trySlashCommand(text: string): ChatMusicResult | null {
    const lower = text.toLowerCase();
    if (lower === '/music' || lower === '/music help' || lower === '/music ?') {
      return this.help();
    }
    if (lower === '/make') {
      return this.createBeat({});
    }
    if (lower.startsWith('/make ')) {
      return this.createBeat(this.parseBeatArgs(lower.slice(6)));
    }
    if (lower === '/drums' || lower === '/drum') {
      return this.createDrums({});
    }
    if (lower.startsWith('/drums ') || lower.startsWith('/drum ')) {
      return this.createDrums({ genre: lower.split(' ')[1] });
    }
    if (lower === '/bass' || lower === '/bassline') {
      return this.createBass({});
    }
    if (lower.startsWith('/bass ') || lower.startsWith('/bassline ')) {
      const arg = lower.split(' ').slice(1).join(' ');
      return this.createBass({ key: arg });
    }
    if (lower === '/chords') {
      return this.createChords({});
    }
    if (lower.startsWith('/chords ')) {
      return this.createChords({ progression: lower.slice(8) });
    }
    if (lower === '/melody') {
      return this.createMelody({});
    }
    if (lower.startsWith('/melody ')) {
      return this.createMelody({ key: lower.slice(8) });
    }
    if (lower === '/tempo' || lower === '/bpm') return { content: 'Use /tempo [40–240 BPM]. No tempo changed.', actions: [] };
    const tempoMatch = lower.match(/^\/(?:tempo|bpm)\s+(\d+(?:\.\d+)?)$/);
    if (tempoMatch) {
      return this.setTempo(Number(tempoMatch[1]));
    }
    if (lower === '/preview' || lower === '/play' || lower === '/play it') {
      return this.preview();
    }
    if (lower === '/stop' || lower === '/stop music') {
      return this.stop();
    }
    if (lower === '/undo') {
      return this.undo();
    }
    if (lower === '/clear-music' || lower === '/clear music') {
      return this.clearMusic();
    }
    return null;
  }

  // ── Natural language commands ─────────────────────────────────────────────

  private tryNaturalCommand(text: string): ChatMusicResult | null {
    const lower = text.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!/^(?:undo|take that back|stop|cut the sound|preview|play|let me hear|hear it|make|create|build|give me|drop|cook up|add|write|set|tempo|chords|progression|drums|bassline|bass line|bass|melody|lead line|riff|clear|wipe|erase)\b/.test(lower)) return null;

    // Undo / stop — short, voice-friendly phrases first.
    if (
      lower === 'undo' ||
      lower === 'undo that' ||
      lower === 'undo last' ||
      lower === 'undo it' ||
      lower === 'take that back'
    ) {
      return this.undo();
    }
    if (
      lower === 'stop' ||
      lower === 'stop the music' ||
      lower === 'stop playback' ||
      lower === 'stop the beat' ||
      lower === 'cut the sound'
    ) {
      return this.stop();
    }
    if (
      lower === 'preview' ||
      lower === 'preview it' ||
      lower === 'play it' ||
      lower === 'play that' ||
      lower === 'play the beat' ||
      lower === 'play my beat' ||
      lower === 'let me hear it' ||
      lower === 'hear it' ||
      lower === 'play the track' ||
      lower === 'play the music'
    ) {
      return this.preview();
    }

    // "play a beat" / "play some drums" / "play bass" / "play some lofi
    // beats" — a request to *create* something, not to navigate or parse
    // harmony. Checked before the chord parser, whose note-letter
    // regex would happily read "bass" as a B chord and "a melody" as an A
    // chord. Anything with an instrument noun routes to the right writer; a
    // request with a style adjective ("lofi beats", "drill beat") still lands
    // on the beat builder.
    const playRequest = lower.match(/^(?:play|make|drop|cook up|give me)\s+(.+)$/);
    if (playRequest && !/^(?:the\s+)?(?:mixer|console|studio|master|track list)/.test(playRequest[1])) {
      const rest = playRequest[1];
      const args = this.parseBeatArgs(rest);
      const isDrumAndBass = /\b(?:drum and bass|d&b)\b/.test(rest);
      if (/\bbass\b/.test(rest) && !isDrumAndBass) return this.createBass(args);
      if (/\bmelod|lead line|riff\b/.test(rest)) return this.createMelody(args);
      if (/\bchord|progression\b/.test(rest)) return this.createChords(args);
      if (/\bdrum/.test(rest) && !isDrumAndBass) return this.createDrums({ genre: args.genre, feel: args.feel });
      if (
        /\b(beat|beats|banger|loop|track|vibe|instrumental)/.test(rest)
      ) {
        return this.createBeat(args);
      }
    }

    // Chord progression playback: "play C - Am - F - G" / "play C major".
    const chordPlay = lower.match(
      /^(?:play|play the chords|give me)\s+(.+)$/
    );
    if (chordPlay) {
      const parsed = this.parseProgression(chordPlay[1]);
      if (parsed.length > 0 && this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. Enable it before changing chords.', actions: [] };
      if (parsed.length > 0) {
        return this.createChords({ progression: chordPlay[1] });
      }
    }

    // Tempo: "set tempo to 128" / "set the tempo 90" / "tempo 128".
    const tempoMatch = lower.match(
      /^(?:set\s+)?(?:the\s+)?tempo\s+(?:to\s+)?(\d{2,3})$/
    );
    if (tempoMatch) {
      const bpm = Number(tempoMatch[1]);
      return this.setTempo(bpm);
    }

    // Beat creation.
    if (
      /^(make|create|build|give me|drop)\s+(me\s+)?(us\s+)?(a\s+|an\s+|some\s+)?(beat|track|banger|loop|idea)/.test(
        lower
      )
    ) {
      return this.createBeat(this.parseBeatArgs(lower));
    }

    // "chords in C minor" / "add some chords" / "give me chords".
    if (/(chords|progression)/.test(lower)) {
      const keyArg = lower.match(/in\s+([a-g](#|b)?(\s*(major|maj|minor|min|m))?)/);
      return this.createChords(
        keyArg ? { key: keyArg[1] } : {}
      );
    }

    // "drums" / "drop some drums".
    if (/(drums|drum pattern|a beat drop)/.test(lower)) {
      return this.createDrums(this.parseBeatArgs(lower));
    }

    // "bassline in A minor" / "bass in E" / "add a bass line".
    if (/(bassline|bass line|bass\b)/.test(lower)) {
      const keyArg = lower.match(/in\s+([a-g](#|b)?(\s*(major|maj|minor|min|m))?)/);
      return this.createBass(keyArg ? { key: keyArg[1] } : {});
    }

    // "melody in E major" / "write me a melody".
    if (/(melody|lead line|riff)/.test(lower)) {
      const keyArg = lower.match(/in\s+([a-g](#|b)?(\s*(major|maj|minor|min|m))?)/);
      return this.createMelody(keyArg ? { key: keyArg[1] } : {});
    }

    // Clear: "clear the music" / "wipe the pattern".
    if (/(clear|wipe|erase)\s+(the\s+)?(music|pattern|tracks|notes)/.test(lower)) {
      return this.clearMusic();
    }

    return null;
  }

  // ── Beat builder ──────────────────────────────────────────────────────────

  private createBeat(args: {
    bpm?: number;
    key?: string;
    genre?: string;
    feel?: string;
  }): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. No music changed.', actions: [] };
    const profile = this.currentProfile();
    const journey = profile?.musicalJourney;
    const blueprint = journey?.musicBlueprint;
    const bpm =
      args.bpm ??
      this.preferredBpm(journey?.preferredBpmRange) ??
      (Number.isFinite(profile?.genreSpecificData?.tempo)
        ? Math.max(40, Math.min(240, profile.genreSpecificData.tempo))
        : this.currentTempo());
    const variation = this.beatVariation++;
    const key =
      this.parseKey(args.key) ??
      this.parseKey(profile?.genreSpecificData?.key) ??
      this.defaultKey(variation);
    const genre = args.genre || this.committedGenre() || 'trap';

    const target = this.music.selectedTrackId();
    const tracks = this.music.tracks();
    const snapshot: UndoEntry = {
      label: `beat in ${key.label} at ${bpm} BPM (${genre})`,
      tempo: this.currentTempo(),
      notes: [],
      createdTrackIds: [],
      selectedTrackId: this.music.selectedTrackId(),
    };

    // The beat is built on the Studio's sample-library shelves, not four fixed
    // synth presets: every role comes from the pack's real instrument ids.
    const pack = beatPackForGenre(genre, variation);
    const drumId = this.ensureTrack(
      tracks,
      'Drums',
      this.presetOr(pack.drums, 'trap-kit-elite', ['drum', 'perc']),
      'drum',
      snapshot
    );
    const bassId = this.ensureTrack(
      tracks,
      'Bass',
      this.presetOr(pack.bass, 'sub-commander', ['bass']),
      'midi',
      snapshot
    );
    const chordId = this.ensureTrack(
      tracks,
      'Chords',
      this.presetOr(pack.chords, 'rhodes-mk2-stage', ['keys', 'piano', 'organ']),
      'midi',
      snapshot
    );
    const melodyId = this.ensureTrack(
      tracks,
      'Melody',
      this.presetOr(pack.melody, 'supersaw-stack', ['lead', 'keys', 'pad']),
      'midi',
      snapshot
    );

    this.music.engine.tempo.set(bpm);

    this.writeDrumPattern(
      drumId,
      genre,
      args.feel || blueprint?.rhythmicFeel || '',
      variation
    );
    this.writeBass(bassId, key, variation);
    this.writeChords(chordId, key, blueprint?.harmonicLanguage || '', variation);
    this.writeMelody(melodyId, key, variation);

    if (target) this.music.selectedTrackId.set(target);

    this.pushUndo(snapshot);
    this.lastCommandLabel = snapshot.label;

    return {
      content: `Beat forged: ${key.label} at ${bpm} BPM, ${genre} energy from the ${pack.label} shelf. Four tracks armed — Drums, Bass, Chords, Melody.${blueprint?.sonicNonNegotiables ? ` Protecting your sonic rule: ${blueprint.sonicNonNegotiables}.` : ''} Say "preview" to hear it or "undo" to scrap it.`,
      packLabel: pack.label,
      actions: [
        { id: 'music-preview', label: 'Preview' },
        { id: 'music-undo', label: 'Undo' },
      ],
    };
  }

  private createDrums(args: { genre?: string; feel?: string }): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. No music changed.', actions: [] };
    const tracks = this.music.tracks();
    const snapshot: UndoEntry = {
      label: 'drum pattern',
      notes: [],
      createdTrackIds: [],
      selectedTrackId: this.music.selectedTrackId(),
    };
    const variation = this.beatVariation++;
    const genre = args.genre || this.committedGenre() || 'trap';
    const pack = beatPackForGenre(genre, variation);
    const drumId = this.ensureTrack(
      tracks,
      'Drums',
      this.presetOr(pack.drums, 'trap-kit-elite', ['drum', 'perc']),
      'drum',
      snapshot
    );
    this.writeDrumPattern(
      drumId,
      genre,
      args.feel || this.currentProfile()?.musicalJourney?.musicBlueprint?.rhythmicFeel || '',
      variation
    );
    this.pushUndo(snapshot);
    this.lastCommandLabel = snapshot.label;
    return {
      content: `Drum pattern locked on the Drums track for ${args.genre || this.committedGenre() || 'your session'} — kick, snare, hats and claps at ${this.currentTempo()} BPM. Say "preview".`,
      actions: [
        { id: 'music-preview', label: 'Preview' },
        { id: 'music-undo', label: 'Undo' },
      ],
    };
  }

  private createBass(args: { key?: string }): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. No music changed.', actions: [] };
    const variation = this.beatVariation++;
    const key = this.parseKey(args.key) ?? this.defaultKey(variation);
    const tracks = this.music.tracks();
    const snapshot: UndoEntry = {
      label: `bassline in ${key.label}`,
      notes: [],
      createdTrackIds: [],
      selectedTrackId: this.music.selectedTrackId(),
    };
    const pack = beatPackForGenre(this.committedGenre() || 'trap', variation);
    const bassId = this.ensureTrack(
      tracks,
      'Bass',
      this.presetOr(pack.bass, 'sub-commander', ['bass']),
      'midi',
      snapshot
    );
    this.writeBass(bassId, key, variation);
    this.pushUndo(snapshot);
    this.lastCommandLabel = snapshot.label;
    return {
      content: `Bassline planted in ${key.label} — sub on the root, moving on the five. Say "preview".`,
      actions: [
        { id: 'music-preview', label: 'Preview' },
        { id: 'music-undo', label: 'Undo' },
      ],
    };
  }

  private createChords(args: { progression?: string; key?: string }): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. No music changed.', actions: [] };
    const tracks = this.music.tracks();
    const snapshot: UndoEntry = {
      label: 'chord progression',
      notes: [],
      createdTrackIds: [],
      selectedTrackId: this.music.selectedTrackId(),
    };
    const variation = this.beatVariation++;
    const pack = beatPackForGenre(this.committedGenre() || 'trap', variation);
    const chordId = this.ensureTrack(
      tracks,
      'Chords',
      this.presetOr(pack.chords, 'rhodes-mk2-stage', ['keys', 'piano', 'organ']),
      'midi',
      snapshot
    );

    const progression = args.progression
      ? this.parseProgression(args.progression)
      : [];
    if (progression.length > 0) {
      this.writeProgression(chordId, progression);
      snapshot.label = progression.map((c) => c.label).join(' – ');
    } else {
      const key = this.parseKey(args.key) ?? this.defaultKey(variation);
      this.writeChords(chordId, key, '', variation);
      snapshot.label = `chords in ${key.label}`;
    }

    this.pushUndo(snapshot);
    this.lastCommandLabel = snapshot.label;
    return {
      content: `Progression on the Chords track: ${snapshot.label}. Say "preview" to hear the harmony, "undo" to pull it back.`,
      actions: [
        { id: 'music-preview', label: 'Preview' },
        { id: 'music-undo', label: 'Undo' },
      ],
    };
  }

  private createMelody(args: { key?: string }): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. No music changed.', actions: [] };
    const variation = this.beatVariation++;
    const key = this.parseKey(args.key) ?? this.defaultKey(variation);
    const tracks = this.music.tracks();
    const snapshot: UndoEntry = {
      label: `melody in ${key.label}`,
      notes: [],
      createdTrackIds: [],
      selectedTrackId: this.music.selectedTrackId(),
    };
    const pack = beatPackForGenre(this.committedGenre() || 'trap', variation);
    const melodyId = this.ensureTrack(
      tracks,
      'Melody',
      this.presetOr(pack.melody, 'supersaw-stack', ['lead', 'keys', 'pad']),
      'midi',
      snapshot
    );
    this.writeMelody(melodyId, key, variation);
    this.pushUndo(snapshot);
    this.lastCommandLabel = snapshot.label;
    return {
      content: `Melody sketched in ${key.label} — eight notes, one hook. Say "preview" to hear it.`,
      actions: [
        { id: 'music-preview', label: 'Preview' },
        { id: 'music-undo', label: 'Undo' },
      ],
    };
  }

  private setTempo(bpm: number): ChatMusicResult {
    if (this.currentProfile()?.settings?.ai?.aiTotalControlEnabled !== true) return { content: 'Full-Control Mode is off. No music changed.', actions: [] };
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240) return { content: 'Tempo must be between 40 and 240 BPM. No change made.', actions: [] };
    const clamped = bpm;
    const before = this.currentTempo();
    this.pushUndo({ label: `tempo ${before} → ${clamped} BPM`, tempo: before, notes: [] });
    this.music.engine.tempo.set(clamped);
    this.lastCommandLabel = `tempo ${clamped} BPM`;
    return {
      content: `Tempo locked at ${clamped} BPM. The grid moves; try to keep up.`,
      actions: [{ id: 'music-preview', label: 'Preview' }],
    };
  }

  private clearMusic(): ChatMusicResult {
    const tracks = this.music.tracks();
    const musicTracks = tracks.filter((t) =>
      /drums|bass|chord|melody|piano|keys/i.test(t.name) ||
      /drum|bass|piano|key/.test(t.instrumentId)
    );
    if (musicTracks.length === 0) {
      return {
        content: 'No music tracks to clear. Make a beat first.',
        actions: [{ id: 'music-help', label: 'Music commands' }],
      };
    }
    const snapshot: UndoEntry = {
      label: `cleared ${musicTracks.length} track${musicTracks.length === 1 ? '' : 's'}`,
      notes: musicTracks.map((t) => ({ trackId: t.id, notes: [...t.notes] })),
    };
    for (const t of musicTracks) {
      this.music.removeNotes(t.id, t.notes.map((n) => n.id));
    }
    this.pushUndo(snapshot);
    this.lastCommandLabel = snapshot.label;
    return {
      content: `Wiped the pattern across ${musicTracks.length} track${musicTracks.length === 1 ? '' : 's'}. Clean slate. Say "undo" if you want it back.`,
      actions: [{ id: 'music-undo', label: 'Undo' }],
    };
  }

  // ── Track helpers ─────────────────────────────────────────────────────────

  private ensureTrack(
    tracks: TrackModel[],
    name: string,
    instrumentId: string,
    type: 'midi' | 'drum',
    snapshot: UndoEntry
  ): string {
    const existing = tracks.find(
      (t) => t.instrumentId === instrumentId || t.name.toLowerCase() === name.toLowerCase()
    );
    if (existing) {
      snapshot.notes.push({ trackId: existing.id, notes: [...existing.notes] });
      // Reuse the channel, but move it onto this reading's kit / bass / keys.
      // `setInstrument` also resets the channel patch, so a sample preset does
      // not inherit the previous instrument's synth voice.
      if (existing.instrumentId !== instrumentId) {
        (snapshot.instruments ??= []).push({
          trackId: existing.id,
          instrumentId: existing.instrumentId,
        });
        this.music.setInstrument(existing.id, instrumentId);
      }
      return existing.id;
    }
    const id = this.music.addTrack(name, instrumentId, type);
    if (!id) return '';
    snapshot.createdTrackIds ??= [];
    snapshot.createdTrackIds.push(id);
    snapshot.notes.push({ trackId: id, notes: [] });
    return id;
  }

  /**
   * A pack id only reaches a track when the Studio really has that preset; a
   * renamed or removed preset falls back instead of pointing at nothing.
   */
  private presetOr(
    preferred: string,
    fallback: string,
    categories: InstrumentPreset['category'][] = []
  ): string {
    const presets = this.instruments?.getPresets?.() ?? [];
    const usable = (id: string) => {
      const preset = presets.find((candidate) => candidate.id === id);
      return (
        !!preset &&
        (categories.length === 0 || categories.includes(preset.category))
      );
    };
    if (usable(preferred)) return preferred;
    if (usable(fallback)) return fallback;
    const alternative = presets.find(
      (preset) =>
        categories.length === 0 || categories.includes(preset.category)
    );
    return alternative?.id ?? fallback;
  }

  private mutationState(): string {
    return JSON.stringify({ tracks: this.music.tracks(), tempo: this.currentTempo(), profile: this.currentProfile()?.id });
  }

  private currentTempo(): number {
    return this.music.engine.tempo();
  }

  private pushUndo(entry: UndoEntry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > 20) this.undoStack.shift();
  }

  // ── Writers ───────────────────────────────────────────────────────────────

  /**
   * A fill for the second bar, picked by `variation`. Sparse feels keep their
   * space and never gain a backbeat snare.
   */
  private drumFill(
    variation: number,
    bar: number,
    sparse: boolean
  ): { midi: number; step: number; velocity: number }[] {
    if (bar !== 1) return [];
    if (sparse) {
      return variation % 2 === 1
        ? [{ midi: 49, step: 4, velocity: 0.2 }]
        : [{ midi: 42, step: 8, velocity: 0.18 }];
    }
    const fills = [
      [
        { midi: 42, step: 13, velocity: 0.32 },
        { midi: 42, step: 14, velocity: 0.28 },
        { midi: 42, step: 15, velocity: 0.34 },
      ],
      [
        { midi: 38, step: 15, velocity: 0.3 },
        { midi: 42, step: 13, velocity: 0.32 },
      ],
      [
        { midi: 45, step: 13, velocity: 0.4 },
        { midi: 45, step: 15, velocity: 0.3 },
      ],
      [
        { midi: 42, step: 11, velocity: 0.3 },
        { midi: 46, step: 12, velocity: 0.36 },
      ],
    ];
    return fills[Math.abs(variation) % fills.length];
  }

  /** Standard trap/hip-hop grid: kick on 1 & 3, snare on 2 & 4, busy hats. */
  private writeDrumPattern(
    trackId: string,
    genre: string,
    rhythmicFeel = '',
    variation = 0
  ) {
    const kickMidi = 36;
    const snareMidi = 38;
    const hatMidi = 42;
    const clapMidi = 39;
    const bars = 2;
    const style = genre.toLowerCase();
    const feel = rhythmicFeel.toLowerCase();
    const sparse =
      /(sparse|spacious|breathing|minimal)/.test(feel) ||
      /ambient|classical|orchestral/.test(style);
    const hits: { midi: number; step: number; velocity: number }[] = [];
    const add = (midi: number, step: number, velocity: number) =>
      hits.push({ midi, step, velocity });

    for (let bar = 0; bar < bars; bar++) {
      const base = this.audio.stepAtBar?.(bar) ?? bar * 16;
      const barSteps = Math.max(1, this.audio.stepsPerBarAt?.(base) ?? 16);
      // Patterns are authored in 16th offsets; stretch them onto this bar.
      const at = (offset: number) =>
        base + Math.min(barSteps - 1, Math.round((offset / 16) * barSteps));

      if (sparse) {
        // Leave intentional space; the Studio's other tracks carry the harmony.
        add(kickMidi, at(0), 0.4);
        add(49, at(12), 0.24);
        add(hatMidi, at(8), 0.2);
      } else if (/lofi|lo-fi|chillhop/.test(style)) {
        add(kickMidi, at(0), 0.82);
        add(kickMidi, at(10), 0.58);
        add(snareMidi, at(4), 0.68);
        add(snareMidi, at(12), 0.62);
        for (let step = 0; step < 16; step += 2) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.34 : 0.22);
        }
      } else if (/house|techno|trance|disco|electronic|uk garage/.test(style) || /four.on.the.floor|driving four/.test(feel)) {
        for (let beat = 0; beat < 4; beat++) add(kickMidi, at(beat * 4), 0.95);
        add(clapMidi, at(4), 0.72);
        add(clapMidi, at(12), 0.72);
        for (let step = 2; step < 16; step += 4) {
          add(46, at(step), 0.48);
          add(hatMidi, at(step), 0.34);
        }
      } else if (/drum and bass|breakbeat|dubstep|jungle/.test(style)) {
        add(kickMidi, at(0), 0.98);
        add(kickMidi, at(10), 0.72);
        add(snareMidi, at(4), 0.92);
        add(snareMidi, at(12), 0.96);
        for (let step = 0; step < 16; step++) {
          if (step % 2 === 0 || step === 7 || step === 15) {
            add(hatMidi, at(step), step % 4 === 0 ? 0.54 : 0.28);
          }
        }
      } else if (/jazz|swing|blues/.test(style) || /swing|shuffle|triplet/.test(feel)) {
        add(kickMidi, at(0), 0.72);
        add(kickMidi, at(8), 0.48);
        add(snareMidi, at(4), 0.34);
        add(snareMidi, at(12), 0.42);
        for (const step of [0, 3, 4, 7, 8, 11, 12, 15]) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.42 : 0.25);
        }
        for (const step of [2, 6, 10, 14]) add(51, at(step), 0.38);
      } else if (/\breggae\b|dancehall|ska/.test(style)) {
        add(kickMidi, at(0), 0.82);
        add(kickMidi, at(10), 0.55);
        add(37, at(4), 0.58); // cross-stick on the backbeat
        add(37, at(12), 0.62);
        for (const step of [2, 6, 10, 14]) add(hatMidi, at(step), 0.38);
        for (const step of [3, 7, 11, 15]) add(54, at(step), 0.3);
      } else if (/afro|amapiano|gqom|highlife/.test(style)) {
        for (const step of [0, 6, 10]) add(kickMidi, at(step), step === 0 ? 0.92 : 0.66);
        add(snareMidi, at(4), 0.76);
        add(clapMidi, at(12), 0.62);
        for (let step = 0; step < 16; step += 2) add(hatMidi, at(step), step % 4 === 0 ? 0.38 : 0.26);
        for (const step of [3, 7, 11, 15]) add(54, at(step), 0.34);
        if (/amapiano/.test(style)) {
          add(45, at(7), 0.56); // log-drum-like low tom syncopation
          add(45, at(14), 0.42);
        }
      } else if (/reggaeton|latin|salsa|bachata|cumbia|soca|samba|bossa nova|flamenco|tango|bhangra|brazilian funk/.test(style)) {
        for (const step of [0, 6, 10]) add(kickMidi, at(step), step === 0 ? 0.9 : 0.68);
        add(snareMidi, at(4), 0.78);
        add(snareMidi, at(12), 0.85);
        for (const step of [2, 6, 10, 14]) add(54, at(step), 0.42);
        for (const step of [0, 4, 8, 12]) add(hatMidi, at(step), 0.28);
      } else if (/rock|punk|metal|country|bluegrass|folk|acoustic|shoegaze/.test(style)) {
        add(kickMidi, at(0), 0.94);
        add(kickMidi, at(8), 0.76);
        add(kickMidi, at(14), 0.46);
        add(snareMidi, at(4), 0.94);
        add(snareMidi, at(12), 0.9);
        add(snareMidi, at(10), 0.18);
        for (let step = 0; step < 16; step += 2) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.58 : 0.36);
        }
      } else if (/pop/.test(style)) {
        for (let beat = 0; beat < 4; beat++) add(kickMidi, at(beat * 4), 0.92);
        add(snareMidi, at(4), 0.9);
        add(snareMidi, at(12), 0.86);
        add(clapMidi, at(4), 0.24);
        add(clapMidi, at(12), 0.24);
        for (let step = 0; step < 16; step += 2) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.58 : 0.4);
        }
      } else if (/r&b|soul|gospel|funk|neo soul|new jack swing|worship/.test(style)) {
        add(kickMidi, at(0), 0.94);
        add(kickMidi, at(7), 0.56);
        add(kickMidi, at(10), 0.72);
        add(snareMidi, at(4), 0.82);
        add(snareMidi, at(12), 0.88);
        add(snareMidi, at(15), 0.22);
        for (const step of [0, 2, 4, 6, 8, 10, 12, 14]) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.48 : 0.28);
        }
      } else if (/jersey club|jersey drill/.test(style)) {
        for (const step of [0, 3, 6, 8, 11, 14]) add(kickMidi, at(step), step % 8 === 0 ? 0.92 : 0.66);
        add(snareMidi, at(4), 0.84);
        add(snareMidi, at(12), 0.86);
        for (const step of [2, 6, 10, 14]) add(46, at(step), 0.38);
        for (const step of [0, 4, 8, 12]) add(hatMidi, at(step), 0.36);
      } else if (/drill/.test(style)) {
        add(kickMidi, at(0), 0.96);
        add(kickMidi, at(6), 0.62);
        add(kickMidi, at(11), 0.82);
        add(snareMidi, at(7), 0.9);
        add(snareMidi, at(15), 0.94);
        for (let step = 0; step < 16; step += 2) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.48 : 0.26);
        }
        add(hatMidi, at(13), 0.34);
        add(hatMidi, at(14), 0.28);
      } else if (/trap|phonk|cloud rap|emo rap/.test(style)) {
        add(kickMidi, at(0), 0.96);
        add(kickMidi, at(8), 0.72);
        add(kickMidi, at(12), 0.5);
        add(snareMidi, at(4), 0.9);
        add(snareMidi, at(12), 0.92);
        for (let step = 0; step < 16; step++) {
          if (step % 2 === 0 || step >= 13) {
            add(hatMidi, at(step), step % 4 === 0 ? 0.5 : 0.26);
          }
        }
      } else if (/hip hop|boom bap|rap|grime/.test(style)) {
        add(kickMidi, at(0), 0.92);
        add(kickMidi, at(7), 0.6);
        add(kickMidi, at(10), 0.76);
        add(snareMidi, at(4), 0.88);
        add(snareMidi, at(12), 0.92);
        for (const step of [0, 2, 4, 6, 8, 10, 12, 14]) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.46 : 0.28);
        }

      } else {
        // A flexible straight-time pocket for new or highly specific subgenres.
        add(kickMidi, at(0), 0.92);
        add(kickMidi, at(8), 0.68);
        add(snareMidi, at(4), 0.82);
        add(snareMidi, at(12), 0.86);
        for (let step = 0; step < 16; step += 2) {
          add(hatMidi, at(step), step % 4 === 0 ? 0.46 : 0.3);
        }
      }

      // A genre-safe fill closes the second bar, so asking twice is not a
      // carbon copy of the previous beat.
      for (const fill of this.drumFill(variation, bar, sparse)) {
        add(fill.midi, at(fill.step), fill.velocity);
      }
    }

    const stamp = this.nextStamp('drums');
    hits.forEach((hit, index) => {
      // Humanised dynamics: no two readings land identically.
      const velocity = Math.max(
        0.05,
        Math.min(1, hit.velocity + (Math.random() - 0.5) * 0.08)
      );
      this.music.addNoteToTrack(trackId, {
        id: `${stamp}_${index}`,
        midi: hit.midi,
        step: hit.step,
        length: index % 2 === 0 ? 1 : 0.5,
        velocity,
      });
    });
  }

  private writeBass(trackId: string, key: ParsedKey, variation = 0) {
    const rootMidi = key.root + 24; // octave 2
    const stamp = this.nextStamp('bass');
    const scale = key.minor ? MINOR_SCALE : MAJOR_SCALE;
    const fifth = scale[4];
    const sixth = scale[5];
    const seventh = scale[6];

    // Four rhythm shapes; each reading rotates through them.
    const variants: { midi: number; step: number; length: number; velocity: number }[][] = [
      [
        { midi: rootMidi, step: 0, length: 6, velocity: 0.95 },
        { midi: rootMidi + fifth, step: 8, length: 2, velocity: 0.7 },
        { midi: rootMidi + 12, step: 10, length: 2, velocity: 0.6 },
        { midi: rootMidi + sixth, step: 12, length: 4, velocity: 0.65 },
      ],
      [
        { midi: rootMidi, step: 0, length: 4, velocity: 0.92 },
        { midi: rootMidi, step: 4, length: 2, velocity: 0.62 },
        { midi: rootMidi + 12, step: 8, length: 2, velocity: 0.66 },
        { midi: rootMidi + seventh, step: 12, length: 4, velocity: 0.58 },
      ],
      [
        { midi: rootMidi, step: 0, length: 8, velocity: 0.95 },
        { midi: rootMidi + fifth, step: 8, length: 4, velocity: 0.72 },
        { midi: rootMidi + 12, step: 13, length: 2, velocity: 0.6 },
      ],
      [
        { midi: rootMidi, step: 0, length: 2, velocity: 0.9 },
        { midi: rootMidi, step: 3, length: 5, velocity: 0.7 },
        { midi: rootMidi + sixth, step: 9, length: 3, velocity: 0.64 },
        { midi: rootMidi + fifth, step: 13, length: 3, velocity: 0.58 },
      ],
    ];
    const pattern = variants[Math.abs(variation) % variants.length];
    pattern.forEach((n, i) =>
      this.music.addNoteToTrack(trackId, {
        id: `${stamp}_${i}`,
        midi: n.midi,
        step: n.step,
        length: n.length,
        velocity: n.velocity,
      })
    );
  }

  private writeChords(
    trackId: string,
    key: ParsedKey,
    harmonicLanguage = '',
    variation = 0
  ) {
    let progression = this.defaultProgression(key, variation);
    const language = harmonicLanguage.toLowerCase();
    if (/open fifth|power chord|no third/.test(language)) {
      progression = progression.map((chord) => ({ ...chord, intervals: [0, 7] }));
    } else if (/suspend|sus2|sus4/.test(language)) {
      const suspension = /sus2/.test(language) ? 2 : 5;
      progression = progression.map((chord) => ({ ...chord, intervals: [0, suspension, 7] }));
    } else if (/seventh|7th|jazz|extended|rich voicing/.test(language)) {
      const sevenths = key.minor ? [10, 11, 11, 10] : [11, 10, 10, 11];
      progression = progression.map((chord, index) => ({
        ...chord,
        intervals: [...chord.intervals, sevenths[index % sevenths.length]],
      }));
    }
    this.writeProgression(trackId, progression);
  }

  private writeProgression(trackId: string, chords: ParsedChord[]) {
    const stamp = this.nextStamp('chords');
    const rootOctave = 60; // C4 anchor — stack chords with smooth voice leading
    let previousRoot: number | null = null;
    chords.forEach((chord, bar) => {
      // Move each chord to the nearest octave to the previous chord root.
      let root = rootOctave + chord.root;
      if (previousRoot !== null) {
        while (root - previousRoot > 6) root -= 12;
        while (root - previousRoot < -6) root += 12;
      }
      previousRoot = root;
      const step = this.audio.stepAtBar?.(bar) ?? bar * 16;
      const length = Math.max(1, (this.audio.stepsPerBarAt?.(step) ?? 16) - 1);
      chord.intervals.forEach((interval, i) => {
        this.music.addNoteToTrack(trackId, {
          id: `${stamp}_${bar}_${i}`,
          midi: root + interval,
          step,
          length,
          velocity: 0.55 + (i === 0 ? 0.2 : 0),
        });
      });
    });
  }

  private writeMelody(trackId: string, key: ParsedKey, variation = 0) {
    const stamp = this.nextStamp('melody');
    const scale = key.minor ? MINOR_SCALE : MAJOR_SCALE;
    // The hook alternates octaves between readings, so a new beat is audibly
    // a new beat.
    const anchor = key.root + (Math.abs(variation) % 2 === 0 ? 60 : 72);
    // Pentatonic-ish contours over scale degrees — eight steps each.
    const contours = [
      [0, 2, 4, 5, 4, 7, 5, 2],
      [0, 4, 2, 5, 7, 5, 4, 2],
      [7, 5, 4, 2, 0, 2, 4, 0],
      [0, 2, 7, 5, 4, 2, 5, 7],
    ];
    const contour = contours[Math.abs(variation) % contours.length];
    contour.forEach((degree, i) => {
      const midi = anchor + scale[degree % 7] + Math.floor(degree / 7) * 12;
      this.music.addNoteToTrack(trackId, {
        id: `${stamp}_${i}`,
        midi,
        step: i * 2,
        length: 1.5,
        velocity: [0.78, 0.58, 0.68, 0.62, 0.72, 0.56, 0.66, 0.6][i],
      });
    });
  }

  // ── Preview rendering ─────────────────────────────────────────────────────

  private collectLastEvents(): NoteEvent[] {
    // The preview plays each track through its own preset's factory samples,
    // so `presetId` travels with every note.
    const tracks = this.music.tracks();
    const musicTracks = tracks.filter(
      (t) =>
        /drums|bass|chord|melody|piano|keys/i.test(t.name) ||
        /drum|bass|piano|key/.test(t.instrumentId)
    );
    if (!musicTracks.some((t) => t.notes.length > 0)) return [];
    const spb = 60 / this.currentTempo() / 4; // seconds per 16th step
    return musicTracks.flatMap((t) =>
      t.notes.map((n) => ({
        midi: n.midi,
        start: n.step * spb,
        duration: Math.max(0.05, n.length * spb),
        velocity: n.velocity,
        voice: this.voiceFor(t, n.midi),
        presetId: t.instrumentId,
      }))
    );
  }

  /** Which family a note belongs to, from its track and its drum register. */
  private voiceFor(track: TrackModel, midi: number): NoteVoice {
    const name = `${track.name} ${track.instrumentId}`.toLowerCase();
    if (track.type === 'drum' || /drum|808|kit/.test(name)) {
      if (midi === 37 || midi === 38 || midi === 39 || midi === 40) return 'snare';
      if (midi <= 41) return 'kick';
      if (midi === 42 || midi === 44 || midi === 46) return 'hat';
      if (midi === 49 || midi === 50 || midi === 51 || midi === 54) return 'hat';
      return 'perc';
    }
    if (/bass|sub/.test(name)) return 'bass';
    if (/melody|lead|stab/.test(name)) return 'melody';
    return 'chords';
  }

  /** One timbre per family — a preview is not one flat synth across the kit. */
  private voiceSpec(voice: NoteVoice): {
    wave: OscillatorType;
    pitch: number;
    level: number;
    attack: number;
    decayRatio: number;
    minDuration: number;
  } {
    switch (voice) {
      case 'kick':
        return { wave: 'sine', pitch: 0.6, level: 1, attack: 0.006, decayRatio: 0.6, minDuration: 0.18 };
      case 'snare':
        return { wave: 'square', pitch: 3, level: 0.45, attack: 0.004, decayRatio: 0.35, minDuration: 0.1 };
      case 'hat':
        return { wave: 'square', pitch: 6, level: 0.2, attack: 0.002, decayRatio: 0.25, minDuration: 0.05 };
      case 'perc':
        return { wave: 'triangle', pitch: 2, level: 0.38, attack: 0.004, decayRatio: 0.3, minDuration: 0.09 };
      case 'bass':
        return { wave: 'sine', pitch: 1, level: 0.9, attack: 0.01, decayRatio: 0.95, minDuration: 0.25 };
      case 'melody':
        return { wave: 'square', pitch: 1, level: 0.32, attack: 0.012, decayRatio: 0.8, minDuration: 0.15 };
      default:
        return { wave: 'triangle', pitch: 1, level: 0.38, attack: 0.02, decayRatio: 1, minDuration: 0.3 };
    }
  }

  /** Offline render with the per-family timbres from `voiceSpec` above. */
  private async renderToBuffer(
    events: NoteEvent[],
    _bpm: number
  ): Promise<AudioBuffer> {
    const Ctx = window.OfflineAudioContext;
    if (!Ctx) throw new Error('OfflineAudioContext unavailable');
    const maxEnd = events.reduce(
      (m, e) => Math.max(m, e.start + e.duration),
      0.5
    );
    const bufferLength = Math.ceil((maxEnd + 0.2) * 44100);
    const ctx = new Ctx(2, bufferLength, 44100);
    const master = ctx.createGain();
    master.gain.value = 0.8;
    master.connect(ctx.destination);

    // Factory samples first; the synth voice is the fallback for presets that
    // ship no zone for a note, or when a sample cannot be fetched.
    const samples = await this.loadFactorySamples(events, ctx);

    for (const e of events) {
      const sample = samples.get(this.sampleKey(e));
      if (sample) {
        scheduleOfflinePresetSample(
          ctx,
          master,
          sample,
          e.start,
          e.duration,
          e.velocity,
          0
        );
        continue;
      }
      const spec = this.voiceSpec(e.voice);
      const osc = ctx.createOscillator();
      osc.type = spec.wave;
      osc.frequency.value = this.midiToFreq(e.midi) * spec.pitch;
      const gain = ctx.createGain();
      const peak = Math.max(
        0.02,
        Math.min(1, e.velocity) * spec.level
      );
      const tail = Math.max(spec.minDuration, e.duration) * spec.decayRatio;
      gain.gain.setValueAtTime(0.0001, e.start);
      gain.gain.exponentialRampToValueAtTime(peak, e.start + spec.attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, e.start + tail);
      osc.connect(gain);
      gain.connect(master);
      osc.start(e.start);
      osc.stop(e.start + Math.max(0.12, tail));
    }
    return ctx.startRendering();
  }

  private sampleKey(event: NoteEvent): string {
    return `${event.presetId}|${event.midi}|${Math.round(event.velocity * 127)}`;
  }

  /**
   * Decode the factory sample for every note that has one. Failures are silent
   * per note: a missing file or a zone-less preset keeps its synth voice rather
   * than muting the preview.
   */
  private async loadFactorySamples(
    events: NoteEvent[],
    ctx: BaseAudioContext
  ): Promise<Map<string, PresetSample>> {
    const loaded = new Map<string, PresetSample>();
    if (typeof fetch !== 'function') return loaded;
    const offline = ctx as OfflineAudioContext;
    if (
      typeof offline.decodeAudioData !== 'function' ||
      typeof offline.createBufferSource !== 'function'
    ) {
      return loaded;
    }
    const wanted = new Set(events.map((event) => this.sampleKey(event)));
    await Promise.all(
      [...wanted].map(async (key) => {
        const [presetId, midiText, velocityText] = key.split('|');
        const midi = Number(midiText);
        const velocity = Number(velocityText) / 127;
        const selection = this.instruments?.sampleSelectionFor?.(
          presetId,
          midi,
          velocity
        );
        if (!selection) return;
        let buffer = this.sampleCache.get(selection.url);
        if (!buffer) {
          try {
            const response = await fetch(selection.url);
            if (!response.ok) return;
            const bytes = await response.arrayBuffer();
            buffer = await offline.decodeAudioData(bytes.slice(0));
          } catch {
            return;
          }
          if (!buffer || !(buffer.duration > 0)) return;
          this.sampleCache.set(selection.url, buffer);
        }
        loaded.set(key, {
          buffer,
          rate: Math.pow(2, (midi - selection.rootNote) / 12),
          oneShot: selection.oneShot,
          release: selection.release,
        });
      })
    );
    return loaded;
  }

  private midiToFreq(midi: number): number {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // ── Music theory parsing ──────────────────────────────────────────────────

  private parseKey(input?: string): ParsedKey | null {
    if (!input) return null;
    const raw = input
      .trim()
      .toLowerCase()
      .replace(/\s+(major|maj|minor|min|m)\s*$/, (_, q) =>
        q === 'm' || q === 'min' || q === 'minor' ? 'm' : ''
      );
    const match = raw.match(/^([a-g])(#|b)?(m)?$/);
    if (!match) return null;
    const root = NOTE_INDEX[(match[1].toUpperCase() + (match[2] || '')) as string];
    if (root === undefined) return null;
    const minor = match[3] === 'm';
    const label =
      match[1].toUpperCase() + (match[2] || '') + (minor ? ' minor' : ' major');
    return { root, minor, label };
  }

  /**
   * Unprompted beats rotate through a key pool. Landing on C minor every time
   * was the difference between "a new beat" and "the same beat again".
   */
  private defaultKey(variation: number): ParsedKey {
    const keys = [
      'C minor',
      'F minor',
      'G minor',
      'D minor',
      'A minor',
      'E minor',
      'Bb minor',
      'D major',
      'G major',
      'Eb major',
    ];
    return this.parseKey(keys[Math.abs(variation) % keys.length])!;
  }

  /** Parse "C - Am - F - G", "Cmaj7", "D min", "A♭" etc. into chords. */
  private parseProgression(input: string): ParsedChord[] {
    const cleaned = input
      .replace(/[♭]/g, 'b')
      .replace(/[♯#]/g, '#')
      .replace(/[–—]/g, '-')
      .replace(/\s*-\s*/g, '-');
    const tokens = cleaned.split(/-|,/).map((s) => s.trim()).filter(Boolean);
    const chords: ParsedChord[] = [];
    for (const token of tokens) {
      const chord = this.parseChord(token);
      if (chord) chords.push(chord);
    }
    return chords;
  }

  private parseChord(token: string): ParsedChord | null {
    const match = token.match(/^([a-gA-G])([#b]?)(.*)$/);
    if (!match) return null;
    const root = NOTE_INDEX[match[1].toUpperCase() + (match[2] || '')];
    if (root === undefined) return null;
    const qualityToken = match[3].trim().toLowerCase();
    // Normalize "major"/"minor" spellings to the shorthand map.
    let quality = qualityToken;
    if (quality === 'major') quality = 'maj';
    if (quality === 'minor') quality = 'm';
    if (quality === 'min') quality = 'm';
    const intervals = CHORD_INTERVALS[quality];
    if (!intervals) return null;
    const label =
      match[1].toUpperCase() + (match[2] || '') + (quality ? quality : '');
    return { root, intervals, label };
  }

  /**
   * Four-bar progressions per mode. A reading without an explicit progression
   * rotates through these instead of restating one loop every time.
   */
  private defaultProgression(key: ParsedKey, variation = 0): ParsedChord[] {
    const minor = [
      ['i', 'VI', 'III', 'VII'],
      ['i', 'iv', 'VI', 'V'],
      ['i', 'VII', 'VI', 'v'],
      ['i', 'v', 'VI', 'iv'],
    ];
    const major = [
      ['I', 'V', 'vi', 'IV'],
      ['I', 'vi', 'IV', 'V'],
      ['I', 'iii', 'IV', 'V'],
      ['vi', 'IV', 'I', 'V'],
    ];
    const options = key.minor ? minor : major;
    return options[Math.abs(variation) % options.length].map((numeral) =>
      this.degreeToChord(key, numeral)
    );
  }

  private degreeToChord(key: ParsedKey, numeral: string): ParsedChord {
    const scale = key.minor ? MINOR_SCALE : MAJOR_SCALE;
    const degree = NUMERAL_DEGREE[numeral.toUpperCase()] ?? 0;
    const root = (key.root + scale[degree]) % 12;
    const isMinor = numeral === numeral.toLowerCase() && !numeral.includes('°');
    const isDim = numeral.includes('°');
    const intervals = isDim
      ? CHORD_INTERVALS['dim']
      : isMinor
        ? CHORD_INTERVALS['m']
        : CHORD_INTERVALS[''];
    return { root, intervals, label: NOTE_NAMES[root] + (isMinor ? 'm' : '') };
  }

  private announce(text: string) {
    try {
      // Confirmations use the same full-catalog shuffle as conversation. They
      // used to pin one stable archetype, which made command acknowledgements
      // the one place in the app where the voice never changed.
      this.speech.speak(text, { shapeShift: true });
    } catch {
      // Voice layer is optional — the chat reply still renders.
    }
  }

  private parseBeatArgs(raw: string): {
    bpm?: number;
    key?: string;
    genre?: string;
    feel?: string;
  } {
    const args: { bpm?: number; key?: string; genre?: string; feel?: string } = {};

    const bpmMatch = raw.match(/(\d{2,3})\s*(?:bpm)?/);
    if (bpmMatch) args.bpm = Math.max(40, Math.min(240, Number(bpmMatch[1])));

    // Require a real boundary after the note/key so "in Cumbia" is treated as
    // a genre, not as the key of C. Accept key phrases followed by tempo text.
    const keyMatch = raw.match(
      /\bin\s+([a-g](?:#|b)?(?:\s*(?:major|maj|minor|min|m))?)(?=\s*(?:$|[,;]|at\b|\d{2,3}\s*(?:bpm\b)?))/i
    );
    if (keyMatch) args.key = keyMatch[1];

    const normalized = raw.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const feelMatch = normalized.match(/\b(swing|shuffle|triplet|straight|sparse|spacious|breathing|minimal|four on the floor|driving four)\b/i);
    if (feelMatch) args.feel = feelMatch[1];
    for (const { alias, genre } of GENRE_ALIASES) {
      const phrase = alias.replace(/[-_]+/g, ' ').split(/\s+/).join('\\s+');
      if (new RegExp(`(?:^|[^a-z0-9])${phrase}(?:$|[^a-z0-9])`, 'i').test(normalized)) {
        args.genre = genre;
        break;
      }
    }

    // Preserve an explicitly requested subgenre that is not in the built-in
    // groove map. It will use the neutral pocket rather than being mislabeled.
    if (!args.genre) {
      const freeform = normalized.match(
        /\bin\s+(?![a-g](?:#|b)?(?:\s*(?:major|maj|minor|min|m))?(?=\s*(?:$|[,;]|at\b|\d{2,3}\s*(?:bpm\b)?)))([a-z][a-z0-9 &'/-]{1,28}?)(?=\s+(?:at\b|\d{2,3}\s*(?:bpm\b)|with\b)|$)/i
      );
      const styledRequest = normalized.match(
        /^(?:\/?make|create|build|play|drop|cook up|give me)\s+(?:(?:me|us)\s+)?(?:a|an|some)?\s*(.*?)\s+(?:beat|beats|banger|loop|instrumental)\b/i
      );
      const customGenre = (freeform?.[1] || styledRequest?.[1] || '')
        .replace(/^(?:a|an|some|the)\s+/i, '')
        .trim();
      if (
        customGenre &&
        !/^(?:style|the style of|key|major|minor|beat|beats|track|loop|swing|shuffle|triplet|straight|sparse|spacious|breathing|minimal)$/i.test(customGenre)
      ) {
        args.genre = customGenre;
      }
    }
    return args;
  }

  private preferredBpm(range?: string): number | null {
    const match = String(range || '').match(/(\d{2,3})(?:\s*-\s*(\d{2,3}))?/);
    if (!match) return null;
    const low = Number(match[1]);
    const high = Number(match[2] || match[1]);
    if (low < 40 || high > 240 || high < low) return null;
    return Math.max(40, Math.min(240, Math.round(((low + high) / 2) / 5) * 5));
  }

  private nextStamp(prefix: string): string {
    this.generationCounter += 1;
    return `${prefix}_${Date.now()}_${this.generationCounter}`;
  }
}
