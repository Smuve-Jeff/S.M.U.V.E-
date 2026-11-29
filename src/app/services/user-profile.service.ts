import { Injectable, inject, Injector } from '@angular/core';
import { LoggingService } from './logging.service';
import { DatabaseService } from './database.service';
import { AuthService } from './auth.service';
import { ProfileStoreService } from './profile-store.service';
import {
  initialProfile,
  UserProfile,
  ProfileAuditLog,
  ExpertiseLevels,
  ProfessionalFinancials,
  CatalogItem,
  AppSettings,
  RecommendationHistoryEntry,
} from '../types/profile.types';
import { normalizePersona } from '../types/persona.types';
import { ArtistLifecycleService } from './artist-lifecycle.service';
import type {
  ArtistLifecycleHistoryEntry,
  LifecycleProvenance,
} from '../types/artist-lifecycle.types';
import type { ReleaseProject } from '../types/release.types';

export type {
  UserProfile,
  ProfileAuditLog,
  ExpertiseLevels,
  ProfessionalFinancials,
  CatalogItem,
  AppSettings,
};
export { initialProfile };

/** One-level overlay that keeps the default whenever the import is unusable. */
function overlay<T extends object>(base: T, incoming?: Partial<T> | null): T {
  return incoming && typeof incoming === 'object' ? { ...base, ...incoming } : base;
}

function arrayOverlay<T>(base: T[], incoming: unknown): T[] {
  return Array.isArray(incoming) ? [...incoming] : [...base];
}

/**
 * Merge an imported archive over the default profile.
 *
 * `updateProfile` merges shallowly and `importProfile` only checked for an
 * artist name, so an archive written by an older build — or hand-trimmed — used
 * to leave nested objects missing. The profile editor dereferences
 * `settings.ai`, `financials.accounts`, `touringDetails` and every roster array
 * directly, so a partial archive rendered those panes broken instead of seeded.
 * Filling the gaps from `initialProfile` makes an import usable, and an archive
 * that is merely outdated still loads.
 */
export function normalizeImportedProfile(
  parsed: Partial<UserProfile>
): UserProfile {
  // Clone the defaults so a caller can safely edit the normalized profile
  // without mutating the singleton `initialProfile` arrays or nested objects.
  const base = JSON.parse(JSON.stringify(initialProfile)) as UserProfile;
  const merged: UserProfile = { ...base };

  for (const key of Object.keys(parsed) as Array<keyof UserProfile>) {
    const value = parsed[key] as unknown;
    // `null` is how a JSON export spells "empty"; keeping the default is
    // safer than handing a null list to every `*ngFor` that reads it.
    if (value === null || value === undefined) continue;
    if (Array.isArray(base[key]) && !Array.isArray(value)) continue;
    (merged as unknown as Record<string, unknown>)[key as string] = value;
  }

  return {
    ...merged,
    settings: {
      ...overlay(base.settings, parsed.settings),
      ui: overlay(base.settings.ui, parsed.settings?.ui),
      audio: overlay(base.settings.audio, parsed.settings?.audio),
      ai: {
        ...overlay(base.settings.ai, parsed.settings?.ai),
        // Store a canonical active persona, not just a UI/prompt fallback.
        // Missing, invalid, and legacy ids resolve to the signature default;
        // valid artist-selected personas remain intact.
        commanderPersona: normalizePersona(
          parsed.settings?.ai?.commanderPersona ??
            base.settings.ai.commanderPersona
        ),
      },
      studio: overlay(base.settings.studio, parsed.settings?.studio),
      dj: overlay(base.settings.dj, parsed.settings?.dj),
      security: overlay(base.settings.security, parsed.settings?.security),
    },
    expertise: overlay(base.expertise, parsed.expertise),
    financials: {
      ...overlay(base.financials, parsed.financials),
      accounts: arrayOverlay(base.financials.accounts, parsed.financials?.accounts),
      splitSheets: arrayOverlay(
        base.financials.splitSheets,
        parsed.financials?.splitSheets
      ),
      revenueHistory: arrayOverlay(
        base.financials.revenueHistory,
        parsed.financials?.revenueHistory
      ),
    },
    touringDetails: {
      ...overlay(base.touringDetails, parsed.touringDetails),
      regions: arrayOverlay(
        base.touringDetails?.regions ?? [],
        parsed.touringDetails?.regions
      ),
    },
    strategicSignals: overlay(base.strategicSignals, parsed.strategicSignals),
    musicalJourney: {
      ...overlay(base.musicalJourney, parsed.musicalJourney),
      musicalInfluences: arrayOverlay(
        base.musicalJourney.musicalInfluences,
        parsed.musicalJourney?.musicalInfluences
      ),
      subgenres: arrayOverlay(
        base.musicalJourney.subgenres ?? [],
        parsed.musicalJourney?.subgenres
      ),
      musicBlueprint: {
        ...overlay(
          base.musicalJourney.musicBlueprint ?? {},
          parsed.musicalJourney?.musicBlueprint
        ),
        lyricalThemes: arrayOverlay(
          base.musicalJourney.musicBlueprint?.lyricalThemes ?? [],
          parsed.musicalJourney?.musicBlueprint?.lyricalThemes
        ),
        recordingPriorities: arrayOverlay(
          base.musicalJourney.musicBlueprint?.recordingPriorities ?? [],
          parsed.musicalJourney?.musicBlueprint?.recordingPriorities
        ),
        mixingPriorities: arrayOverlay(
          base.musicalJourney.musicBlueprint?.mixingPriorities ?? [],
          parsed.musicalJourney?.musicBlueprint?.mixingPriorities
        ),
        referenceTracks: arrayOverlay(
          base.musicalJourney.musicBlueprint?.referenceTracks ?? [],
          parsed.musicalJourney?.musicBlueprint?.referenceTracks
        ),
      },
    },
  };
}

