import { Injectable, computed, inject, signal } from '@angular/core';
import {
  CINEMA_SNAPSHOT_MIN_VERSION,
  CINEMA_SNAPSHOT_VERSION,
  CinemaRestoreReport,
  CinemaSnapshot,
  ProductionMode,
  VideoEngineService,
} from './video-engine.service';
import { LocalStorageService, PersistenceState } from './local-storage.service';
import { LoggingService } from './logging.service';
import {
  sanitizeAiVfxSectionPlan,
  type AiVfxSectionPlan,
} from './ai-vfx';
import {
  sanitizeMusicBarsPerPart,
  type MusicBarsPerPart,
} from './export-ranges';
import {
  sanitizeDirectorShotPlan,
  type DirectorShotPlan,
} from './director-shot-plan';
import { saveString, deleteSaved } from './guarded-storage';

/**
 * A saved project as the project list needs it. The edit itself is deliberately
 * not included: listing every project should not pull every timeline, every
 * clip and every captured still into memory just to draw names and dates.
 */
export interface CinemaProjectSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  productionMode: ProductionMode;
  presetName: string;
  clipCount: number;
  markerCount: number;
  /** Music Video Maker delivery length saved with the edit. */
  musicBarsPerPart: MusicBarsPerPart;
  /** Clips saved without media — they need re-ingesting when reopened. */
  needsMediaCount: number;
}

/** A stored project: its summary plus the full edit. */
interface CinemaProjectRecord extends CinemaProjectSummary {
  snapshot: CinemaSnapshot;
}

/** One recovery copy of the timeline while it has unsaved edits. */
export interface CinemaDraftRecord {
  id: string;
  projectId: string | null;
  name: string;
  savedAt: number;
  snapshot: CinemaSnapshot;
}

/** Outcome of a save, so the UI reports what happened instead of assuming. */
export interface CinemaSaveOutcome {
  ok: boolean;
  id: string | null;
  message: string;
}

export interface CinemaOpenOutcome {
  ok: boolean;
  message: string;
  report?: CinemaRestoreReport;
  /**
   * Footage that came back with the project, keyed by the clip's `mediaId`. The
   * caller mints object urls from these — the service deliberately does not, so
   * that whoever creates a url is also the one who revokes it.
   */
  media?: Map<string, Blob>;
  /**
   * The project's audio bed, when one was stored. It rides back here rather
   * than in `media` because the caller re-attaches it to the engine by name,
   * not by clip.
   */
  audioBed?: { blob: Blob; name: string } | null;
  /** The Director's saved section effect plan, when the project carried one. */
  sectionVfxPlan?: AiVfxSectionPlan | null;
  /** The Director's saved shot list and brief, when the project carried one. */
  directorShotPlan?: DirectorShotPlan | null;
}

