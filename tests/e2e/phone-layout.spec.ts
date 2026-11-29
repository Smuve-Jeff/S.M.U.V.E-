import { expect, test, type Page } from '@playwright/test';
import { seedAuthenticatedSession } from './helpers';

/**
 * Phone-width guard for the merged Songwriting Studio and the Business Hub.
 *
 * Both defects this pins down shipped through a fully green unit suite: tab
 * labels broke mid-word ("Writer's / Pad") because a labels' box was allowed to
 * wrap, and the pipeline phase heading ran underneath the floating advisor
 * button. Neither is visible to a component test — only the laid-out page knows
 * the width it was given.
 */
const PHONE = { width: 360, height: 640 };

/** Horizontal scroll means something on the page is wider than the phone. */
async function horizontalOverflow(page: import('@playwright/test').Page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  );
}

/** Visible controls on a surface smaller than the 44px touch floor. */
async function controlsUnderTouchFloor(page: Page, surface: string) {
  return page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return [{ text: 'missing surface', width: 0, height: 0 }];

    return Array.from(root.querySelectorAll('button, a[href], select, input'))
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden'
        );
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          text: (
            element.textContent ||
            element.getAttribute('aria-label') ||
            ''
          )
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 48),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      })
      .filter((control) => control.width < 44 || control.height < 44);
  }, surface);
}

/** Deploy a module from the hub's grid and land on its new pathway. */
async function deployModule(page: Page, heading: string, name: string) {
  await page.goto('/business-suite');
  const card = page
    .locator('.biz-module-card')
    .filter({ has: page.locator('h4', { hasText: heading }) });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.locator('button').click();

  const dialog = page.locator('app-interaction-dialog [role="dialog"]');
  await expect(dialog).toBeVisible();
  await dialog.locator('input').fill(name);
  await dialog.getByRole('button', { name: 'Create pathway' }).click();

  await expect(page).toHaveURL(/\/business-pipeline\/.+/);
  await expect(page.locator('.pipeline-detail-title')).toHaveText(name);
}

/** Opens the Merch Lab from the pathway step that serves it. */
async function openMerchLab(page: Page) {
  await deployModule(page, 'Merch', 'Tour Merch');
  for (const step of ['Moodboard', 'Style Selection']) {
    await page
      .locator('.group', { hasText: step })
      .getByRole('button', { name: 'Mark Complete' })
      .click();
    await page.waitForTimeout(200);
  }
  await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
    'Phase 2: Design Lab',
    { timeout: 10_000 }
  );
  await page
    .locator('.group', { hasText: 'AI Mockups' })
    .getByRole('button', { name: 'Run Design' })
    .click();
  const lab = page.locator('app-merch-design-lab');
  await expect(lab).toBeVisible({ timeout: 20_000 });
  return lab;
}

test.describe('phone layout', () => {
  test.use({ viewport: PHONE });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
  });

  test('Songwriting Studio tabs stay whole and never scroll sideways', async ({
    page,
  }) => {
    await page.goto('/songwriting');
    await expect(page.locator('.songwriting-tab')).toHaveCount(2);

    const labels = page.locator('.songwriting-tab .tab-label');
    for (const label of await labels.all()) {
      const box = await label.boundingBox();
      // ~0.95rem text: one line is about 23-25px, a wrapped pair is 45px+.
      expect(box?.height ?? 0).toBeLessThan(32);
      await expect(label).toHaveCSS('white-space', 'nowrap');
    }

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('the Co-Write tab renders its room without overflow', async ({
    page,
  }) => {
    await page.goto('/songwriting/cowrite');

    await expect(page.locator('.cowrite-container')).toBeVisible();
    await expect(
      page.locator('.songwriting-tab.is-active .tab-label')
    ).toHaveText('Co-Write');
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('Business Hub reports counted status and fits the phone', async ({
    page,
  }) => {
    await page.goto('/business-suite');

    const status = page.locator('header .text-brand-primary.italic').first();
    await expect(status).toBeVisible();
    // A fixed "OPERATIONAL" claim is exactly what this chip must not say.
    await expect(status).not.toHaveText('OPERATIONAL');

    // Every pathway type the engine builds is offered, not a subset.
    await expect(page.locator('.biz-module-card')).toHaveCount(11, {
      timeout: 15_000,
    });
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('builds a pathway from Deploy New Module and retires it again', async ({
    page,
  }) => {
    // Two full pathways are completed step by step here: the three-phase Legal
    // plan and the four-phase Merch plan.
    test.setTimeout(150_000);
    await page.goto('/business-suite');

    // Deploy a module from the grid and name the pathway on the record.
    // The Record Label card's description also says "legal entity", so the
    // card is matched on its heading rather than on arbitrary body text.
    const legalCard = page
      .locator('.biz-module-card')
      .filter({ has: page.locator('h4', { hasText: 'Legal' }) });
    await expect(legalCard).toBeVisible();
    await legalCard.locator('button').click();

    const dialog = page.locator('app-interaction-dialog [role="dialog"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('input').fill('Split Sheet System');
    await dialog.getByRole('button', { name: 'Create pathway' }).click();

    await expect(page).toHaveURL(/\/business-pipeline\/.+/);
    await expect(page.locator('.pipeline-detail-title')).toHaveText(
      'Split Sheet System'
    );

    // Every step the module built can be completed from its detail page. A
    // pathway that stopped at its first phase could never reach a finish.
    for (const title of [
      'Split Sheets',
      'Work-for-Hire',
      'Operating Agreement',
      'Contractor Paperwork',
      'Copyright Registrations',
      'Annual Contract Review',
    ]) {
      const step = page.locator('.group', { hasText: title });
      await expect(step).toBeVisible();
      await step.getByRole('button', { name: 'Mark Complete' }).click();
      // The action is consumed: either the step flips to Reopen or its phase
      // closes and the view moves on to the next one.
      await expect(step.getByRole('button', { name: 'Mark Complete' })).toHaveCount(
        0,
        { timeout: 10_000 }
      );
    }
    await expect(page.locator('.pipeline-detail-status')).toContainText(
      'Completed'
    );

    // A finished phase stays reviewable, so a mistaken completion is reversible.
    await page.locator('.stage-pick').first().click();
    await expect(
      page
        .locator('.group', { hasText: 'Split Sheets' })
        .getByRole('button', { name: /Reopen/ })
    ).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

    // The completion is on the record, not only in the live view.
    await page.reload();
    await expect(page.locator('.pipeline-detail-status')).toContainText(
      'Completed'
    );

    await page.getByRole('button', { name: /Return to Hub/ }).click();
    await expect(page).toHaveURL(/\/business-suite$/);
    await expect(page.getByText('Split Sheet System')).toBeVisible();

    // Archive, restore, then remove it once and for all.
    await page.getByRole('button', { name: 'Archive pathway' }).click();
    const archived = page.getByRole('button', { name: /Archived \(1\)/ });
    await expect(archived).toBeVisible();
    await archived.click();
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(
      page.getByRole('button', { name: 'Archive pathway' })
    ).toBeVisible();

    await page.getByRole('button', { name: 'Remove pathway' }).click();
    const confirm = page.locator('app-interaction-dialog [role="dialog"]');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Remove pathway' }).click();

    await expect(page.getByText('Split Sheet System')).toHaveCount(0);
    await expect(page.getByText('Pick a module and build one')).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

    // A multi-stage module: finishing phase one must unlock phase two, not
    // just advance a stored index nobody can see.
    const merchCard = page
      .locator('.biz-module-card')
      .filter({ has: page.locator('h4', { hasText: 'Merch' }) });
    await merchCard.locator('button').click();
    const naming = page.locator('app-interaction-dialog [role="dialog"]');
    await expect(naming).toBeVisible();
    await naming.locator('input').fill('Tour Merch');
    await naming.getByRole('button', { name: 'Create pathway' }).click();
    await expect(page.locator('.pipeline-detail-title')).toHaveText('Tour Merch');

    const moodboard = page.locator('.group', { hasText: 'Moodboard' });
    await moodboard.getByRole('button', { name: 'Mark Complete' }).click();
    await expect(
      moodboard.getByRole('button', { name: /Reopen/ })
    ).toBeVisible({ timeout: 10_000 });

    // The second step closes phase one, so the view moves to phase two: it
    // loses the read-only notice, its step is actionable, the finished phase
    // is ticked, and progress reaches a third.
    await page
      .locator('.group', { hasText: 'Style Selection' })
      .getByRole('button', { name: 'Mark Complete' })
      .click();
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 2: Design Lab',
      { timeout: 10_000 }
    );
    await expect(
      page.getByText('This phase unlocks after the open phase is complete')
    ).toHaveCount(0);
    await expect(
      page
        .locator('.group', { hasText: 'AI Mockups' })
        .getByRole('button', { name: 'Mark Complete' })
    ).toBeVisible();
    await expect(
      page.locator('.stage-pick').first().locator('.fa-check')
    ).toHaveCount(1);
    await expect(page.getByText('1/4 stages complete')).toBeVisible();

    await page
      .locator('.group', { hasText: 'AI Mockups' })
      .getByRole('button', { name: 'Mark Complete' })
      .click();
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 3: Logistics',
      { timeout: 10_000 }
    );

    // A phase closes only when its last step is done, so Logistics stays open
    // after its first step and opens the launch phase after its second.
    await page
      .locator('.group', { hasText: 'Vendor Setup' })
      .getByRole('button', { name: 'Mark Complete' })
      .click();
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 3: Logistics'
    );
    await page
      .locator('.group', { hasText: 'Price the Line' })
      .getByRole('button', { name: 'Mark Complete' })
      .click();
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 4: Drop & Fulfillment',
      { timeout: 10_000 }
    );

    for (const step of ['Store Launch', 'Fulfill the First Drop']) {
      await page
        .locator('.group', { hasText: step })
        .getByRole('button', { name: 'Mark Complete' })
        .click();
    }
    await expect(page.locator('.pipeline-detail-status')).toContainText(
      'Completed',
      { timeout: 10_000 }
    );
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });
});

test.describe('Pathway Detail at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps the pathway, its stage action and its exit inside the phone', async ({
    page,
  }) => {
    await deployModule(page, 'Merch', 'Tour Merch');

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    expect(
      await controlsUnderTouchFloor(page, 'app-business-pipeline-detail')
    ).toEqual([]);

    // The phase timeline is a deliberate rail, but it must start inside the
    // phone rather than be pushed past the left edge by the header.
    const rail = page.locator('.pipeline-detail-grid .overflow-x-auto').first();
    const railBox = await rail.boundingBox();
    expect(railBox).not.toBeNull();
    expect(railBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(railBox!.x + railBox!.width).toBeLessThanOrEqual(320.5);

    const moodboard = page.locator('.group', { hasText: 'Moodboard' });
    await moodboard.getByRole('button', { name: 'Mark Complete' }).click();
    await expect(
      moodboard.getByRole('button', { name: /Reopen/ })
    ).toBeVisible({ timeout: 10_000 });

    await page
      .locator('.group', { hasText: 'Style Selection' })
      .getByRole('button', { name: 'Mark Complete' })
      .click();
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 2: Design Lab',
      { timeout: 10_000 }
    );

    // The stage's own action opens its module overlay, and the overlay's only
    // exit was positioned above the overlay's padding — off-screen at 320.
    await page
      .locator('.group', { hasText: 'AI Mockups' })
      .getByRole('button', { name: 'Run Design' })
      .click();

    const lab = page.locator('app-merch-design-lab');
    await expect(lab).toBeVisible({ timeout: 20_000 });
    const close = page.getByRole('button', { name: /CLOSE/ });
    await expect(close).toBeVisible();
    const closeBox = await close.boundingBox();
    expect(closeBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(closeBox!.y).toBeGreaterThanOrEqual(-0.5);
    expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(320.5);
    await close.click();
    await expect(lab).toHaveCount(0);

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });
});

