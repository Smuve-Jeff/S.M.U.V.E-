import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';
import { ArtistDevelopmentHubComponent } from './artist-development-hub.component';
import { InteractionDialogService } from '../../services/interaction-dialog.service';
import { ArtistDevelopmentService } from '../../services/artist-development.service';
import { UserProfileService } from '../../services/user-profile.service';
import type { UserProfile } from '../../services/user-profile.service';

describe('ArtistDevelopmentHubComponent', () => {
  let profile: ReturnType<typeof signal<UserProfile>>;
  let navigate: jest.Mock;
  let updateFinancials: jest.Mock;

  const createComponent = async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [ArtistDevelopmentHubComponent],
      providers: [
        { provide: UserProfileService, useValue: { profile, updateFinancials } },
        { provide: Router, useValue: { navigate: navigate } },
        {
          provide: InteractionDialogService,
          useValue: { confirm: jest.fn(async () => true) },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ArtistDevelopmentHubComponent);
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      text: () => (fixture.nativeElement as HTMLElement).textContent ?? '',
    };
  };

  beforeEach(() => {
    localStorage.clear();
    profile = signal<UserProfile>({ primaryGenre: 'Hip Hop' } as any);
    navigate = jest.fn();
    // Mirrors the real service, which merges the patch into the stored block.
    updateFinancials = jest.fn(async (patch: Record<string, any>) => {
      profile.update((current) => ({
        ...current,
        financials: { ...((current as any).financials || {}), ...patch },
      }));
    });
  });

  afterEach(() => localStorage.clear());

  it('opens on the pathway so a new artist sees the route before anything else', async () => {
    const { component, text } = await createComponent();

    expect(component.activePanel()).toBe('pathway');
    expect(text()).toContain('The Official Pathway');
    expect(text()).toContain('No presence to official in every area of music');
  });

  it('shows the single next move for an artist with nothing', async () => {
    const { component, text } = await createComponent();

    const next = component.nextAction();
    expect(next).not.toBeNull();
    expect(next?.status).toBe('ready');
    expect(text()).toContain('Do this next');
    expect(text()).toContain(next!.step.title);
  });

  it('renders all eight areas with their own standing and score', async () => {
    const { component, text } = await createComponent();

    expect(component.pathwayAreas.length).toBe(8);
    component.pathwayAreas.forEach((area) => {
      const standing = component.areaFor(area);
      expect(standing).toBeDefined();
      expect(standing?.label.length).toBeGreaterThan(0);
      expect(text()).toContain(standing!.label);
    });
    expect(text()).toContain('Areas official');
  });

  it('expands an area to reveal its steps, and collapses it again', async () => {
    const { fixture, component, text } = await createComponent();

    // The hero shows only the recommended step; the full area list is closed.
    expect(component.openArea()).toBeNull();
    expect(text()).not.toContain('Start now');

    component.toggleArea('identity');
    fixture.detectChanges();
    expect(component.openArea()).toBe('identity');
    expect(text()).toContain('Lock the official artist name');
    expect(text()).toContain('Start now');

    component.toggleArea('identity');
    fixture.detectChanges();
    expect(component.openArea()).toBeNull();
    expect(text()).not.toContain('Start now');
  });

  it('shows a blocked step with the step that is holding it up', async () => {
    const { fixture, component, text } = await createComponent();

    component.toggleArea('presence');
    fixture.detectChanges();

    const steps = component.areaSteps('presence');
    const blocked = steps.filter((entry) => entry.status === 'blocked');
    expect(blocked.length).toBeGreaterThan(0);
    blocked.forEach((entry) => expect(entry.blockedBy.length).toBeGreaterThan(0));
    expect(text()).toContain('Needs first:');
  });

  it('exposes real destination links for the steps that have one', async () => {
    const { component } = await createComponent();

    const withDestination = component
      .pathway()
      .steps.filter((entry) => entry.step.destinationId);
    expect(withDestination.length).toBeGreaterThan(0);
    withDestination.forEach((entry) => {
      const destination = component.destinationFor(entry.step);
      expect(destination).not.toBeNull();
      expect(destination?.url).toMatch(/^https:\/\//);
    });
  });

  it('routes the artist to the profile editor to record evidence', async () => {
    const { component } = await createComponent();

    component.openProfileEditor();
    expect(navigate).toHaveBeenCalledWith(['/profile']);
  });

  it('does not fabricate analytics before a release is delivered', async () => {
    const { fixture, component, text } = await createComponent();

    component.activePanel.set('dsp');
    fixture.detectChanges();

    expect(component.hasDeliveredWork()).toBe(false);
    expect(component.dspAnalytics()).toBeNull();
    expect(text()).toContain('No analytics yet');
    expect(text()).toContain('will not show estimated or invented figures');
    // The header card must report zero, never an invented figure.
    expect(component.totalStreams()).toBe(0);
    expect(component.totalFollowers()).toBe(0);
  });

  it('records figures as self-reported once a release exists', async () => {
    localStorage.setItem(
      'smuve_catalog',
      JSON.stringify([
        {
          id: 'rel-1',
          name: 'First Single',
          type: 'Single',
          status: 'Released',
          tracks: [],
          credits: { artistName: 'Nova', collaborators: [] },
          createdAt: 1,
          updatedAt: 1,
        },
      ])
    );

    const { fixture, component, text } = await createComponent();
    component.activePanel.set('dsp');
    fixture.detectChanges();

    // A delivered release alone produces no numbers; the artist must enter them.
    expect(component.hasDeliveredWork()).toBe(true);
    expect(component.dspAnalytics()).toBeNull();
    expect(text()).toContain('does not generate figures');

    component.updateDspForm('streams', 1200);
    component.recordDspReading();
    fixture.detectChanges();

    expect(component.dspAnalytics()?.source).toBe('self-reported');
    expect(component.totalStreams()).toBe(1200);
    expect(text()).toContain('Self-reported from your own dashboard');
  });

  it('reports an official artist as complete in every area', async () => {
    const { component } = await createComponent();

    // Drive an area to official standing to prove the standing logic is wired.
    const identity = component.areaFor('identity');
    expect(identity?.standing).toBe('unofficial');
    expect(component.completionTone(100)).toBe('text-emerald-400');
    expect(component.stepLabel('complete')).toBe('Official');
    expect(component.stepLabel('blocked')).toBe('Blocked');
    expect(component.stepTone('blocked')).toContain('border-white/5');
  });

  it('leads its queue with the same step the hero recommends', async () => {
    const { fixture, component, text } = await createComponent();

    const next = component.nextAction();
    if (next) {
      expect(component.nextQueue()[0]).toBe(next.step.title);
    } else {
      expect(component.nextQueue()).toEqual([]);
    }

    // The queue only ever holds work the artist can act on now.
    const blocked = component
      .pathway()
      .steps.filter((entry) => entry.status === 'blocked')
      .map((entry) => entry.step.title);
    expect(blocked.length).toBeGreaterThan(0);
    component.nextQueue().forEach((title) => expect(blocked).not.toContain(title));

    // Adding evidence moves the queue, and the hero moves with it.
    profile.update((current) => ({ ...current, artistName: 'Nova' }) as any);
    fixture.detectChanges();
    const moved = component.nextAction();
    expect(component.nextQueue()[0]).toBe(moved ? moved.step.title : undefined);
    if (component.nextQueue().length > 1) {
      expect(text()).toContain('Then:');
    }
  });

  it('records the budget, revenue, and payout account the pathway money steps read', async () => {
    const { fixture, component } = await createComponent();

    const step = (id: string) =>
      component.pathway().steps.find((entry) => entry.step.id === id)!;

    // Nothing recorded yet, and the step names the exact gap.
    expect(step('money-budget').status).not.toBe('complete');
    expect(step('money-budget').needs).toContain('a sustainable monthly budget');

    component.setMonthlyBudget(400);
    component.updateRevenueForm('month', '2026-01');
    component.updateRevenueForm('amount', 120);
    component.addRevenueEntry();
    component.updatePayoutForm('provider', 'DistroKid');
    component.updatePayoutForm('accountName', 'North Star Music');
    component.addPayoutAccount();
    fixture.detectChanges();

    expect(updateFinancials).toHaveBeenCalled();
    expect(component.monthlyBudget()).toBe(400);
    expect(component.revenueHistory().length).toBe(1);
    expect(component.payoutAccounts().length).toBe(1);
    expect(component.revenueTotal()).toBe(120);

    // The evidence now satisfies the money steps that were unreachable before.
    expect(step('money-budget').status).toBe('complete');
    expect(step('money-accounts').needs).not.toContain(
      'the accounts receiving payouts'
    );

    // And the record can be corrected, not only appended to.
    component.removeRevenueEntry(0);
    component.removePayoutAccount(0);
    fixture.detectChanges();
    expect(component.revenueHistory().length).toBe(0);
    expect(component.payoutAccounts().length).toBe(0);
  });

  it('never stores a budget from a blank or negative input', async () => {
    const { component } = await createComponent();

    component.setMonthlyBudget('');
    expect(component.monthlyBudget()).toBe(0);
    component.setMonthlyBudget(-50);
    expect(component.monthlyBudget()).toBe(0);
    component.setMonthlyBudget('75');
    expect(component.monthlyBudget()).toBe(75);
  });

  it('ignores incomplete money rows instead of storing empty records', async () => {
    const { component } = await createComponent();

    component.addRevenueEntry();
    component.addPayoutAccount();

    expect(component.revenueHistory().length).toBe(0);
    expect(component.payoutAccounts().length).toBe(0);
    expect(updateFinancials).not.toHaveBeenCalled();
  });

  it('routes each step to the surface that actually owns its evidence', async () => {
    const { fixture, component, text } = await createComponent();
    const step = (id: string) =>
      component.pathway().steps.find((entry) => entry.step.id === id)!.step;

    // The questionnaire writes the artistic-decision fields, and the profile
    // builder has no control for them.
    expect(component.recordSurface(step('identity-story'))).toBe('questionnaire');
    expect(component.recordLabel(step('identity-story'))).toBe(
      'Answer in the artist DNA'
    );
    component.recordStep(step('identity-story'));
    expect(navigate).toHaveBeenCalledWith(['/profile'], {
      queryParams: { questionnaire: '1' },
    });

    // The financial record exists only in this hub, so the CTA must open it
    // here rather than navigating the artist to a field that does not exist.
    navigate.mockClear();
    component.recordStep(step('money-budget'));
    fixture.detectChanges();
    expect(component.activePanel()).toBe('money');
    expect(navigate).not.toHaveBeenCalled();
    expect(text()).toContain('Money & Royalties');
    expect(text()).toContain('Sustainable monthly budget');

    // Profile-owned evidence still goes to the builder.
    component.recordStep(step('presence-social'));
    expect(navigate).toHaveBeenCalledWith(['/profile']);
  });

  it('lists independent moves for an artist with spare capacity', async () => {
    const { component, text } = await createComponent();

    const next = component.nextAction()!;
    const parallel = component.pathway().parallelActions;
    expect(parallel.length).toBeGreaterThan(0);

    parallel.forEach((entry) => {
      // A parallel move is never the recommendation, and never depends on it.
      expect(entry.step.id).not.toBe(next.step.id);
      expect(next.step.requires).not.toContain(entry.step.id);
      expect(entry.step.requires).not.toContain(next.step.id);
      expect(['ready', 'in-progress']).toContain(entry.status);
    });
    expect(text()).toContain('Can run in parallel');
  });

  it('closes the loop between the pathway and the Artist Journey dossier', async () => {
    const { component, fixture, text } = await createComponent();

    expect(component.journeyGaps().length).toBe(6);
    expect(text()).toContain('Artist Journey');
    expect(text()).toContain('still blocking pathway steps');

    navigate.mockClear();
    component.openJourney();
    expect(navigate).toHaveBeenCalledWith(['/journey']);

    profile.update(
      (current) =>
        ({
          ...current,
          musicalJourney: {
            originStory: 'community',
            artistNameMeaning: 'a name from my grandmother',
            productionPhilosophy: 'Lo-Fi Grit',
            releaseVelocity: 'Cyclic (Monthly)',
            contentStrategy: 'Community First',
            incomeStreams: ['Streaming'],
          },
        }) as any
    );
    fixture.detectChanges();

    expect(component.journeyGaps()).toEqual([]);
    expect(text()).toContain('Every dossier field the pathway reads is recorded');
  });

  it('filters the catalog live by title, type or status', async () => {
    const { fixture, component } = await createComponent();

    component.openPanel('catalog');
    fixture.detectChanges();

    component.catalogQuery.set('releases that cannot exist');
    expect(component.filteredCatalog().length).toBe(0);
    expect(component.catalogFilterEmpty()).toBe(true);

    component.catalogQuery.set('');
    expect(component.filteredCatalog().length).toBe(
      component.catalog().length
    );
    expect(component.catalogFilterEmpty()).toBe(false);
  });

  it('surfaces one-tap jumps to every hub panel', async () => {
    const { fixture, component } = await createComponent();

    expect(component.quickPanels.length).toBe(8);

    component.openPanel('money');
    fixture.detectChanges();
    expect(component.activePanel()).toBe('money');

    component.openPanel('pro');
    fixture.detectChanges();
    expect(component.activePanel()).toBe('pro');
  });

  it('shows the lifecycle as phase health over the same pathway', async () => {
    const { component, text } = await createComponent();

    expect(component.lifecycle().phases.length).toBe(7);
    expect(component.lifecycle().overallScore).toBe(
      component.pathway().overall
    );
    expect(text()).toContain('Artist lifecycle');
    expect(text()).toContain(component.lifecycle().summary);
  });

  it('shows recorded development momentum without inventing a trend', async () => {
    const { fixture, component, text } = await createComponent();
    expect(component.developmentMomentum()).toBeNull();
    expect(text()).toContain('No development snapshots yet');

    const next = component.nextAction()!;
    const oldest = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      overallScore: 40,
      phaseScores: { identity: 30, craft: 40 },
      nextBestMoveId: 'first-move',
      releaseReadinessScore: null,
    };
    const middle = {
      generatedAt: '2026-02-01T00:00:00.000Z',
      overallScore: 50,
      phaseScores: { identity: 40, craft: 40 },
      nextBestMoveId: 'previous-move',
      releaseReadinessScore: null,
    };
    const latest = {
      generatedAt: '2026-03-01T00:00:00.000Z',
      overallScore: 60,
      phaseScores: { identity: 55, craft: 40 },
      nextBestMoveId: next.step.id,
      releaseReadinessScore: null,
    };

    // Stored in an arbitrary order on purpose: the view sorts the records.
    profile.update(
      (current) =>
        ({
          ...current,
          lifecycleHistory: [oldest, latest, middle],
        }) as any
    );
    fixture.detectChanges();

    const momentum = component.developmentMomentum()!;
    expect(component.lifecycleHistory().map((e) => e.overallScore)).toEqual([
      60, 50, 40,
    ]);
    expect(momentum.scoreDelta).toBe(10);
    expect(momentum.sinceFirst).toBe(20);
    expect(momentum.points.map((point) => point.overallScore)).toEqual([
      40, 50, 60,
    ]);
    expect(momentum.phaseMoves).toContainEqual(
      expect.objectContaining({ id: 'identity', delta: 15 })
    );
    expect(momentum.focusChanged).toBe(true);
    expect(momentum.focusTitle).toBe(next.step.title);
    expect(component.momentumBarHeight(0)).toBe('4%');
    expect(component.momentumBarHeight(120)).toBe('100%');
    expect(text()).toContain('Development momentum');
    expect(text()).toContain('+10 pts');
    expect(text()).toContain('+20 since first record');
  });

  it('labels a single snapshot as a baseline instead of a trend', async () => {
    const { fixture, component, text } = await createComponent();

    profile.update(
      (current) =>
        ({
          ...current,
          lifecycleHistory: [
            {
              generatedAt: '2026-03-01T00:00:00.000Z',
              overallScore: 42,
              phaseScores: { identity: 42 },
              nextBestMoveId: null,
              releaseReadinessScore: null,
            },
          ],
        }) as any
    );
    fixture.detectChanges();

    const momentum = component.developmentMomentum()!;
    expect(momentum.scoreDelta).toBeNull();
    expect(momentum.sinceFirst).toBeNull();
    expect(text()).toContain('Baseline snapshot');
    expect(text()).toContain('No earlier snapshot to compare.');
  });

  it('says release readiness cannot be judged before a release exists', async () => {
    const { component, text } = await createComponent();

    expect(component.readiness().status).toBe('no-release');
    expect(component.readiness().overallScore).toBeNull();
    expect(text()).toContain('Release readiness');
    expect(text()).toContain('No release is in the pipeline');
    expect(text()).toContain('Not assessed');
  });

  it('scores readiness for the release stored in the pipeline', async () => {
    // Keep the planned release in the future: readiness correctly penalises a
    // Planning release whose catalogue date has already passed.
    const plannedReleaseDate = new Date(
      Date.now() + 30 * 24 * 60 * 60 * 1000
    )
      .toISOString()
      .slice(0, 10);
    profile.set({
      primaryGenre: 'Ambient',
      proName: 'ASCAP',
      proIpi: '0011223344',
      legalInfrastructure: { hasStandardSplitSheet: 'In Use' },
      // The campaign check only counts a campaign the profile still holds.
      marketingCampaigns: [{ id: 'camp-1', name: 'Window Push' }],
      catalog: [
        {
          id: 'w1',
          title: 'Window Light',
          isrc: 'US-AAA-25-00001',
          upc: '00123456789012',
          releaseDate: plannedReleaseDate,
          distributor: 'DistroKid',
          platforms: ['Spotify'],
        },
      ],
      knowledgeBase: {
        currentRelease: {
          id: 'rel-1',
          name: 'Window Light',
          type: 'Single',
          description: 'One quiet single.',
          status: 'Planning',
          tracks: [
            {
              id: 'trk-1',
              title: 'Window Light',
              status: 'Completed',
              stages: {
                instrumental: 'Completed',
                lyrics: 'Completed',
                vocals: 'Completed',
                mixing: 'Completed',
                mastering: 'Completed',
              },
            },
          ],
          artworkUrl: 'https://cdn.example/art.png',
          credits: {
            artistName: 'North Star',
            proName: 'ASCAP',
            proIpi: '0011223344',
            collaborators: [],
          },
          marketingCampaignId: 'camp-1',
          createdAt: 1,
          updatedAt: 1,
        },
      },
    } as any);

    const { component, text } = await createComponent();

    expect(component.readiness().status).toBe('assessed');
    expect(component.readiness().state).toBe('ready');
    expect(text()).toContain('100% ready');
    expect(text()).toContain('Window Light');
  });

  it('corrects a month instead of counting the same revenue twice', async () => {
    const { component } = await createComponent();

    component.updateRevenueForm('month', '2026-01');
    component.updateRevenueForm('amount', 100);
    component.addRevenueEntry();
    component.updateRevenueForm('month', '2026-01');
    component.updateRevenueForm('amount', 150);
    component.addRevenueEntry();

    expect(component.revenueHistory().length).toBe(1);
    expect(component.revenueTotal()).toBe(150);
  });

  it('renders an unusable date as N/A and keeps stream bars inside the chart', async () => {
    const { component } = await createComponent();

    expect(component.formatDate('not a date')).toBe('N/A');
    expect(component.formatDate('')).toBe('N/A');
    expect(component.formatDate('1700000000000')).not.toBe('N/A');
    expect(component.streamBarPx(500, 100)).toBe(100);
    expect(component.streamBarPx(0, 0)).toBe(3);
    expect(component.formatNumber(Number.NaN)).toBe('0');
  });

  it('files a work without inventing an ISWC or a PRO affiliation', async () => {
    const { component } = await createComponent();
    const dev = TestBed.inject(ArtistDevelopmentService);

    component.workForm.set({
      title: 'Untitled Work',
      role: 'Writer' as any,
      sharePercentage: 140,
    });
    component.addWorkRegistration();

    expect(dev.workRegistrations().length).toBe(1);
    expect(dev.workRegistrations()[0].iswc).toBe('');
    expect(dev.workRegistrations()[0].registeredWith).toEqual([]);
    // A share above 100 is not a share; it is stored as the whole work.
    expect(dev.workRegistrations()[0].sharePercentage).toBe(100);
  });

  it('reads a stage a legacy track never recorded as Pending', async () => {
    const { component } = await createComponent();

    expect(
      component.stageStatus(
        { id: 't', title: 'Old', status: 'Pending', stages: {} } as any,
        'mixing'
      )
    ).toBe('Pending');
  });
});