/** Stored footage, addressed by `projectId::mediaId`. */
export interface CinemaMediaRecord {
  id: string;
  projectId: string;
  mediaId: string;
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

const STORE = 'cinema_projects';
const MEDIA_STORE = 'cinema_media';
const DRAFT_STORE = 'cinema_drafts';
/** Media scope used by a recovery draft that is not attached to a project. */
const DRAFT_MEDIA_SCOPE = 'draft';
const DRAFT_ID = 'image-video-lab';
/** A week-old draft is more likely to surprise than to recover anything. */
const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * The project that was open when the page last unloaded. Kept outside the
 * project records so a new document can ask for it before the async project
 * list has loaded.
 */
const LAST_PROJECT_KEY = 'smuve_cinema_last_project';

/**
 * Reserved media id for the project's audio bed.
 *
 * The bed is not a clip, so it has no `mediaId` of its own; giving it a key in
 * the same store means it is written, pruned and deleted by the same code that
 * handles footage, instead of a second path that could drift out of step.
 */
export const AUDIO_BED_MEDIA_ID = 'audio-bed';
const MAX_NAME_LENGTH = 60;

/**
 * Persistence for the CinemaEngine.
 *
 * Long-form work is the whole point of the module — a film, a music video, a
 * broadcast rundown — and until now every edit died with the tab, because none
 * of the engine's state was ever written down. This saves the *edit*: the
 * timeline, the shots, the markers, the delivery preset and the broadcast
 * settings.
 *
 * Media is stored separately from the edit. Ingested files and camera takes
 * arrive as `blob:` object URLs, so the component collects their bytes before a
 * save and the reopen path returns fresh Blobs for the renderer to rehydrate.
 * `data:` URLs remain self-contained in the snapshot. If a source cannot be
 * read, the project is still saved and reports the missing footage honestly.
 *
 * Records live in their own IndexedDB store. The shared `projects` store is read
 * back whole by ProjectService as audio `Project`s, so a video timeline parked
 * there would surface in the Studio project list as a broken audio project.
 */
@Injectable({
  providedIn: 'root',
})
export class CinemaProjectService {
  private storage = inject(LocalStorageService);
  private logger = inject(LoggingService);
  private engine = inject(VideoEngineService);

  /** Saved projects, most recently updated first. */
  projects = signal<CinemaProjectSummary[]>([]);
  /** The project the current edit belongs to, or null before it is first saved. */
  activeProjectId = signal<string | null>(null);
  /** True while a write or read is in flight, so the UI can disable the controls. */
  isBusy = signal(false);
  /**
   * Why persistence is or is not usable. IndexedDB is missing on some hosts,
   * locked by another open tab on others, and `saveItem` treats every one of
   * those as a no-op — which would let the UI announce a save that never
   * happened.
   */
  storageState = signal<PersistenceState>('ready');
  lastError = signal<string | null>(null);

  /** A resume is consumed once per document; re-entering the lab must not replay it. */
  private resumeConsumed = false;

  activeProject = computed(() => {
    const id = this.activeProjectId();
    return id === null
      ? null
      : (this.projects().find((project) => project.id === id) ?? null);
  });

  /**
   * The last project auto-resume read but did not open, kept for a manual retry
   * after the artist cancels the replacement guard. It survives route changes
   * because this service does; it is cleared by opening or saving a project.
   */
  pendingResumeId = signal<string | null>(null);

  pendingResumeProject = computed(() => {
    const id = this.pendingResumeId();
    return id === null
      ? null
      : (this.projects().find((project) => project.id === id) ?? null);
  });

  hasProjects = computed(() => this.projects().length > 0);

  storageAvailable = computed(() => this.storageState() === 'ready');

  /**
   * Operator-facing reason saving is impossible, or null when it is possible.
   *
   * Kept beside the state that produces it so the wording cannot drift from the
   * cause: a browser without IndexedDB and a browser whose database is held by
   * another tab need completely different actions from the operator.
   */
  storageNotice = computed(() => {
    const state = this.storageState();
    if (state === 'ready') return null;
    if (state === 'blocked') {
      return 'Project storage is locked by another open tab of this app. Close the other tabs and reload, then save again.';
    }
    if (state === 'unsupported') {
      return 'This browser cannot store projects (IndexedDB is unavailable), so this edit cannot be saved. Export the master instead.';
    }
    return 'Project storage could not be opened on this device, so this edit cannot be saved. Export the master instead.';
  });

  constructor() {
    void this.refresh();
  }

  /** Re-read the saved projects from storage. Safe to call at any time. */
  async refresh(): Promise<CinemaProjectSummary[]> {
    const state = await this.storage.persistenceStatus();
    this.storageState.set(state);
    if (state !== 'ready') {
      this.projects.set([]);
      return [];
    }

    try {
      const records = ((await this.storage.getAllItems(STORE)) ??
        []) as CinemaProjectRecord[];
      const summaries = records
        .filter((record) => !!record?.id)
        .map((record) => this.toSummary(record))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      this.projects.set(summaries);
      return summaries;
    } catch (error) {
      this.logger.error('CinemaProjectService: could not read projects', error);
      this.lastError.set('Saved projects could not be read on this device.');
      this.projects.set([]);
      return [];
    }
  }

