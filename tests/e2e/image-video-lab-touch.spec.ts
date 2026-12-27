import {
  test,
  expect,
  devices,
  type CDPSession,
  type Page,
} from '@playwright/test';
import {
  expectAcademyDialogFits,
  expectCameraOfflineAndRecovery,
  expectCameraRetryLiveInView,
  expectFlipFocusKeepsMonitorInView,
  expectIdleProgramInView,
  expectLiveCameraRotationInView,
  expectLiveViewfinderFits,
  expectProgramMonitorAfterLiveInView,
  expectPopulatedProjectsFit,
  expectResumeOverlayFits,
  mockAppApi,
  seedAuthenticatedSession,
} from './helpers';

/**
 * Real touch coverage for the Image & Video Lab on tablets and a phone.
 *
 * These checks exercise what jsdom cannot: coarse-pointer layout, the 44px
 * touch floor, populated project cards staying inside the sidebar, the object
 * list no longer trapping rows in an 8rem scroller, and the ruler scrub driven
 * through Chrome DevTools touch events. The marker tap after a scrub is the
 * regression guard for Android omitting the synthetic release click: a marker
 * press must clear the stale click suppression so the jump still lands.
 */

type Point = { x: number; y: number };
type MultiTouchPoint = Point & { id: number };

async function sendTouches(
  client: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: MultiTouchPoint[]
) {
  await client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point) => ({
      x: Math.round(point.x),
      y: Math.round(point.y),
      id: point.id,
    })),
  });
}

async function sendTouch(
  client: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  point?: Point
) {
  await client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: point ? [{ x: Math.round(point.x), y: Math.round(point.y) }] : [],
  });
}

const readPlayhead = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const host = document.querySelector('app-image-video-lab') as any;
    const component = (window as any).ng?.getComponent?.(host);
    return component?.videoEngine?.currentTime?.() ?? -1;
  });

const expectNoPageOverflow = async (page: Page) => {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const shell = document.querySelector('.cinema-shell') as HTMLElement | null;
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: doc.scrollWidth,
      shellScrollWidth: shell?.scrollWidth ?? 0,
      shellClientWidth: shell?.clientWidth ?? 0,
    };
  });
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(metrics.shellScrollWidth).toBeLessThanOrEqual(metrics.shellClientWidth + 1);
};

/**
 * Audit the two-column Title Cards and Voice Overlay action rows at normal
 * text size. On a phone the labels wrap, so the button must grow to fit the
 * text instead of clipping it against a fixed 44px height.
 */
const expectFxActionGridsFit = async (page: Page) => {
  await expect(page.locator('#title-editor-title')).toBeVisible();
  await expect(page.locator('#narration-title')).toBeVisible();
  const layout = await page.evaluate(() => {
    const rectOf = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    const groups = [...document.querySelectorAll('.fx-action-grid')].map(
      (grid) => {
        const box = rectOf(grid);
        return {
          box,
          scrollWidth: (grid as HTMLElement).scrollWidth,
          clientWidth: (grid as HTMLElement).clientWidth,
          columns: getComputedStyle(grid)
            .gridTemplateColumns.trim()
            .split(/\s+/)
            .filter(Boolean).length,
          buttons: [...grid.querySelectorAll('button')].map((button) => {
            const buttonBox = rectOf(button);
            const range = document.createRange();
            range.selectNodeContents(button);
            const text = range.getBoundingClientRect();
            return {
              label: (button.textContent ?? '')
                .trim()
                .replace(/\s+/g, ' '),
              box: buttonBox,
              scrollWidth: button.scrollWidth,
              clientWidth: button.clientWidth,
              scrollHeight: button.scrollHeight,
              clientHeight: button.clientHeight,
              text: {
                left: text.left,
                right: text.right,
                top: text.top,
                bottom: text.bottom,
              },
            };
          }),
        };
      }
    );
    return {
      viewportWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      groups,
    };
  });

  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.groups).toHaveLength(2);
  expect(
    layout.groups.map((group) => group.buttons.map((button) => button.label))
  ).toEqual([
    ['CUT TITLE IN', 'UPDATE SELECTED'],
    ['CUT NARRATION IN', 'SPEAK SELECTED'],
  ]);
  for (const group of layout.groups) {
    const title = group.buttons[0].label;
    expect(group.columns, `${title} columns`).toBe(2);
    expect(group.scrollWidth, `${title} grid overflow`).toBeLessThanOrEqual(
      group.clientWidth + 1
    );
    for (const button of group.buttons) {
      const label = `${title}: ${button.label}`;
      expect(button.box.left, `${label} left`).toBeGreaterThanOrEqual(
        group.box.left - 1
      );
      expect(button.box.right, `${label} right`).toBeLessThanOrEqual(
        group.box.right + 1
      );
      expect(button.box.height, `${label} height`).toBeGreaterThanOrEqual(
        43.5
      );
      expect(
        button.scrollWidth,
        `${label} horizontal overflow`
      ).toBeLessThanOrEqual(button.clientWidth + 1);
      expect(
        button.scrollHeight,
        `${label} vertical overflow`
      ).toBeLessThanOrEqual(button.clientHeight + 1);
      expect(button.text.left, `${label} text left`).toBeGreaterThanOrEqual(
        button.box.left - 1
      );
      expect(button.text.right, `${label} text right`).toBeLessThanOrEqual(
        button.box.right + 1
      );
      expect(button.text.top, `${label} text top`).toBeGreaterThanOrEqual(
        button.box.top - 1
      );
      expect(
        button.text.bottom,
        `${label} text bottom`
      ).toBeLessThanOrEqual(button.box.bottom + 1);
    }
    const [first, second] = group.buttons;
    expect(
      Math.min(first.box.right, second.box.right) -
        Math.max(first.box.left, second.box.left) >
        1 &&
        Math.min(first.box.bottom, second.box.bottom) -
          Math.max(first.box.top, second.box.top) >
          1,
      `${title} buttons overlap`
    ).toBe(false);
  }
};