test.describe('Pathway Detail at 1440px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps the two-column layout and the whole phase rail on desktop', async ({
    page,
  }) => {
    await deployModule(page, 'Merch', 'Tour Merch');

    const header = await page.locator('.pipeline-detail-header').boundingBox();
    const status = await page.locator('.pipeline-detail-status').boundingBox();
    expect(header).not.toBeNull();
    expect(status).not.toBeNull();
    // The status block sits at the far end of the header, not under the title.
    expect(status!.x).toBeGreaterThan(header!.x + header!.width / 2);

    const main = await page
      .locator('.pipeline-detail-grid > div')
      .first()
      .boundingBox();
    const aside = await page
      .locator('.pipeline-detail-grid > div')
      .nth(1)
      .boundingBox();
    expect(main).not.toBeNull();
    expect(aside).not.toBeNull();
    expect(aside!.x).toBeGreaterThanOrEqual(main!.x + main!.width - 1);

    // Every phase of the three-stage module is on the rail at this width.
    for (const phase of ['Brand Concept', 'Design Lab', 'Logistics']) {
      await expect(page.locator('.stage-pick', { hasText: phase })).toBeVisible();
    }

    // Desktop keeps its roomier padding instead of the phone's 1rem inset.
    const padding = await page
      .locator('.pipeline-detail-page')
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft));
    expect(padding).toBeGreaterThanOrEqual(24);

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });
});

test.describe('Legal template overlay at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('drafts, saves and deletes a document inside the phone', async ({
    page,
  }) => {
    await deployModule(page, 'Legal', 'Split Sheet System');

    // The template overlay is opened from the pathway step that needs it.
    await page
      .locator('.group', { hasText: 'Split Sheets' })
      .getByRole('button', { name: 'Run Template' })
      .click();

    const suite = page.locator('app-legal-template');
    await expect(suite).toBeVisible({ timeout: 20_000 });
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    expect(await controlsUnderTouchFloor(page, 'app-legal-template')).toEqual(
      []
    );

    // The template's fields are the draft. They used to be decorative.
    await suite.getByLabel('Song Title').fill('Midnight Run');
    await suite.getByRole('button', { name: 'Draft This Document' }).click();

    const editor = page.locator('app-legal-document-editor');
    await expect(editor).toBeVisible();
    await expect(editor.locator('textarea')).toHaveValue(
      /Song Title: Midnight Run/
    );
    expect(
      await controlsUnderTouchFloor(page, 'app-legal-document-editor')
    ).toEqual([]);

    await editor.getByLabel('Document Identifier').fill('Midnight Run Split');
    await editor.getByRole('button', { name: 'Execute' }).click();
    await expect(editor).toHaveCount(0);

    await expect(suite.getByText('Midnight Run Split')).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

    // Deleting a draft is permanent, so it asks first — and keeping it works.
    const confirm = page.locator('app-interaction-dialog [role="dialog"]');
    await suite.getByRole('button', { name: 'Del' }).click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Keep it' }).click();
    await expect(suite.getByText('Midnight Run Split')).toBeVisible();

    await suite.getByRole('button', { name: 'Del' }).click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete draft' }).click();
    await expect(suite.getByText('Midnight Run Split')).toHaveCount(0);
    await expect(suite.getByText('No documents drafted yet.')).toBeVisible();

    // The overlay's only exit stays on screen.
    const close = page.getByRole('button', { name: /CLOSE/ });
    const closeBox = await close.boundingBox();
    expect(closeBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(closeBox!.y).toBeGreaterThanOrEqual(-0.5);
    expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(320.5);
    await close.click();
    await expect(suite).toHaveCount(0);
  });
});