  /**
   * Keep one recovery copy of the timeline while it has unsaved edits, so a
   * crash or a closed tab does not throw the session away. It is replaced in
   * place, never listed as a project, and cleared by the next successful save.
   */
  async saveDraft(
    name: string,
    media?: Map<string, Blob>
  ): Promise<void> {
    const state = await this.storage.persistenceStatus();
    if (state !== 'ready') return;
    const record: CinemaDraftRecord = {
      id: DRAFT_ID,
      projectId: this.activeProjectId(),
      name: this.normalizeName(name),
      savedAt: Date.now(),
      snapshot: this.engine.snapshot(),
    };
    try {
      // A scratch timeline has no project library, so its recovery copy owns
      // the bytes. A draft attached to a saved project reads them from that
      // project's library instead.
      if (record.projectId === null) {
        await this.persistMedia(
          DRAFT_MEDIA_SCOPE,
          this.referencedMediaIds(record.snapshot),
          media,
          record.snapshot,
          true
        );
      }
      await this.storage.saveItem(DRAFT_STORE, record);
    } catch (error) {
      this.logger.error('CinemaProjectService: could not save the draft', error);
    }
  }

  /**
   * Read the footage a recovery snapshot references from its project library.
   *
   * A draft stores media ids, not blob urls, so applying one has to rehydrate
   * the same way opening a project does. A scratch draft has no project id and
   * therefore no stored footage; its clips come back offline for relinking.
   */
  async mediaForSnapshot(
    projectId: string | null,
    snapshot: CinemaSnapshot
  ): Promise<Map<string, Blob>> {
    const referenced = this.referencedMediaIds(snapshot);
    // A scratch draft has no project library; the bytes live in its own scope.
    if (!projectId) return this.loadMedia(DRAFT_MEDIA_SCOPE, referenced);
    return this.loadMedia(projectId, referenced);
  }

  /** The recovery copy, if it is still recent enough to trust. */
  async readDraft(): Promise<CinemaDraftRecord | null> {
    const state = await this.storage.persistenceStatus();
    if (state !== 'ready') return null;
    try {
      const record = (await this.storage.getItem(DRAFT_STORE, DRAFT_ID)) as
        | CinemaDraftRecord
        | null;
      if (!record?.snapshot) return null;
      if (Date.now() - record.savedAt > DRAFT_MAX_AGE_MS) {
        await this.storage.deleteItem(DRAFT_STORE, DRAFT_ID);
        return null;
      }
      return record;
    } catch (error) {
      this.logger.error('CinemaProjectService: could not read the draft', error);
      return null;
    }
  }

  async clearDraft(): Promise<void> {
    try {
      await this.storage.deleteItem(DRAFT_STORE, DRAFT_ID);
      await this.clearMediaScope(DRAFT_MEDIA_SCOPE);
    } catch (error) {
      this.logger.error('CinemaProjectService: could not clear the draft', error);
    }
  }

  /** Whether this document still has an unconsumed project to reopen. */
  hasResumableProject(): boolean {
    return !this.resumeConsumed && this.readStoredProjectId() !== null;
  }

  /**
   * The project to reopen after a page reload, or null when there is none.
   *
   * One-shot per document: the Cinema lab is a route, so it is destroyed and
   * recreated whenever the artist visits another surface. Replaying the stored
   * pointer there would replace an edit that has started since the reload.
   */
  async takeResumableProjectId(): Promise<string | null> {
    if (this.resumeConsumed) return null;
    this.resumeConsumed = true;

    const id = this.readStoredProjectId();
    if (!id) {
      this.pendingResumeId.set(null);
      return null;
    }

    const projects = await this.refresh();
    if (projects.some((project) => project.id === id)) {
      // Kept after this one-shot read so a cancelled guard can still offer a
      // manual "Resume last project" action for the rest of the session.
      this.pendingResumeId.set(id);
      return id;
    }

    // Deleted in another tab, or storage was cleared: forget it rather than
    // retrying a dead pointer on every load.
    this.pendingResumeId.set(null);
    this.writeStoredProjectId(null);
    return null;
  }

