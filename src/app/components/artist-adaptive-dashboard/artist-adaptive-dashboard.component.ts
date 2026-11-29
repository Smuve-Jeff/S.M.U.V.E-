import { Component, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ArtistAdaptiveEngineService } from '../../services/artist-adaptive-engine.service';
import { MusicalDnaService } from '../../services/musical-dna.service';
import { UserProfileService } from '../../services/user-profile.service';

@Component({
  selector: 'app-artist-adaptive-dashboard',
  standalone: true,
  imports: [CommonModule, RouterModule],
  template: `
    <section class="adaptive-dashboard">
      <div class="header">
        <h1>S.M.U.V.E. Adaptive Profile</h1>
        <p>How S.M.U.V.E. understands and adapts to your music</p>
      </div>

      @if (loading()) {
        <div class="state-card" role="status" aria-live="polite">
          <h2>Reading profile evidence…</h2>
          <p>
            S.M.U.V.E. is waiting for the stored profile before showing an
            adaptation. These scores will stay blank until the profile is ready.
          </p>
        </div>
      } @else if (!hasProfileEvidence()) {
        <div class="state-card">
          <h2>No committed profile yet</h2>
          <p>
            There is no committed artist profile to read. Build and commit the
            interview answers and S.M.U.V.E. will show the evidence, genre
            defaults and next move here.
          </p>
          <div class="state-actions">
            <a routerLink="/profile" class="state-link primary">Build your profile</a>
            <a routerLink="/settings" class="state-link">Review privacy settings</a>
          </div>
        </div>
      } @else {
        <div class="container">
          <div class="card dna-card">
          <h2>Musical DNA Fingerprint</h2>
          @if (dnaWithheld()) {
            <p class="privacy-note">
              Withheld — AI sharing is off for this profile. S.M.U.V.E. will not
              display or personalize against the fingerprint until sharing is
              enabled.
            </p>
            <a routerLink="/settings" class="held-link privacy-link">Review privacy settings</a>
          } @else {
            <div class="dna-signature">{{ dnaSignature() }}</div>
            <p class="fidelity">Profile evidence fidelity: {{ dnaReading().fidelity }}/100</p>
            <div class="dimensions">
              @for (dim of dnaReading().dimensions; track dim.id) {
                <div class="dimension">
                  <span class="label">{{ dim.label }}</span>
                  <div class="posture" [attr.data-posture]="dim.posture">{{ dim.posture }}</div>
                  <small>{{ dim.confidence }}/100 confidence</small>
                </div>
              }
            </div>
          }
        </div>

        <div class="card evidence-card">
          <h2>What This Adaptation Reads</h2>
          <div class="evidence">
            <div class="evidence-row">
              <span>Profile answers complete</span>
              <strong>{{ adaptation().knowledge.completeness }}%</strong>
            </div>
            <div class="evidence-row">
              <span>Evidence state</span>
              <strong>{{ adaptation().knowledge.state }}</strong>
            </div>
            <div class="evidence-row">
              <span>Unanswered profile questions</span>
              <strong>{{ adaptation().knowledge.missing.length }}</strong>
            </div>
            <div class="evidence-row">
              <span>Catalog records documented</span>
              <strong>{{ adaptation().knowledge.presence.catalogAverageCompleteness }}%</strong>
            </div>
          </div>
          <p class="evidence-note">
            Readiness scores on this page count declared questionnaire answers. They are
            not verified bookings, placements, or platform metrics.
          </p>
          <div class="card-links">
            <a routerLink="/profile" class="held-link">Review profile answers</a>
            <a routerLink="/settings" class="held-link">Privacy settings</a>
          </div>
          @if (missingEvidence().length) {
            <div class="missing-evidence">
              <h3>Evidence still missing</h3>
              <ul class="missing-list">
                @for (item of missingEvidence(); track item) {
                  <li>{{ item }}</li>
                }
              </ul>
              @if (moreMissingEvidence()) {
                <p class="missing-more">
                  +{{ moreMissingEvidence() }} more in your full profile.
                </p>
              }
              <a routerLink="/profile" class="held-link">Complete these in your profile</a>
            </div>
          }
        </div>

        <div class="card genre-card">
          <h2>{{ adaptation().genreProfile.label }} Profile</h2>
          @if (adaptation().genreAdviceHeld) {
            <div class="held-note">
              <strong>Genre advice is held.</strong>
              <p>
                Genre-specific tempo, structure and mix advice waits until your artist
                interview or uplink is committed and accepted. Until then this page shows
                general defaults, not a read of your genre.
              </p>
              <a routerLink="/profile" class="held-link">Finish the artist interview</a>
            </div>
          }
          <div class="section">
            <h3>Production Defaults</h3>
            <ul>
              <li>DAW: {{ adaptation().genreProfile.productionDefaults.recommendedDaw.join(', ') }}</li>
              <li>BPM: {{ adaptation().genreProfile.productionDefaults.typicalBpmRange[0] }}-{{ adaptation().genreProfile.productionDefaults.typicalBpmRange[1] }}</li>
              <li>Mix focus: {{ adaptation().genreProfile.productionDefaults.mixPriorities[0] }}</li>
            </ul>
          </div>

          <div class="section">
            <h3>Business Playbook</h3>
            <ul>
              <li>Release strategy: {{ adaptation().genreProfile.businessPlaybook.releaseStrategy }}</li>
              <li>Typical velocity: {{ adaptation().genreProfile.businessPlaybook.typicalVelocity }}</li>
              <li>Income priority: {{ adaptation().genreProfile.businessPlaybook.incomeStreamPriority[0] }}</li>
            </ul>
          </div>
        </div>

        <div class="card directive-card">
          <h2>Production Directive</h2>
          <pre>{{ adaptation().productionDirective }}</pre>
        </div>

        <div class="card strategy-card">
          <h2>Business Strategy</h2>
          <pre>{{ adaptation().businessStrategy }}</pre>
        </div>

        <div class="card readiness-card">
          <h2>Declared Live Readiness</h2>
          <div class="score">{{ adaptation().liveReadiness.score }}%</div>
          <p class="card-note">
            Counts your declared tour tier, backline access, routed regions, and catalog
            size. It does not confirm rehearsals, draw, or bookings.
          </p>
          @if (adaptation().liveReadiness.gaps.length > 0) {
            <div class="gaps">
              @for (gap of adaptation().liveReadiness.gaps; track gap) {
                <div class="gap">{{ gap }}</div>
              }
            </div>
          }
          <p class="next-move">{{ adaptation().liveReadiness.nextMove }}</p>
        </div>

        <div class="card sync-card">
          <h2>Declared Sync Asset Readiness</h2>
          <div class="score">{{ adaptation().syncReadiness.score }}%</div>
          <p class="card-note">
            Counts declared clean, instrumental, stem, and one-stop status. No placement,
            clearance, or revenue is implied.
          </p>
          <p class="model">Clearance model: {{ adaptation().syncReadiness.clearanceModel }}</p>
          @if (adaptation().syncReadiness.missingAssets.length > 0) {
            <div class="assets">
              <strong>Missing Assets:</strong>
              @for (asset of adaptation().syncReadiness.missingAssets; track asset) {
                <div class="asset">{{ asset }}</div>
              }
            </div>
          }
        </div>

        @if (adaptation().warningsAndProtections.length > 0) {
          <div class="card warnings-card">
            <h2>Warnings & Protections</h2>
            @for (warning of adaptation().warningsAndProtections; track warning) {
              <div class="warning">{{ warning }}</div>
            }
          </div>
        }

        <div class="card action-card">
          <h2>Next Prioritized Action</h2>
          <p class="action">{{ adaptation().nextPrioritizedAction }}</p>
          <a routerLink="{{ nextActionLink() }}" class="action-cta">
            {{ nextActionLabel() }}
          </a>
        </div>
        </div>
      }
    </section>
  `,
  styles: [`
    .adaptive-dashboard { padding: 2rem; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem; }
    .header { text-align: center; margin-bottom: 1rem; }
    .container { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; }
    .card { min-width: 0; border: 1px solid #2a2a2a; border-radius: 12px; padding: 1.5rem; background: rgba(255,255,255,0.02); backdrop-filter: blur(8px); }
    .state-card { display: grid; gap: 0.75rem; width: min(100%, 720px); margin: 0 auto; border: 1px solid #2a2a2a; border-radius: 12px; padding: 1.5rem; background: rgba(255,255,255,0.02); }
    .state-card h2 { margin: 0; }
    .state-card p { margin: 0; font-size: 0.9rem; line-height: 1.55; opacity: 0.8; }
    .state-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 0.25rem; }
    .state-link { display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0.5rem 0.8rem; border: 1px solid rgba(110, 231, 183, 0.35); border-radius: 8px; color: #6ee7b7; font-size: 0.85rem; font-weight: 700; text-decoration: none; }
    .state-link.primary { border-color: #6ee7b7; background: rgba(110, 231, 183, 0.1); }
    h2 { margin: 0 0 1rem 0; font-size: 1.1rem; }
    h3 { margin: 0.75rem 0 0.5rem 0; font-size: 0.9rem; opacity: 0.8; }
    .dna-signature { font-size: 0.95rem; opacity: 0.9; margin-bottom: 0.75rem; }
    .fidelity { font-size: 0.85rem; opacity: 0.7; margin-bottom: 1rem; }
    .dimensions { display: grid; gap: 0.5rem; }
    .dimension { display: flex; gap: 0.5rem; align-items: center; font-size: 0.85rem; padding: 0.5rem; background: rgba(255,255,255,0.05); border-radius: 6px; }
    .posture { padding: 0.25rem 0.5rem; border-radius: 4px; font-size: 0.75rem; font-weight: 600; }
    .posture[data-posture="aligned"] { background: #22c55e; color: #000; }
    .posture[data-posture="instinct-led"] { background: #f59e0b; color: #000; }
    .posture[data-posture="vision-led"] { background: #1d4ed8; color: #fff; }
    .posture[data-posture="unread"] { background: #6b7280; color: #fff; }
    .privacy-note { font-size: 0.85rem; opacity: 0.75; line-height: 1.5; margin: 0 0 0.6rem; }
    .privacy-link { margin-top: 0.15rem; }
    .held-note { margin: 0 0 1rem 0; padding: 0.9rem; border-left: 3px solid #f59e0b; border-radius: 4px; background: rgba(245, 158, 11, 0.1); }
    .held-note strong { display: block; font-size: 0.9rem; margin-bottom: 0.35rem; }
    .held-note p { font-size: 0.85rem; opacity: 0.8; line-height: 1.5; margin: 0 0 0.6rem 0; }
    .held-link { display: inline-block; font-size: 0.85rem; font-weight: 600; color: #6ee7b7; text-decoration: none; }
    .held-link:hover { text-decoration: underline; }
    .card-note { font-size: 0.8rem; opacity: 0.65; line-height: 1.45; margin: 0.75rem 0 0; }
    .evidence { display: grid; gap: 0.25rem; }
    .evidence-row { display: flex; justify-content: space-between; gap: 1rem; font-size: 0.85rem; padding: 0.45rem 0; border-bottom: 1px solid rgba(255,255,255,0.06); }
    .evidence-row span { opacity: 0.75; }
    .evidence-note { font-size: 0.8rem; opacity: 0.65; line-height: 1.45; margin: 0.9rem 0 0; }
    .card-links { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 0.85rem; }
    .missing-evidence { margin-top: 1rem; padding-top: 0.9rem; border-top: 1px solid rgba(255,255,255,0.08); }
    .missing-evidence h3 { margin-top: 0; }
    .missing-list { display: grid; gap: 0.3rem; margin: 0.5rem 0 0.65rem; }
    .missing-list li { padding-left: 0.9rem; position: relative; }
    .missing-list li::before { content: '•'; position: absolute; left: 0; color: #fbbf24; }
    .missing-more { font-size: 0.75rem; opacity: 0.65; margin: 0 0 0.55rem; }
    .section { margin-bottom: 1rem; }
    ul { list-style: none; padding: 0; margin: 0.5rem 0 0 0; }
    li { font-size: 0.85rem; opacity: 0.8; padding: 0.25rem 0; }
    pre { background: rgba(0,0,0,0.3); padding: 1rem; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.8rem; line-height: 1.4; margin: 0; }
    .score { font-size: 2rem; font-weight: bold; color: #6ee7b7; margin-bottom: 0.5rem; }
    .gaps { display: grid; gap: 0.5rem; margin: 0.75rem 0; }
    .gap { font-size: 0.85rem; opacity: 0.8; padding: 0.5rem; background: rgba(239,68,68,0.1); border-left: 3px solid #ef4444; border-radius: 4px; }
    .next-move { font-size: 0.85rem; margin: 0.75rem 0 0 0; opacity: 0.8; }
    .model { font-size: 0.8rem; opacity: 0.7; margin: 0.5rem 0 0; }
    .assets { margin-top: 0.75rem; }
    .asset { font-size: 0.85rem; opacity: 0.8; padding: 0.25rem 0; }
    .warnings-card { border-color: #ef4444; border-width: 2px; }
    .warning { font-size: 0.85rem; padding: 0.5rem 0; opacity: 0.9; }
    .action { font-size: 0.95rem; margin: 0; }
    .action-cta { display: inline-flex; align-items: center; min-height: 2.75rem; margin-top: 0.9rem; padding: 0.55rem 0.9rem; border: 1px solid #6ee7b7; border-radius: 8px; color: #6ee7b7; font-size: 0.85rem; font-weight: 700; text-decoration: none; }
    .action-cta:hover { background: rgba(110, 231, 183, 0.1); }
    .held-link:focus-visible, .state-link:focus-visible, .action-cta:focus-visible { outline: 2px solid #6ee7b7; outline-offset: 2px; }
    @media (max-width: 480px) {
      .adaptive-dashboard { padding: 1.25rem; }
      .evidence-row { flex-direction: column; gap: 0.25rem; }
    }
    @media (min-width: 720px) {
      .container { grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); }
    }
  `]
})
export class ArtistAdaptiveDashboardComponent {
  private readonly adaptiveEngine = inject(ArtistAdaptiveEngineService);
  private readonly dnaService = inject(MusicalDnaService);
  private readonly profiles = inject(UserProfileService);