test.describe('Merch Design overlay at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('records a variant, deletes it, and keeps its exit on screen', async ({
    page,
  }) => {
    const lab = await openMerchLab(page);

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    expect(await controlsUnderTouchFloor(page, 'app-merch-design-lab')).toEqual(
      []
    );
    const labBox = await lab.boundingBox();
    expect(labBox).not.toBeNull();
    expect(labBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(labBox!.x + labBox!.width).toBeLessThanOrEqual(320.5);

    // The product chooser is labelled and exposes which mockup is selected.
    const tee = lab.getByRole('button', { name: 'Preview Oversized Tee' });
    await expect(tee).toHaveAttribute('aria-pressed', 'true');
    await lab.getByRole('button', { name: 'Preview Classic Hoodie' }).click();
    await expect(
      lab.getByRole('button', { name: 'Preview Classic Hoodie' })
    ).toHaveAttribute('aria-pressed', 'true');

    // A variant is a record now, not a window alert.
    await lab.getByRole('button', { name: /Generate Variant/ }).click();
    await expect(lab.getByText('Saved Variants (1)')).toBeVisible();
    await expect(lab.locator('.merch-design-row')).toHaveCount(1);
    await expect(lab.locator('.merch-design-row')).toContainText(
      'Classic Hoodie'
    );
    await expect(lab.locator('.merch-preview-title')).toContainText(
      'Classic Hoodie'
    );

    const confirm = page.locator('app-interaction-dialog [role="dialog"]');
    await lab.getByRole('button', { name: /^Delete Classic Hoodie/ }).click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Keep it' }).click();
    await expect(lab.locator('.merch-design-row')).toHaveCount(1);

    await lab.getByRole('button', { name: /^Delete Classic Hoodie/ }).click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete variant' }).click();
    await expect(lab.getByText('No variants saved yet.')).toBeVisible();

    // Scrolling the tall panel must not carry the overlay's only exit away.
    const close = page.getByRole('button', { name: /CLOSE/ });
    const before = await close.boundingBox();
    await page.mouse.move(160, 400);
    await page.mouse.wheel(0, 1600);
    await expect(lab.getByText('S.M.U.V.E. Advice')).toBeVisible();
    const after = await close.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.x).toBeGreaterThanOrEqual(-0.5);
    expect(after!.y).toBeGreaterThanOrEqual(-0.5);
    expect(after!.x + after!.width).toBeLessThanOrEqual(320.5);
    expect(Math.round(after!.y)).toBe(Math.round(before!.y));
    await close.click();
    await expect(lab).toHaveCount(0);

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });
});

test.describe('Merch Design overlay at 1440px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps the two-column lab and every control inside the viewport', async ({
    page,
  }) => {
    const lab = await openMerchLab(page);

    const preview = await lab
      .locator('.merch-design-grid > div')
      .first()
      .boundingBox();
    const controls = await lab
      .locator('.merch-design-grid > div')
      .nth(1)
      .boundingBox();
    expect(preview).not.toBeNull();
    expect(controls).not.toBeNull();
    // Side by side, not stacked: the desktop layout must not collapse.
    expect(controls!.x).toBeGreaterThanOrEqual(preview!.x + preview!.width - 1);

    for (const name of [
      'Preview Oversized Tee',
      'Preview Classic Hoodie',
      'Preview Tote Bag',
    ]) {
      const button = lab.getByRole('button', { name });
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(1440.5);
    }

    // Desktop keeps its roomier padding instead of the phone's 1rem inset.
    const padding = await lab
      .locator('.merch-lab')
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft));
    expect(padding).toBeGreaterThanOrEqual(24);

    await lab.getByRole('button', { name: /Generate Variant/ }).click();
    await expect(lab.locator('.merch-design-row')).toHaveCount(1);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

    const close = page.getByRole('button', { name: /CLOSE/ });
    const closeBox = await close.boundingBox();
    expect(closeBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(closeBox!.y).toBeGreaterThanOrEqual(-0.5);
    await close.click();
    await expect(lab).toHaveCount(0);
  });
});

test.describe('Pathway step actions at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('offers no design tool it cannot run on Layout Generation', async ({
    page,
  }) => {
    await deployModule(page, 'Website', 'Artist Site');

    // Reach the Website pathway's own design phase.
    for (const step of ['Domain Selection', 'Hosting Setup']) {
      await page
        .locator('.group', { hasText: step })
        .getByRole('button', { name: 'Mark Complete' })
        .click();
      await page.waitForTimeout(200);
    }
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 2: Design Lab',
      { timeout: 10_000 }
    );

    // "Layout Generation" used to carry Merch's Design action and opened the
    // merchandise lab; the step must now offer no tool at all.
    const layout = page.locator('.group', { hasText: 'Layout Generation' });
    await expect(layout).toBeVisible();
    await expect(layout.getByRole('button', { name: /^Run / })).toHaveCount(0);
    await expect(page.locator('app-merch-design-lab')).toHaveCount(0);

    // The step still records real work.
    await layout.getByRole('button', { name: 'Mark Complete' }).click();
    await expect(
      layout.getByRole('button', { name: /Reopen/ })
    ).toBeVisible({ timeout: 10_000 });
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('does not offer a Run External button on Business Structure', async ({
    page,
  }) => {
    await deployModule(page, 'Record Label', 'Night Shift Records');

    for (const step of ['Brand Mission', 'Visual Identity']) {
      await page
        .locator('.group', { hasText: step })
        .getByRole('button', { name: 'Mark Complete' })
        .click();
      await page.waitForTimeout(200);
    }
    await expect(page.locator('.pipeline-stage-heading h2')).toContainText(
      'Phase 2: Legal Foundation',
      { timeout: 10_000 }
    );

    // Entity filing happens at a registry, so the step used to offer a Run
    // External button that only announced the work was being prepared.
    const structure = page.locator('.group', { hasText: 'Business Structure' });
    await expect(structure).toBeVisible();
    await expect(structure.getByRole('button', { name: /^Run / })).toHaveCount(0);

    await structure.getByRole('button', { name: 'Mark Complete' }).click();
    await expect(
      structure.getByRole('button', { name: /Reopen/ })
    ).toBeVisible({ timeout: 10_000 });
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });
});

