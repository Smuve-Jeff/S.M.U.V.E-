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