@Injectable({ providedIn: 'root' })
export class UserProfileService {
  private logger = inject(LoggingService);
  private store = inject(ProfileStoreService);
  private db = inject(DatabaseService);
  private injector = inject(Injector);

  profile = this.store.profile;

  /**
   * Lifecycle derives exclusively from existing profile evidence. Resolve it
   * lazily so the lifecycle's pathway dependency cannot form an eager cycle.
   */
  private get lifecycleService() {
    return this.injector.get(ArtistLifecycleService);
  }

  /**
   * Whether `profile()` is the artist's stored profile (or a seeded one for a
   * new account) rather than the pre-load `initialProfile` placeholder.
   */
  hydrated = this.store.hydrated.asReadonly();

  // AuthService imports this service, so resolve it lazily to avoid a
  // circular-instantiation error (see AGENTS.md pattern #3).
  private get authService() {
    return this.injector.get(AuthService);
  }

  /**
   * User id used to key profile persistence (local backup + cloud sync).
   * Falls back to 'current' when no session is active or auth is unavailable.
   */
  private activeUserId(): string {
    try {
      const user = this.authService.currentUser();
      if (user && user.id) return String(user.id);
    } catch {
      // Auth service not ready — fall through to the legacy key.
    }
    return 'current';
  }

  async loadProfile(id: string = 'current') {
    /*
     * The mirror of the write rule: a signed-in session may load its own record
     * (or the local fallback slot), never an arbitrary other account's backup.
     * `'current'` stays allowed because it is the pre-session slot boot uses.
     */
    const requested = typeof id === 'string' ? id.trim() : '';
    const sessionOwner = this.activeUserId();
    if (requested && requested !== 'current' && requested !== sessionOwner) {
      this.logger.warn(
        'Profile load refused: the requested account is not the active session.'
      );
      return;
    }

    try {
      const key = id || this.activeUserId();
      this.store.beginHydration();
      const saved = await this.db.loadUserProfile(key);
      if (saved) {
        // Cloud records can outlive the schema that wrote them just like local
        // archives. Normalize before installing so every profile pane receives
        // its required nested objects and arrays.
        const normalized = normalizeImportedProfile(
          saved as Partial<UserProfile>
        );
        // Stamp the owning user id into the in-memory profile so downstream
        // sync (auto-save, artist identity, DJ sessions) keys cloud writes
        // under the real account instead of 'current'/'anonymous'.
        this.store.setProfile({ ...normalized, id: key });
      } else {
        // A new account must not inherit another account's in-memory persona
        // or profile. Seed an isolated, canonical default profile instead.
        const freshProfile = normalizeImportedProfile({});
        this.store.setProfile({ ...freshProfile, id: key });
      }
      // Only now is `profile()` the artist's own data; consumers that gate on
      // hydration (e.g. the latency baseline pre-fill) can act.
      this.store.markHydrated();
    } catch (e) {
      this.logger.error('Profile load failed', e);
    }
  }

