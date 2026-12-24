import { test, expect } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * Browser regression for the §12 chat control flow: the composer must carry a
 * slash command and a natural-language app request through Total Control,
 * read the change back, and never file an explicit command as an interview
 * answer while the onboarding question is on screen.
 */
test.describe('S.M.U.V.E advisor control flow', () => {
  test.setTimeout(120_000);

  test('executes chat commands in the browser and keeps them out of interview answers', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAppApi(page);
    await seedAuthenticatedSession(page);
    await page.goto('/hub');
    await expect(page.locator('app-hub .hub-command-center')).toBeVisible();

    await page
      .getByRole('button', { name: 'Toggle S.M.U.V.E advisor' })
      .click();
    const chat = page.locator('app-chatbot .chatbot-container');
    await expect(chat).toBeVisible();
    const input = chat.getByLabel('Artist request');
    const log = chat.getByRole('log');

    await input.fill('/ai totalcontrol');
    await input.press('Enter');
    await expect(log).toContainText('S.M.U.V.E TOTAL CONTROL: ACTIVATED.');
    await expect(log).toHaveAttribute('aria-busy', 'false');

    await input.fill('/track add Bass');
    await input.press('Enter');
    await expect(log).toContainText('Track "bass" created and armed.');
    await expect(log).toHaveAttribute('aria-busy', 'false');

    // The onboarding question is still on screen here; this imperative request
    // used to be filed as "Experience level: mute the bass" before it ran.
    await input.fill('mute the bass');
    await input.press('Enter');
    await expect(log).toContainText('bass: mute applied.');
    await expect(log).not.toContainText('Filed —');
    await expect(log).toHaveAttribute('aria-busy', 'false');

    await input.fill('/tracks list');
    await input.press('Enter');
    await expect(log).toContainText('1. bass (midi) [MUTED]');
    await expect(log).toHaveAttribute('aria-busy', 'false');
  });

  test('keeps a music-creation request out of interview answers', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAppApi(page);
    await seedAuthenticatedSession(page);
    await page.goto('/hub');
    await expect(page.locator('app-hub .hub-command-center')).toBeVisible();

    await page
      .getByRole('button', { name: 'Toggle S.M.U.V.E advisor' })
      .click();
    const chat = page.locator('app-chatbot .chatbot-container');
    await expect(chat).toBeVisible();
    const input = chat.getByLabel('Artist request');
    const log = chat.getByRole('log');

    await input.fill('/ai totalcontrol');
    await input.press('Enter');
    await expect(log).toContainText('S.M.U.V.E TOTAL CONTROL: ACTIVATED.');
    await expect(log).toHaveAttribute('aria-busy', 'false');
    await expect(log).toContainText('GETTING TO KNOW YOU');

    // The onboarding question is live. This music request must reach the
    // music engine without also being filed as an interview answer.
    await input.fill('add a bass');
    await input.press('Enter');
    await expect(log).toContainText('Bassline planted in');
    await expect(log).not.toContainText('Filed —');
    await expect(log).toHaveAttribute('aria-busy', 'false');

    await input.fill('/tracks list');
    await input.press('Enter');
    await expect(log).toContainText('1. Bass (midi)');
    await expect(log).toHaveAttribute('aria-busy', 'false');
  });

  test('loads the knowledge base on demand for a knowledge question', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAppApi(page);
    await seedAuthenticatedSession(page);
    await page.goto('/hub');
    await expect(page.locator('app-hub .hub-command-center')).toBeVisible();

    await page
      .getByRole('button', { name: 'Toggle S.M.U.V.E advisor' })
      .click();
    const chat = page.locator('app-chatbot .chatbot-container');
    await expect(chat).toBeVisible();
    const input = chat.getByLabel('Artist request');
    const log = chat.getByRole('log');

    await input.fill('/knowledge mixing');
    await input.press('Enter');
    await expect(log).toContainText('S.M.U.V.E found');
    await expect(log).toContainText('Gain Staging Without Rituals');
    await expect(log).toHaveAttribute('aria-busy', 'false');
  });
});
