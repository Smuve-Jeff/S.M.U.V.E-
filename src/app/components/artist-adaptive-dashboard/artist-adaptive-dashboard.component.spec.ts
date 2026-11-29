import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { ArtistAdaptiveDashboardComponent } from './artist-adaptive-dashboard.component';
import {
  UserProfileService,
  initialProfile,
  UserProfile,
} from '../../services/user-profile.service';

describe('ArtistAdaptiveDashboardComponent', () => {
  let profile: ReturnType<typeof signal<UserProfile>>;
  let hydrated: ReturnType<typeof signal<boolean>>;

  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const baseProfile = (): UserProfile => {
    const seeded = clone(initialProfile);
    seeded.settings.security = {
      ...seeded.settings.security,
      shareProfileAnswersWithAi: true,
    };
    // An uncommitted profile can still carry declared evidence; only a bare
    // seed has nothing for the dashboard to read.
    seeded.musicalJourney.originStory = 'Test origin';
    seeded.musicalJourney.signatureSound = 'Test signature';
    return seeded;
  };

  beforeEach(() => {
    profile = signal(baseProfile());
    hydrated = signal(true);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: UserProfileService, useValue: { profile, hydrated } },
      ],
    });
  });

  const render = () => {
    const fixture = TestBed.createComponent(ArtistAdaptiveDashboardComponent);
    fixture.detectChanges();
    return fixture;
  };

  it('names readiness as declared and shows the evidence it reads', () => {
    const element = render().nativeElement as HTMLElement;
    const text = element.textContent ?? '';

    expect(text).toContain('Declared Live Readiness');
    expect(text).toContain('Declared Sync Asset Readiness');
    expect(text).toContain('What This Adaptation Reads');
    expect(text).toContain('not verified bookings');
    expect(element.querySelector('.dna-signature')).not.toBeNull();
  });

  it('explains that genre advice is held until the interview is committed', () => {
    const element = render().nativeElement as HTMLElement;
    const text = element.textContent ?? '';

    expect(text).toContain('Genre advice is held');
    expect(text).toContain('committed and accepted');
    expect(text).toContain('not a read of your genre');
    // The held banner is the only place the hold is stated; the warnings card
    // must not repeat the sentence.
    expect(
      text.match(/Genre-specific tempo, structure and mix advice/g)
    ).toHaveLength(1);

    const link = element.querySelector('.held-note a') as HTMLAnchorElement | null;
    expect(link?.getAttribute('href')).toBe('/profile');
    expect(link?.textContent).toContain('Finish the artist interview');
  });

  it('drops the held note once the interview is committed', () => {
    profile.update((current) => ({
      ...current,
      artistName: 'Test Artist',
      primaryGenre: 'Country',
      profileSetupCompleted: true,
    }));

    const element = render().nativeElement as HTMLElement;

    expect(element.querySelector('.held-note')).toBeNull();
    expect(element.textContent).toContain('Country Profile');
    const cta = element.querySelector('.action-cta') as HTMLAnchorElement | null;
    expect(cta?.getAttribute('href')).toBe('/artist-development');
    expect(cta?.textContent).toContain('Open Artist Development');
  });

  it('withholds the musical DNA when profile answers are private from AI', () => {
    profile.update((current) => ({
      ...current,
      // A committed profile can still choose to hide its answers from AI.
      profileSetupCompleted: true,
      settings: {
        ...current.settings,
        security: {
          ...current.settings.security,
          shareProfileAnswersWithAi: false,
        },
      },
    }));

    const element = render().nativeElement as HTMLElement;

    expect(element.textContent).toContain('Withheld');
    expect(element.textContent).toContain('AI sharing is off');
    expect(element.querySelector('.dna-signature')).toBeNull();
    const privacy = element.querySelector('.privacy-link') as HTMLAnchorElement | null;
    expect(privacy?.getAttribute('href')).toBe('/settings');
  });

  it('shows a loading state until the stored profile is hydrated', () => {
    hydrated.set(false);

    const element = render().nativeElement as HTMLElement;

    expect(element.textContent).toContain('Reading profile evidence');
    expect(element.textContent).not.toContain('Declared Live Readiness');
    expect(element.querySelector('.dna-signature')).toBeNull();
  });

  it('shows an honest empty state when no profile exists', () => {
    profile.set(null as unknown as UserProfile);

    const element = render().nativeElement as HTMLElement;

    expect(element.textContent).toContain('No committed profile yet');
    const links = element.querySelectorAll('.state-link');
    expect(Array.from(links).map((link) => link.getAttribute('href'))).toEqual([
      '/profile',
      '/settings',
    ]);
  });

  it('shows the empty state for a seeded profile with no committed evidence', () => {
    const blank = clone(initialProfile);
    blank.settings.security = {
      ...blank.settings.security,
      shareProfileAnswersWithAi: true,
    };
    profile.set(blank);

    const element = render().nativeElement as HTMLElement;

    expect(element.textContent).toContain('No committed profile yet');
    expect(element.textContent).toContain('Build and commit the interview');
    expect(element.querySelector('.dna-signature')).toBeNull();
  });

  it('keeps an uncommitted profile with evidence readable', () => {
    // The dashboard must not hide declarations just because commitment is
    // pending; this is the state the missing-evidence list is built for.
    const element = render().nativeElement as HTMLElement;

    expect(element.textContent).toContain('What This Adaptation Reads');
    expect(element.textContent).toContain('Evidence still missing');
    expect(element.querySelector('.state-card')).toBeNull();
  });

  it('names the missing evidence and links to the profile', () => {
    const element = render().nativeElement as HTMLElement;
    const items = Array.from(element.querySelectorAll('.missing-list li'));

    expect(items.length).toBeGreaterThan(0);
    expect(items[0].textContent?.trim()).toBeTruthy();
    const link = element.querySelector('.missing-evidence a') as HTMLAnchorElement | null;
    expect(link?.getAttribute('href')).toBe('/profile');
    expect(
      Array.from(element.querySelectorAll('.card-links a')).map((entry) =>
        entry.getAttribute('href')
      )
    ).toEqual(['/profile', '/settings']);
  });

  it('turns the held next action into a profile CTA', () => {
    const element = render().nativeElement as HTMLElement;
    const cta = element.querySelector('.action-cta') as HTMLAnchorElement | null;

    expect(cta?.getAttribute('href')).toBe('/profile');
    expect(cta?.textContent).toContain('Finish the artist interview');
  });
});