  async updateProfile(p: Partial<UserProfile>): Promise<boolean> {
    const current = this.profile();
    const currentSettings = current.settings ?? initialProfile.settings;
    const incomingSettings = p.settings as Partial<AppSettings> | undefined;
    const incomingAi = incomingSettings?.ai;
    const hasIncomingPersona =
      !!incomingAi &&
      Object.prototype.hasOwnProperty.call(incomingAi, 'commanderPersona');
    const mergedSettings: AppSettings = {
      ...currentSettings,
      ...(incomingSettings ?? {}),
      ui: overlay(currentSettings.ui, incomingSettings?.ui),
      audio: overlay(currentSettings.audio, incomingSettings?.audio),
      ai: {
        ...overlay(currentSettings.ai, incomingAi),
        // Partial settings writes must never erase the artist's explicit
        // selection; missing or invalid values resolve to the signature mode.
        commanderPersona: normalizePersona(
          hasIncomingPersona
            ? incomingAi?.commanderPersona
            : currentSettings.ai?.commanderPersona
        ),
      },
      studio: overlay(currentSettings.studio, incomingSettings?.studio),
      dj: overlay(currentSettings.dj, incomingSettings?.dj),
      security: overlay(currentSettings.security, incomingSettings?.security),
    };
    const next = { ...current, ...p, settings: mergedSettings } as UserProfile;
    const release = (next.knowledgeBase as any)?.currentRelease as ReleaseProject | undefined;
    const snapshot = this.lifecycleService.snapshot(next, release);
    const phaseScores = Object.fromEntries(
      snapshot.phases.map((phase) => [phase.id, phase.score])
    ) as NonNullable<UserProfile['phaseScores']>;
    const lifecycleEntry: ArtistLifecycleHistoryEntry = {
      generatedAt: snapshot.generatedAt,
      overallScore: snapshot.overallScore,
      phaseScores,
      nextBestMoveId: snapshot.nextBestMove?.id ?? null,
      releaseReadinessScore: snapshot.releaseReadiness.overallScore,
    };
    const previousHistory = Array.isArray(current.lifecycleHistory)
      ? current.lifecycleHistory
      : [];
    const previous = previousHistory[0];
    const lifecycleChanged =
      !previous ||
      previous.overallScore !== lifecycleEntry.overallScore ||
      previous.nextBestMoveId !== lifecycleEntry.nextBestMoveId ||
      previous.releaseReadinessScore !== lifecycleEntry.releaseReadinessScore ||
      JSON.stringify(previous.phaseScores) !== JSON.stringify(lifecycleEntry.phaseScores);
    Object.assign(next, {
      artistLifecycleSnapshot: snapshot,
      latestRecommendations: snapshot.recommendations,
      lastGeneratedAt: snapshot.generatedAt,
      phaseScores,
      releaseReadinessSignal: {
        score: snapshot.releaseReadiness.overallScore,
        state: snapshot.releaseReadiness.state,
        provenance: snapshot.releaseReadiness.status === 'no-release'
          ? 'missing'
          : 'inferred' as LifecycleProvenance,
      },
      growthReadinessSignal: {
        score: snapshot.phases.find((phase) => phase.id === 'growth')?.score ?? null,
        state: snapshot.phases.find((phase) => phase.id === 'growth')?.status ?? 'needs-attention',
        provenance: snapshot.phases.find((phase) => phase.id === 'growth')?.provenance ?? 'missing',
      },
      businessReadinessSignal: {
        score: snapshot.phases.find((phase) => phase.id === 'business')?.score ?? null,
        state: snapshot.phases.find((phase) => phase.id === 'business')?.status ?? 'needs-attention',
        provenance: snapshot.phases.find((phase) => phase.id === 'business')?.provenance ?? 'missing',
      },
      lifecycleHistory: lifecycleChanged
        ? [lifecycleEntry, ...previousHistory].slice(0, 50)
        : previousHistory,
    });
    /*
     * Persistence is keyed by the ACTIVE account, but this write belongs to the
     * profile that is loaded. Those are normally the same; they are not during
     * a sign-in, where `AuthService` installs the new user before `loadProfile`
     * swaps the record in. Saving in that window would write one artist's
     * profile into another account's slot, so the write is skipped instead —
     * the edit stays in memory for the loaded profile. Writers that already key
     * by the profile's own id (`AutoSaveService`, forced sync) are unaffected.
     */
    const ownerId = this.ownerIdOf(current);
    const targetId = this.activeUserId();
    const ownerMatchesSession = !ownerId || ownerId === targetId;
    // Stamp the id that owns this record: the session when they agree, the
    // profile's own id when they do not, so a skipped write cannot re-label it.
    next.id = ownerMatchesSession ? targetId : ownerId!;
    this.store.setProfile(next);
    try {
      // Turning off AI sharing is a hard opt-out, including legacy profiles
      // where the preference has never been explicitly set.
      if (current.settings?.security?.shareProfileAnswersWithAi === true &&
          next.settings?.security?.shareProfileAnswersWithAi !== true) {
        this.clearCachedProfileKnowledge(next);
      }
      if (!ownerMatchesSession) {
        this.logger.warn(
          'Profile write skipped: the loaded profile belongs to a different account than the active session.'
        );
        return false;
      }
      // Save under the real user id so the local backup and the cloud sync
      // (which enforces ownership on the backend) use the same key. The edit is
      // locally persisted either way; the database service records any cloud
      // failure in its sync status and queues the retry.
      const cloudSynced = await this.db.saveUserProfile(next, targetId);
      if (!cloudSynced) {
        this.logger.warn(
          'Profile saved on this device; cloud sync is pending retry.'
        );
      }
      return true;
    } catch (e) {
      this.logger.error('Profile save failed', e);
      return false;
    }
  }