test.describe('Business Hub surfaces at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps every control on the floor and opens a card by keyboard', async ({
    page,
  }) => {
    await deployModule(page, 'Legal', 'Split Sheet System');
    await page.getByRole('button', { name: /Return to Hub/ }).click();
    await expect(page).toHaveURL(/\/business-suite$/);

    const card = page.locator('.material-depth[role="button"]').first();
    await expect(card).toHaveAttribute('aria-label', /Split Sheet System/);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    expect(await controlsUnderTouchFloor(page, 'app-business-suite')).toEqual(
      []
    );

    // A pathway card was a pointer-only div: no focus, no Enter.
    await card.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.pipeline-detail-title')).toHaveText(
      'Split Sheet System'
    );
  });

  test('a completed lane offers its pathway back instead of a second build', async ({
    page,
  }) => {
    await page.goto('/business-suite');

    // Inspect a lane, then build its pathway from the lane's own action.
    const lanes = page.getByRole('tablist', { name: 'Expansion lanes' });
    const publishing = lanes.getByRole('tab', {
      name: /Books & Publishing/,
    });
    await publishing.click();
    await expect(publishing).toHaveAttribute('aria-selected', 'true');

    const panel = page.getByRole('tabpanel');
    await expect(panel).toContainText('Books & Publishing');
    await expect(
      panel.getByRole('link', { name: /IngramSpark/ })
    ).toHaveAttribute('href', /ingramspark/);
    await expect(
      panel.getByRole('button', { name: 'BUILD PATHWAY' })
    ).toBeVisible();

    await panel.getByRole('button', { name: 'BUILD PATHWAY' }).click();
    const naming = page.locator('app-interaction-dialog [role="dialog"]');
    await expect(naming).toBeVisible();
    await naming.locator('input').fill('Book Launch');
    await naming.getByRole('button', { name: 'Create pathway' }).click();
    await expect(page.locator('.pipeline-detail-title')).toHaveText(
      'Book Launch'
    );

    // Six steps over three phases: each completion opens the next phase.
    for (let index = 0; index < 6; index += 1) {
      const step = page
        .locator('.group')
        .filter({ has: page.getByRole('button', { name: 'Mark Complete' }) })
        .first();
      await expect(step).toBeVisible({ timeout: 10_000 });
      await step.getByRole('button', { name: 'Mark Complete' }).click();
      await page.waitForTimeout(250);
    }
    await expect(page.locator('.pipeline-detail-status')).toContainText(
      'Completed',
      { timeout: 15_000 }
    );

    await page.getByRole('button', { name: /Return to Hub/ }).click();
    await expect(page).toHaveURL(/\/business-suite$/);
    await page.getByRole('tab', { name: /Books & Publishing/ }).click();

    // The lane is finished, not empty: the panel used to offer BUILD PATHWAY
    // beside a lane whose own progress read 100%.
    const finished = page.getByRole('tabpanel');
    await expect(finished).toContainText('Pathway complete');
    await expect(finished).toContainText('Book Launch');
    const view = finished.getByRole('button', { name: 'VIEW PATHWAY' });
    await expect(view).toBeVisible();
    await expect(
      finished.getByRole('button', { name: 'BUILD PATHWAY' })
    ).toHaveCount(0);

    await view.click();
    await expect(page.locator('.pipeline-detail-title')).toHaveText(
      'Book Launch'
    );
  });
});

/**
 * Phone regressions for the main routed workspaces. These are geometric
 * checks: page-level sideways scroll and route controls outside the viewport.
 * Elements inside an intentional horizontal scroller (profile sections, DJ
 * console, ticker strips) are excluded so a deliberate rail does not read as
 * a layout failure.
 */
const FIXED_PHONE_ROUTES = [
  {
    path: '/hub',
    ready: '.cinematic-stage',
    surfaces: ['.cinematic-stage', '.cinematic-controls'],
    // The stage's thumbnail rail is a deliberate horizontal scroller.
    allowInternalOverflow: true,
  },
  {
    path: '/strategy',
    ready: 'nav[aria-label="Strategy views"]',
    surfaces: ['nav[aria-label="Strategy views"]'],
  },
  {
    path: '/timeline',
    ready: '.sh-header',
    surfaces: ['.sh-header', '.sh-header-actions'],
  },
  {
    path: '/analytics',
    ready: 'section.col-span-12',
    surfaces: ['section.col-span-12'],
  },
  {
    path: '/artist-coach',
    ready: '.coach-container',
    surfaces: ['.coach-container', '.layout'],
  },
  {
    path: '/adaptive-profile',
    ready: '.adaptive-dashboard',
    surfaces: ['.adaptive-dashboard', '.container'],
  },
  {
    path: '/case-file',
    ready: 'app-smuve-case-file',
    surfaces: ['app-smuve-case-file'],
  },
  {
    path: '/composer',
    ready: '.core',
    surfaces: ['.core'],
  },
  {
    path: '/image-video-lab',
    ready: '.cinema-shell',
    surfaces: ['.cinema-shell'],
  },
  {
    path: '/songwriting',
    ready: '.songwriting-shell',
    surfaces: ['.songwriting-shell'],
  },
  {
    path: '/projects',
    ready: 'app-projects h2',
    surfaces: ['app-projects'],
  },
  {
    path: '/release-pipeline',
    ready: 'app-release-pipeline h2',
    surfaces: ['app-release-pipeline'],
  },
  {
    path: '/command-center',
    ready: 'h1',
    surfaces: ['h1'],
  },
  {
    path: '/artist-development',
    ready: 'h1',
    surfaces: ['h1'],
  },
  {
    path: '/remix-arena',
    ready: 'h1',
    surfaces: ['h1'],
  },
  {
    path: '/tha-spot',
    ready: '.catalog-grid',
    surfaces: ['.catalog-grid'],
  },
  {
    path: '/store',
    ready: 'h1',
    surfaces: ['h1'],
  },
  {
    path: '/inbox',
    ready: 'h1',
    surfaces: ['h1'],
  },
  {
    path: '/business-suite',
    ready: '.biz-module-card',
    surfaces: ['.biz-module-card'],
  },
  {
    path: '/cloud',
    ready: 'h1',
    surfaces: ['h1'],
  },
  {
    path: '/settings',
    ready: '.settings-content-area',
    surfaces: ['.settings-content-area'],
  },
  {
    path: '/masterclass',
    ready: '.sg-shell',
    surfaces: ['.sg-header', '.sg-tabs'],
    // The section tabs are a deliberate horizontal scroller on phones.
    allowInternalOverflow: true,
  },
] as const;

async function mockAppApi(page: Page) {
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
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
 * A release with every production stage, so the pipeline's chip row — the
 * tightest row in the hub — is actually rendered and can be measured.
 */
async function seedCatalogRelease(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'smuve_catalog',
      JSON.stringify([
        {
          id: 'rel-phone',
          name: 'Bayou City Night Drive',
          type: 'Single',
          status: 'Production',
          description: '',
          tracks: [
            {
              id: 'trk-phone',
              title: 'Bayou City Night Drive',
              status: 'In Progress',
              stages: {
                instrumental: 'Completed',
                lyrics: 'In Progress',
                vocals: 'Pending',
                mixing: 'Pending',
                mastering: 'Pending',
              },
            },
          ],
          credits: { artistName: 'Smuve Jeff', collaborators: [] },
          createdAt: 1764000000000,
          updatedAt: 1764000000000,
        },
      ])
    );
  });
}

/**
 * A panel's own header, addressed by its card id.
 *
 * Matching by accessible name is ambiguous: the pathway contains an area also
 * called "Money & Royalties", so a name match expands a pathway card instead
 * of opening the panel the seeding needs.
 */
function panelHeader(page: Page, panel: string) {
  return page.locator(`#dev-hub-panel-${panel} > button`).first();
}

async function openPanel(page: Page, panel: string) {
  await panelHeader(page, panel).click();
  await expect(panelHeader(page, panel)).toHaveAttribute(
    'aria-expanded',
    'true'
  );
}

