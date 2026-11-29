import type { Page } from '@playwright/test';
import { APP_SECURITY_CONFIG } from '../../src/app/app.security';

/**
 * Stand-in for the app's API during e2e runs.
 *
 * The profile endpoint is stateful: the app GETs `/api/profile/:userId` on every
 * boot and POSTs `/api/profile` on every save. Answering both with a blanket
 * `{}` made the app believe the cloud held an empty profile — a reload then
 * replaced the artist's record with a fresh one and every pathway vanished,
 * while the app still reported a cloud sync that never happened. Keeping one
 * profile per user in memory makes a reload behave like a real backend.
 */
export async function mockAppApi(page: Page) {
  const profiles = new Map<string, unknown>();

  await page.route('**/api/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    // A save keeps the record the app will read back after a reload.
    if (request.method() === 'POST' && path.endsWith('/profile')) {
      try {
        const body = request.postDataJSON() as {
          userId?: string;
          profileData?: unknown;
        };
        if (body?.userId && body.profileData) {
          profiles.set(body.userId, body.profileData);
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true }),
        });
      } catch {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: '{}',
        });
      }
    }

    // No stored record means "this account has no cloud copy", not an empty
    // profile: a 404 sends the app to its local backup.
    const profileRead = path.match(/\/profile\/([^/]+)$/);
    if (profileRead) {
      const stored = profiles.get(decodeURIComponent(profileRead[1]));
      return route.fulfill({
        status: stored === undefined ? 404 : 200,
        contentType: 'application/json',
        body: stored === undefined ? '{}' : JSON.stringify(stored),
      });
    }

    const body =
      path.endsWith('/security/logs') || path.endsWith('/security/sessions')
        ? '[]'
        : '{}';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body,
    });
  });
}

/**
 * Seed an authenticated session the way AuthService actually persists it:
 * a base64(`JSON(user)|auth_salt`) blob in SESSION storage under
 * `smuve_auth_session`. Sessions moved from localStorage to sessionStorage
 * (with a salt-integrity check on load), so seeding localStorage never
 * authenticated — every auth-gated e2e spec silently redirected to /login.
 */
export async function seedAuthenticatedSession(page: Page) {
  const user = {
    id: 'user_e2e_exec',
    email: 'e2e@smuve.test',
    artistName: 'Executive Artist',
    role: 'Artist',
    permissions: ['STANDARD'],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLogin: new Date('2026-01-01T00:00:00.000Z'),
    profileCompleteness: 100,
  };

  const session = Buffer.from(
    `${JSON.stringify(user)}|${APP_SECURITY_CONFIG.auth_salt}`
  ).toString('base64');

  await page.addInitScript(
    ({ authSession }) => {
      sessionStorage.setItem('smuve_auth_session', authSession);
    },
    { authSession: session }
  );
}