  /** Make `id` the open project and remember it for the next page load. */
  private setActiveProject(id: string | null): void {
    this.activeProjectId.set(id);
    this.writeStoredProjectId(id);
  }

  private readStoredProjectId(): string | null {
    try {
      return typeof localStorage === 'undefined'
        ? null
        : localStorage.getItem(LAST_PROJECT_KEY);
    } catch {
      return null;
    }
  }

  private writeStoredProjectId(id: string | null): void {
    try {
      if (typeof localStorage === 'undefined') return;
      if (id) saveString(LAST_PROJECT_KEY, id, 'localStorage');
      else deleteSaved(LAST_PROJECT_KEY, 'localStorage');
    } catch (error) {
      // Persistence still works; only the automatic reopen is unavailable.
      this.logger.warn(
        'CinemaProjectService: could not remember the open project',
        error
      );
    }
  }

  /**
   * Write the current edit. Passing `id` overwrites that project; otherwise a new
   * one is created and becomes the active project.
   */
  async save(
    name: string,
    id: string | null = this.activeProjectId(),
    media?: Map<string, Blob>,
    sectionVfxPlan?: AiVfxSectionPlan | null,
    directorShotPlan?: DirectorShotPlan | null
  ): Promise<CinemaSaveOutcome> {
    if (this.isBusy()) {
      return { ok: false, id, message: 'A save is already in progress.' };
    }

    const title = this.normalizeName(name);
    this.isBusy.set(true);
    this.lastError.set(null);

    try {
      const state = await this.storage.persistenceStatus();
      if (state !== 'ready') {
        // Deliberately not mirrored into `lastError`: the panel already shows
        // the storage notice for as long as the state lasts, and setting both
        // printed the same sentence twice on screen.
        this.storageState.set(state);
        const message = this.storageNotice() ?? 'This edit cannot be saved.';
        return { ok: false, id: null, message };
      }

      const snapshot = this.engine.snapshot();
      // The section plan belongs to the Director, not the engine, so it rides in
      // on the save call. Validate before writing: a project must only ever
      // carry a plan its own console can render.
      const savedSectionVfx = sanitizeAiVfxSectionPlan(sectionVfxPlan);
      if (savedSectionVfx) snapshot.sectionVfxPlan = savedSectionVfx;
      // The shot list and its brief live on the Director, so they ride in on the
      // save call. Validate before writing so a project can only carry a list
      // its own console can render.
      const savedShotPlan = sanitizeDirectorShotPlan(directorShotPlan);
      if (savedShotPlan) snapshot.directorShotPlan = savedShotPlan;
      // Read the overwrite target back from storage instead of trusting the
      // in-memory list: after a failed refresh that list is empty while the
      // record is still on disk, and minting a fresh id there would fork a
      // duplicate and orphan the original.
      const existing = id
        ? ((await this.storage.getItem(STORE, id)) as CinemaProjectRecord | null)
        : null;
      const projectId = id ?? this.mintId();
      const supplied = new Set(media?.keys() ?? []);
      const now = Date.now();
      const record: CinemaProjectRecord = {
        id: projectId,
        name: title,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        productionMode: snapshot.productionMode,
        presetName: this.engine.deliveryPreset().name,
        clipCount: this.countClips(snapshot),
        markerCount: snapshot.markers.length,
        musicBarsPerPart: sanitizeMusicBarsPerPart(snapshot.musicBarsPerPart),
        needsMediaCount: this.countClipsWithoutMedia(snapshot, supplied),
        snapshot,
      };

      // Footage first. If storage is full the record must not land either, or a
      // project would read as saved with its media quietly absent.
      const storedMedia = await this.persistMedia(
        projectId,
        this.referencedMediaIds(snapshot),
        media,
        snapshot
      );

      await this.storage.saveItem(STORE, record);
      this.setActiveProject(record.id);
      this.pendingResumeId.set(null);
      await this.refresh();

      const footage =
        storedMedia > 0 ? ` ${storedMedia} media file(s) stored.` : '';
      const stale =
        record.needsMediaCount > 0
          ? ` ${record.needsMediaCount} clip${record.needsMediaCount === 1 ? ' has' : 's have'} no footage attached.`
          : '';
      return {
        ok: true,
        id: record.id,
        message: `PROJECT SAVED: ${record.name.toUpperCase()} · ${record.clipCount} CLIP(S), ${record.markerCount} MARKER(S).${footage}${stale}`,
      };
    } catch (error) {
      this.logger.error('CinemaProjectService: save failed', error);
      const message =
        'This project could not be saved — storage rejected the write. Free up space and save again.';
      this.lastError.set(message);
      return { ok: false, id, message };
    } finally {
      this.isBusy.set(false);
    }
  }