/**
 * Creates the records whose Edit/Remove/Disconnect controls only exist once
 * there is something to edit, remove or disconnect.
 *
 * The money record lives inside the artist profile (IndexedDB), not under a
 * localStorage key, so it is seeded through the panel's own fields; everything
 * else is a small record the hub itself can create.
 */
async function seedHubRecords(page: Page) {
  await openPanel(page, 'money');
  await page.getByLabel('Sustainable monthly budget').fill('400');
  await page.getByLabel('Revenue month').fill('2026-01');
  await page.getByLabel('Revenue amount').fill('120');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Remove 2026-01 revenue' })
  ).toBeVisible();
  await page.getByLabel('Payout provider').fill('DistroKid');
  await page.getByLabel('Payout account name').fill('North Star Music');
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(
    page.getByRole('button', { name: 'Remove DistroKid payout account' })
  ).toBeVisible();

  // A registration is what gives the work row a PRO to file against.
  await openPanel(page, 'pro');
  await page.getByRole('button', { name: /Add PRO Registration/ }).click();
  await page.getByPlaceholder('Member ID').fill('MEM-42');
  await page.getByRole('button', { name: 'Save Registration' }).click();
  await expect(
    page.getByRole('button', { name: 'Remove BMI registration' })
  ).toBeVisible();

  await page.getByRole('button', { name: /Register Work/ }).click();
  await page.getByPlaceholder('Work title').fill('Bayou Anthem');
  await page.getByPlaceholder(/ISWC/).fill('T-123456789');
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Remove Bayou Anthem' })
  ).toBeVisible();

  await openPanel(page, 'social');
  const social = page.locator('#dev-hub-panel-social');
  await social.getByRole('button', { name: 'Link', exact: true }).first().click();
  await social.getByPlaceholder('Your handle/username').fill('smuvejeff');
  await social.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(
    social.getByRole('button', { name: 'Edit Instagram' })
  ).toBeVisible();
  await expect(
    social.getByRole('button', { name: 'Disconnect Instagram' })
  ).toBeVisible();

  // Open the seeded release so the five stage chips exist to be measured.
  await openPanel(page, 'catalog');
  await page
    .locator('#dev-hub-panel-catalog button')
    .filter({ hasText: 'Bayou City Night Drive' })
    .first()
    .click();
  await expect(page.locator('#dev-hub-panel-release')).toContainText(
    'Tracks (1)'
  );
}

type OffscreenItem = {
  tag: string;
  text: string;
  left: number;
  right: number;
};

async function offscreenRouteContent(page: Page): Promise<OffscreenItem[]> {
  return page.evaluate(() => {
    const root = document.querySelector('.route-anim-host');
    if (!root) return [{ tag: 'ROUTE', text: 'missing route host', left: 0, right: 0 }];
    const viewport = window.innerWidth;

    const isVisible = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0'
      );
    };

    const insideHorizontalScroller = (element: Element) => {
      for (
        let parent = element.parentElement;
        parent && parent !== root;
        parent = parent.parentElement
      ) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow === 'auto' || overflow === 'scroll') return true;
      }
      return false;
    };

    return Array.from(
      root.querySelectorAll(
        'button, a, input, select, textarea, h1, h2, h3, h4, h5'
      )
    )
      .filter(isVisible)
      .filter((element) => !insideHorizontalScroller(element))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName,
          text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
          left: rect.left,
          right: rect.right,
        };
      })
      .filter((item) => item.left < -0.5 || item.right > viewport + 0.5);
  });
}