  /**
   * Persist Masterclass progress with the rest of the artist's settings.
   *
   * The local guide store is the offline cache, so this write only runs after
   * profile hydration and never blocks a lesson tick. `updateProfile` keys the
   * save to the active account and sends it through the existing cloud sync.
   */
  async saveStudioGuideProgress(
    lessonIds: readonly string[],
  ): Promise<boolean> {
    const current = this.profile();
    const settings = current.settings ?? initialProfile.settings;
    const unique = [
      ...new Set(
        lessonIds.filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0,
        ),
      ),
    ];
    return this.updateProfile({
      settings: {
        ...settings,
        studio: {
          ...settings.studio,
          guideCompletedLessonIds: unique,
        },
      },
    });
  }

  /**
   * The account a loaded profile belongs to, or `null` when it carries no
   * stamp (a stock profile that has never been saved).
   */
  private ownerIdOf(profile: UserProfile): string | null {
    const id = profile?.id;
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  }

  private clearCachedProfileKnowledge(profile: UserProfile): void {
    const kb = profile.knowledgeBase;
    if (!kb) return;
    const profileDerivedIds = new Set([
      'kb-profile-identity',
      'kb-profile-goals',
      'kb-profile-studio',
      'kb-profile-expertise',
    ]);
    profile.knowledgeBase = {
      ...kb,
      dataPoints: (kb.dataPoints || []).filter((point: any) =>
        !profileDerivedIds.has(point?.id)
      ),
      genreAnalysis: {},
    };
  }

  async acquireUpgrade(u: any): Promise<boolean> {
    const p = this.profile();
    if (u.type === 'Gear' && !p.equipment.includes(u.title)) {
      p.equipment.push(u.title);
    }
    if (u.type === 'Software' && !p.daw.includes(u.title)) {
      p.daw.push(u.title);
    }
    if (u.type === 'Service' && !p.services.includes(u.title)) {
      p.services.push(u.title);
    }
    if (u.recommendationId) {
      p.recommendationPreferences = {
        ...p.recommendationPreferences,
        [u.recommendationId]: {
          ...(p.recommendationPreferences?.[u.recommendationId] || {}),
          state: 'acquired',
          updatedAt: Date.now(),
        },
      };
      p.recommendationHistory = [
        ...(p.recommendationHistory || []),
        {
          recommendationId: u.recommendationId,
          title: u.title || '',
          type: u.type || 'Gear',
          state: 'acquired',
          updatedAt: Date.now(),
        },
      ];
    }
    return this.updateProfile(p);
  }
  async completeUpgrade(u: any): Promise<boolean> {
    const p = this.profile();
    if (u.type === 'Gear' && !p.equipment.includes(u.title)) {
      p.equipment.push(u.title);
    }
    if (u.type === 'Software' && !p.daw.includes(u.title)) {
      p.daw.push(u.title);
    }
    if (u.type === 'Service' && !p.services.includes(u.title)) {
      p.services.push(u.title);
    }
    if (u.recommendationId) {
      p.recommendationPreferences = {
        ...p.recommendationPreferences,
        [u.recommendationId]: {
          ...(p.recommendationPreferences?.[u.recommendationId] || {}),
          state: 'completed',
        },
      };
      p.recommendationHistory = [
        ...(p.recommendationHistory || []),
        {
          recommendationId: u.recommendationId,
          title: u.title || '',
          type: u.type || 'Gear',
          state: 'completed',
          updatedAt: Date.now(),
        },
      ];
    }
    return this.updateProfile(p);
  }
  async updateExpertise(u: Partial<ExpertiseLevels>) {
    await this.updateProfile({
      expertise: { ...this.profile().expertise, ...u },
    });
  }
  /**
   * Add a collaborator to the roster. Previously an empty method, so the
   * "add member" affordance in the profile surface silently did nothing.
   *
   * Returns the profile as stored, so a caller holding a working copy (the
   * profile editor does) can sync just the roster from it.
   */
  async addTeamMember(m: any): Promise<UserProfile> {
    const name = (m?.name || '').trim();
    if (!name) return this.profile();
    const p = this.profile();
    const existing = p.team || [];
    if (existing.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      return p;
    }
    const member = {
      id: m?.id || `tm-${Date.now().toString(36)}`,
      name,
      role: m?.role || 'Collaborator',
      email: m?.email || undefined,
      share: Number.isFinite(m?.share) ? m.share : 0,
      bio: m?.bio || undefined,
      joinedAt: m?.joinedAt || new Date().toISOString(),
    };
    await this.updateProfile({ team: [...existing, member] });
    return this.profile();
  }

  /**
   * Remove a collaborator from the roster — the counterpart to
   * `addTeamMember`. Without it a roster could only ever grow, so a member
   * added by mistake was permanent.
   */
  async removeTeamMember(id: string): Promise<UserProfile> {
    if (!id) return this.profile();
    const team = (this.profile().team || []).filter((t) => t.id !== id);
    await this.updateProfile({ team });
    return this.profile();
  }
  async updateFinancials(u: Partial<ProfessionalFinancials>) {
    await this.updateProfile({
      financials: { ...this.profile().financials, ...u },
    });
  }
  async recordAudit(l: ProfileAuditLog): Promise<boolean> {
    return this.updateProfile({
      strategicHealthScore: l.score,
      criticalDeficits: l.deficits,
      auditHistory: [l, ...(this.profile().auditHistory || [])].slice(0, 20),
    });
  }
  /**
   * Record a decision on a recommendation (saved / dismissed / not-relevant).
   * This was an empty method, so the Command Center's save & dismiss buttons
   * changed nothing and the recommendation inbox never filled.
   */
  async setRecommendationState(
    id: string,
    state: RecommendationHistoryEntry['state'],
    meta?: any
  ): Promise<boolean> {
    if (!id) return false;
    const p = this.profile();
    const now = Date.now();
    p.recommendationPreferences = {
      ...(p.recommendationPreferences || {}),
      [id]: {
        ...(p.recommendationPreferences?.[id] || {}),
        state,
        updatedAt: now,
      },
    };
    p.recommendationHistory = [
      ...(p.recommendationHistory || []),
      {
        recommendationId: id,
        title: meta?.title || '',
        type: (meta?.type || 'Gear') as RecommendationHistoryEntry['type'],
        state,
        updatedAt: now,
      },
    ];
    return this.updateProfile(p);
  }

  /** Per-cabinet Tha Spot stats, keyed by game id. */
  private gameStatFor(gameId: string) {
    const stats = { ...(this.profile().gameStats || {}) };
    return {
      stats,
      entry: stats[gameId] || {
        launches: 0,
        plays: 0,
        wins: 0,
        losses: 0,
        totalScore: 0,
        bestScore: 0,
        lastPlayedAt: 0,
      },
    };
  }

  /** Record a cabinet launch so play history and rails have real data. */
  async recordGameLaunch(gameId: string, context?: any) {
    if (!gameId) return;
    const { stats, entry } = this.gameStatFor(gameId);
    stats[gameId] = {
      ...entry,
      launches: (entry.launches || 0) + 1,
      lastPlayedAt: Date.now(),
      lastContext: context ?? null,
    };
    await this.updateProfile({ gameStats: stats });
  }

  /**
   * Record a finished match. Score/outcome come straight from the cabinet's
   * telemetry payload, so the career timeline can report real sessions.
   */
  async recordGameResult(gameId: string, result?: any) {
    if (!gameId) return;
    const { stats, entry } = this.gameStatFor(gameId);
    const score = Number(result?.score);
    const hasScore = Number.isFinite(score);
    const outcome = String(result?.outcome || result?.result || '').toLowerCase();
    stats[gameId] = {
      ...entry,
      plays: (entry.plays || 0) + 1,
      wins: (entry.wins || 0) + (outcome === 'win' ? 1 : 0),
      losses: (entry.losses || 0) + (outcome === 'loss' ? 1 : 0),
      totalScore: (entry.totalScore || 0) + (hasScore ? score : 0),
      bestScore: hasScore
        ? Math.max(entry.bestScore || 0, score)
        : entry.bestScore || 0,
      lastScore: hasScore ? score : entry.lastScore ?? null,
      lastResult: outcome || null,
      lastPlayedAt: Date.now(),
    };
    await this.updateProfile({ gameStats: stats });
  }

  /**
   * Download the profile as a JSON archive. Returns false when the browser
   * cannot produce the file, so the caller never claims a backup that does
   * not exist.
   */
  exportProfile(): boolean {
    try {
      const data = JSON.stringify(this.profile(), null, 2);
      const blob = new Blob([data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `smuve_profile_${this.profile().artistName}_${Date.now()}.json`;
      // Firefox and mobile browsers cancel a download whose anchor is not in
      // the document, and revoking the URL in the same tick can truncate it.
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      this.logger.info('Profile exported successfully.');
      return true;
    } catch (e) {
      this.logger.warn('Profile export failed', e);
      return false;
    }
  }

  async importProfile(file: File): Promise<boolean> {
    try {
      const text = await file.text();
      const imported = JSON.parse(text) as Partial<UserProfile>;
      // Basic validation
      if (
        !imported ||
        typeof imported !== 'object' ||
        !imported.artistName ||
        !imported.settings
      ) {
        throw new Error('Invalid profile data format.');
      }
      await this.updateProfile(normalizeImportedProfile(imported));
      this.logger.info('Profile imported successfully.');
      return true;
    } catch (e) {
      this.logger.error('Profile import failed', e);
      return false;
    }
  }
}