  /** Load a saved project into the engine, replacing the current edit. */
  async open(id: string): Promise<CinemaOpenOutcome> {
    if (this.isBusy()) {
      return { ok: false, message: 'A project operation is already in progress.' };
    }

    this.isBusy.set(true);
    this.lastError.set(null);

    try {
      const record = (await this.storage.getItem(STORE, id)) as
        | CinemaProjectRecord
        | null;
      if (!record?.snapshot) {
        const message = 'That project is no longer in storage.';
        this.lastError.set(message);
        return { ok: false, message };
      }

      // Older-but-known formats are upgraded on load rather than refused: a
      // project saved before the FX rack existed is still the artist's work, and
      // the fields it does not carry take their neutral defaults.
      const version = record.snapshot.version;
      if (
        typeof version !== 'number' ||
        version < CINEMA_SNAPSHOT_MIN_VERSION ||
        version > CINEMA_SNAPSHOT_VERSION
      ) {
        // Checked rather than ignored: a record from a *newer* build can carry
        // fields this one does not understand, and reading it as if it were the
        // current shape would drop them without ever saying so.
        const message = `That project was saved by a different version of the app (format ${
          version ?? 'unknown'
        }), so it cannot be opened here.`;
        this.lastError.set(message);
        return { ok: false, message };
      }

      const report = this.engine.restore(record.snapshot);
      this.setActiveProject(record.id);
      this.pendingResumeId.set(null);

      const media = await this.loadMedia(
        record.id,
        this.referencedMediaIds(record.snapshot)
      );
      // Recounted with the footage in hand: a clip with no url that has a stored
      // blob is not missing anything.
      report.clipsMissingMedia = this.countClipsWithoutMedia(
        record.snapshot,
        new Set(media.keys())
      );

      const bedBlob = media.get(AUDIO_BED_MEDIA_ID) ?? null;
      // The bed is not a clip: it must not be counted as one when the caller
      // reports how much footage came back.
      media.delete(AUDIO_BED_MEDIA_ID);
      const audioBed =
        bedBlob && record.snapshot.audioOverlay
          ? { blob: bedBlob, name: record.snapshot.audioOverlay.name }
          : null;

      const footage =
        media.size > 0
          ? ` ${media.size} clip${media.size === 1 ? '' : 's'} restored with stored footage.`
          : '';
      const missing =
        report.clipsMissingMedia > 0
          ? ` ${report.clipsMissingMedia} clip${report.clipsMissingMedia === 1 ? '' : 's'} still need footage.`
          : '';
      const bedNote = audioBed
        ? ' Audio bed restored.'
        : record.snapshot.audioOverlay
          ? ' The audio bed needs re-attaching.'
          : '';
      // A plan written by an older build, or one that lost its sections, opens
      // as no plan rather than as a list the console cannot apply.
      const sectionVfxPlan = sanitizeAiVfxSectionPlan(
        record.snapshot.sectionVfxPlan
      );
      const vfxNote = sectionVfxPlan ? ' Section effects restored.' : '';
      // Older projects simply lack this field. A malformed one opens as no shot
      // list instead of a console that cannot stage what it shows.
      const directorShotPlan = sanitizeDirectorShotPlan(
        record.snapshot.directorShotPlan
      );
      const shotNote = directorShotPlan ? ' Shot list restored.' : '';
      return {
        ok: true,
        report,
        media,
        audioBed,
        sectionVfxPlan,
        directorShotPlan,
        message: `PROJECT OPENED: ${record.name.toUpperCase()} · ${report.clips} CLIP(S), ${report.markers} MARKER(S).${footage}${missing}${bedNote}${vfxNote}${shotNote}`,
      };
    } catch (error) {
      this.logger.error('CinemaProjectService: open failed', error);
      const message = 'That project could not be opened.';
      this.lastError.set(message);
      return { ok: false, message };
    } finally {
      this.isBusy.set(false);
    }
  }