// `defaultBrowserType` belongs at file/config scope, not inside a describe.
const pixel7: Partial<typeof devices['Pixel 7']> = { ...devices['Pixel 7'] };
delete pixel7.defaultBrowserType;

const touchProfiles = [
  {
    name: 'touch tablet 1024×768',
    options: { viewport: { width: 1024, height: 768 }, hasTouch: true },
  },
  {
    name: 'touch tablet 1280×800',
    options: { viewport: { width: 1280, height: 800 }, hasTouch: true },
  },
  {
    name: 'Pixel 7 Android phone',
    options: pixel7,
  },
];

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
  await page.route('**/api/ai/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  );
});

for (const profile of touchProfiles) {
  test.describe(profile.name, () => {
    test.use(profile.options);

    test('keeps the Lab, project cards, CGI list, ruler scrub and marker tap usable by touch', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      // On the phone the setup and FX groups start folded. Open the two that
      // hold the blueprint and the CGI stage before measuring their layout.
      for (const name of [
        'Show the production setup',
        'Expand the FX matrix',
      ]) {
        const toggle = page.getByRole('button', { name, exact: true });
        if ((await toggle.count()) > 0) {
          await toggle.first().tap();
          await expect(toggle).toHaveCount(0);
        }
      }

      await expectNoPageOverflow(page);

      // ── CGI: three object rows stay on the page, not in an inner scroller.
      const addLayer = page.getByRole('button', { name: 'ADD CGI LAYER' });
      await addLayer.tap();
      const addObject = page.getByRole('button', { name: 'ADD OBJECT' });
      await addObject.tap();
      await expect(page.locator('app-cgi-scene-panel .cgi-object')).toHaveCount(2);
      await addObject.tap();
      await expect(page.locator('app-cgi-scene-panel .cgi-object')).toHaveCount(3);

      const objectList = await page.evaluate(() => {
        const list = document.querySelector(
          'app-cgi-scene-panel .cgi-objects'
        ) as HTMLElement | null;
        if (!list) return null;
        const style = getComputedStyle(list);
        const listRect = list.getBoundingClientRect();
        const rows = [...list.querySelectorAll('.cgi-object')].map((row) => {
          const rect = row.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        });
        return {
          overflowY: style.overflowY,
          maxHeight: style.maxHeight,
          scrollHeight: list.scrollHeight,
          clientHeight: list.clientHeight,
          scrollWidth: list.scrollWidth,
          clientWidth: list.clientWidth,
          list: {
            left: listRect.left,
            right: listRect.right,
            top: listRect.top,
            bottom: listRect.bottom,
          },
          rows,
          viewportWidth: window.innerWidth,
        };
      });
      expect(objectList).not.toBeNull();
      expect(objectList!.rows).toHaveLength(3);
      expect(objectList!.overflowY).toBe('visible');
      expect(objectList!.maxHeight).toBe('none');
      expect(objectList!.scrollHeight).toBeLessThanOrEqual(
        objectList!.clientHeight + 1
      );
      expect(objectList!.scrollWidth).toBeLessThanOrEqual(
        objectList!.clientWidth + 1
      );
      for (const row of objectList!.rows) {
        expect(row.left).toBeGreaterThanOrEqual(objectList!.list.left - 1);
        expect(row.right).toBeLessThanOrEqual(objectList!.list.right + 1);
        expect(row.top).toBeGreaterThanOrEqual(objectList!.list.top - 1);
        expect(row.bottom).toBeLessThanOrEqual(objectList!.list.bottom + 1);
        expect(row.right).toBeLessThanOrEqual(objectList!.viewportWidth + 1);
      }

      // Hover-only help is gone; the visible helpers describe the focused or
      // tapped preset without a title tooltip.
      expect(
        await page.locator('app-cgi-scene-panel [title]').count()
      ).toBe(0);
      const stageHint = page.locator('#cgi-stage-hint');
      const finishHint = page.locator('#cgi-finish-hint');
      await expect(stageHint).toBeVisible();
      await expect(stageHint).toContainText(
        'Stage looks set the lights, camera, finish and motion together.'
      );
      await expect(page.locator('#cgi-halo-hint')).toContainText(
        'HALO turns each object’s bloom glow on or off.'
      );
      const stagePreset = page
        .getByRole('group', { name: 'CGI stage looks' })
        .getByRole('button', { name: 'Neon Noir', exact: true });
      await expect(stagePreset).toHaveAttribute(
        'aria-describedby',
        'cgi-stage-hint'
      );
      await stagePreset.focus();
      await expect(stageHint).toContainText('Neon Noir:');
      await stagePreset.tap();

      const mattePreset = page
        .getByRole('group', { name: 'CGI scene finishes' })
        .getByRole('button', { name: 'Matte', exact: true });
      await expect(mattePreset).toHaveAttribute(
        'aria-describedby',
        'cgi-finish-hint'
      );
      await mattePreset.focus();
      await expect(finishHint).toContainText('Matte:');
      await mattePreset.tap();
      await expect(
        page.locator('app-cgi-scene-panel .cgi-object-halo').first()
      ).toHaveAttribute('aria-describedby', 'cgi-halo-hint');

      await expectNoPageOverflow(page);

      // ── Timeline: keyboard slider, marker drop, touch scrub and marker tap.
      const slider = page.getByRole('slider', { name: 'Playhead time' });
      await expect(slider).toBeVisible();
      await slider.evaluate((el) =>
        el.scrollIntoView({ block: 'center', inline: 'nearest' })
      );
      await page.waitForTimeout(120);

      await slider.focus();
      await expect(slider).toBeFocused();
      const startTime = Number(await slider.getAttribute('aria-valuenow'));
      await page.keyboard.press('ArrowRight');
      await expect
        .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
        .toBeGreaterThan(startTime);
      const frameTime = Number(await slider.getAttribute('aria-valuenow'));
      expect(frameTime - startTime).toBeCloseTo(1 / 30, 2);
      await page.keyboard.press('Shift+ArrowRight');
      await expect
        .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
        .toBeGreaterThan(frameTime + 0.5);
      const secondTime = Number(await slider.getAttribute('aria-valuenow'));
      expect(secondTime - frameTime).toBeCloseTo(1, 1);
      await expect(slider).not.toHaveAttribute('aria-valuetext', '');

      await page.getByLabel('Marker label').fill('Touch marker');
      await page
        .locator('.timeline-tool')
        .filter({ hasText: /^MARK$/ })
        .tap();
      const markerJump = page.getByRole('button', {
        name: 'Jump to marker Touch marker',
      });
      await expect(markerJump).toBeVisible();
      const markerTime = await readPlayhead(page);
      expect(markerTime).toBeCloseTo(secondTime, 1);

      // Filling the marker label scrolled the toolbar into view; bring the
      // ruler back to the middle before aiming real touches at it.
      await slider.evaluate((el) =>
        el.scrollIntoView({ block: 'center', inline: 'nearest' })
      );
      await page.waitForTimeout(120);

      // Touch controls keep the 44px floor. Run this after adding the CGI
      // objects and marker so the object-row, halo, colour, remove and marker
      // buttons are present and measured. Range/select inputs only need the
      // height; every button and colour swatch needs both dimensions.
      const smallTargets = await page.evaluate(() => {
        const selectors = [
          '.monitor-tab',
          '.section-toggle',
          '.timeline-ruler',
          '.timeline-tool',
          '.marker-input',
          '.timeline-marker-jump',
          '.timeline-marker-remove',
          'app-cgi-scene-panel .cgi-card button',
          'app-cgi-scene-panel .cgi-card select',
          'app-cgi-scene-panel .cgi-card input[type="range"]',
          'app-cgi-scene-panel .cgi-card input[type="color"]',
        ];
        return [...document.querySelectorAll(selectors.join(','))]
          .filter((el) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden'
            );
          })
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return {
              label:
                (el.getAttribute('aria-label') || el.textContent || '')
                  .trim()
                  .replace(/\s+/g, ' ')
                  .slice(0, 40) +
                ` (${el.tagName.toLowerCase()}.${el.className})`,
              width: rect.width,
              height: rect.height,
            };
          })
          .filter((target) => target.width < 43.5 || target.height < 43.5);
      });
      expect(smallTargets).toEqual([]);

      // Visible section of the ruler inside the scroller and the viewport.
      const range = await page.evaluate(() => {
        const track = document.querySelector(
          '.timeline-ruler-track'
        ) as HTMLElement | null;
        const scroller = document.querySelector(
          '.timeline-scroller-touch'
        ) as HTMLElement | null;
        if (!track || !scroller) return null;
        const t = track.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        const left = Math.max(t.left, s.left, 0);
        const right = Math.min(t.right, s.right, window.innerWidth);
        const top = Math.max(t.top, s.top, 0);
        const bottom = Math.min(t.bottom, s.bottom, window.innerHeight);
        const inset = 16;
        const usable = right - left - inset * 2;
        // Start past the midpoint so the marker chip near the ruler's left
        // edge never sits under the finger that begins the scrub.
        const startX = left + inset + usable * 0.55;
        const endX = left + inset + usable * 0.9;
        const y = (top + bottom) / 2;
        const hit = document.elementFromPoint(startX, y);
        return {
          left,
          right,
          top,
          bottom,
          startX,
          endX,
          y,
          hitClass: typeof hit?.className === 'string' ? hit.className : '',
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        };
      });
      expect(range).not.toBeNull();
      expect(range!.right - range!.left).toBeGreaterThan(120);
      expect(range!.bottom - range!.top).toBeGreaterThan(20);
      expect(range!.y).toBeGreaterThan(0);
      expect(range!.y).toBeLessThan(range!.viewportHeight);
      expect(range!.endX - range!.startX).toBeGreaterThan(60);
      expect(range!.hitClass).toContain('timeline-ruler-track');

      const client = await page.context().newCDPSession(page);
      // Watch the ruler's real touchmoves. Chromium drops the next tap's
      // click after a drag on a touch-action:none surface unless the drag's
      // touchmove is cancelled; the ruler must prevent every scrub move.
      await page.evaluate(() => {
        const track = document.querySelector('.timeline-ruler-track');
        const moves: Array<{ cancelable: boolean; defaultPrevented: boolean }> = [];
        (window as any).__rulerTouchMoves = moves;
        track?.addEventListener(
          'touchmove',
          (event) => {
            moves.push({
              cancelable: event.cancelable,
              defaultPrevented: event.defaultPrevented,
            });
          },
          { passive: true }
        );
      });
      const bubble = page.locator('.timeline-scrub-bubble');
      await expect(bubble).toHaveCount(0);
      const beforeScrubTime = Number(await slider.getAttribute('aria-valuenow'));

      await sendTouch(client, 'touchStart', { x: range!.startX, y: range!.y });
      await expect(bubble).toBeVisible();
      const bubbleStart = (await bubble.textContent())?.trim() ?? '';
      expect(bubbleStart).toMatch(/\d+:\d{2}/);
      const scrubStartTime = Number(await slider.getAttribute('aria-valuenow'));

      const steps = 8;
      for (let step = 1; step <= steps; step += 1) {
        const ratio = step / steps;
        await sendTouch(client, 'touchMove', {
          x: range!.startX + (range!.endX - range!.startX) * ratio,
          y: range!.y,
        });
        await page.waitForTimeout(16);
      }
      await expect(bubble).not.toHaveText(bubbleStart);
      await expect
        .poll(() =>
          page.evaluate(
            () => ((window as any).__rulerTouchMoves ?? []).length as number
          )
        )
        .toBeGreaterThan(0);
      const rulerMoves = await page.evaluate(
        () =>
          (window as any).__rulerTouchMoves as Array<{
            cancelable: boolean;
            defaultPrevented: boolean;
          }>
      );
      expect(rulerMoves.length).toBeGreaterThan(0);
      for (const move of rulerMoves) {
        expect(move.cancelable, 'ruler touchmove cancelable').toBe(true);
        expect(move.defaultPrevented, 'ruler touchmove prevented').toBe(true);
      }
      const bubbleEnd = (await bubble.textContent())?.trim() ?? '';
      expect(bubbleEnd).not.toBe(bubbleStart);
      const bubbleBox = await bubble.boundingBox();
      expect(bubbleBox).not.toBeNull();
      expect(bubbleBox!.x).toBeGreaterThanOrEqual(-0.5);
      expect(bubbleBox!.x + bubbleBox!.width).toBeLessThanOrEqual(
        range!.viewportWidth + 0.5
      );
      // The pill follows the finger rather than staying at its press point.
      expect(
        Math.abs(bubbleBox!.x + bubbleBox!.width / 2 - range!.endX)
      ).toBeLessThan(36);

      await expect
        .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
        .toBeGreaterThan(scrubStartTime + 0.2);
      const scrubEndTime = Number(await slider.getAttribute('aria-valuenow'));
      expect(scrubEndTime).toBeGreaterThan(beforeScrubTime + 0.2);

      await sendTouch(client, 'touchEnd');
      await expect(bubble).toHaveCount(0);
      await page.waitForTimeout(180);
      expect(await readPlayhead(page)).toBeCloseTo(scrubEndTime, 1);
      expect(Math.abs(scrubEndTime - markerTime)).toBeGreaterThan(0.3);

      // A real marker press after the scrub: the press must clear any stale
      // drag-click suppression, so the jump reaches the marker.
      await markerJump.scrollIntoViewIfNeeded();
      const markerBox = await markerJump.boundingBox();
      expect(markerBox).not.toBeNull();
      expect(markerBox!.x).toBeGreaterThanOrEqual(0);
      expect(markerBox!.x + markerBox!.width).toBeLessThanOrEqual(
        range!.viewportWidth
      );
      await markerJump.tap();
      await expect
        .poll(async () => Math.abs((await readPlayhead(page)) - markerTime), {
          timeout: 5_000,
        })
        .toBeLessThan(0.06);

      // Returning users see populated project cards; long names and warnings
      // must stay inside the sidebar without pushing Delete offscreen.
      await expectPopulatedProjectsFit(page);

      // The resume gate stays viewport-fixed, and the Academy dialog keeps
      // its header, chapters and Close inside the viewport.
      await expectResumeOverlayFits(page);
      await expectAcademyDialogFits(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps scrubbing when a second finger lands outside the timeline', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });
      for (const name of [
        'Show the production setup',
        'Expand the FX matrix',
      ]) {
        const toggle = page.getByRole('button', { name, exact: true });
        if ((await toggle.count()) > 0) {
          await toggle.first().tap();
          await expect(toggle).toHaveCount(0);
        }
      }
      const ruler = page.locator('.timeline-ruler-track');
      await ruler.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);

      const geometry = await page.evaluate(() => {
        const track = document.querySelector(
          '.timeline-ruler-track'
        ) as HTMLElement | null;
        const scroller = document.querySelector(
          '.timeline-scroller-touch'
        ) as HTMLElement | null;
        if (!track || !scroller) return null;
        const t = track.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        const left = Math.max(t.left, s.left, 0);
        const right = Math.min(t.right, s.right, window.innerWidth);
        const top = Math.max(t.top, s.top, 0);
        const bottom = Math.min(t.bottom, s.bottom, window.innerHeight);
        const inset = 16;
        const usable = right - left - inset * 2;
        const startX = left + inset + usable * 0.3;
        const endX = left + inset + usable * 0.8;
        const y = (top + bottom) / 2;
        let outside: { x: number; y: number; target: string } | null = null;
        for (const fy of [0.12, 0.22, 0.32, 0.42, 0.58, 0.68, 0.78, 0.88]) {
          for (const fx of [0.5, 0.25, 0.75, 0.15, 0.85]) {
            const x = Math.round(window.innerWidth * fx);
            const py = Math.round(window.innerHeight * fy);
            const insideScroller =
              x >= s.left - 4 &&
              x <= s.right + 4 &&
              py >= s.top - 4 &&
              py <= s.bottom + 4;
            if (insideScroller) continue;
            const el = document.elementFromPoint(x, py);
            if (!el) continue;
            if (el.closest('.timeline-scroller-touch')) continue;
            if (el.closest('button, input, select, textarea, a, label')) continue;
            outside = {
              x,
              y: py,
              target: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)}`,
            };
            break;
          }
          if (outside) break;
        }
        const hit = document.elementFromPoint(startX, y);
        return {
          startX,
          endX,
          y,
          hitClass:
            typeof hit?.className === 'string' ? hit.className : '',
          outside,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        };
      });
      expect(geometry).not.toBeNull();
      expect(geometry!.hitClass).toContain('timeline-ruler-track');
      expect(geometry!.outside).not.toBeNull();
      expect(geometry!.endX - geometry!.startX).toBeGreaterThan(40);
      expect(geometry!.y).toBeGreaterThan(0);
      expect(geometry!.y).toBeLessThan(geometry!.viewportHeight);

      const client = await page.context().newCDPSession(page);
      await page.evaluate(() => {
        const track = document.querySelector('.timeline-ruler-track');
        const moves: Array<{
          touches: number;
          cancelable: boolean;
          defaultPrevented: boolean;
        }> = [];
        (window as any).__twoFingerScrubMoves = moves;
        track?.addEventListener(
          'touchmove',
          (event) => {
            moves.push({
              touches: event.touches.length,
              cancelable: event.cancelable,
              defaultPrevented: event.defaultPrevented,
            });
          },
          { passive: true }
        );
      });
      const slider = page.getByRole('slider', { name: 'Playhead time' });
      const bubble = page.locator('.timeline-scrub-bubble');
      await expect(bubble).toHaveCount(0);
      const before = Number(await slider.getAttribute('aria-valuenow'));
      const fingerOne = { x: geometry!.startX, y: geometry!.y, id: 1 };
      const fingerTwo = {
        x: geometry!.outside!.x,
        y: geometry!.outside!.y,
        id: 2,
      };

      // Both fingers land: the first on the ruler, the second outside the
      // timeline scroller, so no pinch takes over and the scrub stays live.
      await sendTouches(client, 'touchStart', [fingerOne, fingerTwo]);
      await expect(bubble).toBeVisible();
      const bubbleStart = (await bubble.textContent())?.trim() ?? '';
      const startTime = Number(await slider.getAttribute('aria-valuenow'));

      const steps = 6;
      for (let step = 1; step <= steps; step += 1) {
        await sendTouches(client, 'touchMove', [
          {
            x:
              geometry!.startX +
              (geometry!.endX - geometry!.startX) * (step / steps),
            y: geometry!.y,
            id: 1,
          },
          fingerTwo,
        ]);
        await page.waitForTimeout(16);
      }

      await expect
        .poll(() =>
          page.evaluate(
            () => ((window as any).__twoFingerScrubMoves ?? []).length as number
          )
        )
        .toBeGreaterThan(0);
      const moves = await page.evaluate(
        () =>
          (window as any).__twoFingerScrubMoves as Array<{
            touches: number;
            cancelable: boolean;
            defaultPrevented: boolean;
          }>
      );
      expect(moves.some((move) => move.touches >= 2)).toBe(true);
      for (const move of moves) {
        expect(move.cancelable, 'two-finger ruler touchmove cancelable').toBe(
          true
        );
        expect(
          move.defaultPrevented,
          'two-finger ruler touchmove prevented'
        ).toBe(true);
      }
      await expect
        .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
        .toBeGreaterThan(startTime + 0.15);
      const endTime = Number(await slider.getAttribute('aria-valuenow'));
      expect(endTime).toBeGreaterThan(before);
      const bubbleEnd = (await bubble.textContent())?.trim() ?? '';
      expect(bubbleEnd).not.toBe(bubbleStart);

      await sendTouches(client, 'touchEnd', []);
      await expect(bubble).toHaveCount(0);
      await page.waitForTimeout(180);
      expect(await readPlayhead(page)).toBeCloseTo(endTime, 1);
      expect(pageErrors).toEqual([]);
    });
  });
}

const normalPhoneProfiles = [
  {
    name: '320×800 phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
  },
  {
    name: '360×800 phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
  },
];

for (const profile of normalPhoneProfiles) {
  test.describe(profile.name, () => {
    test.use(profile.options);

    test('keeps the Title Cards and Voice Overlay labels inside their buttons', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });
      const fxToggle = page.getByRole('button', {
        name: 'Expand the FX matrix',
        exact: true,
      });
      if ((await fxToggle.count()) > 0) {
        await fxToggle.first().tap();
        await expect(fxToggle).toHaveCount(0);
      }

      await expectFxActionGridsFit(page);
      expect(pageErrors).toEqual([]);
    });
  });
}

test.describe('320×800 phone', () => {
  test.use({ ...pixel7, viewport: { width: 320, height: 800 } });

  test('keeps the resume overlay and Academy dialog inside the viewport', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/image-video-lab');
    await expect(page.locator('.learn-launch')).toBeVisible({
      timeout: 60_000,
    });

    await expectResumeOverlayFits(page);
    await expectAcademyDialogFits(page);
    expect(pageErrors).toEqual([]);
  });
});


for (const profile of [
  {
    name: '320×800 phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
  },
  {
    name: '360×800 phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
  },
  {
    name: '412×915 phone',
    options: { ...pixel7, viewport: { width: 412, height: 915 } },
  },
  {
    name: '500×900 phone',
    options: { ...pixel7, viewport: { width: 500, height: 900 } },
  },
]) {
  test.describe(`${profile.name} camera viewfinder`, () => {
    test.use(profile.options);

    test('keeps the offline viewfinder action and recovery inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraOfflineAndRecovery(page, { zoom: false });
    });

    test('keeps the live viewfinder overlays clear inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, { zoom: false });
    });

    test('keeps a portrait live viewfinder top edge, flip and HUD in view', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
        checkInView: true,
      });
    });

    test('brings the PROGRAM monitor into view when switching from the live camera', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectProgramMonitorAfterLiveInView(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
        checkTabs: true,
      });
    });
  });
}

// Landscape phones: a portrait camera feed used to shrink under the short-
// viewport height cap to ~85-97px wide, narrower than the touch-floor flip
// button and HUD. The monitor keeps at least 10rem of width and the 42vh
// height cap; starting the camera brings the monitor top edge, flip button and
// HUD into the routed scroller. Recording and offline recovery stay inside it.
for (const profile of [
  {
    name: '800×360 landscape phone',
    options: { ...pixel7, viewport: { width: 800, height: 360 } },
  },
  {
    name: '915×412 landscape phone',
    options: { ...pixel7, viewport: { width: 915, height: 412 } },
  },
  {
    name: '568×320 landscape phone',
    options: { ...pixel7, viewport: { width: 568, height: 320 } },
  },
]) {
  test.describe(`${profile.name} portrait camera`, () => {
    test.use(profile.options);

    test('shows the idle PROGRAM monitor in view on first load', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectIdleProgramInView(page, { zoom: false });
    });

    test('keeps the monitor in view when the flip button receives focus', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectFlipFocusKeepsMonitorInView(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
      });
    });

    test('keeps the 9:16 live viewfinder overlays in view inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
        checkInView: true,
      });
    });

    test('keeps the 9:16 recording badge and overlays inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
        record: true,
        checkInView: true,
      });
    });

    test('keeps the offline viewfinder action and retry inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraOfflineAndRecovery(page, { zoom: false });
    });

    test('brings the monitor into view when the deck starts the camera from PROGRAM', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
        startFromProgram: true,
        checkInView: true,
      });
    });

    test('brings the monitor into view after a denied start is retried', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraRetryLiveInView(page, { zoom: false });
    });

    test('brings the PROGRAM monitor into view when switching from the live camera', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectProgramMonitorAfterLiveInView(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
      });
    });

    test('keeps the PROGRAM monitor in view when rotating portrait and back', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectProgramMonitorAfterLiveInView(page, {
        zoom: false,
        frame: { width: 1080, height: 1920 },
        rotate: {
          portrait: { width: 390, height: 844 },
          landscape: profile.options.viewport,
        },
      });
    });

    test('keeps the live viewfinder fitted when rotating portrait and back', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveCameraRotationInView(page, {
        zoom: false,
        landscape: profile.options.viewport,
      });
    });
  });
}
