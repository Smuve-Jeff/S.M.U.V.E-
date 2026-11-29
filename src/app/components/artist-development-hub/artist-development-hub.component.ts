import { Component, signal, inject, computed, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ArtistDevelopmentService, ArtistDevelopmentPanel, ProRegistration, WorkRegistration, DSP_PLATFORMS } from '../../services/artist-development.service';
import { InteractionDialogService } from '../../services/interaction-dialog.service';
import {
  ArtistPathwayService,
  PathwayArea,
  PathwayAreaStanding,
  PathwayRecordSurface,
  PathwayStepProgress,
  AREA_ORDER,
} from '../../services/artist-pathway.service';
import {
  ArtistRegistryPathwayService,
  RegistryPhase,
} from '../../services/artist-registry-pathway.service';
import { UserProfileService } from '../../services/user-profile.service';
import { ArtistLifecycleService } from '../../services/artist-lifecycle.service';
import {
  ArtistLifecycleHistoryEntry,
  LifecyclePhaseId,
  LifecycleStatus,
  LIFECYCLE_PHASE_LABEL,
  LIFECYCLE_PHASE_ORDER,
} from '../../types/artist-lifecycle.types';
import { ReadinessState } from '../../types/release-readiness.types';
import {
  ProductionStageStatus,
  ProductionTrack,
  ReleaseProject,
  ReleaseType,
} from '../../types/release.types';

/** Every expandable card in this hub, owned by the service so they cannot drift. */
type HubPanel = ArtistDevelopmentPanel;

interface MomentumPhaseMove {
  id: LifecyclePhaseId;
  label: string;
  from: number;
  to: number;
  delta: number;
}

interface DevelopmentMomentum {
  latest: ArtistLifecycleHistoryEntry;
  previous: ArtistLifecycleHistoryEntry | null;
  /** Change from the previous snapshot, or null when only a baseline exists. */
  scoreDelta: number | null;
  /** Change from the oldest recorded snapshot. */
  sinceFirst: number | null;
  points: { generatedAt: string; overallScore: number }[];
  phaseMoves: MomentumPhaseMove[];
  focusChanged: boolean | null;
  focusTitle: string | null;
}

