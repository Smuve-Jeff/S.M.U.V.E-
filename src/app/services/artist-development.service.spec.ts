import { TestBed } from '@angular/core/testing';
import { ArtistDevelopmentService } from './artist-development.service';
import { ArtistPathwayService } from './artist-pathway.service';
import { UserProfileService } from './user-profile.service';
import { ArtistIdentityService } from './artist-identity.service';

describe('ArtistDevelopmentService (dev-hub)', () => {
  let sut: ArtistDevelopmentService;
  let pathway: ArtistPathwayService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        ArtistDevelopmentService,
        {
          provide: UserProfileService,
          useValue: {
            profile: () => ({
              profileSetupCompleted: true,
              musicalJourney: { summary: 'came up playing keys' },
            }),
          },
        },
        { provide: ArtistIdentityService, useValue: {} },
      ],
    });
    sut = TestBed.inject(ArtistDevelopmentService);
    pathway = TestBed.inject(ArtistPathwayService);
  });

  afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
  });

  it('upserts a PRO registration by organization (add + replace)', () => {
    sut.addProRegistration({
      organization: 'BMI',
      membershipId: 'MEM-1',
      ipiNumber: 'IPI-1',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-01-01',
      status: 'active',
      territories: ['Worldwide'],
    });
    sut.addProRegistration({
      organization: 'BMI',
      membershipId: 'MEM-2',
      ipiNumber: 'IPI-2',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-02-01',
      status: 'pending',
      territories: ['US'],
    });
    expect(sut.proRegistrations().length).toBe(1);
    expect(sut.proRegistrations()[0].membershipId).toBe('MEM-2');

    sut.removeProRegistration('BMI');
    expect(sut.proRegistrations().length).toBe(0);
  });

  it('appends work registrations with auto ISWC when missing', () => {
    sut.addWorkRegistration({
      iswc: 'T-123456789',
      title: 'Anthem',
      role: 'Writer',
      sharePercentage: 100,
      registrationDate: '2026-01-01',
      registeredWith: ['BMI'],
    });
    expect(sut.workRegistrations().length).toBe(1);
    expect(sut.workRegistrations()[0].title).toBe('Anthem');
  });

  it('upserts a work by its ISWC and lets the artist remove one', () => {
    const work = {
      iswc: 'T-123456789',
      title: 'Anthem',
      role: 'Writer' as const,
      sharePercentage: 100,
      registrationDate: '2026-01-01',
      registeredWith: ['BMI'],
    };
    sut.addWorkRegistration(work);
    sut.addWorkRegistration({ ...work, title: 'Anthem (Remix)' });
    expect(sut.workRegistrations().length).toBe(1);
    expect(sut.workRegistrations()[0].title).toBe('Anthem (Remix)');

    // Without an ISWC there is nothing to match, so both works stand.
    sut.addWorkRegistration({ ...work, iswc: '', title: 'Second Work' });
    sut.addWorkRegistration({ ...work, iswc: '', title: 'Third Work' });
    expect(sut.workRegistrations().length).toBe(3);

    sut.removeWorkRegistration(0);
    expect(sut.workRegistrations().length).toBe(2);
    expect(JSON.parse(localStorage.getItem('smuve_work_registrations')!)).toHaveLength(
      2
    );
  });

  it('builds a working profile address for every platform', () => {
    sut.loadAll();
    const index = (platform: string) =>
      sut.SOCIAL_PLATFORMS.findIndex((entry) => entry.platform === platform);

    sut.connectSocialAccount(index('Twitter / X'), '@smuve', '');
    expect(sut.socialAccounts()[index('Twitter / X')].url).toBe(
      'https://x.com/smuve'
    );

    sut.connectSocialAccount(index('Apple Music'), 'smuve', '');
    expect(sut.socialAccounts()[index('Apple Music')].url).toBe(
      'https://music.apple.com/artist/smuve'
    );

    // A typed address wins, with or without a protocol.
    sut.connectSocialAccount(
      index('YouTube'),
      'smuve',
      'youtube.com/@smuve'
    );
    expect(sut.socialAccounts()[index('YouTube')].url).toBe(
      'https://youtube.com/@smuve'
    );
  });

  it('restores saved social rows onto the current platform list', () => {
    localStorage.setItem(
      'smuve_social_accounts',
      JSON.stringify([
        {
          platform: 'Instagram',
          url: '',
          handle: '@old_ig',
          connected: true,
          verified: true,
          followers: 12,
          engagement: 3,
        },
      ])
    );

    sut.loadAll();

    // Rows are matched by platform, so a short or reordered list cannot put a
    // handle on the wrong network.
    expect(sut.socialAccounts().length).toBe(sut.SOCIAL_PLATFORMS.length);
    const instagram = sut.socialAccounts().find(
      (account) => account.platform === 'Instagram'
    )!;
    expect(instagram.handle).toBe('old_ig');
    expect(instagram.connected).toBe(true);
    expect(instagram.url).toBe('https://instagram.com/old_ig');
    // A stored badge from the old coin-flip is not a platform verification.
    expect(instagram.verified).toBe(false);
    expect(
      sut.socialAccounts().find((account) => account.platform === 'TikTok')
        ?.connected
    ).toBe(false);
  });

  it('seeds default social accounts and connect/disconnect toggles them', () => {
    sut.loadAll();
    expect(sut.socialAccounts().length).toBe(sut.SOCIAL_PLATFORMS.length);
    expect(sut.socialAccounts().every((a) => !a.connected)).toBe(true);

    const idx = sut.SOCIAL_PLATFORMS.findIndex(
      (p) => p.platform === 'Instagram'
    );
    sut.connectSocialAccount(idx, 'artist_handle', 'https://instagram.com/x');
    expect(sut.socialAccounts()[idx].connected).toBe(true);
    expect(sut.socialAccounts()[idx].handle).toBe('artist_handle');

    sut.disconnectSocialAccount(idx);
    expect(sut.socialAccounts()[idx].connected).toBe(false);
    expect(sut.socialAccounts()[idx].handle).toBe('');
  });

  /**
   * Social rows used to be seeded with a random follower count and engagement
   * rate, and connecting a handle decided its verified badge by coin flip. Both
   * reached the artist as fact: an audience they never had, and a verification
   * no platform granted.
   */
  it('never invents an audience or a verification badge for a social account', () => {
    sut.loadAll();

    sut.socialAccounts().forEach((account) => {
      expect(account.followers).toBe(0);
      expect(account.engagement).toBe(0);
      expect(account.verified).toBe(false);
    });

    const idx = sut.SOCIAL_PLATFORMS.findIndex(
      (p) => p.platform === 'Instagram'
    );
    // Repeat the connect a few times: a coin flip would show up as a pass.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      sut.connectSocialAccount(
        idx,
        `handle_${attempt}`,
        'https://instagram.com/x'
      );
      expect(sut.socialAccounts()[idx].verified).toBe(false);
      expect(sut.socialAccounts()[idx].followers).toBe(0);
      expect(sut.socialAccounts()[idx].engagement).toBe(0);
    }
  });

  it('scanFingerprint scores a complete profile and clears the scanning flag', async () => {
    sut.loadAll(); // seeds default social accounts
    sut.addProRegistration({
      organization: 'ASCAP',
      membershipId: 'M1',
      ipiNumber: '',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-01-01',
      status: 'active',
      territories: ['Worldwide'],
    });
    sut.connectSocialAccount(0, 'ig', 'https://ig.com/x');
    sut.connectSocialAccount(1, 'tt', 'https://tt.com/x');
    sut.connectSocialAccount(2, 'yt', 'https://yt.com/x');

    jest.useFakeTimers();
    const promise = sut.scanFingerprint();
    expect(sut.isScanning()).toBe(true);
    jest.advanceTimersByTime(1500);
    const fp = await promise;

    expect(sut.isScanning()).toBe(false);
    expect(fp.completeness).toBeGreaterThan(0);
    expect(fp.platformsConnected).toBe(3);
    expect(fp.trustScore).toBeGreaterThanOrEqual(0);
    expect(fp.trustScore).toBeLessThanOrEqual(100);
    expect(fp.lastScan).toBeTruthy();

    // The checklist is drawn from the pathway, so every entry must be a real
    // pathway step rather than a fixed list applied to every artist.
    const pathwayTitles = new Set(pathway.steps.map((step) => step.title));
    expect(fp.improvementChecklist.length).toBeGreaterThan(0);
    fp.improvementChecklist.forEach((entry) => {
      expect(pathwayTitles.has(entry.item)).toBe(true);
      expect(['High', 'Medium', 'Low']).toContain(entry.impact);
    });

    // With no delivered release, nothing may ask the artist to verify a
    // dashboard or read analytics they cannot have yet.
    const openItems = fp.improvementChecklist
      .filter((entry) => !entry.completed)
      .map((entry) => entry.item)
      .join(' ');
    expect(openItems).not.toMatch(/verif|analytics|dashboard/i);

    // A missing release is the headline risk for this artist.
    expect(fp.riskFlags.some((flag) => flag.includes('No delivered release yet'))).toBe(
      true
    );

    // The scan has to reach storage, or a reload silently discards it.
    const stored = JSON.parse(
      localStorage.getItem('smuve_digital_fingerprint') || 'null'
    );
    expect(stored).not.toBeNull();
    expect(stored.trustScore).toBe(fp.trustScore);
  });

  const deliveredRelease = () =>
    sut.addRelease({
      id: 'rel-1',
      name: 'First Single',
      type: 'Single',
      description: '',
      status: 'Released',
      tracks: [],
      credits: { artistName: 'Nova', collaborators: [] },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      artworkUrl: '',
      visualsUrl: '',
    });

  it('records no analytics at all until a work is delivered', () => {
    expect(sut.hasDeliveredWork()).toBe(false);
    expect(
      sut.recordDspAnalytics([{ name: 'Spotify', streams: 1200 }])
    ).toBeNull();
    expect(sut.dspAnalytics()).toBeNull();
  });

  it('stores artist-entered figures as self-reported, never as sample data', () => {
    deliveredRelease();

    expect(sut.hasDeliveredWork()).toBe(true);
    const dsp = sut.recordDspAnalytics([
      { name: 'Spotify', streams: 1200, followers: 40, monthlyListeners: 300 },
      { name: 'Apple Music', streams: 800, followers: 10 },
    ]);

    expect(dsp).not.toBeNull();
    expect(dsp?.source).toBe('self-reported');
    expect(dsp?.totalStreams).toBe(2000);
    expect(dsp?.totalFollowers).toBe(50);
    // Growth needs a comparison the app does not have.
    expect(dsp?.monthlyGrowth).toBeNull();
    // Territorial and weekly breakdowns cannot be derived from totals.
    expect(dsp?.topTerritories).toEqual([]);
    expect(dsp?.weeklyTrend).toEqual([]);
  });

  it('computes growth from a second recorded reading, never from one', () => {
    deliveredRelease();

    const first = sut.recordDspAnalytics([
      { name: 'Spotify', streams: 1000, followers: 20 },
    ])!;
    expect(first.monthlyGrowth).toBeNull();

    const second = sut.recordDspAnalytics([
      { name: 'Spotify', streams: 1250, followers: 25 },
    ])!;
    expect(second.monthlyGrowth).toBe(25);
  });

  it('treats unusable readings as unreported instead of guessing a number', () => {
    deliveredRelease();

    const dsp = sut.recordDspAnalytics([
      { name: 'Spotify', streams: -50, followers: Number.NaN },
    ]);

    expect(dsp?.totalStreams).toBe(0);
    expect(dsp?.totalFollowers).toBe(0);
    expect(dsp?.platforms[0].growthRate).toBeNull();
  });

  it('discards figures left behind by the old random generator', () => {
    deliveredRelease();
    localStorage.setItem(
      'smuve_dsp_analytics',
      JSON.stringify({ source: 'sample', totalStreams: 48000, platforms: [] })
    );

    sut.loadAll();

    // A delivered release is not enough to make invented numbers acceptable.
    expect(sut.dspAnalytics()).toBeNull();
  });

  it('discards stored figures once the artist has nothing delivered', () => {
    localStorage.setItem(
      'smuve_dsp_analytics',
      JSON.stringify({
        source: 'self-reported',
        totalStreams: 48000,
        platforms: [],
      })
    );

    sut.loadAll();

    expect(sut.dspAnalytics()).toBeNull();
  });

  it('catalog add/select/remove and track-stage cycling stay in sync', () => {
    const id = sut.generateReleaseId();
    expect(id).toMatch(/^rel_/);

    sut.addRelease({
      id,
      name: 'Debut EP',
      type: 'EP',
      description: '',
      status: 'Planning',
      tracks: [
        {
          id: 'trk-1',
          title: 'First',
          status: 'Pending',
          stages: {
            instrumental: 'Pending',
            lyrics: 'Pending',
            vocals: 'Pending',
            mixing: 'Pending',
            mastering: 'Pending',
          },
        },
      ],
      credits: { artistName: 'Artist', collaborators: [] },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      artworkUrl: '',
      visualsUrl: '',
    });

    sut.selectRelease(id);
    expect(sut.selectedRelease()?.name).toBe('Debut EP');

    sut.updateTrackStatus(id, 'trk-1', 'lyrics', 'In Progress');
    expect(sut.selectedRelease()?.tracks[0].stages.lyrics).toBe('In Progress');

    sut.removeRelease(id);
    expect(sut.catalog().length).toBe(0);
    expect(sut.selectedRelease()).toBeNull();
  });

  it('advances a stage the track never recorded', () => {
    sut.addRelease({
      id: 'legacy',
      name: 'Legacy Tape',
      type: 'Mixtape',
      description: '',
      status: 'Production',
      tracks: [
        {
          id: 'trk-legacy',
          title: 'Old Song',
          status: 'Pending',
          // A record written before the mastering stage existed.
          stages: { instrumental: 'Pending' } as any,
        },
      ],
      credits: { artistName: 'Artist', collaborators: [] },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      artworkUrl: '',
      visualsUrl: '',
    });

    sut.cycleTrackStage('legacy', 'trk-legacy', 'mastering');
    expect(sut.catalog()[0].tracks[0].stages.mastering).toBe('In Progress');
    // The track's headline status is derived from its stages.
    expect(sut.catalog()[0].tracks[0].status).toBe('In Progress');
    sut.cycleTrackStage('legacy', 'trk-legacy', 'mastering');
    expect(sut.catalog()[0].tracks[0].stages.mastering).toBe('Completed');
    sut.cycleTrackStage('legacy', 'trk-legacy', 'mastering');
    expect(sut.catalog()[0].tracks[0].stages.mastering).toBe('Pending');
  });

  it('loadAll restores persisted registrations and defaults socials otherwise', () => {
    sut.addProRegistration({
      organization: 'SESAC',
      membershipId: 'S1',
      ipiNumber: '',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-01-01',
      status: 'active',
      territories: ['Worldwide'],
    });

    const reloaded = TestBed.inject(ArtistDevelopmentService);
    reloaded.loadAll();
    expect(reloaded.proRegistrations().length).toBe(1);
    expect(reloaded.proRegistrations()[0].organization).toBe('SESAC');
    // No stored socials → the default platform list is seeded.
    expect(reloaded.socialAccounts().length).toBe(reloaded.SOCIAL_PLATFORMS.length);
  });
  it('reports a device that refused to store the change', () => {
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });

    sut.addProRegistration({
      organization: 'BMI',
      membershipId: 'MEM-2',
      ipiNumber: '',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-02-01',
      status: 'active',
      territories: ['Worldwide'],
    } as any);

    expect(sut.storageError()).toContain('could not be saved on this device');
    setItem.mockRestore();
  });

  it('clears the notice once a write succeeds', () => {
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
    sut.addProRegistration({
      organization: 'BMI',
      membershipId: 'MEM-3',
      ipiNumber: '',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-03-01',
      status: 'active',
      territories: ['Worldwide'],
    } as any);
    expect(sut.storageError()).not.toBeNull();
    setItem.mockRestore();

    sut.addProRegistration({
      organization: 'ASCAP',
      membershipId: 'MEM-4',
      ipiNumber: '',
      caeNumber: '',
      publisher: '',
      publisherIpi: '',
      registrationDate: '2026-04-01',
      status: 'active',
      territories: ['Worldwide'],
    } as any);

    expect(sut.storageError()).toBeNull();
  });

});