  /** Delete a stored project. Clears the active pointer when it was the one. */
  async remove(id: string): Promise<boolean> {
    if (this.isBusy()) return false;

    this.isBusy.set(true);
    this.lastError.set(null);

    try {
      await this.storage.deleteItem(STORE, id);
      // Take the footage with it — nothing else can reference those keys.
      const mediaKeys = await this.storage.getAllKeys(MEDIA_STORE);
      for (const key of mediaKeys) {
        if (typeof key === 'string' && key.startsWith(`${id}::`)) {
          await this.storage.deleteItem(MEDIA_STORE, key);
        }
      }
      if (this.activeProjectId() === id) this.setActiveProject(null);
      if (this.pendingResumeId() === id) this.pendingResumeId.set(null);
      await this.refresh();
      return true;
    } catch (error) {
      this.logger.error('CinemaProjectService: delete failed', error);
      this.lastError.set('That project could not be deleted.');
      return false;
    } finally {
      this.isBusy.set(false);
    }
  }

  /** Detach the current edit from its stored project without deleting it. */
  startNew(): void {
    this.setActiveProject(null);
    this.lastError.set(null);
  }

  /** Record a summary for the given preset name, so the list can show it. */
  private toSummary(record: CinemaProjectRecord): CinemaProjectSummary {
    return {
      id: record.id,
      name: record.name,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      productionMode: record.productionMode,
      presetName: record.presetName,
      clipCount: record.clipCount ?? 0,
      markerCount: record.markerCount ?? 0,
      // Older records have no summary field; their snapshot (or the default)
      // is still the saved choice. A malformed value falls back to 16.
      musicBarsPerPart: sanitizeMusicBarsPerPart(
        record.musicBarsPerPart ?? record.snapshot?.musicBarsPerPart
      ),
      needsMediaCount: record.needsMediaCount ?? 0,
    };
  }

  private countClips(snapshot: CinemaSnapshot): number {
    return (snapshot.tracks ?? []).reduce(
      (total, track) => total + (track.clips?.length ?? 0),
      0
    );
  }

  /**
   * Clips that will have nothing to draw when this project is reopened: no
   * inline `data:` url of their own, and no stored footage to mint one from.
   *
   * `storedIds` is the set of media ids that will be (or were) available, so a
   * clip whose footage is in the library is not counted as missing.
   */
  private countClipsWithoutMedia(
    snapshot: CinemaSnapshot,
    storedIds: Set<string> = new Set()
  ): number {
    return (snapshot.tracks ?? []).reduce(
      (total, track) =>
        total +
        (track.clips ?? []).filter(
          (clip) =>
            clip.type !== 'overlay' &&
            !clip.url &&
            !(clip.mediaId && storedIds.has(clip.mediaId))
        ).length,
      0
    );
  }