const historyTime = (entry: ArtistLifecycleHistoryEntry): number => {
  const parsed = Date.parse(String(entry?.generatedAt || ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

@Component({
  selector: 'app-artist-development-hub',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './artist-development-hub.component.html',
  styles: [
    `
      :host {
        display: block;
        background: #020617;
        min-height: 100vh;
      }
      .custom-scrollbar::-webkit-scrollbar {
        width: 4px;
      }
      .custom-scrollbar::-webkit-scrollbar-track {
        background: rgba(0, 0, 0, 0.1);
      }
      .custom-scrollbar::-webkit-scrollbar-thumb {
        background: rgba(168, 85, 247, 0.2);
        border-radius: 2px;
      }
      .score-ring {
        transition: stroke-dashoffset 1s ease;
      }

      /* ── Phone touch floor ────────────────────────────────────────────
         This hub was built for a mouse: dismiss buttons are 20-28px, mini
         links and "+ Register Work" are bare text, and the stage chips are
         5-up inside a card. On a phone every one of those is a thumb target,
         so each interactive control gets a 44px box at phone widths. */
      @media (max-width: 768px) {
        :host button,
        :host select,
        :host input,
        :host a[href] {
          min-height: 44px;
        }
        /* Only controls that are icon-sized need a width floor. A blanket
           width would push the 5-up stage chips past the card at 320px. */
        :host button[aria-label],
        :host select {
          min-width: 44px;
        }
        :host a[href] {
          display: inline-flex;
          align-items: center;
        }
      }
    `,
  ],
})
export class ArtistDevelopmentHubComponent implements OnInit {
  readonly dev = inject(ArtistDevelopmentService);
  private router = inject(Router);
  private dialog = inject(InteractionDialogService);
  private pathwayService = inject(ArtistPathwayService);
  private registryPathwayService = inject(ArtistRegistryPathwayService);
  private lifecycleService = inject(ArtistLifecycleService);
  private userProfile = inject(UserProfileService);

  /**
   * The pathway is computed from the saved profile, so it stays honest: steps
   * complete because the underlying evidence exists, never because a box was
   * ticked in this hub.
   */
  pathway = computed(() => this.pathwayService.readout(this.userProfile.profile()));

  /**
   * The genre- and journey-tuned registry pathway: the concrete moves from a
   * new musical journey to an official online music fingerprint.
   */
  registryPathway = computed(() =>
    this.registryPathwayService.registryPathway(this.userProfile.profile())
  );

  /** How many moves in a registry phase are already done. */
  phaseDone(phase: RegistryPhase): number {
    return phase.steps.filter((step) => step.done).length;
  }

  readonly pathwayAreas = AREA_ORDER;

  /** Which area card is expanded in the pathway panel. */
  openArea = signal<PathwayArea | null>(null);

  toggleArea(area: PathwayArea) {
    this.openArea.set(this.openArea() === area ? null : area);
  }

  areaSteps(area: PathwayArea): PathwayStepProgress[] {
    return this.pathway().steps.filter((entry) => entry.step.area === area);
  }

  areaFor(area: PathwayArea): PathwayAreaStanding | undefined {
    return this.pathway().areas.find((entry) => entry.area === area);
  }

  /** The single recommended move, rendered as the hero of the pathway panel. */
  nextAction() {
    return this.pathway().nextAction;
  }

  /**
   * The ordered queue behind the hero, from the same ordering rule, so the two
   * can only ever agree about what comes first.
   */
  nextQueue = computed(() =>
    this.pathwayService.todayList(this.userProfile.profile(), 3)
  );

  /**
   * The release currently in the pipeline. ReleasePipelineService persists it at
   * `knowledgeBase.currentRelease`, so reading it here cannot disagree with the
   * release workspace.
   */
  private activeRelease(): ReleaseProject | null {
    const knowledgeBase = (this.userProfile.profile() as any)?.knowledgeBase;
    return (knowledgeBase?.currentRelease as ReleaseProject) ?? null;
  }

  /** The lifecycle view over the pathway, plus readiness for that release. */
  lifecycle = computed(() =>
    this.lifecycleService.snapshot(
      this.userProfile.profile(),
      this.activeRelease()
    )
  );

  readiness = computed(() => this.lifecycle().releaseReadiness);

  /** Snapshots the profile has recorded when evidence changed, newest first. */
  readonly lifecycleHistory = computed<ArtistLifecycleHistoryEntry[]>(() => {
    const raw = this.userProfile.profile()?.lifecycleHistory;
    if (!Array.isArray(raw)) return [];
    return [...raw]
      .filter(
        (entry) =>
          Boolean(entry) &&
          typeof entry.generatedAt === 'string' &&
          Number.isFinite(entry.overallScore)
      )
      .sort((a, b) => historyTime(b) - historyTime(a));
  });

  /**
   * The recorded development trend. Every value is a comparison of snapshots
   * the profile actually stored; one snapshot is labelled a baseline instead
   * of being sold as momentum.
   */
  readonly developmentMomentum = computed<DevelopmentMomentum | null>(() => {
    const history = this.lifecycleHistory();
    if (!history.length) return null;

    const latest = history[0];
    const previous = history[1] ?? null;
    const oldest = history[history.length - 1];
    const numeric = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) ? value : null;
    const phaseMoves: MomentumPhaseMove[] = [];

    if (previous) {
      for (const id of LIFECYCLE_PHASE_ORDER) {
        const before = numeric(previous.phaseScores?.[id]);
        const after = numeric(latest.phaseScores?.[id]);
        if (before === null || after === null || before === after) continue;
        phaseMoves.push({
          id,
          label: LIFECYCLE_PHASE_LABEL[id],
          from: before,
          to: after,
          delta: after - before,
        });
      }
    }

    const currentFocus = this.lifecycle().nextBestMove;
    const focusTitle =
      currentFocus && latest.nextBestMoveId === currentFocus.id
        ? currentFocus.title
        : null;

    return {
      latest,
      previous,
      scoreDelta: previous
        ? latest.overallScore - previous.overallScore
        : null,
      sinceFirst:
        history.length > 1
          ? latest.overallScore - oldest.overallScore
          : null,
      points: history
        .slice(0, 8)
        .reverse()
        .map((entry) => ({
          generatedAt: entry.generatedAt,
          overallScore: entry.overallScore,
        })),
      phaseMoves,
      focusChanged: previous
        ? latest.nextBestMoveId !== previous.nextBestMoveId
        : null,
      focusTitle,
    };
  });

  readonly lifecyclePhaseOrder = LIFECYCLE_PHASE_ORDER;

  signedScore(value: number | null): string {
    if (value === null) return '—';
    return value > 0 ? `+${value}` : String(value);
  }

  momentumTone(value: number | null): string {
    if (value === null || value === 0) return 'text-slate-400';
    return value > 0 ? 'text-emerald-400' : 'text-rose-400';
  }

  momentumArrow(value: number | null): string {
    if (value === null || value === 0) return '→';
    return value > 0 ? '▲' : '▼';
  }

  momentumBarHeight(score: number): string {
    const safe = Number.isFinite(score)
      ? Math.max(0, Math.min(100, score))
      : 0;
    return `${Math.max(4, safe)}%`;
  }

  lifecycleTone(status: LifecycleStatus): string {
    switch (status) {
      case 'on-track':
        return 'border-emerald-500/30 bg-emerald-500/5';
      case 'at-risk':
        return 'border-amber-500/40 bg-amber-500/5';
      default:
        return 'border-white/10 bg-black/20';
    }
  }

  lifecycleLabel(status: LifecycleStatus): string {
    switch (status) {
      case 'on-track':
        return 'On track';
      case 'at-risk':
        return 'Blocked';
      default:
        return 'Needs work';
    }
  }

  readinessTone(state: ReadinessState): string {
    switch (state) {
      case 'ready':
        return 'text-emerald-400';
      case 'almost':
        return 'text-amber-400';
      case 'not-ready':
        return 'text-rose-400';
      default:
        return 'text-slate-400';
    }
  }

  readinessLabel(state: ReadinessState): string {
    switch (state) {
      case 'ready':
        return 'Ready';
      case 'almost':
        return 'Almost';
      case 'not-ready':
        return 'Not ready';
      default:
        return 'No data';
    }
  }

  completionTone(score: number): string {
    if (score === 100) return 'text-emerald-400';
    if (score >= 50) return 'text-amber-400';
    return 'text-slate-400';
  }

  stepTone(status: PathwayStepProgress['status']): string {
    switch (status) {
      case 'complete':
        return 'border-emerald-500/40 bg-emerald-500/5';
      case 'in-progress':
        return 'border-amber-500/40 bg-amber-500/5';
      case 'ready':
        return 'border-violet-500/40 bg-violet-500/5';
      default:
        return 'border-white/5 bg-black/20';
    }
  }

  stepLabel(status: PathwayStepProgress['status']): string {
    switch (status) {
      case 'complete':
        return 'Official';
      case 'in-progress':
        return 'In progress';
      case 'ready':
        return 'Start now';
      default:
        return 'Blocked';
    }
  }

  /** Real sign-up page for a step, taken from the fingerprint registry. */
  destinationFor(step: PathwayStepProgress['step']) {
    return this.pathwayService.destination(step.destinationId);
  }

  /** Open the profile pane that owns the evidence a step is waiting on. */
  openProfileEditor() {
    this.router.navigate(['/profile']);
  }

  /**
   * The dossier fields the Official Pathway evaluates but the artist has not
   * recorded yet. The hub used to name the gap without offering the surface
   * that fills it, so these steps stayed blocked with no visible route.
   */
  readonly journeyGaps = computed<string[]>(() => {
    const journey: any = this.userProfile.profile()?.musicalJourney ?? {};
    const gaps: string[] = [];
    if (!journey.originStory) gaps.push('your origin story');
    if (!journey.artistNameMeaning) gaps.push('what your name means');
    if (!journey.productionPhilosophy) gaps.push('your production philosophy');
    if (!journey.releaseVelocity) gaps.push('a release cadence');
    if (!journey.contentStrategy) gaps.push('a content strategy');
    if (!(journey.incomeStreams?.length > 0)) gaps.push('an income stream');
    return gaps;
  });

  /** Open the dossier wizard that records those fields. */
  openJourney() {
    this.router.navigate(['/journey']);
  }

  // Signals from service
  activePanel = this.dev.activePanel;
  proRegistrations = this.dev.proRegistrations;
  workRegistrations = this.dev.workRegistrations;
  dspAnalytics = this.dev.dspAnalytics;
  socialAccounts = this.dev.socialAccounts;
  digitalFingerprint = this.dev.digitalFingerprint;
  isScanning = this.dev.isScanning;

  // PRO form
  proForm = signal<Partial<ProRegistration>>({ organization: 'BMI' as any });
  showProForm = signal(false);
  workForm = signal<Partial<WorkRegistration>>({
    role: 'Writer' as any,
    sharePercentage: 100,
  });
  showWorkForm = signal(false);

  // Social form
  socialHandleInput = signal('');
  socialUrlInput = signal('');
  editingSocialIndex = signal<number | null>(null);

  readonly SOCIAL_PLATFORMS = this.dev.SOCIAL_PLATFORMS;

  // Computed
  platformCount = computed(
    () => this.socialAccounts().filter((a) => a.connected).length
  );
  totalStreams = computed(() => this.dspAnalytics()?.totalStreams || 0);
  totalFollowers = computed(() => this.dspAnalytics()?.totalFollowers || 0);
  trustScore = computed(() => this.digitalFingerprint()?.trustScore || 0);
  scoreColor = computed(() => {
    const s = this.trustScore();
    if (s >= 80) return '#10b981';
    if (s >= 50) return '#f59e0b';
    return '#ef4444';
  });

  // Catalog & Release
  catalog = this.dev.catalog;
  selectedRelease = this.dev.selectedRelease;
  showAddRelease = this.dev.showAddRelease;
  newReleaseForm = this.dev.newReleaseForm;

  /** Live text filter over the discography: name, type or status. */
  catalogQuery = signal('');

  filteredCatalog = computed(() => {
    const query = this.catalogQuery().trim().toLowerCase();
    const releases = this.catalog();
    if (!query) return releases;
    return releases.filter(
      (release) =>
        release.name.toLowerCase().includes(query) ||
        release.type.toLowerCase().includes(query) ||
        release.status.toLowerCase().includes(query)
    );
  });

  /**
   * Whether the active filter hides every release, to explain the empty grid.
   * The template checks the no-releases state first, so an empty catalog keeps
   * its own message and this only answers "nothing matched the query".
   */
  catalogFilterEmpty = computed(
    () =>
      this.catalogQuery().trim().length > 0 &&
      this.filteredCatalog().length === 0
  );

  /** One-tap panel jumps for the header, instead of hunting accordions. */
  readonly quickPanels: {
    panel: HubPanel;
    label: string;
    icon: string;
  }[] = [
    { panel: 'pathway', label: 'Pathway', icon: 'route' },
    { panel: 'fingerprint', label: 'Fingerprint', icon: 'fingerprint' },
    { panel: 'pro', label: 'PRO', icon: 'gavel' },
    { panel: 'dsp', label: 'DSP', icon: 'bar_chart' },
    { panel: 'money', label: 'Money', icon: 'savings' },
    { panel: 'social', label: 'Social', icon: 'share' },
    { panel: 'catalog', label: 'Catalog', icon: 'album' },
    { panel: 'release', label: 'Pipeline', icon: 'route' },
  ];

  readonly organizationOptions = [
    'BMI',
    'ASCAP',
    'SESAC',
    'SOCAN',
    'PRS',
    'GEMA',
    'Other',
  ] as const;

  ngOnInit() {
    this.dev.loadAll();
    // Nothing is generated here. Figures only exist once the artist records what
    // their own dashboard reports; until then the panel says so.
  }

  setPanel(panel: HubPanel) {
    this.activePanel.set(this.activePanel() === panel ? null : panel);
  }

  // ── PRO Registry ──────────────────────────────────────

  addProRegistration() {
    const form = this.proForm();
    if (!form.organization) return;
    this.dev.addProRegistration({
      organization: form.organization as any,
      membershipId: form.membershipId || '',
      ipiNumber: form.ipiNumber || '',
      caeNumber: form.caeNumber || '',
      publisher: form.publisher || '',
      publisherIpi: form.publisherIpi || '',
      registrationDate:
        form.registrationDate || new Date().toISOString().split('T')[0],
      status: form.status || 'active',
      territories: form.territories || ['Worldwide'],
    });
    this.showProForm.set(false);
    this.proForm.set({ organization: 'BMI' as any });
  }

  async removePro(org: string) {
    const confirmed = await this.dialog.confirm({
      title: 'Remove Registration',
      message: `Remove your ${org} record from this hub? ${org} still holds the membership; this clears only what S.M.U.V.E. stores.`,
      confirmLabel: 'Remove Record',
      cancelLabel: 'Keep Record',
      tone: 'danger',
    });
    if (confirmed) this.dev.removeProRegistration(org);
  }

  addWorkRegistration() {
    const form = this.workForm();
    const title = String(form.title || '').trim();
    if (!title) return;
    // An ISWC is assigned by a registration agency. The old fallback minted a
    // random `T-…` code, which put a fabricated identifier on a real work.
    this.dev.addWorkRegistration({
      iswc: String(form.iswc || '').trim(),
      title,
      role: (form.role as any) || 'Writer',
      sharePercentage: this.sharePercentage(form.sharePercentage),
      registrationDate:
        form.registrationDate || new Date().toISOString().split('T')[0],
      registeredWith: this.proRegistrations().map((reg) => reg.organization),
    });
    this.showWorkForm.set(false);
    this.workForm.set({ role: 'Writer' as any, sharePercentage: 100 });
  }

  async removeWork(index: number): Promise<void> {
    const title = this.dev.workRegistrations()[index]?.title || 'this work';
    const confirmed = await this.dialog.confirm({
      title: 'Remove Work',
      message: `Remove "${title}" from the works you have registered here?`,
      confirmLabel: 'Remove Work',
      cancelLabel: 'Keep Work',
      tone: 'danger',
    });
    if (confirmed) this.dev.removeWorkRegistration(index);
  }

  /** A writer's share is 0-100; anything else is stored as the whole work. */
  private sharePercentage(value: unknown): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100
      ? Math.round(parsed)
      : 100;
  }

  // ── Social Links ──────────────────────────────────────

  connectSocial(index: number) {
    const handle = this.socialHandleInput().trim();
    const url = this.socialUrlInput().trim();
    if (!handle) return;
    // The service owns the platform→address mapping; building it here produced
    // `twitter/x.com/...` for "Twitter / X" and dead links for every handle
    // saved without a typed URL.
    this.dev.connectSocialAccount(index, handle, url);
    this.socialHandleInput.set('');
    this.socialUrlInput.set('');
    this.editingSocialIndex.set(null);
  }

  disconnectSocial(index: number) {
    this.dev.disconnectSocialAccount(index);
  }

  startEditSocial(index: number) {
    this.editingSocialIndex.set(index);
    const acct = this.socialAccounts()[index];
    this.socialHandleInput.set(acct.handle);
    this.socialUrlInput.set(acct.url);
  }

  // ── Catalog Management ──────────────────────────────

  addRelease() {
    const form = this.newReleaseForm();
    if (!form.name) return;
    this.dev.addRelease({
      id: this.dev.generateReleaseId(),
      name: form.name || '',
      type: (form.type as ReleaseType) || 'Single',
      description: form.description || '',
      status: (form.status as ReleaseProject['status']) || 'Planning',
      tracks: form.tracks || [],
      credits: form.credits || { artistName: '', collaborators: [] },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      artworkUrl: form.artworkUrl || '',
      visualsUrl: form.visualsUrl || '',
    });
    this.showAddRelease.set(false);
    this.newReleaseForm.set({
      name: '',
      type: 'Single',
      description: '',
      status: 'Planning',
      tracks: [],
      credits: { artistName: '', collaborators: [] },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  selectRelease(id: string) {
    this.dev.selectRelease(id);
    this.setPanel('release');
  }

  async deleteRelease(id: string) {
    const confirmed = await this.dialog.confirm({
      title: 'Delete Release',
      message: 'Delete this release from your catalog?',
      confirmLabel: 'Delete Release',
      cancelLabel: 'Keep Release',
      tone: 'danger',
    });
    if (confirmed) {
      this.dev.removeRelease(id);
    }
  }

  getReleaseStatusIcon(status: string): string {
    const icons: Record<string, string> = {
      Planning: 'edit_note',
      Production: 'music_note',
      Visuals: 'image',
      Admin: 'description',
      Distributing: 'cloud_upload',
      Released: 'check_circle',
    };
    return icons[status] || 'help_outline';
  }

  getReleaseStatusColor(status: string): string {
    const colors: Record<string, string> = {
      Planning: 'text-amber-400',
      Production: 'text-brand-primary',
      Visuals: 'text-violet-400',
      Admin: 'text-slate-400',
      Distributing: 'text-cyan-400',
      Released: 'text-emerald-400',
    };
    return colors[status] || 'text-slate-500';
  }

  getStageColor(stage: string): string {
    const colors: Record<string, string> = {
      Completed: 'bg-emerald-500',
      'In Progress': 'bg-amber-500',
      Pending: 'bg-slate-600',
    };
    return colors[stage] || 'bg-slate-700';
  }

  updateTrackStage(releaseId: string, trackId: string, stage: string) {
    this.dev.cycleTrackStage(releaseId, trackId, stage);
  }

  /** Legacy tracks can be missing a stage; that reads as Pending, not blank. */
  stageStatus(track: ProductionTrack, stage: string): ProductionStageStatus {
    return (
      (track.stages as Record<string, ProductionStageStatus> | undefined)?.[
        stage
      ] ?? 'Pending'
    );
  }

  // ── DSP Analytics ─────────────────────────────────────
  //
  // S.M.U.V.E. has no DSP connector, so the only honest source is the artist
  // reading their own dashboard. The previous "Refresh Analytics" button rolled
  // random numbers and labelled them illustrative.

  readonly dspPlatforms = DSP_PLATFORMS;
  dspForm = signal({
    platform: DSP_PLATFORMS[0] as string,
    streams: 0,
    monthlyListeners: 0,
    followers: 0,
  });

  updateDspForm(
    field: 'platform' | 'streams' | 'monthlyListeners' | 'followers',
    value: any
  ): void {
    this.dspForm.update((form) => ({
      ...form,
      [field]: field === 'platform' ? String(value) : this.nonNegative(value),
    }));
  }

  /** Inputs hand back strings; a count is a whole, non-negative number. */
  private nonNegative(value: unknown): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  }

  /** Adds one platform reading, replacing an earlier reading for that platform. */
  recordDspReading(): void {
    const form = this.dspForm();
    const existing = this.dspAnalytics()?.platforms ?? [];
    const others = existing.filter((platform) => platform.name !== form.platform);
    const recorded = this.dev.recordDspAnalytics([
      ...others,
      {
        name: form.platform,
        streams: form.streams,
        monthlyListeners: form.monthlyListeners,
        followers: form.followers,
      },
    ]);
    if (!recorded) return;
    this.dspForm.set({
      platform: form.platform,
      streams: 0,
      monthlyListeners: 0,
      followers: 0,
    });
  }

  clearDsp(): void {
    this.dev.clearDspAnalytics();
  }

  // ── Money & Royalties ─────────────────────────────────
  //
  // The pathway's money steps require a monthly budget, at least one revenue
  // record, and at least one payout account. Those fields were displayed in the
  // profile but had no writer anywhere in the app, so two steps could never be
  // completed from any UI. This panel is their owner.

  payoutForm = signal({ provider: '', accountName: '', balance: 0 });
  revenueForm = signal({ month: '', amount: 0 });

  financials = computed<any>(
    () => (this.userProfile.profile()?.financials as any) || {}
  );

  payoutAccounts = computed<any[]>(() => {
    const accounts = this.financials()?.accounts;
    return Array.isArray(accounts) ? accounts : [];
  });

  revenueHistory = computed<any[]>(() => {
    const history = this.financials()?.revenueHistory;
    return Array.isArray(history) ? history : [];
  });

  monthlyBudget = computed<number>(() => {
    const value = Number(this.financials()?.monthlyBudget);
    return Number.isFinite(value) && value > 0 ? value : 0;
  });

  revenueTotal = computed<number>(() =>
    this.revenueHistory().reduce(
      (sum: number, entry: any) => sum + (Number(entry?.amount) || 0),
      0
    )
  );

  updatePayoutForm(field: string, value: any): void {
    this.payoutForm.update((form) => ({ ...form, [field]: value }));
  }

  updateRevenueForm(field: string, value: any): void {
    this.revenueForm.update((form) => ({ ...form, [field]: value }));
  }

  /**
   * Financial writes merge into the stored block. `accounts` and
   * `revenueHistory` are edited by index, so replacing the whole object would
   * drop the fields this panel does not render.
   */
  private writeFinancials(patch: Record<string, any>): void {
    void this.userProfile.updateFinancials(patch);
  }

  /** Stored as a number, never the raw string an input hands back. */
  setMonthlyBudget(value: any): void {
    const parsed = Number(value);
    this.writeFinancials({
      monthlyBudget: Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
    });
  }

  addPayoutAccount(): void {
    const form = this.payoutForm();
    const provider = String(form.provider || '').trim();
    const accountName = String(form.accountName || '').trim();
    if (!provider || !accountName) return;
    const balance = Number(form.balance);
    this.writeFinancials({
      accounts: [
        ...this.payoutAccounts(),
        {
          id: `acct_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          provider,
          accountName,
          balance: Number.isFinite(balance) ? balance : 0,
          status: 'active',
        },
      ],
    });
    this.payoutForm.set({ provider: '', accountName: '', balance: 0 });
  }

  removePayoutAccount(index: number): void {
    this.writeFinancials({
      accounts: this.payoutAccounts().filter((_, i) => i !== index),
    });
  }

  /**
   * One record per month: adding the same month again corrects it instead of
   * counting the same royalties twice.
   */
  addRevenueEntry(): void {
    const form = this.revenueForm();
    const month = String(form.month || '').trim();
    if (!month) return;
    const amount = Number(form.amount);
    const entry = { month, amount: Number.isFinite(amount) ? amount : 0 };
    const existing = this.revenueHistory();
    const index = existing.findIndex((row: any) => row?.month === month);
    this.writeFinancials({
      revenueHistory:
        index >= 0
          ? existing.map((row: any, position: number) =>
              position === index ? entry : row
            )
          : [...existing, entry],
    });
    this.revenueForm.set({ month: '', amount: 0 });
  }

  removeRevenueEntry(index: number): void {
    this.writeFinancials({
      revenueHistory: this.revenueHistory().filter((_, i) => i !== index),
    });
  }

  // ── Pathway record routing ────────────────────────────
  //
  // Each step names the surface that actually holds a control for its evidence.
  // A single CTA that always went to the profile editor left the artist hunting
  // for fields that live in the questionnaire, or that only exist here.

  recordSurface(
    step: PathwayStepProgress['step']
  ): PathwayRecordSurface {
    return this.pathwayService.recordIn(step);
  }

  recordLabel(step: PathwayStepProgress['step']): string {
    switch (this.recordSurface(step)) {
      case 'questionnaire':
        return 'Answer in the artist DNA';
      case 'hub':
        return 'Record it here';
      default:
        return 'Record this in the profile';
    }
  }

  /**
   * Open a panel unconditionally, unlike the toggle used by the card headers.
   * The quick-jump chips live in the header, so the card they open is usually
   * below the fold; without the scroll the chip looks like it did nothing.
   */
  openPanel(panel: HubPanel) {
    this.activePanel.set(panel);
    if (typeof document === 'undefined') return;
    setTimeout(() => {
      document
        .getElementById(`dev-hub-panel-${panel}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  recordStep(step: PathwayStepProgress['step']): void {
    switch (this.recordSurface(step)) {
      case 'questionnaire':
        this.router.navigate(['/profile'], {
          queryParams: { questionnaire: '1' },
        });
        return;
      case 'hub':
        this.openPanel(this.hubPanelFor(step));
        return;
      default:
        this.openProfileEditor();
    }
  }

  /** The hub panel that owns a step, when the hub owns the step at all. */
  private hubPanelFor(
    step: PathwayStepProgress['step']
  ): Extract<HubPanel, 'money' | 'pro' | 'catalog'> {
    if (step.area === 'money') return 'money';
    if (step.area === 'rights') return 'pro';
    return 'catalog';
  }

  /** True once a work has actually been delivered, so numbers can be trusted. */
  hasDeliveredWork = computed(() => this.dev.hasDeliveredWork());

  // ── Fingerprint ───────────────────────────────────────

  /**
   * Scanning from the header used to change nothing visible: the result card
   * can be collapsed far below the header, so only a static trust number moved.
   * Opening the panel shows both the scan and its outcome.
   */
  scanNow() {
    this.openPanel('fingerprint');
    void this.dev.scanFingerprint();
  }

  goToProfile() {
    this.router.navigate(['/profile']);
  }

  formatNumber(value: number): string {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    const magnitude = Math.abs(n);
    if (magnitude >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (magnitude >= 1000) return (n / 1000).toFixed(1) + 'K';
    return String(Math.round(n));
  }

  /**
   * Template-safe stream-bar height in px. Angular template expressions compile
   * identifiers as context property reads, so the global Math is NOT accessible
   * from templates — `{{ Math.max(...) }}` throws at runtime.
   */
  streamBarPx(streams: number, total: number): number {
    const whole = Math.max(0, Number(total) || 0);
    const part = Math.max(0, Number(streams) || 0);
    return Math.min(100, Math.max(3, (part / Math.max(1, whole)) * 100));
  }

  /** Numeric timestamps, ISO strings and dates all render, or 'N/A'. */
  formatDate(value: string | number | Date | null | undefined): string {
    if (
      value === null ||
      value === undefined ||
      value === '' ||
      value === 'N/A'
    ) {
      return 'N/A';
    }
    const date =
      value instanceof Date
        ? value
        : new Date(
            typeof value === 'string' && /^\d+$/.test(value)
              ? Number(value)
              : value
          );
    // `new Date('nonsense')` does not throw — it yields an invalid date, so the
    // old try/catch printed "Invalid Date" into the panel.
    if (Number.isNaN(date.getTime())) return 'N/A';
    return date.toLocaleDateString();
  }
}