  readonly adaptation = computed(() => this.adaptiveEngine.adaptationState());
  readonly dnaReading = computed(() => this.dnaService.reading());
  readonly dnaWithheld = computed(
    () =>
      this.adaptation().profile?.settings?.security?.shareProfileAnswersWithAi !== true
  );
  /** The profile store starts with a placeholder; do not call it evidence. */
  readonly loading = computed(() => this.profiles.hydrated?.() === false);
  /** A seeded placeholder is not evidence until the artist commits or answers. */
  readonly hasProfileEvidence = computed(() => {
    const profile = this.profiles.profile();
    if (profile === null || profile === undefined) return false;
    return (
      profile.profileSetupCompleted === true ||
      this.adaptation().knowledge.completeness > 0
    );
  });
  readonly missingEvidence = computed(() =>
    this.adaptation().knowledge.missing.slice(0, 5)
  );
  readonly moreMissingEvidence = computed(
    () =>
      Math.max(
        0,
        this.adaptation().knowledge.missing.length -
          this.missingEvidence().length
      )
  );
  readonly nextActionLabel = computed(() =>
    this.dnaWithheld()
      ? 'Review privacy settings'
      : this.adaptation().genreAdviceHeld
        ? 'Finish the artist interview'
        : 'Open Artist Development'
  );
  readonly nextActionLink = computed(() =>
    this.dnaWithheld()
      ? '/settings'
      : this.adaptation().genreAdviceHeld
        ? '/profile'
        : '/artist-development'
  );
  dnaSignature(): string { return this.dnaService.signature() || 'Fingerprint still forming.'; }
}