for (const width of [320, 360, 390] as const) {
  test.describe(`main phone layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 720 } });

    test.beforeEach(async ({ page }) => {
      await seedAuthenticatedSession(page);
      await mockAppApi(page);
    });

    test('fixed routes keep controls and layout surfaces inside the viewport', async ({
      page,
    }) => {
      test.setTimeout(150_000);

      for (const route of FIXED_PHONE_ROUTES) {
        await test.step(route.path, async () => {
          await page.goto(route.path);
          const ready = page.locator(route.ready).first();
          await expect(ready).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(450);

          const offenders = await offscreenRouteContent(page);
          expect(offenders, `${route.path} has offscreen content`).toEqual([]);
          expect(
            await horizontalOverflow(page),
            `${route.path} page has sideways overflow`
          ).toBeLessThanOrEqual(1);

          const allowInternalOverflow =
            'allowInternalOverflow' in route && route.allowInternalOverflow;

          for (const surface of route.surfaces) {
            const locator = page.locator(surface).first();
            const box = await locator.boundingBox();
            expect(box, `${route.path} ${surface} is not rendered`).not.toBeNull();
            expect(box!.x, `${route.path} ${surface} starts offscreen`).toBeGreaterThanOrEqual(
              -0.5
            );
            expect(
              box!.x + box!.width,
              `${route.path} ${surface} ends offscreen`
            ).toBeLessThanOrEqual(width + 0.5);
            if (!allowInternalOverflow) {
              expect(
                await locator.evaluate(
                  (element) => element.scrollWidth - element.clientWidth
                ),
                `${route.path} ${surface} has internal horizontal overflow`
              ).toBeLessThanOrEqual(1);
            }
          }
        });
      }
    });
  });
}

test.describe('Artist Development at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps the scan action and every phase label inside the phone', async ({
    page,
  }) => {
    await page.goto('/artist-development');
    await expect(page.locator('h1')).toContainText(
      'Artist Development Hub',
      { timeout: 30_000 }
    );

    // The header's flex row used to leave the scan button 15px past the edge.
    const scan = page.getByRole('button', { name: /Scan Fingerprint/ });
    const box = await scan.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(320.5);

    // Four score columns left ~16px for labels like "Total Streams".
    const scoreCards = page.locator('.grid.grid-cols-2 > div.text-center');
    expect(await scoreCards.count()).toBeGreaterThanOrEqual(4);

    // Seven lifecycle phases used to truncate inside two 65px columns.
    const clipped = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.route-anim-host .truncate'))
        .filter((element) => element.scrollWidth - element.clientWidth > 2)
        .map((element) => (element.textContent || '').trim())
    );
    expect(clipped).toEqual([]);
  });

  test('fits every hub panel and keeps each control on the touch floor', async ({
    page,
  }) => {
    await seedCatalogRelease(page);

    await page.goto('/artist-development');
    await expect(page.locator('h1')).toContainText(
      'Artist Development Hub',
      { timeout: 30_000 }
    );

    // Record the money, PRO/work and social rows the buttons act on.
    await seedHubRecords(page);

    const pageOverflow = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      );

    // Every control the hub renders must be a fingertip target. The scoped
    // CSS floor is 44px at phone widths; this is the assertion that it holds
    // for real, rather than class-by-class.
    const undersizedControls = () =>
      page.evaluate(() => {
        const root = document.querySelector('.route-anim-host');
        if (!root) return [{ text: 'missing route host', width: 0, height: 0 }];

        return Array.from(
          root.querySelectorAll('button, a[href], select, input')
        )
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden'
            );
          })
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              text: (
                element.textContent ||
                element.getAttribute('aria-label') ||
                element.getAttribute('placeholder') ||
                ''
              )
                .trim()
                .replace(/\s+/g, ' ')
                .slice(0, 48),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            };
          })
          .filter(
            (control) => control.width < 44 || control.height < 44
          );
      });

    const expectFits = async (label: string) => {
      expect(
        await pageOverflow(),
        `${label} pushes the page wider than the phone`
      ).toBeLessThanOrEqual(1);
      expect(
        await undersizedControls(),
        `${label} has a control under the 44px touch floor`
      ).toEqual([]);
    };

    await openPanel(page, 'pathway');
    await expectFits('The pathway');

    // This CTA used to sit outside the padded shell and ran past the edge.
    const cta = await page
      .getByRole('button', { name: /Open Profile Editor/ })
      .boundingBox();
    expect(cta).not.toBeNull();
    expect(cta!.x).toBeGreaterThanOrEqual(-0.5);
    expect(cta!.x + cta!.width).toBeLessThanOrEqual(320.5);

    for (const [panel, label] of [
      ['fingerprint', 'Digital Fingerprint'],
      ['pro', 'PRO Registry'],
      ['dsp', 'DSP Analytics'],
      ['money', 'Money & Royalties'],
      ['social', 'Social Link Hub'],
      ['catalog', 'Catalog Management'],
    ] as const) {
      await openPanel(page, panel);
      await page.waitForTimeout(150);
      await expectFits(label);
    }

    // Open the seeded release so the five stage chips exist to be measured.
    await page
      .locator('#dev-hub-panel-catalog button')
      .filter({ hasText: 'Bayou City Night Drive' })
      .first()
      .click();
    await expect(page.locator('#dev-hub-panel-release')).toContainText(
      'Tracks (1)'
    );
    await expectFits('The release pipeline');
  });

  test('keeps the seeded Edit, Remove and Disconnect controls at the floor', async ({
    page,
  }) => {
    await seedCatalogRelease(page);
    await page.goto('/artist-development');
    await expect(page.locator('h1')).toContainText(
      'Artist Development Hub',
      { timeout: 30_000 }
    );
    await seedHubRecords(page);

    // Pin the exact controls the seeded records expose, so a regression that
    // hides or shrinks one fails by name rather than as a generic count. Each
    // control is measured with the panel that owns it open.
    const named: [string, string][] = [
      ['money', 'Remove 2026-01 revenue'],
      ['money', 'Remove DistroKid payout account'],
      ['pro', 'Remove BMI registration'],
      ['pro', 'Remove Bayou Anthem'],
      ['social', 'Edit Instagram'],
      ['social', 'Disconnect Instagram'],
    ];

    let open = 'release';
    for (const [panel, name] of named) {
      if (panel !== open) {
        await openPanel(page, panel);
        open = panel;
      }
      const control = page.getByRole('button', { name, exact: true });
      await expect(control).toHaveCount(1);
      const box = await control.boundingBox();
      expect(box, `${name} is not rendered`).not.toBeNull();
      expect(
        Math.round(box!.width),
        `${name} is under the 44px width floor`
      ).toBeGreaterThanOrEqual(44);
      expect(
        Math.round(box!.height),
        `${name} is under the 44px height floor`
      ).toBeGreaterThanOrEqual(44);
    }

    // And the record row itself stays inside the phone.
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      )
    ).toBeLessThanOrEqual(1);
  });
});

test.describe('Artist Development at 1440px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps the desktop layout inside the viewport and shows the records', async ({
    page,
  }) => {
    await seedCatalogRelease(page);
    await page.goto('/artist-development');
    await expect(page.locator('h1')).toContainText(
      'Artist Development Hub',
      { timeout: 30_000 }
    );

    await seedHubRecords(page);

    // The header's quick-jump chips only exist above the lg breakpoint; the
    // Pipeline chip must open the release card rather than land nowhere.
    await page
      .locator('div.hidden.lg\\:flex > button')
      .filter({ hasText: 'Pipeline' })
      .click();
    const releaseCard = page.locator('#dev-hub-panel-release');
    await expect(releaseCard).toBeVisible();
    await expect(releaseCard.getByRole('button').first()).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    await expect(releaseCard).toContainText('Tracks (1)');

    for (const [panel, label] of [
      ['fingerprint', 'Digital Fingerprint'],
      ['pro', 'PRO Registry'],
      ['dsp', 'DSP Analytics'],
      ['money', 'Money & Royalties'],
      ['social', 'Social Link Hub'],
      ['catalog', 'Catalog Management'],
      ['release', 'Release Pipeline'],
    ] as const) {
      await openPanel(page, panel);
      await page.waitForTimeout(120);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth
        ),
        `${label} pushes the desktop page wider than the viewport`
      ).toBeLessThanOrEqual(1);
    }

    // The seeded rows survive the panel tour and still offer their controls.
    await openPanel(page, 'money');
    await expect(
      page.getByRole('button', { name: 'Remove 2026-01 revenue' })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Remove DistroKid payout account' })
    ).toBeVisible();

    await openPanel(page, 'pro');
    await expect(
      page.getByRole('button', { name: 'Remove Bayou Anthem' })
    ).toBeVisible();

    await openPanel(page, 'social');
    await expect(
      page.getByRole('button', { name: 'Edit Instagram', exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Disconnect Instagram', exact: true })
    ).toBeVisible();
  });
});

test.describe('AI Strategy touch floors at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  for (const path of ['/command-center', '/neural-foundry'] as const) {
    test(`${path} keeps every control at the 44px floor`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(600);

      // Quick commands, recommendation actions, audit links and foundry chips
      // used to sit at 12-40px and were easy to miss with a thumb.
      const undersized = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '.route-anim-host button, .route-anim-host [role="button"]'
          )
        )
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden'
            );
          })
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            };
          })
          .filter((control) => control.width < 44 || control.height < 44)
      );
      expect(undersized).toEqual([]);
    });
  }

  test('/command-center leaves the terminal input a usable text box', async ({
    page,
  }) => {
    await page.goto('/command-center');
    await expect(page.locator('h1')).toContainText('CENTRAL_COMMAND', {
      timeout: 30_000,
    });

    const input = page.getByRole('textbox', {
      name: 'Execute a strategic command',
    });

    // `pr-48` reserved 192px for the keyboard hint at every width, leaving
    // roughly one character of text space on a 320px phone.
    const textWidth = await input.evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight)
      );
    });
    expect(textWidth).toBeGreaterThan(150);

    // And a command still runs from the phone keyboard.
    await input.fill('status');
    await input.press('Enter');
    await expect(page.getByRole('log')).toContainText('LINK:', {
      timeout: 10_000,
    });
  });
});

test.describe('Career surfaces at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  const undersizedPageControls = (page: Page, host: string) =>
    page.evaluate((selector) => {
      const root = document.querySelector(selector);
      if (!root) return [{ text: 'MISSING HOST', width: 0, height: 0 }];
      return Array.from(
        root.querySelectorAll('button, a, input, select, textarea, [role="button"]')
      )
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden'
          );
        })
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            text: (element.textContent || '')
              .trim()
              .replace(/\s+/g, ' ')
              .slice(0, 40),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        })
        .filter((control) => control.width < 44 || control.height < 44);
    }, host);

  test('Artist Coach keeps its CTAs at the 44px touch floor', async ({
    page,
  }) => {
    await page.goto('/artist-coach');
    await expect(page.locator('.coach-container')).toBeVisible({
      timeout: 30_000,
    });
    await page.waitForTimeout(500);

    // "Finish the artist interview" and "View Adaptive Profile" were 38px.
    expect(await undersizedPageControls(page, 'app-artist-ai-coach')).toEqual(
      []
    );
  });

  test('Case File keeps its search, loop actions and voice controls usable', async ({
    page,
  }) => {
    // A seeded record exercises room groups, open loops and resolved entries.
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem(
        // The seeded session's user id scopes the case file per account.
        'smuve.casefile.v1:user_e2e_exec',
        JSON.stringify([
          {
            id: 'e1',
            kind: 'verdict',
            text: 'That low end is a corpse. The 808 is fighting the kick.',
            surface: 'mixing',
            surfaceLabel: 'Mixer',
            at: now - 3_600_000,
          },
          {
            id: 'e2',
            kind: 'open-loop',
            text: 'Cut 180Hz on the kick and reprint the mix before Friday.',
            surface: 'mixing',
            surfaceLabel: 'Mixer',
            at: now - 3_500_000,
          },
          {
            id: 'e3',
            kind: 'goal',
            text: 'My goal is to book three hometown shows.',
            surface: 'hub',
            surfaceLabel: 'Label Hub',
            at: now - 86_400_000,
          },
        ])
      );
    });

    await page.goto('/case-file');
    await expect(page.locator('app-smuve-case-file')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('Cut 180Hz on the kick')).toBeVisible({
      timeout: 30_000,
    });

    // The search field was 34px and its clear affordance 20px.
    const search = page.getByLabel('Search the case file');
    await search.fill('kick');
    await expect(page.getByLabel('Clear the search')).toBeVisible();
    expect(await undersizedPageControls(page, 'app-smuve-case-file')).toEqual(
      []
    );

    await page.getByLabel('Clear the search').click();
    await page.getByRole('button', { name: /Hear the file/i }).click();
    await expect(
      page.getByLabel('Dismiss the spoken case-file line')
    ).toBeVisible();
    expect(await undersizedPageControls(page, 'app-smuve-case-file')).toEqual(
      []
    );

    // Filtering, closing a loop and the no-match state all keep the record honest.
    await page.getByRole('button', { name: /Open loops 1/i }).click();
    await expect(page.getByText('Cut 180Hz on the kick')).toBeVisible();
    await expect(
      page.locator('app-smuve-case-file article')
    ).toHaveCount(1);

    await page.getByLabel(/^Mark done:/).click();
    await expect(
      page.getByRole('button', { name: /Open loops 0/i })
    ).toBeVisible();
    await page.getByRole('button', { name: /Everything 3/i }).click();
    await expect(page.getByLabel(/^Reopen:/)).toBeVisible();

    await page.getByLabel('Search the case file').fill('no such entry');
    await expect(page.getByText('Nothing matches that filter.')).toBeVisible();
    await page.getByRole('button', { name: 'Show everything' }).click();
    await expect(
      page.locator('app-smuve-case-file article')
    ).toHaveCount(3);
  });
});

test.describe('Creative Labs at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  const undersizedIn = (page: Page, selectors: string[]) =>
    page.evaluate((list) => {
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden'
        );
      };
      const offenders: { selector: string; text: string; width: number; height: number }[] = [];
      for (const selector of list) {
        const elements = Array.from(document.querySelectorAll(selector)).filter(visible);
        if (!elements.length) {
          offenders.push({ selector, text: 'NOT RENDERED', width: 0, height: 0 });
          continue;
        }
        for (const element of elements) {
          const rect = element.getBoundingClientRect();
          if (rect.width < 44 || rect.height < 44) {
            offenders.push({
              selector,
              text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            });
          }
        }
      }
      return offenders;
    }, selectors);

  test('Writer\u2019s Pad keeps its tabs, pages and fields at the floor', async ({
    page,
  }) => {
    await page.goto('/songwriting/pad');
    await expect(page.locator('.writer-pad')).toBeVisible({ timeout: 30_000 });

    // Tabs were 42px; save/page buttons 32-37px; title and genre 35/30px.
    expect(
      await undersizedIn(page, [
        '.songwriting-tab',
        '.add-page',
        '.page-tab',
        '.writer-save button',
        '.page-title-row input',
        '.side-card select',
      ])
    ).toEqual([]);
  });

  test('Co-Write chips and fields meet the floor', async ({ page }) => {
    await page.goto('/songwriting/cowrite');
    await expect(page.locator('.artist-chip').first()).toBeVisible({
      timeout: 30_000,
    });

    // Artist-influence chips were 22px tall; the genre field 42px.
    expect(
      await undersizedIn(page, [
        '.songwriting-tab',
        '.artist-chip',
        '.cowrite-container select',
        '.cowrite-container input[type="text"]',
      ])
    ).toEqual([]);
  });

  test('Image & Video Lab wraps its headline instead of clipping it', async ({
    page,
  }) => {
    await page.goto('/image-video-lab');
    const title = page.locator('.upgrade-title');
    await expect(title).toBeVisible({ timeout: 30_000 });

    // At 320px the one-line headline cut off at "live social broadcasts".
    const clipped = await title.evaluate(
      (element) => element.scrollWidth - element.clientWidth
    );
    expect(clipped).toBeLessThanOrEqual(2);
  });

  test('Remix Arena keeps challenge, chat, and tags at the floor', async ({
    page,
  }) => {
    await page.goto('/remix-arena');
    await expect(page.locator('.sl-tag').first()).toBeVisible({
      timeout: 30_000,
    });

    // ACCEPT was 23px, the chat send 16x24, and short tags 37px wide.
    const selectors = ['.chat-send', '.sl-tag'];
    if ((await page.locator('.challenge-accept').count()) > 0) {
      selectors.push('.challenge-accept');
    }
    expect(await undersizedIn(page, selectors)).toEqual([]);
  });
});

test.describe('Release lane at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  const undersizedInHost = (page: Page, host: string, selectors: string[]) =>
    page.evaluate(
      ({ hostSelector, list }) => {
        const root = document.querySelector(hostSelector);
        if (!root) return [{ text: 'MISSING HOST', width: 0, height: 0 }];
        const visible = (element: Element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden'
          );
        };
        const offenders: { text: string; width: number; height: number }[] = [];
        for (const selector of list) {
          for (const element of Array.from(root.querySelectorAll(selector)).filter(visible)) {
            const rect = element.getBoundingClientRect();
            if (rect.width < 44 || rect.height < 44) {
              offenders.push({
                text: (element.textContent || '')
                  .trim()
                  .replace(/\s+/g, ' ')
                  .slice(0, 40),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              });
            }
          }
        }
        return offenders;
      },
      { hostSelector: host, list: selectors }
    );

  test('Projects keeps its create control and release actions tappable', async ({
    page,
  }) => {
    await page.goto('/projects');
    await expect(page.locator('.route-anim-host h2').first()).toBeVisible({
      timeout: 30_000,
    });
    await page.waitForTimeout(400);

    // The create control was a fixed 32x32 circle.
    expect(
      await undersizedInHost(page, 'app-projects', ['.projects-add-btn'])
    ).toEqual([]);

    // Seed a release cycle so the detail pane's actions actually render.
    await page.locator('.projects-add-btn').click();
    await page.getByPlaceholder('Aurora EP Release').fill('Phone Floor EP');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(
      page.locator('app-projects h2', { hasText: 'Phone Floor EP' })
    ).toBeVisible({ timeout: 15_000 });

    expect(
      await undersizedInHost(page, 'app-projects', ['.projects-action'])
    ).toEqual([]);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('Release Pipeline keeps its setup fields and charter controls at the floor', async ({
    page,
  }) => {
    await page.goto('/release-pipeline');
    await expect(
      page.getByRole('button', { name: /Deploy Strategy/i })
    ).toBeVisible({ timeout: 30_000 });

    // The empty-state setup fields are only on screen before a release exists.
    expect(
      await undersizedInHost(page, 'app-release-pipeline', [
        '.release-field',
        '.release-deploy',
      ])
    ).toEqual([]);

    // Seed a release, a master track and a charter so the action surfaces in
    // this test are the real ones rather than the empty state's copy.
    await page.getByPlaceholder('Release Title').fill('Phone Floor EP');
    await page
      .locator('app-release-pipeline select')
      .first()
      .selectOption('EP');
    await page.getByRole('button', { name: /Deploy Strategy/i }).click();
    await expect(page.locator('.charter-card')).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('button', { name: /\+ Add Track/i }).click();
    await expect(page.locator('.stage-chip').first()).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('button', { name: /Generate Charter/i }).click();
    await expect(page.locator('.charter-mini-btn').first()).toBeVisible({
      timeout: 15_000,
    });

    expect(
      await undersizedInHost(page, 'app-release-pipeline', [
        '.charter-actions select',
        '.charter-btn',
        '.charter-mini-btn',
        '.charter-commit-btn',
        '.stage-chip',
        '.stage-open',
      ])
    ).toEqual([]);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('Career Hub keeps its pitch, venue and split fields at the floor', async ({
    page,
  }) => {
    await page.goto('/career');
    await expect(page.locator('app-career-hub')).toBeVisible({
      timeout: 30_000,
    });
    await page.waitForTimeout(400);

    // Fields are sized by `py-2` utilities (~34px) and the form buttons by
    // `py-2.5`/`py-3` (~36-40px).
    expect(
      await undersizedInHost(page, 'app-career-hub', [
        '.btn-elegant',
        'input:not([type="checkbox"]):not([type="radio"])',
        'select',
      ])
    ).toEqual([]);
  });
});

test.describe('Remix Arena sample browser at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('keeps every filter chip at the 44px touch floor', async ({ page }) => {
    await page.goto('/remix-arena');
    await expect(page.locator('.sl-cat').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(400);

    // Category, pack, pack-tool and #tag chips were 26-40px tall.
    const undersized = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.sl-cat, .sl-pack, .sl-fav-filter, .sl-tag'
        )
      )
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })
        .map((element) => ({
          text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30),
          height: Math.round(element.getBoundingClientRect().height),
        }))
        .filter((chip) => chip.height < 44)
    );
    expect(undersized).toEqual([]);
  });
});

for (const viewport of [
  { width: 320, height: 720 },
  { width: 1440, height: 900 },
] as const) {
  test.describe(`Studio sample library at ${viewport.width}px`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      await seedAuthenticatedSession(page);
      await mockAppApi(page);
    });

    test('keeps chips and card content intact', async ({ page }) => {
      await page.goto('/studio?view=sample-library');
      await expect(page.locator('.sl-card').first()).toBeVisible({
        timeout: 40_000,
      });
      await page.waitForTimeout(500);

      const result = await page.evaluate(() => {
        const card = document.querySelector('.sl-card') as HTMLElement | null;
        const meta = card?.querySelector('.sl-card-meta') as HTMLElement | null;
        const grid = document.querySelector('.sl-grid') as HTMLElement | null;
        const chips = Array.from(
          document.querySelectorAll('.sl-cat, .sl-pack, .sl-fav-filter, .sl-tag')
        );
        const names = Array.from(document.querySelectorAll('.sl-card-name'));
        return {
          cardBottom: card?.getBoundingClientRect().bottom ?? 0,
          cardHeight: card?.getBoundingClientRect().height ?? 0,
          metaBottom: meta?.getBoundingClientRect().bottom ?? 0,
          gridHeight: grid?.getBoundingClientRect().height ?? 0,
          tagsHeight:
            document
              .querySelector('.sl-card-tags')
              ?.getBoundingClientRect().height ?? 0,
          undersizedChips: chips.filter(
            (chip) => chip.getBoundingClientRect().height < 44
          ).length,
          clippedNames: names.filter(
            (name) => name.scrollWidth - name.clientWidth > 2
          ).length,
          pageOverflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        };
      });

      expect(result.pageOverflow).toBeLessThanOrEqual(1);
      // The 320px pane used to collapse this track to 4px.
      expect(result.gridHeight).toBeGreaterThan(60);
      expect(result.undersizedChips).toBe(0);
      expect(result.clippedNames).toBe(0);
      // Chips are a single 44px row; wrapping them made phone cards 160-200px.
      expect(result.tagsHeight).toBeLessThanOrEqual(45);
      expect(result.cardHeight).toBeLessThanOrEqual(
        viewport.width <= 700 ? 130 : 200
      );
      // The three 44px actions must stay inside the card that hosts them.
      expect(result.metaBottom).toBeLessThanOrEqual(result.cardBottom + 0.5);
    });
  });
}

test.describe('Masterclass phone layout at 390px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('all three tabs keep the strip and lesson body inside the phone', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/masterclass');
    await expect(page.locator('.sg-shell')).toBeVisible({ timeout: 30_000 });

    const tabs = page.locator('.sg-tab');
    await expect(tabs).toHaveCount(3);

    for (let index = 0; index < 3; index += 1) {
      await tabs.nth(index).click();
      await page.waitForTimeout(250);

      expect(
        await horizontalOverflow(page),
        `Masterclass tab ${index} has sideways overflow`
      ).toBeLessThanOrEqual(1);
      expect(
        await offscreenRouteContent(page),
        `Masterclass tab ${index} has offscreen content`
      ).toEqual([]);

      const strip = await page.locator('.sg-tabs').boundingBox();
      const tab = await tabs.nth(index).boundingBox();
      expect(strip, `Masterclass tab ${index} strip is not rendered`).not.toBeNull();
      expect(tab, `Masterclass tab ${index} is not rendered`).not.toBeNull();
      expect(
        strip!.height,
        `Masterclass tab ${index} is vertically clipped`
      ).toBeGreaterThanOrEqual(tab!.height);

      await expect(page.locator('.sg-scroll')).toBeVisible();
    }
  });
});

test.describe('Settings tabs at 320px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedSession(page);
    await mockAppApi(page);
  });

  test('every tab keeps its controls inside the content area', async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto('/settings');

    const content = page.locator('.settings-content-area');
    await expect(content).toBeVisible({ timeout: 30_000 });

    const tabs = page.locator('.settings-tab');
    const count = await tabs.count();
    expect(count).toBeGreaterThan(0);

    for (let index = 0; index < count; index += 1) {
      await tabs.nth(index).click();
      await page.waitForTimeout(120);

      const result = await content.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const offscreen = Array.from(
          element.querySelectorAll(
            'button, input, select, textarea, h1, h2, h3, h4, h5, p, .setting-item'
          )
        )
          .filter((child) => {
            const childRect = child.getBoundingClientRect();
            const style = getComputedStyle(child);
            return (
              childRect.width > 0 &&
              childRect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden' &&
              (childRect.left < rect.left - 0.5 ||
                childRect.right > rect.right + 0.5)
            );
          })
          .map((child) => ({
            tag: child.tagName,
            text: (child.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50),
          }));

        return {
          overflow: element.scrollWidth - element.clientWidth,
          offscreen,
        };
      });

      expect(result.overflow, `Settings tab ${index} width`).toBeLessThanOrEqual(1);
      expect(result.offscreen, `Settings tab ${index} offscreen controls`).toEqual([]);
    }
  });
});
