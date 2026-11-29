import { expect, test, type Page } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * Every pathway the engine can build, driven to completion in the browser.
 *
 * The unit suite asserts the shape of a plan; this asserts that the plan the
 * artist actually receives is the same one — every phase reachable, every step
 * usable, every stage counted — and that no step offers an action button whose
 * only job is to say the work is "being prepared".
 */
type Plan = {
  /** Module card heading on the hub. */
  type: string;
  /** Steps the plan is expected to hold, across every phase. */
  steps: number;
  /** Heading of the final phase, which only renders once it unlocks. */
  finish: string;
};

const PLANS: Plan[] = [
  { type: 'Merch', steps: 7, finish: 'Phase 4: Drop & Fulfillment' },
  { type: 'Record Label', steps: 8, finish: 'Phase 4: Royalties & Roster' },
  { type: 'Website', steps: 6, finish: 'Phase 3: Launch & Measure' },
  { type: 'PRO', steps: 6, finish: 'Phase 3: Collection & Audit' },
  { type: 'Legal', steps: 6, finish: 'Phase 3: Protection & Review' },
  { type: 'Film & TV', steps: 6, finish: 'Phase 3: On-Set Business' },
  { type: 'Publishing', steps: 6, finish: 'Phase 3: Launch and Rights' },
  { type: 'Brand Deals', steps: 6, finish: 'Phase 3: Deliver and Report' },
  { type: 'Podcasting', steps: 6, finish: 'Phase 3: Grow and Monetize' },
  { type: 'Live Experiences', steps: 6, finish: 'Phase 3: Show Day' },
  { type: 'Sync Licensing', steps: 6, finish: 'Phase 3: License and Deliver' },
];

/**
 * The only action buttons a module may offer, because these are the only tools
 * the pathway page can open. Anything else is a placeholder.
 */
function allowedActions(type: string): string[] {
  if (type === 'Merch') return ['Run Design'];
  if (type === 'Legal') return ['Run Template'];
  return [];
}

/**
 * Starts a pathway from the hub and lands on its detail page. The caller stays
 * in the app: a full reload re-hydrates the profile through the mocked API,
 * which would discard the pathways this sweep already created.
 */
async function deployPathway(page: Page, type: string, name: string) {
  const card = page
    .locator('.biz-module-card')
    .filter({ has: page.locator('h4', { hasText: type }) });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.locator('button').click();

  const dialog = page.locator('app-interaction-dialog [role="dialog"]');
  await expect(dialog).toBeVisible();
  await dialog.locator('input').fill(name);
  await dialog.getByRole('button', { name: 'Create pathway' }).click();

  await expect(page).toHaveURL(/\/business-pipeline\/.+/);
  await expect(page.locator('.pipeline-detail-title')).toHaveText(name);
}

test.describe('business pathway plans', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('runs every pathway type from first stage to a completed record', async ({
    page,
  }) => {
    // Eleven plans, sixty-nine steps, each one written to the profile.
    test.setTimeout(240_000);
    await page.goto('/business-suite');
    await expect(page.locator('.biz-module-card').first()).toBeVisible({
      timeout: 30_000,
    });

    for (const plan of PLANS) {
      const name = `${plan.type} sweep`;
      await deployPathway(page, plan.type, name);

      const phases = new Set<string>();
      let completed = 0;
      let designsOpened = 0;
      let templatesOpened = 0;
      const markComplete = () => page.getByRole('button', { name: 'Mark Complete' });

      while ((await markComplete().count()) > 0) {
        expect(
          completed,
          `${plan.type} did not converge to a completed record`
        ).toBeLessThan(20);

        phases.add(
          (await page.locator('.pipeline-stage-heading h2').innerText()).trim()
        );

        const card = page
          .locator('.group')
          .filter({ has: page.getByRole('button', { name: 'Mark Complete' }) })
          .first();

        // A step may only offer a tool this page can actually open.
        const actions = (await card.getByRole('button', { name: /^Run / }).allInnerTexts())
          .map((label) => label.trim())
          .filter(Boolean);
        // Buttons are rendered uppercase by CSS, so compare case-insensitively.
        const allowed = allowedActions(plan.type).map((label) =>
          label.toLowerCase()
        );
        for (const action of actions) {
          expect(
            allowed,
            `${plan.type} offers "${action}" with no tool behind it`
          ).toContain(action.toLowerCase());
        }

        // A tool the step offers must actually open, so every offered action
        // is used and closed again before the step is recorded.
        for (const action of actions) {
          const label = action.toLowerCase();
          if (label === 'run design') {
            await card.getByRole('button', { name: /^Run Design$/i }).click();
            const lab = page.locator('app-merch-design-lab');
            await expect(lab).toBeVisible({ timeout: 20_000 });
            await expect(lab).toContainText(/merch lab/i);
            designsOpened += 1;
            await page.getByRole('button', { name: /CLOSE/ }).click();
            await expect(lab).toHaveCount(0);
          } else if (label === 'run template') {
            await card.getByRole('button', { name: /^Run Template$/i }).click();
            const suite = page.locator('app-legal-template');
            await expect(suite).toBeVisible({ timeout: 20_000 });
            await expect(suite).toContainText(/legal suite/i);
            templatesOpened += 1;
            await page.getByRole('button', { name: /CLOSE/ }).click();
            await expect(suite).toHaveCount(0);
          }
        }

        const title = (await card.locator('h3').innerText()).trim();
        await card.getByRole('button', { name: 'Mark Complete' }).click();
        // The write landed: this step can no longer be marked complete.
        await expect(
          page
            .locator('.group', { hasText: title })
            .getByRole('button', { name: 'Mark Complete' })
        ).toHaveCount(0, { timeout: 15_000 });
        completed += 1;
      }

      expect(completed, `${plan.type} step count`).toBe(plan.steps);
      // Only the modules with a tool opened one, and every step that offers it
      // was exercised: one design step on Merch, four template steps on Legal.
      expect(designsOpened, `${plan.type} design tool`).toBe(
        plan.type === 'Merch' ? 1 : 0
      );
      expect(templatesOpened, `${plan.type} template tool`).toBe(
        plan.type === 'Legal' ? 4 : 0
      );
      // Phase headings are uppercase by CSS as well.
      expect(
        [...phases].map((phase) => phase.toLowerCase()),
        `${plan.type} final phase`
      ).toContain(plan.finish.toLowerCase());
      await expect(page.locator('.pipeline-detail-status')).toContainText(
        'Completed',
        { timeout: 15_000 }
      );
      expect(
        await page
          .getByText('being prepared')
          .count(),
        `${plan.type} offered a placeholder action`
      ).toBe(0);

      // Back to the hub for the next module, keeping this run in-app.
      await page.getByRole('button', { name: /Return to Hub/ }).click();
      await expect(page).toHaveURL(/\/business-suite$/);
    }

    // The API stand-in now keeps the profile it was sent, so a real reload
    // must restore all eleven records instead of seeding an empty one.
    await page.reload();
    await expect(page.locator('.biz-module-card').first()).toBeVisible({
      timeout: 30_000,
    });

    // All eleven records are complete on the hub, not only in the live view.
    for (const plan of PLANS) {
      const card = page
        .locator('.material-depth[role="button"]')
        .filter({ hasText: `${plan.type} sweep` });
      await expect(card).toBeVisible();
      await expect(card).toContainText('100%');
    }
  });
});