  /** Every media id the snapshot's clips point at. */
  private referencedMediaIds(snapshot: CinemaSnapshot): Set<string> {
    const ids = new Set<string>();
    (snapshot.tracks ?? []).forEach((track) =>
      (track.clips ?? []).forEach((clip) => {
        if (clip.mediaId) ids.add(clip.mediaId);
      })
    );
    if (snapshot.audioOverlay) ids.add(AUDIO_BED_MEDIA_ID);
    return ids;
  }

  private mediaKey(projectId: string, mediaId: string): string {
    return `${projectId}::${mediaId}`;
  }

  /**
   * Write the footage the timeline references, and release what it no longer
   * does — a re-cut that dropped a take should not leave its bytes behind.
   *
   * Media is addressed as `projectId::mediaId` so a project's library can be
   * pruned and deleted by key prefix, without reading a single blob back.
   */
  private async persistMedia(
    projectId: string,
    referenced: Set<string>,
    media: Map<string, Blob> | undefined,
    snapshot: CinemaSnapshot,
    keepExisting = false
  ): Promise<number> {
    const keys = await this.storage.getAllKeys(MEDIA_STORE);
    const existing = new Set(
      keys.filter((key): key is string => typeof key === 'string')
    );
    for (const key of keys) {
      if (typeof key !== 'string' || !key.startsWith(`${projectId}::`)) continue;
      if (referenced.has(key.slice(projectId.length + 2))) continue;
      await this.storage.deleteItem(MEDIA_STORE, key);
    }

    if (!media || media.size === 0) return 0;

    const names = new Map<string, string>();
    (snapshot.tracks ?? []).forEach((track) =>
      (track.clips ?? []).forEach((clip) => {
        if (clip.mediaId) names.set(clip.mediaId, clip.name);
      })
    );

    let stored = 0;
    for (const [mediaId, blob] of media) {
      if (!referenced.has(mediaId) || !blob || blob.size === 0) continue;
      const record: CinemaMediaRecord = {
        id: this.mediaKey(projectId, mediaId),
        projectId,
        mediaId,
        name: names.get(mediaId) ?? 'Footage',
        type: blob.type || 'application/octet-stream',
        size: blob.size,
        blob,
      };
      if (keepExisting && existing.has(record.id)) continue;
      await this.storage.saveItem(MEDIA_STORE, record);
      stored += 1;
    }
    return stored;
  }

  /** Release every stored blob in a scope, used when a draft is discarded. */
  private async clearMediaScope(scope: string): Promise<void> {
    const keys = await this.storage.getAllKeys(MEDIA_STORE);
    for (const key of keys) {
      if (typeof key !== 'string' || !key.startsWith(`${scope}::`)) continue;
      await this.storage.deleteItem(MEDIA_STORE, key);
    }
  }

  /** Read back the footage a snapshot references, one key at a time. */
  private async loadMedia(
    projectId: string,
    referenced: Set<string>
  ): Promise<Map<string, Blob>> {
    const found = new Map<string, Blob>();
    for (const mediaId of referenced) {
      try {
        const record = (await this.storage.getItem(
          MEDIA_STORE,
          this.mediaKey(projectId, mediaId)
        )) as CinemaMediaRecord | null;
        if (record?.blob) found.set(mediaId, record.blob);
      } catch (error) {
        this.logger.warn('CinemaProjectService: stored media unreadable', error);
      }
    }
    return found;
  }

  private normalizeName(name: string): string {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return 'Untitled Cinema Project';
    return trimmed.slice(0, MAX_NAME_LENGTH);
  }

  private mintId(): string {
    const random =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2);
    return `cinema-${Date.now().toString(36)}-${random}`;
  }
}
