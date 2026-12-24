import { test, expect, devices, type Page } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * The Lab at 200% text zoom, with a clip selected and the FX Rack open.
 *
 * These checks exercise what jsdom cannot: the browser's text size override
 * doubles rem spacing and text, so the timeline title row, the clip label,
 * the selected-clip hint, every FX Rack dial hint and the Lab header's export
 * controls must still fit without horizontal overflow or clipped text.
 */

const ingestStill = async (page: Page, name: string) => {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#10b981';
    ctx.fillRect(0, 0, 64, 36);
    return canvas.toDataURL('image/png');
  });

  await page.evaluate(
    ({ dataUrl, name }) => {
      const binary = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], name, { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = document.querySelector(
        'input[aria-label="Upload a video or image from this device"]'
      ) as HTMLInputElement | null;
      if (!input) throw new Error('no file input on the lab');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { dataUrl, name }
  );

  await expect(page.locator('.clip-block').first()).toBeVisible({
    timeout: 15_000,
  });
  await page.locator('.clip-block').first().click();
};

// `defaultBrowserType` belongs at file/config scope, not inside a describe.
const pixel7: Partial<typeof devices['Pixel 7']> = { ...devices['Pixel 7'] };
delete pixel7.defaultBrowserType;

const zoomProfiles = [
  {
    name: '1024×768',
    options: { viewport: { width: 1024, height: 768 }, hasTouch: true },
  },
  {
    name: '1280×800',
    options: { viewport: { width: 1280, height: 800 }, hasTouch: true },
  },
  {
    name: 'Pixel 7',
    options: pixel7,
  },
  {
    name: '360×800',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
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

for (const profile of zoomProfiles) {
  test.describe(`200% text zoom on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps hints, timeline and shell inside the viewport', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      // Normal text keeps the phone header grid and the tablet flex row.
      const normalLayout = await page.evaluate(() => {
        const shell = document.querySelector('.cinema-shell')!;
        const actions = document.querySelector('.header-actions')!;
        return {
          phoneWidth: matchMedia('(max-width: 767.98px)').matches,
          zoomMedia: matchMedia('(max-width: 20em)').matches,
          actionsDisplay: getComputedStyle(actions).display,
          shellScrollWidth: shell.scrollWidth,
          shellClientWidth: shell.clientWidth,
        };
      });
      expect(normalLayout.zoomMedia).toBe(false);
      expect(normalLayout.actionsDisplay).toBe(
        normalLayout.phoneWidth ? 'grid' : 'flex'
      );
      expect(normalLayout.shellScrollWidth).toBeLessThanOrEqual(
        normalLayout.shellClientWidth + 1
      );

      // The FX Matrix starts folded on narrow layouts.
      const expandFx = page.getByRole('button', {
        name: 'Expand the FX matrix',
        exact: true,
      });
      if ((await expandFx.count()) > 0) {
        await expandFx.first().tap();
        await expect(expandFx).toHaveCount(0);
      }
      await expect(page.locator('#fx-rack-title')).toBeVisible();

      await ingestStill(page, 'zoom-clip.png');

      // Focus a terse tool so the clip hint shows a full explanation.
      const clipHint = page.locator('#clip-tool-hint');
      const drawPath = page.getByRole('button', {
        name: 'DRAW PATH',
        exact: true,
      });
      await drawPath.focus();
      await expect(drawPath).toHaveAttribute(
        'aria-describedby',
        'clip-tool-hint'
      );

      // Apply the browser's 200% text size setting, then wait for layout.
      const client = await page.context().newCDPSession(page);
      await client.send('Page.setFontSizes', {
        fontSizes: { standard: 32, fixed: 26 },
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          )
        )
        .toBe('32px');
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      await expect(clipHint).toBeVisible();
      await expect(clipHint).toContainText(
        'DRAW PATH: click the monitor to drop Bezier anchors, then choose DONE PATH.'
      );
      const dialHints = page.locator('.fx-dial-hint');
      await expect(dialHints).toHaveCount(7);

      // Each dial keeps its accessible hint link after the zoom reflow.
      const dialInputs = page.locator(
        '.fx-rack input[type="range"][aria-describedby]'
      );
      await expect(dialInputs).toHaveCount(7);
      for (let index = 0; index < 7; index += 1) {
        const describedBy = await dialInputs
          .nth(index)
          .getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        const hint = page.locator(`[id="${describedBy}"]`);
        await expect(hint).toBeVisible();
        await expect(hint).not.toHaveText('');
      }

      const layout = await page.evaluate(() => {
        const inspect = (el: Element, label: string) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return {
            label,
            text: (el.textContent ?? '').trim().replace(/\s+/g, ' '),
            left: rect.left,
            right: rect.right,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            visible:
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden' &&
              style.opacity !== '0',
          };
        };

        const hints = [
          document.querySelector('#clip-tool-hint'),
          ...document.querySelectorAll('.fx-dial-hint'),
        ].map((el, index) => {
          if (!el) {
            throw new Error(
              index === 0 ? 'missing clip hint' : `missing dial hint ${index}`
            );
          }
          return inspect(el, index === 0 ? 'clip hint' : `dial hint ${index}`);
        });
        const head = document.querySelector('.timeline-head');
        const clipName = document.querySelector('.clip-block > .clip-name');
        const shell = document.querySelector('.cinema-shell');
        const headerActions = document.querySelector('.header-actions');
        if (!head || !clipName || !shell || !headerActions) {
          throw new Error('missing layout element');
        }
        return {
          viewportWidth: window.innerWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          shell: {
            scrollWidth: shell.scrollWidth,
            clientWidth: shell.clientWidth,
          },
          headerActions: {
            scrollWidth: headerActions.scrollWidth,
            clientWidth: headerActions.clientWidth,
          },
          timelineHead: {
            scrollWidth: head.scrollWidth,
            clientWidth: head.clientWidth,
          },
          clipName: {
            scrollWidth: clipName.scrollWidth,
            clientWidth: clipName.clientWidth,
            scrollHeight: clipName.scrollHeight,
            clientHeight: clipName.clientHeight,
          },
          hints,
        };
      });

      // The page, the timeline head and the clip label must stay in their boxes.
      expect(layout.docScrollWidth).toBeLessThanOrEqual(
        layout.viewportWidth + 1
      );
      expect(layout.shell.scrollWidth).toBeLessThanOrEqual(
        layout.shell.clientWidth + 1
      );
      expect(layout.headerActions.scrollWidth).toBeLessThanOrEqual(
        layout.headerActions.clientWidth + 1
      );
      expect(layout.timelineHead.scrollWidth).toBeLessThanOrEqual(
        layout.timelineHead.clientWidth + 1
      );
      expect(layout.clipName.scrollWidth).toBeLessThanOrEqual(
        layout.clipName.clientWidth + 1
      );
      expect(layout.clipName.scrollHeight).toBeLessThanOrEqual(
        layout.clipName.clientHeight + 1
      );

      expect(layout.hints).toHaveLength(8);
      expect(layout.hints[0].text).toContain('DRAW PATH:');
      expect(layout.hints[1].text).toBe('Darkens the frame edges');
      expect(layout.hints[7].text).toBe(
        'Fires a hard frontal flash over the frame'
      );
      for (const hint of layout.hints) {
        expect(hint.text, hint.label).not.toBe('');
        expect(hint.visible, hint.label).toBe(true);
        expect(hint.left, hint.label).toBeGreaterThanOrEqual(-1);
        expect(hint.right, hint.label).toBeLessThanOrEqual(
          layout.viewportWidth + 1
        );
        expect(hint.scrollWidth, hint.label).toBeLessThanOrEqual(
          hint.clientWidth + 1
        );
        expect(hint.scrollHeight, hint.label).toBeLessThanOrEqual(
          hint.clientHeight + 1
        );
      }

      expect(pageErrors).toEqual([]);
    });
  });
}
